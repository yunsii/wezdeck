using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace WezDeck.Runtime;

internal sealed partial class RuntimeWebServer : IDisposable
{
    private readonly RuntimeConfig config;
    private readonly StructuredLogger logger;
    private readonly Func<RuntimeImeStateResult> imeProvider;
    private readonly Func<string, string> actionDispatcher;
    private readonly long startedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private readonly CancellationTokenSource stopSource = new();
    private IWebHost? host;
    // resolves a session's pane for sessions/focus (session.focus_target)
    private readonly WslBridge wslBridge;

    public RuntimeWebServer(
        RuntimeConfig config,
        Func<RuntimeImeStateResult> imeProvider,
        StructuredLogger logger,
        Func<string, string> actionDispatcher)
    {
        this.config = config;
        this.imeProvider = imeProvider;
        this.logger = logger;
        this.actionDispatcher = actionDispatcher;
        wslBridge = new WslBridge(ResolveWslDistro, ResolveWslUser, () => Path.GetDirectoryName(config.RuntimeDir) ?? config.RuntimeDir, ReadRepoRoot);
    }

    public bool IsReady { get; private set; }

    public string Endpoint => $"http://127.0.0.1:{config.HttpPort}";

    internal JsonElement ResolveSessionFocusTarget(JsonElement payload) =>
        wslBridge.Call("session", "focus_target", payload, 8_000);

    public void Start()
    {
        logger.Info("wezdeck_runtime", "runtime web builder creating", new Dictionary<string, string?>
        {
            ["http_endpoint"] = Endpoint,
        });

        host = new WebHostBuilder()
            .UseKestrel()
            .UseUrls(Endpoint)
            .ConfigureLogging(logging => logging.ClearProviders())
            .Configure(app => app.Run(HandleHttpAsync))
            .Build();

        logger.Info("wezdeck_runtime", "runtime web host built");
        host.Start();
        IsReady = true;
        logger.Info("wezdeck_runtime", "runtime web task started", new Dictionary<string, string?>
        {
            ["http_endpoint"] = Endpoint,
        });
    }

    public void Dispose()
    {
        if (stopSource.IsCancellationRequested)
        {
            return;
        }

        IsReady = false;
        wslBridge.Dispose();
        stopSource.Cancel();
        try
        {
            host?.StopAsync().GetAwaiter().GetResult();
        }
        catch
        {
            // Shutdown must not hide the helper's primary exit path.
        }
        host?.Dispose();
        stopSource.Dispose();
    }

    private async Task HandleHttpAsync(HttpContext context)
    {
        // DNS rebinding: a page on evil.example rebound to 127.0.0.1 is
        // same-origin to itself, so its GETs carry no Origin header and the
        // origin check below never runs. The Host it sends is its own name,
        // though: only this listener's loopback names get an answer.
        if (!IsLoopbackHost(context.Request.Host))
        {
            context.Response.StatusCode = StatusCodes.Status421MisdirectedRequest;
            return;
        }
        // The API serves the POSIX entry (`wezdeck-host local`, its desktop
        // adapter) and local tools — never a browser page directly: no CORS
        // answer, and a read that carries an Origin is a page, so it is
        // refused. Actions carry the page's Origin, forwarded by the entry
        // after its own checks, and HandleActionAsync checks it again.
        var origin = context.Request.Headers.Origin.ToString();
        var isAction = HttpMethods.IsPost(context.Request.Method) &&
            context.Request.Path.StartsWithSegments("/api/v1/actions");
        if (!string.IsNullOrWhiteSpace(origin) && !isAction)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }

        var stopwatch = Stopwatch.StartNew();
        try
        {
            await HandleApiHttpAsync(context);
        }
        finally
        {
            var elapsedMs = stopwatch.ElapsedMilliseconds;
            var statusCode = context.Response.StatusCode;
            if (elapsedMs >= SlowHttpRequestMs || statusCode >= StatusCodes.Status500InternalServerError)
            {
                logger.Warn("wezdeck_runtime", "slow http request", new Dictionary<string, string?>
                {
                    ["method"] = context.Request.Method,
                    ["path"] = context.Request.Path.Value ?? string.Empty,
                    ["status"] = statusCode.ToString(CultureInfo.InvariantCulture),
                    ["elapsed_ms"] = elapsedMs.ToString(CultureInfo.InvariantCulture),
                    ["threshold_ms"] = SlowHttpRequestMs.ToString(CultureInfo.InvariantCulture),
                });
            }
        }
    }

    private const int SlowHttpRequestMs = 500;

    private async Task HandleApiHttpAsync(HttpContext context)
    {
        if (HttpMethods.IsPost(context.Request.Method) &&
            context.Request.Path.StartsWithSegments("/api/v1/actions"))
        {
            await HandleActionAsync(context);
            return;
        }

        if (!HttpMethods.IsGet(context.Request.Method))
        {
            context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            return;
        }

        var body = context.Request.Path.Value?.ToLowerInvariant() switch
        {
            "/api/v1/health" => new Dictionary<string, object?>
            {
                ["api_version"] = "v1",
                ["instance_id"] = $"wezdeck-runtime-{Environment.ProcessId}",
                ["ready"] = IsReady,
                ["uptime_ms"] = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - startedAtMs, 0),
                // what the POSIX entry's Windows desktop adapter forwards
                ["capabilities"] = new[]
                {
                    "rime.stats", "ime.state", "chrome.state", "browser.slot",
                    "sessions.focus", "vscode.focus_or_open",
                },
                ["observed_at"] = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
            },
            "/api/v1/rime/stats" => ReadRimeStats(),
            "/api/v1/ime" => new Dictionary<string, object?>
            {
                ["mode"] = imeProvider().Mode,
                ["lang"] = imeProvider().Lang,
                ["reason"] = imeProvider().Reason,
            },
            "/api/v1/chrome" => ReadChromeState(),
            "/api/v1/browser" => ReadBrowserSlot(),
            _ => null,
        };

        if (body is null)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "not_found" });
            return;
        }

        await WriteJsonAsync(context, body);
    }

    private const int ActionMaxBytes = 64 * 1024;

    // Only actions the web console actually calls may cross HTTP; clipboard,
    // Chrome process control, and window close stay named-pipe-only for WezTerm.
    private static readonly HashSet<string> HttpAllowedActions = new(StringComparer.OrdinalIgnoreCase)
    {
        "sessions/focus",
        "sessions/focus_window",
        "vscode/focus_or_open",
    };

    private async Task HandleActionAsync(HttpContext context)
    {
        var segments = context.Request.Path.Value?
            .Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            ?? Array.Empty<string>();
        if (segments.Length != 5 || !string.Equals(segments[0], "api", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(segments[1], "v1", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(segments[2], "actions", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "not_found" });
            return;
        }

        var domain = segments[3].ToLowerInvariant();
        var action = segments[4].ToLowerInvariant();
        var route = $"{domain}/{action}";
        if (!HttpAllowedActions.Contains(route))
        {
            logger.Warn("wezdeck_runtime", "http action denied", new Dictionary<string, string?>
            {
                ["route"] = route,
                ["reason"] = "not_allowed_over_http",
            });
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "not_found" });
            return;
        }

        var origin = context.Request.Headers.Origin.ToString();
        if (!IsWriteOriginAllowed(origin))
        {
            logger.Warn("wezdeck_runtime", "http action denied", new Dictionary<string, string?>
            {
                ["route"] = route,
                ["origin"] = origin,
                ["reason"] = "origin_not_allowed",
            });
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "actions are not allowed from this origin" });
            return;
        }

        if (!(context.Request.ContentType ?? string.Empty).StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.StatusCode = StatusCodes.Status415UnsupportedMediaType;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "json body required" });
            return;
        }

        if (context.Request.ContentLength > ActionMaxBytes)
        {
            context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "body too large" });
            return;
        }

        JsonElement payloadRoot;
        try
        {
            var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = ActionMaxBytes;
            using var document = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            if (document.RootElement.ValueKind != JsonValueKind.Object) throw new JsonException("body must be an object");
            payloadRoot = document.RootElement.Clone();
        }
        catch (BadHttpRequestException)
        {
            context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "body too large" });
            return;
        }
        catch (JsonException exception)
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = exception.Message });
            return;
        }

        // Never let an HTTP caller override the executable launched by vscode/focus_or_open.
        if (string.Equals(route, "vscode/focus_or_open", StringComparison.Ordinal))
        {
            foreach (var property in payloadRoot.EnumerateObject())
            {
                if (string.Equals(property.Name, "code_command", StringComparison.OrdinalIgnoreCase))
                {
                    logger.Warn("wezdeck_runtime", "http action denied", new Dictionary<string, string?>
                    {
                        ["route"] = route,
                        ["origin"] = origin,
                        ["reason"] = "code_command_forbidden",
                    });
                    context.Response.StatusCode = StatusCodes.Status400BadRequest;
                    await WriteJsonAsync(context, new Dictionary<string, object?> { ["error"] = "code_command is not allowed over http" });
                    return;
                }
            }
        }

        var requestJson = JsonSerializer.Serialize(new RuntimeRequest
        {
            TraceId = $"http-{Guid.NewGuid():N}",
            Domain = domain,
            Action = action,
            Payload = payloadRoot,
        });
        var responseJson = actionDispatcher(requestJson);
        await WriteRawJsonAsync(context, responseJson);
    }

    // the WSL bridge's target (session.focus_target for sessions/focus)
    private string ResolveWslDistro()
    {
        if (!string.IsNullOrWhiteSpace(config.ClipboardWslDistro))
        {
            return config.ClipboardWslDistro;
        }

        var startInfo = new ProcessStartInfo
        {
            FileName = "wsl.exe",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        startInfo.ArgumentList.Add("--list");
        startInfo.ArgumentList.Add("--quiet");
        using var process = Process.Start(startInfo);
        if (process == null || !process.WaitForExit(2000))
        {
            try { process?.Kill(entireProcessTree: true); } catch { }
            return string.Empty;
        }

        return process.StandardOutput.ReadToEnd().Replace("\0", string.Empty, StringComparison.Ordinal)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(item => item.Trim().Trim('\0'))
            .FirstOrDefault(item => item.Length > 0) ?? string.Empty;
    }

    private string ResolveWslUser()
    {
        var repoRootPath = Path.Combine(config.RuntimeDir, "repo-root.txt");
        var repoRoot = File.Exists(repoRootPath) ? File.ReadAllText(repoRootPath).Trim() : string.Empty;
        if (!repoRoot.StartsWith("/home/", StringComparison.Ordinal))
        {
            return string.Empty;
        }

        var remainder = repoRoot[6..];
        var slash = remainder.IndexOf('/');
        return slash > 0 ? remainder[..slash] : string.Empty;
    }

    private string ReadRepoRoot() => ReadRuntimeText("repo-root.txt");


    private string ReadRuntimeText(string name)
    {
        var path = Path.Combine(config.RuntimeDir, name);
        return File.Exists(path) ? File.ReadAllText(path).Trim() : string.Empty;
    }

    private static async Task WriteJsonAsync(HttpContext context, object body)
    {
        context.Response.ContentType = "application/json; charset=utf-8";
        await context.Response.WriteAsync(JsonSerializer.Serialize(body));
    }

    private static async Task WriteRawJsonAsync(HttpContext context, string body)
    {
        context.Response.ContentType = "application/json; charset=utf-8";
        await context.Response.WriteAsync(body);
    }

    private bool IsLoopbackHost(HostString host)
    {
        if (!host.HasValue || host.Port != config.HttpPort)
        {
            return false;
        }
        return host.Host is "127.0.0.1" or "[::1]" ||
            string.Equals(host.Host, "localhost", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Writes into agent panes: an allowlisted origin that is not this
    /// computer's own http://localhost / 127.0.0.1 — any dev server on those
    /// ports (another project's Next.js, a bad dependency, an XSS) could
    /// otherwise type into an agent. Local development reads only.
    /// </summary>
    private bool IsWriteOriginAllowed(string origin)
    {
        if (string.IsNullOrWhiteSpace(origin) || !IsOriginAllowed(origin))
        {
            return false;
        }
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri))
        {
            return false;
        }
        return !(uri.IsLoopback || string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase));
    }

    private bool IsOriginAllowed(string origin)
    {
        foreach (var allowed in config.HttpAllowedOrigins)
        {
            if (string.Equals(allowed, origin, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            var wildcard = allowed.IndexOf('*');
            if (wildcard >= 0 &&
                origin.StartsWith(allowed[..wildcard], StringComparison.OrdinalIgnoreCase) &&
                origin.EndsWith(allowed[(wildcard + 1)..], StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }
}

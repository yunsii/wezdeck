using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace WezDeck.Runtime;

internal sealed partial class RuntimeWebServer
{
    private static readonly Regex TerminalPluginId = new("^[a-z0-9][a-z0-9-]*$", RegexOptions.CultureInvariant);

    private async Task<bool> TryHandleTerminalClientAsync(HttpContext context)
    {
        if (!context.Request.Path.Equals("/api/v1/terminal-client", StringComparison.OrdinalIgnoreCase)) return false;
        var selecting = HttpMethods.IsPost(context.Request.Method);
        if (!selecting && !HttpMethods.IsGet(context.Request.Method))
        {
            context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            return true;
        }
        if (selecting && !IsWriteOriginAllowed(context.Request.Headers.Origin.ToString()))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await WriteJsonAsync(context, new { error = "terminal selection is allowed only from the host console" });
            return true;
        }

        string? requested = null;
        if (selecting)
        {
            if (!(context.Request.ContentType ?? string.Empty).StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.StatusCode = StatusCodes.Status415UnsupportedMediaType;
                return true;
            }
            if (context.Request.ContentLength > 1024)
            {
                context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
                return true;
            }
            try
            {
                var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
                if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = 1024;
                using var document = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
                var payload = document.RootElement;
                if (payload.ValueKind != JsonValueKind.Object || payload.EnumerateObject().Count() != 1 ||
                    !payload.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String)
                    throw new JsonException("expected only an id string");
                requested = id.GetString();
                if (requested is null || requested.Length > 48 || !TerminalPluginId.IsMatch(requested))
                    throw new JsonException("invalid terminal plugin id");
            }
            catch (BadHttpRequestException)
            {
                context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
                return true;
            }
            catch (JsonException exception)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                await WriteJsonAsync(context, new { error = exception.Message });
                return true;
            }
        }

        var result = await InvokeTerminalClientAsync(selecting ? ["select", requested!] : ["status"], context.RequestAborted);
        if (!result.Success)
        {
            context.Response.StatusCode = StatusCodes.Status409Conflict;
            await WriteJsonAsync(context, new { error = result.Error });
            logger.Warn("wezdeck_runtime", "terminal selection failed", new Dictionary<string, string?>
            {
                ["client"] = requested,
                ["error"] = result.Error,
            });
            return true;
        }
        if (selecting)
        {
            CountWrite(context);
            logger.Info("wezdeck_runtime", "terminal selection saved", new Dictionary<string, string?>
            {
                ["client"] = requested,
            });
        }
        using var output = JsonDocument.Parse(result.Json);
        await WriteJsonAsync(context, output.RootElement.Clone());
        return true;
    }

    private async Task<(bool Success, string Json, string Error)> InvokeTerminalClientAsync(
        string[] args, CancellationToken cancellationToken)
    {
        var root = ReadRepoRoot().Trim().TrimEnd('/');
        if (!root.StartsWith('/')) return (false, "", "repository root is unavailable");
        var start = new ProcessStartInfo("wsl.exe")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        if (!string.IsNullOrWhiteSpace(config.ClipboardWslDistro))
        {
            start.ArgumentList.Add("--distribution");
            start.ArgumentList.Add(config.ClipboardWslDistro);
        }
        start.ArgumentList.Add("--exec");
        start.ArgumentList.Add(root + "/scripts/runtime/cli/wezdeck-terminal-client");
        foreach (var arg in args) start.ArgumentList.Add(arg);
        try
        {
            using var process = Process.Start(start) ?? throw new InvalidOperationException("terminal selector did not start");
            var stdout = process.StandardOutput.ReadToEndAsync(cancellationToken);
            var stderr = process.StandardError.ReadToEndAsync(cancellationToken);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(6));
            try
            {
                await process.WaitForExitAsync(timeout.Token);
                var output = await stdout;
                var error = await stderr;
                return process.ExitCode == 0
                    ? (true, output, "")
                    : (false, "", error.Trim().Length > 0 ? error.Trim()[..Math.Min(error.Trim().Length, 240)] : "terminal selector failed");
            }
            catch (OperationCanceledException)
            {
                if (!process.HasExited) process.Kill(entireProcessTree: true);
                return (false, "", "terminal selector timed out");
            }
        }
        catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            return (false, "", exception.Message);
        }
    }
}

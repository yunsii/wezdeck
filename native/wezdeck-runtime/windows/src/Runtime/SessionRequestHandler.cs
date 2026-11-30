using System.Diagnostics;
using System.Text.Json;

namespace WezDeck.Runtime;

internal sealed class SessionRequestHandler
{
    private readonly RuntimeConfig config;
    private readonly StructuredLogger logger;
    private readonly Func<JsonElement, JsonElement> resolveTarget;

    public SessionRequestHandler(RuntimeConfig config, StructuredLogger logger, Func<JsonElement, JsonElement> resolveTarget)
    {
        this.config = config;
        this.logger = logger;
        this.resolveTarget = resolveTarget;
    }

    public RequestOutcome Focus(JsonElement payload, string traceId)
    {
        var sessionId = RequestPayloadReader.RequireString(payload, "session_id");
        var recent = RequestPayloadReader.GetOptionalBool(payload, "recent");
        try
        {
            OpenTerminalClient(resolveTarget(payload));
            logger.Info("attention", "web terminal client dispatched", new Dictionary<string, string?>
            {
                ["trace_id"] = traceId,
                ["session_id"] = sessionId,
            });
            return new RequestOutcome(
                Domain: "sessions",
                Action: "focus",
                Status: "dispatched",
                DecisionPath: "terminal_client",
                ResultType: "session_ref",
                Result: new { session_id = sessionId, recent });
        }
        catch (Exception ex)
        {
            logger.Warn("attention", "terminal client failed", new Dictionary<string, string?>
            {
                ["trace_id"] = traceId,
                ["session_id"] = sessionId,
                ["error"] = ex.Message,
                ["exception_type"] = ex.GetType().FullName,
            });
            throw;
        }
    }

    public RequestOutcome FocusWindow(JsonElement payload, string traceId)
    {
        var pane = RequestPayloadReader.RequireString(payload, "pane");
        var socket = RequestPayloadReader.RequireString(payload, "socket");
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(new { tmux_pane = pane, tmux_socket = socket }));
        OpenTerminalClient(document.RootElement);
        logger.Info("terminal", "web window opened", new Dictionary<string, string?>
        {
            ["trace_id"] = traceId,
            ["pane"] = pane,
        });
        return new RequestOutcome("sessions", "focus_window", "dispatched", "terminal_client", "window_ref", new { pane });
    }

    private void OpenTerminalClient(JsonElement entry)
    {
        var root = File.ReadAllText(Path.Combine(config.RuntimeDir, "repo-root.txt")).Trim().TrimEnd('/');
        var pane = GetString(entry, "tmux_pane");
        var socket = GetString(entry, "tmux_socket");
        if (!root.StartsWith('/') || pane.Length < 2 || pane[0] != '%' ||
            pane.AsSpan(1).ContainsAnyExceptInRange('0', '9') ||
            (socket.Length != 0 && !socket.StartsWith('/')))
        {
            throw new InvalidOperationException("terminal client target is unavailable");
        }
        var start = new ProcessStartInfo("wsl.exe")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
        };
        if (!string.IsNullOrWhiteSpace(config.ClipboardWslDistro))
        {
            start.ArgumentList.Add("--distribution");
            start.ArgumentList.Add(config.ClipboardWslDistro);
        }
        foreach (var arg in new[] { "--exec", root + "/scripts/runtime/cli/wezdeck-terminal", "--describe-launch", pane, socket })
        {
            start.ArgumentList.Add(arg);
        }
        using var process = Process.Start(start) ?? throw new InvalidOperationException("terminal launcher did not start");
        var output = process.StandardOutput.ReadToEndAsync();
        if (!output.Wait(4000) || !process.WaitForExit(500))
        {
            try { process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) when (process.HasExited) { }
            throw new InvalidOperationException("terminal launcher did not respond");
        }
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException("terminal launcher could not open the tmux pane");
        }
        using var launch = JsonDocument.Parse(output.Result);
        var terminalStart = new ProcessStartInfo(launch.RootElement.GetProperty("exe").GetString()!)
        {
            UseShellExecute = false,
        };
        foreach (var arg in launch.RootElement.GetProperty("args").EnumerateArray())
        {
            terminalStart.ArgumentList.Add(arg.GetString()!);
        }
        using var terminal = Process.Start(terminalStart) ?? throw new InvalidOperationException("terminal did not start");
    }

    private static string GetString(JsonElement element, string propertyName)
    {
        return element.TryGetProperty(propertyName, out var value) &&
               value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;
    }

}

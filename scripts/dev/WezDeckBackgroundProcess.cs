using System;
using System.Diagnostics;
using System.IO;
using System.Text;

internal static class WezDeckBackgroundProcess
{
    // Task Scheduler starts this Windows-subsystem executable without a console.
    private static int Main(string[] args)
    {
        if (args.Length != 2)
            return 2;

        string system = Environment.SystemDirectory;
        var start = new ProcessStartInfo
        {
            WorkingDirectory = system,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        switch (args[0])
        {
            case "watch":
                start.FileName = Path.Combine(system, @"WindowsPowerShell\v1.0\powershell.exe");
                start.EnvironmentVariables["WEZDECK_WATCH_PARENT_PID"] = Process.GetCurrentProcess().Id.ToString();
                start.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " +
                    Convert.ToBase64String(Encoding.Unicode.GetBytes(File.ReadAllText(args[1])));
                break;
            case "keepalive":
                if (!System.Text.RegularExpressions.Regex.IsMatch(args[1], @"\A[A-Za-z0-9_.-]+\z"))
                    return 2;
                start.FileName = Path.Combine(system, "wsl.exe");
                start.Arguments = "--distribution " + args[1] + " --exec /bin/sleep infinity";
                break;
            default:
                return 2;
        }

        using (Process child = Process.Start(start))
        {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}

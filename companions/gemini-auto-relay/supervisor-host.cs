// Build with the Windows .NET Framework compiler:
// csc /nologo /target:winexe /out:supervisor-host.exe supervisor-host.cs
using System;
using System.Diagnostics;
using System.IO;

internal static class SupervisorHost
{
    private static int Main(string[] args)
    {
        if (args.Length != 1) return 2;
        string supervisorPath = null;
        try
        {
            supervisorPath = Path.GetFullPath(args[0]);
            if (!File.Exists(supervisorPath)) return 2;
            var launchInfo = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = "-NoProfile -NonInteractive -File \"" + supervisorPath + "\"",
                WorkingDirectory = Path.GetDirectoryName(supervisorPath),
                UseShellExecute = false,
                CreateNoWindow = true
            };
            // Keep the task alive so Task Scheduler still tracks failures and retries.
            using (var supervisor = Process.Start(launchInfo))
            {
                if (supervisor == null) return 1;
                supervisor.WaitForExit();
                return supervisor.ExitCode;
            }
        }
        catch (Exception error)
        {
            try
            {
                if (supervisorPath != null)
                    File.AppendAllText(Path.Combine(Path.GetDirectoryName(supervisorPath), "runtime/supervisor-host.stderr.log"),
                        DateTime.Now.ToString("o") + " " + error.Message + Environment.NewLine);
            }
            catch { }
            return 1;
        }
    }
}

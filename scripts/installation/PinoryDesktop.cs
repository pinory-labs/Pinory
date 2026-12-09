using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class PinoryDesktop {
    [STAThread]
    private static int Main() {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        try {
            // The same command as the terminal, without opening a console window.
            var launch = new ProcessStartInfo {
                FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                Arguments = "/d /c scripts\\pinory.cmd start --quiet",
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true
            };
            using (var process = Process.Start(launch)) {
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                if (process.ExitCode != 0)
                    throw new Exception(error.Trim().Length == 0 ? "Run pinory doctor and pinory logs --stderr." : error.Trim());
            }
            var port = Environment.GetEnvironmentVariable("PINORY_PORT") ?? "30143";
            Process.Start(new ProcessStartInfo("http://127.0.0.1:" + int.Parse(port) + "/") { UseShellExecute = true });
            return 0;
        } catch (Exception error) {
            MessageBox.Show(error.Message, "Pinory", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

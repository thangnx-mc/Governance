// Governance Transitional Windows GUI Launcher (.NET Framework 4.x WinExe).
// Zero console window; resolves install root dynamically; verifies Node.js runtime;
// uses bounded asynchronous stdout/stderr startup handshake with launch-owner-console.js
// so the GUI wrapper exits 0 immediately after GOVERNANCE_LAUNCHER_READY without blocking
// on or terminating the long-running Node.js coordinator.

using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace GovernanceLauncher
{
    internal static class Program
    {
        private const string AppTitle = "Governance Owner Console";
        private const string ReadyPrefix = "GOVERNANCE_LAUNCHER_READY ";
        private const int DefaultStartupTimeoutMs = 30000;
        private const int MaxStderrChars = 4096;

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            try
            {
                string installRoot = ResolveInstallRoot();
                if (installRoot == null)
                {
                    ShowError(
                        "Governance installation files could not be located.\n\n" +
                        "Expected implementation\\owner-console\\bin\\launch-owner-console.js relative to the application directory.\n" +
                        "Please reinstall Governance using install-governance.ps1."
                    );
                    return 1;
                }

                string manifestPath = Path.Combine(installRoot, "implementation", "owner-console", "app-manifest.json");
                int minNodeMajor = ReadMinNodeMajor(manifestPath);

                string nodeExe = FindNodeExecutable();
                if (nodeExe == null)
                {
                    ShowError(
                        "Node.js runtime (node.exe) was not found.\n\n" +
                        "Governance requires Node.js v" + minNodeMajor + "+ (LTS).\n" +
                        "Install Node.js from https://nodejs.org/ and relaunch Governance."
                    );
                    return 1;
                }

                string nodeVer = GetNodeVersion(nodeExe);
                int? major = ParseMajorVersion(nodeVer);
                if (!major.HasValue || major.Value < minNodeMajor)
                {
                    ShowError(
                        "Unsupported Node.js version: " + (nodeVer ?? "unknown") + ".\n\n" +
                        "Governance requires Node.js v" + minNodeMajor + "+.\n" +
                        "Please upgrade Node.js and relaunch Governance."
                    );
                    return 1;
                }

                string launcherScript = Path.Combine(installRoot, "implementation", "owner-console", "bin", "launch-owner-console.js");
                string overrideScript = Environment.GetEnvironmentVariable("GOVERNANCE_TEST_COORDINATOR_SCRIPT");
                if (!string.IsNullOrWhiteSpace(overrideScript) && File.Exists(overrideScript.Trim()))
                {
                    launcherScript = overrideScript.Trim();
                }

                int startupTimeoutMs = ReadTimeoutMs();
                return RunCoordinatorHandshake(nodeExe, launcherScript, startupTimeoutMs);
            }
            catch (Exception ex)
            {
                ShowError("Unexpected Governance Launcher error: " + ex.Message);
                return 1;
            }
        }

        private static int RunCoordinatorHandshake(string nodeExe, string launcherScript, int startupTimeoutMs)
        {
            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + launcherScript + "\"",
                WorkingDirectory = Path.GetDirectoryName(launcherScript),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["GOVERNANCE_NO_ERROR_DIALOG"] = "1";

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var doneEvent = new ManualResetEvent(false);
            var stderrLock = new object();
            var stderrTail = new StringBuilder();
            bool readyReceived = false;
            bool exitedEarly = false;
            int earlyExitCode = 1;

            proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                string line = e.Data.Trim();
                if (line.StartsWith(ReadyPrefix, StringComparison.Ordinal))
                {
                    string jsonPart = line.Substring(ReadyPrefix.Length).Trim();
                    if (IsValidReadyJson(jsonPart))
                    {
                        readyReceived = true;
                        try { doneEvent.Set(); } catch { }
                    }
                }
            };

            proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                lock (stderrLock)
                {
                    if (stderrTail.Length < MaxStderrChars)
                    {
                        stderrTail.AppendLine(e.Data);
                        if (stderrTail.Length > MaxStderrChars)
                        {
                            stderrTail.Remove(0, stderrTail.Length - MaxStderrChars);
                        }
                    }
                }
            };

            proc.Exited += delegate
            {
                exitedEarly = true;
                try { earlyExitCode = proc.ExitCode; } catch { earlyExitCode = 1; }
                try { doneEvent.Set(); } catch { }
            };

            if (!proc.Start())
            {
                ShowError("Failed to start Governance Launcher coordinator process.");
                return 1;
            }
            try { proc.StandardInput.Close(); } catch { }

            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            bool signaled = doneEvent.WaitOne(startupTimeoutMs);

            if (readyReceived)
            {
                // Detach from async streams without waiting for or killing the long-running coordinator.
                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }
                return 0;
            }

            if (!signaled && !exitedEarly)
            {
                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }
                ShowError("Governance Launcher timed out after " + startupTimeoutMs + " ms waiting for startup readiness.");
                return 1;
            }

            // Coordinator exited before emitting a valid GOVERNANCE_LAUNCHER_READY signal.
            Thread.Sleep(100);
            string errMsg;
            lock (stderrLock)
            {
                errMsg = stderrTail.ToString().Trim();
            }
            if (string.IsNullOrWhiteSpace(errMsg))
            {
                errMsg = "Governance Launcher coordinator exited with code " + earlyExitCode + " before completing startup.";
            }
            ShowError(errMsg);
            return earlyExitCode != 0 ? earlyExitCode : 1;
        }

        private static bool IsValidReadyJson(string json)
        {
            if (string.IsNullOrWhiteSpace(json)) return false;
            string trimmed = json.Trim();
            if (!trimmed.StartsWith("{", StringComparison.Ordinal) || !trimmed.EndsWith("}", StringComparison.Ordinal))
            {
                return false;
            }
            bool hasOkTrue = Regex.IsMatch(trimmed, "\"ok\"\\s*:\\s*true\\b");
            Match pidMatch = Regex.Match(trimmed, "\"pid\"\\s*:\\s*(\\d+)\\b");
            int pidVal;
            if (!hasOkTrue || !pidMatch.Success || !int.TryParse(pidMatch.Groups[1].Value, out pidVal) || pidVal <= 0)
            {
                return false;
            }
            return true;
        }

        private static int ReadTimeoutMs()
        {
            string raw = Environment.GetEnvironmentVariable("GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS");
            int parsed;
            if (!string.IsNullOrWhiteSpace(raw) && int.TryParse(raw.Trim(), out parsed) && parsed >= 100)
            {
                return parsed;
            }
            return DefaultStartupTimeoutMs;
        }

        private static string ResolveInstallRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            for (int i = 0; i < 6 && !string.IsNullOrEmpty(dir); i++)
            {
                string candidate = Path.Combine(dir, "implementation", "owner-console", "bin", "launch-owner-console.js");
                string manifest = Path.Combine(dir, "implementation", "owner-console", "app-manifest.json");
                if (File.Exists(candidate) && File.Exists(manifest))
                {
                    return dir;
                }
                DirectoryInfo parent = Directory.GetParent(dir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
                dir = parent != null ? parent.FullName : null;
            }
            return null;
        }

        private static int ReadMinNodeMajor(string manifestPath)
        {
            try
            {
                string text = File.ReadAllText(manifestPath);
                Match m = Regex.Match(text, "\"minNodeMajor\"\\s*:\\s*(\\d+)");
                if (m.Success)
                {
                    int val;
                    if (int.TryParse(m.Groups[1].Value, out val) && val > 0) return val;
                }
            }
            catch { }
            return 20;
        }

        private static string FindNodeExecutable()
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string segment in pathEnv.Split(';'))
            {
                string trimmed = segment.Trim().Trim('"');
                if (string.IsNullOrEmpty(trimmed)) continue;
                try
                {
                    string candidate = Path.Combine(trimmed, "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }

            string[] fallbacks = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
            };
            foreach (string fb in fallbacks)
            {
                if (!string.IsNullOrEmpty(fb) && File.Exists(fb)) return fb;
            }
            return null;
        }

        private static string GetNodeVersion(string nodeExe)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "--version",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using (var proc = Process.Start(psi))
                {
                    if (proc == null) return null;
                    string outStr = proc.StandardOutput.ReadToEnd().Trim();
                    proc.WaitForExit(5000);
                    return outStr;
                }
            }
            catch
            {
                return null;
            }
        }

        private static int? ParseMajorVersion(string version)
        {
            if (string.IsNullOrWhiteSpace(version)) return null;
            Match m = Regex.Match(version.Trim(), "^v?(\\d+)\\.");
            if (!m.Success) return null;
            int major;
            return int.TryParse(m.Groups[1].Value, out major) ? major : (int?)null;
        }

        private static void ShowError(string message)
        {
            if (string.Equals(Environment.GetEnvironmentVariable("GOVERNANCE_NO_ERROR_DIALOG"), "1", StringComparison.Ordinal))
            {
                try { Console.Error.WriteLine(message); } catch { }
                return;
            }
            MessageBox.Show(message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

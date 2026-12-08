// Governance Transitional Windows GUI Launcher (.NET Framework 4.x WinExe).
// Zero console window; resolves install root dynamically; verifies Node.js runtime;
// delegates single-instance startup and Edge App Mode launch to launch-owner-console.js.

using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace GovernanceLauncher
{
    internal static class Program
    {
        private const string AppTitle = "Governance Owner Console";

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
                var psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + launcherScript + "\"",
                    WorkingDirectory = Path.GetDirectoryName(launcherScript),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                psi.EnvironmentVariables["GOVERNANCE_NO_ERROR_DIALOG"] = "1";

                using (var proc = Process.Start(psi))
                {
                    if (proc == null)
                    {
                        ShowError("Failed to start Governance Launcher backend process.");
                        return 1;
                    }
                    string stderr = proc.StandardError.ReadToEnd();
                    proc.StandardOutput.ReadToEnd();
                    if (!proc.WaitForExit(30000))
                    {
                        ShowError("Governance Launcher timed out waiting for Owner Console startup.");
                        return 1;
                    }
                    if (proc.ExitCode != 0)
                    {
                        string msg = string.IsNullOrWhiteSpace(stderr)
                            ? "Governance Launcher exited with code " + proc.ExitCode + "."
                            : stderr.Trim();
                        ShowError(msg);
                        return proc.ExitCode;
                    }
                }
                return 0;
            }
            catch (Exception ex)
            {
                ShowError("Unexpected Governance Launcher error: " + ex.Message);
                return 1;
            }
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
            MessageBox.Show(message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

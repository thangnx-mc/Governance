// Governance Transitional Windows GUI Launcher (.NET Framework 4.x WinExe).
// Zero console window; resolves install root dynamically; verifies Node.js runtime;
// enforces strict JSON handshake (ok===true, exact pid===proc.Id, no duplicate keys/trailing data)
// and bounded controlled cancellation (GOVERNANCE_LAUNCHER_CANCEL) on startup timeout.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace GovernanceLauncher
{
    internal sealed class StrictJsonParser
    {
        private readonly string _src;
        private int _pos;

        private StrictJsonParser(string src)
        {
            _src = src ?? string.Empty;
            _pos = 0;
        }

        public static Dictionary<string, object> ParseSingleObject(string json)
        {
            var p = new StrictJsonParser(json);
            p.SkipWs();
            if (p._pos >= p._src.Length || p._src[p._pos] != '{')
            {
                throw new FormatException("Expected JSON object.");
            }
            var obj = p.ReadObject();
            p.SkipWs();
            if (p._pos != p._src.Length)
            {
                throw new FormatException("Unexpected trailing characters after JSON object.");
            }
            return obj;
        }

        private void SkipWs()
        {
            while (_pos < _src.Length && char.IsWhiteSpace(_src[_pos])) _pos++;
        }

        private object ReadValue()
        {
            SkipWs();
            if (_pos >= _src.Length) throw new FormatException("Unexpected end of JSON.");
            char c = _src[_pos];
            if (c == '{') return ReadObject();
            if (c == '[') return ReadArray();
            if (c == '"') return ReadString();
            if (c == 't') { ExpectLiteral("true"); return true; }
            if (c == 'f') { ExpectLiteral("false"); return false; }
            if (c == 'n') { ExpectLiteral("null"); return null; }
            if (c == '-' || (c >= '0' && c <= '9')) return ReadNumber();
            throw new FormatException("Invalid JSON value token.");
        }

        private void ExpectLiteral(string lit)
        {
            if (_pos + lit.Length > _src.Length || string.CompareOrdinal(_src, _pos, lit, 0, lit.Length) != 0)
            {
                throw new FormatException("Invalid JSON literal.");
            }
            _pos += lit.Length;
        }

        private Dictionary<string, object> ReadObject()
        {
            _pos++; // '{'
            var dict = new Dictionary<string, object>(StringComparer.Ordinal);
            SkipWs();
            if (_pos < _src.Length && _src[_pos] == '}')
            {
                _pos++;
                return dict;
            }
            while (true)
            {
                SkipWs();
                if (_pos >= _src.Length || _src[_pos] != '"') throw new FormatException("Expected object key.");
                string key = ReadString();
                if (dict.ContainsKey(key)) throw new FormatException("Duplicate JSON key: " + key);
                SkipWs();
                if (_pos >= _src.Length || _src[_pos] != ':') throw new FormatException("Expected ':'.");
                _pos++;
                object val = ReadValue();
                dict[key] = val;
                SkipWs();
                if (_pos >= _src.Length) throw new FormatException("Unterminated JSON object.");
                if (_src[_pos] == '}') { _pos++; break; }
                if (_src[_pos] != ',') throw new FormatException("Expected ',' or '}'.");
                _pos++;
            }
            return dict;
        }

        private List<object> ReadArray()
        {
            _pos++; // '['
            var list = new List<object>();
            SkipWs();
            if (_pos < _src.Length && _src[_pos] == ']') { _pos++; return list; }
            while (true)
            {
                list.Add(ReadValue());
                SkipWs();
                if (_pos >= _src.Length) throw new FormatException("Unterminated JSON array.");
                if (_src[_pos] == ']') { _pos++; break; }
                if (_src[_pos] != ',') throw new FormatException("Expected ',' or ']'.");
                _pos++;
            }
            return list;
        }

        private string ReadString()
        {
            _pos++; // '"'
            var sb = new StringBuilder();
            while (_pos < _src.Length)
            {
                char c = _src[_pos++];
                if (c == '"') return sb.ToString();
                if (c < 0x20) throw new FormatException("Unescaped control char in JSON string.");
                if (c == '\\')
                {
                    if (_pos >= _src.Length) throw new FormatException("Unterminated JSON escape.");
                    char esc = _src[_pos++];
                    switch (esc)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (_pos + 4 > _src.Length) throw new FormatException("Invalid \\u escape.");
                            string hex = _src.Substring(_pos, 4);
                            sb.Append((char)int.Parse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                            _pos += 4;
                            break;
                        default:
                            throw new FormatException("Invalid JSON escape sequence.");
                    }
                }
                else
                {
                    sb.Append(c);
                }
            }
            throw new FormatException("Unterminated JSON string.");
        }

        private object ReadNumber()
        {
            int start = _pos;
            if (_src[_pos] == '-') _pos++;
            if (_pos >= _src.Length || _src[_pos] < '0' || _src[_pos] > '9') throw new FormatException("Invalid JSON number.");
            if (_src[_pos] == '0')
            {
                _pos++;
            }
            else
            {
                while (_pos < _src.Length && _src[_pos] >= '0' && _src[_pos] <= '9') _pos++;
            }
            bool isFloat = false;
            if (_pos < _src.Length && _src[_pos] == '.')
            {
                isFloat = true;
                _pos++;
                if (_pos >= _src.Length || _src[_pos] < '0' || _src[_pos] > '9') throw new FormatException("Invalid JSON fraction.");
                while (_pos < _src.Length && _src[_pos] >= '0' && _src[_pos] <= '9') _pos++;
            }
            if (_pos < _src.Length && (_src[_pos] == 'e' || _src[_pos] == 'E'))
            {
                isFloat = true;
                _pos++;
                if (_pos < _src.Length && (_src[_pos] == '+' || _src[_pos] == '-')) _pos++;
                if (_pos >= _src.Length || _src[_pos] < '0' || _src[_pos] > '9') throw new FormatException("Invalid JSON exponent.");
                while (_pos < _src.Length && _src[_pos] >= '0' && _src[_pos] <= '9') _pos++;
            }
            string numStr = _src.Substring(start, _pos - start);
            if (!isFloat)
            {
                long l;
                if (!long.TryParse(numStr, NumberStyles.Integer, CultureInfo.InvariantCulture, out l))
                {
                    throw new FormatException("JSON integer out of range.");
                }
                return l;
            }
            double d;
            if (!double.TryParse(numStr, NumberStyles.Float, CultureInfo.InvariantCulture, out d))
            {
                throw new FormatException("Invalid JSON double.");
            }
            return d;
        }
    }

    internal static class Program
    {
        private const string AppTitle = "Governance Owner Console";
        private const string ReadyPrefix = "GOVERNANCE_LAUNCHER_READY ";
        private const string CancelSignalLine = "GOVERNANCE_LAUNCHER_CANCEL";
        private const int DefaultStartupTimeoutMs = 30000;
        private const int DefaultCancelTimeoutMs = 5000;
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

                int startupTimeoutMs = ReadIntEnv("GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS", DefaultStartupTimeoutMs, 100);
                int cancelTimeoutMs = ReadIntEnv("GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS", DefaultCancelTimeoutMs, 200);
                return RunCoordinatorHandshake(nodeExe, launcherScript, startupTimeoutMs, cancelTimeoutMs);
            }
            catch (Exception ex)
            {
                ShowError("Unexpected Governance Launcher error: " + ex.Message);
                return 1;
            }
        }

        private static int RunCoordinatorHandshake(string nodeExe, string launcherScript, int startupTimeoutMs, int cancelTimeoutMs)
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
            var handshakeLock = new object();
            var stderrTail = new StringBuilder();
            bool readyReceived = false;
            bool exitedEarly = false;
            bool timedOut = false;
            int earlyExitCode = 1;
            int coordinatorPid = -1;

            proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                string line = e.Data.Trim();
                if (!line.StartsWith(ReadyPrefix, StringComparison.Ordinal)) return;
                string jsonPart = line.Substring(ReadyPrefix.Length).Trim();

                lock (handshakeLock)
                {
                    if (readyReceived || exitedEarly || timedOut) return;
                    try { if (proc.HasExited) return; } catch { return; }

                    if (IsValidReadyJson(jsonPart, coordinatorPid))
                    {
                        readyReceived = true;
                        try { doneEvent.Set(); } catch { }
                    }
                }
            };

            proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                lock (handshakeLock)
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
                lock (handshakeLock)
                {
                    if (readyReceived) return;
                    exitedEarly = true;
                    try { earlyExitCode = proc.ExitCode; } catch { earlyExitCode = 1; }
                    try { doneEvent.Set(); } catch { }
                }
            };

            if (!proc.Start())
            {
                ShowError("Failed to start Governance Launcher coordinator process.");
                return 1;
            }
            coordinatorPid = proc.Id;

            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            bool signaled = doneEvent.WaitOne(startupTimeoutMs);

            bool isReady;
            bool isEarlyExit;
            lock (handshakeLock)
            {
                isReady = readyReceived;
                isEarlyExit = exitedEarly;
                if (!isReady && !isEarlyExit && !signaled)
                {
                    timedOut = true;
                }
            }

            if (isReady)
            {
                // Close StandardInput (EOF) without sending cancel, detach async readers, and exit 0
                // while the coordinator and backend remain alive.
                try { proc.StandardInput.Close(); } catch { }
                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }
                return 0;
            }

            if (timedOut)
            {
                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }

                // Initiate controlled cancellation of the exact coordinator process we started.
                try
                {
                    proc.StandardInput.WriteLine(CancelSignalLine);
                    proc.StandardInput.Flush();
                    proc.StandardInput.Close();
                }
                catch { }

                bool exitedOnCancel = false;
                try { exitedOnCancel = proc.WaitForExit(cancelTimeoutMs); } catch { exitedOnCancel = false; }

                if (!exitedOnCancel)
                {
                    // Fallback: terminate ONLY this exact coordinator process PID if unresponsive.
                    try
                    {
                        if (!proc.HasExited)
                        {
                            proc.Kill();
                            exitedOnCancel = proc.WaitForExit(2000);
                        }
                        else
                        {
                            exitedOnCancel = true;
                        }
                    }
                    catch
                    {
                        exitedOnCancel = false;
                    }
                }

                if (!exitedOnCancel)
                {
                    ShowError(
                        "Governance Launcher timed out after " + startupTimeoutMs + " ms and could not verify exit of coordinator PID " + coordinatorPid + "."
                    );
                    return 1;
                }

                ShowError(
                    "Governance Launcher timed out after " + startupTimeoutMs + " ms waiting for startup readiness (cancelled coordinator PID " + coordinatorPid + ")."
                );
                return 1;
            }

            // Coordinator exited before emitting a valid GOVERNANCE_LAUNCHER_READY signal.
            try { proc.StandardInput.Close(); } catch { }
            Thread.Sleep(100);
            string errMsg;
            lock (handshakeLock)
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

        private static bool IsValidReadyJson(string json, int expectedPid)
        {
            if (string.IsNullOrWhiteSpace(json) || expectedPid <= 0) return false;
            try
            {
                Dictionary<string, object> obj = StrictJsonParser.ParseSingleObject(json);
                object okVal;
                object pidVal;
                if (!obj.TryGetValue("ok", out okVal) || !(okVal is bool) || !(bool)okVal)
                {
                    return false;
                }
                if (!obj.TryGetValue("pid", out pidVal) || !(pidVal is long))
                {
                    return false;
                }
                long pidLong = (long)pidVal;
                return pidLong > 0 && pidLong == (long)expectedPid;
            }
            catch
            {
                return false;
            }
        }

        private static int ReadIntEnv(string name, int defaultValue, int minValue)
        {
            string raw = Environment.GetEnvironmentVariable(name);
            int parsed;
            if (!string.IsNullOrWhiteSpace(raw) && int.TryParse(raw.Trim(), out parsed) && parsed >= minValue)
            {
                return parsed;
            }
            return defaultValue;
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

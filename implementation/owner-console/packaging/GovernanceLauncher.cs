// Governance Transitional Windows GUI Launcher (.NET Framework 4.x WinExe).
// Zero console window; resolves install root dynamically; verifies Node.js runtime;
// enforces strict JSON handshake, unified end-to-end cleanup deadline, early-exit backend
// cleanup, truly bounded async PowerShell/CIM inspection, and strict two-phase backend
// identity verification (with CreationDate PID-reuse protection) before fallback termination.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Principal;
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

    internal sealed class WinProcInfo
    {
        public string Status; // FOUND | NOT_FOUND | INSPECTION_FAILED
        public long Pid;
        public string Name;
        public string ExecutablePath;
        public string CommandLine;
        public string OwnerSid;
        public string CreationDate;
        public string Error;
    }

    internal static class Program
    {
        private const string AppTitle = "Governance Owner Console";
        private const string ReadyPrefix = "GOVERNANCE_LAUNCHER_READY ";
        private const string SpawnedPrefix = "GOVERNANCE_LAUNCHER_SPAWNED ";
        private const string CancelAckPrefix = "GOVERNANCE_LAUNCHER_CANCEL_ACK ";
        private const string CancelSignalLine = "GOVERNANCE_LAUNCHER_CANCEL";
        private const int DefaultStartupTimeoutMs = 30000;
        private const int DefaultCancelTimeoutMs = 10000;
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

                int startupTimeoutMs = ReadIntEnv("GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS", DefaultStartupTimeoutMs, 100, 120000);
                int cancelTimeoutMs = ReadIntEnv("GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS", DefaultCancelTimeoutMs, 500, 30000);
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
            psi.EnvironmentVariables["GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS"] = cancelTimeoutMs.ToString(CultureInfo.InvariantCulture);

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var doneEvent = new ManualResetEvent(false);
            var cancelAckEvent = new ManualResetEvent(false);
            var stdoutDoneEvent = new ManualResetEvent(false);
            var stderrDoneEvent = new ManualResetEvent(false);
            var handshakeLock = new object();
            var stderrTail = new StringBuilder();
            bool readyReceived = false;
            bool exitedEarly = false;
            bool timedOut = false;
            bool freezeSpawnedRecords = false;
            int earlyExitCode = 1;
            int coordinatorPid = -1;

            int spawnedServerPid = -1;
            string spawnedServerPath = null;
            string spawnedNodeExe = null;
            string spawnedRuntimeDir = null;
            string spawnedStartedAt = null;

            bool cancelAckReceived = false;
            bool cancelAckOk = false;
            bool cancelAckBackendGone = false;
            string cancelAckCode = null;
            string cancelAckError = null;

            proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null)
                {
                    try { stdoutDoneEvent.Set(); } catch { }
                    return;
                }
                string line = e.Data.Trim();

                if (line.StartsWith(SpawnedPrefix, StringComparison.Ordinal))
                {
                    string jsonPart = line.Substring(SpawnedPrefix.Length).Trim();
                    lock (handshakeLock)
                    {
                        if (freezeSpawnedRecords) return;
                    }
                    TryRecordSpawnedInfo(jsonPart, coordinatorPid, handshakeLock, ref spawnedServerPid, ref spawnedServerPath, ref spawnedNodeExe, ref spawnedRuntimeDir, ref spawnedStartedAt);
                    return;
                }

                if (line.StartsWith(CancelAckPrefix, StringComparison.Ordinal))
                {
                    string jsonPart = line.Substring(CancelAckPrefix.Length).Trim();
                    TryRecordCancelAck(jsonPart, coordinatorPid, handshakeLock, ref cancelAckReceived, ref cancelAckOk, ref cancelAckBackendGone, ref cancelAckCode, ref cancelAckError, cancelAckEvent);
                    return;
                }

                if (!line.StartsWith(ReadyPrefix, StringComparison.Ordinal)) return;
                string readyJson = line.Substring(ReadyPrefix.Length).Trim();

                lock (handshakeLock)
                {
                    if (readyReceived || exitedEarly || timedOut) return;
                    try { if (proc.HasExited) return; } catch { return; }

                    if (IsValidReadyJson(readyJson, coordinatorPid))
                    {
                        readyReceived = true;
                        try { doneEvent.Set(); } catch { }
                    }
                }
            };

            proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null)
                {
                    try { stderrDoneEvent.Set(); } catch { }
                    return;
                }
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
                    if (!readyReceived && !timedOut)
                    {
                        exitedEarly = true;
                        try { earlyExitCode = proc.ExitCode; } catch { earlyExitCode = 1; }
                        try { doneEvent.Set(); } catch { }
                    }
                    try { cancelAckEvent.Set(); } catch { }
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
                try { proc.StandardInput.Close(); } catch { }
                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }
                return 0;
            }

            // Single unified end-to-end cleanup deadline shared across coordinator + backend verification.
            DateTime cleanupDeadlineUtc = DateTime.UtcNow.AddMilliseconds(cancelTimeoutMs);

            if (timedOut)
            {
                try
                {
                    proc.StandardInput.WriteLine(CancelSignalLine);
                    proc.StandardInput.Flush();
                    proc.StandardInput.Close();
                }
                catch { }

                int coordWaitMs = Math.Max(200, Math.Min(cancelTimeoutMs, Math.Max(200, (int)(cancelTimeoutMs * 0.65))));
                bool coordExited = false;
                try { coordExited = proc.WaitForExit(coordWaitMs); } catch { coordExited = false; }
                int ackWaitMs = Math.Max(0, Math.Min(250, RemainingMs(cleanupDeadlineUtc)));
                if (ackWaitMs > 0) cancelAckEvent.WaitOne(ackWaitMs);

                if (!coordExited)
                {
                    try
                    {
                        if (!proc.HasExited)
                        {
                            proc.Kill();
                            int killWaitMs = Math.Max(100, Math.Min(1500, RemainingMs(cleanupDeadlineUtc)));
                            coordExited = proc.WaitForExit(killWaitMs);
                        }
                        else
                        {
                            coordExited = true;
                        }
                    }
                    catch
                    {
                        coordExited = false;
                    }
                }

                try { proc.CancelOutputRead(); } catch { }
                try { proc.CancelErrorRead(); } catch { }

                int srvPid;
                string srvPath, srvNodeExe, srvRuntimeDir, srvStartedAt;
                bool ackRec, ackOk, ackGone;
                string ackCode, ackErr;
                lock (handshakeLock)
                {
                    srvPid = spawnedServerPid;
                    srvPath = spawnedServerPath;
                    srvNodeExe = spawnedNodeExe;
                    srvRuntimeDir = spawnedRuntimeDir;
                    srvStartedAt = spawnedStartedAt;
                    ackRec = cancelAckReceived;
                    ackOk = cancelAckOk;
                    ackGone = cancelAckBackendGone;
                    ackCode = cancelAckCode;
                    ackErr = cancelAckError;
                }

                bool backendConfirmedGone = (srvPid <= 0) || (ackRec && ackOk && ackGone);
                string backendIssue = null;
                if (!backendConfirmedGone && srvPid > 0)
                {
                    backendConfirmedGone = VerifyAndCleanupOwnedBackend(
                        srvPid, srvNodeExe, srvPath, srvRuntimeDir, srvStartedAt, coordinatorPid, cleanupDeadlineUtc, out backendIssue
                    );
                }

                if (!coordExited || !backendConfirmedGone)
                {
                    var parts = new List<string>();
                    if (!coordExited) parts.Add("coordinator PID " + coordinatorPid + " still running");
                    if (!backendConfirmedGone)
                    {
                        parts.Add(backendIssue ?? (ackErr ?? ("backend PID " + srvPid + " unverified (" + (ackCode ?? "UNKNOWN") + ")")));
                    }
                    ShowError(
                        "Governance Launcher timed out after " + startupTimeoutMs + " ms and failed closed during cleanup: " +
                        string.Join("; ", parts.ToArray()) + "."
                    );
                    return 1;
                }

                string cleanedMsg = srvPid > 0
                    ? " (cancelled coordinator PID " + coordinatorPid + " and verified backend PID " + srvPid + " exited)"
                    : " (cancelled coordinator PID " + coordinatorPid + ")";
                ShowError("Governance Launcher timed out after " + startupTimeoutMs + " ms waiting for startup readiness" + cleanedMsg + ".");
                return 1;
            }

            // C1-R4-03 & C1-R5-01/02: Drain async stdout/stderr completely (bounded) before deciding early-exit cleanup.
            try { proc.StandardInput.Close(); } catch { }
            int drainExitMs = Math.Max(50, Math.Min(500, RemainingMs(cleanupDeadlineUtc)));
            try { proc.WaitForExit(drainExitMs); } catch { }

            int maxOutCap = ReadIntEnv("GOVERNANCE_TEST_STDOUT_DRAIN_TIMEOUT_MS", 1000, 50, 5000);
            int drainOutMs = Math.Max(20, Math.Min(maxOutCap, RemainingMs(cleanupDeadlineUtc)));
            bool stdoutDrained = false;
            try { stdoutDrained = stdoutDoneEvent.WaitOne(drainOutMs); } catch { stdoutDrained = false; }

            int maxErrCap = ReadIntEnv("GOVERNANCE_TEST_STDERR_DRAIN_TIMEOUT_MS", 500, 50, 5000);
            int drainErrMs = Math.Max(20, Math.Min(maxErrCap, RemainingMs(cleanupDeadlineUtc)));
            bool stderrDrained = false;
            try { stderrDrained = stderrDoneEvent.WaitOne(drainErrMs); } catch { stderrDrained = false; }

            lock (handshakeLock)
            {
                freezeSpawnedRecords = true;
            }
            try { proc.CancelOutputRead(); } catch { }
            try { proc.CancelErrorRead(); } catch { }

            int earlySrvPid;
            string earlySrvPath, earlySrvNodeExe, earlySrvRuntimeDir, earlySrvStartedAt;
            bool earlyAckRec, earlyAckOk, earlyAckGone;
            string errMsg;
            lock (handshakeLock)
            {
                earlySrvPid = spawnedServerPid;
                earlySrvPath = spawnedServerPath;
                earlySrvNodeExe = spawnedNodeExe;
                earlySrvRuntimeDir = spawnedRuntimeDir;
                earlySrvStartedAt = spawnedStartedAt;
                earlyAckRec = cancelAckReceived;
                earlyAckOk = cancelAckOk;
                earlyAckGone = cancelAckBackendGone;
                errMsg = stderrTail.ToString().Trim();
            }

            if (earlySrvPid > 0 && !(earlyAckRec && earlyAckOk && earlyAckGone))
            {
                string earlyIssue;
                bool earlyGone = VerifyAndCleanupOwnedBackend(
                    earlySrvPid, earlySrvNodeExe, earlySrvPath, earlySrvRuntimeDir, earlySrvStartedAt, coordinatorPid, cleanupDeadlineUtc, out earlyIssue
                );
                if (!earlyGone)
                {
                    ShowError(
                        "Governance Launcher coordinator PID " + coordinatorPid + " exited early (code " + earlyExitCode +
                        ") and backend cleanup failed closed: " + (earlyIssue ?? ("backend PID " + earlySrvPid + " unverified")) + "."
                    );
                    return 1;
                }
            }
            else if (earlySrvPid <= 0 && !stdoutDrained)
            {
                // C1-R5-02: Never treat an incomplete stdout drain as proof that no SPAWNED record exists.
                ShowError(
                    "Governance Launcher coordinator PID " + coordinatorPid + " exited early (code " + earlyExitCode +
                    ") and stdout drain timed out before EOF; cannot verify whether a backend process was spawned (fail-closed)."
                );
                return 1;
            }

            if (string.IsNullOrWhiteSpace(errMsg))
            {
                errMsg = "Governance Launcher coordinator exited with code " + earlyExitCode + " before completing startup" +
                    (!stderrDrained ? " (stderr drain timed out)." : ".");
            }
            ShowError(errMsg);
            return earlyExitCode != 0 ? earlyExitCode : 1;
        }

        private static int RemainingMs(DateTime deadlineUtc)
        {
            double ms = (deadlineUtc - DateTime.UtcNow).TotalMilliseconds;
            return ms > 0 ? (int)ms : 0;
        }

        private static List<string> ExtractCommandLineTokens(string commandLine)
        {
            var tokens = new List<string>();
            if (string.IsNullOrWhiteSpace(commandLine)) return tokens;
            var cur = new StringBuilder();
            bool inQuotes = false;
            for (int i = 0; i < commandLine.Length; i++)
            {
                char ch = commandLine[i];
                if (ch == '"')
                {
                    inQuotes = !inQuotes;
                }
                else if (!inQuotes && char.IsWhiteSpace(ch))
                {
                    if (cur.Length > 0) { tokens.Add(cur.ToString()); cur.Length = 0; }
                }
                else
                {
                    cur.Append(ch);
                }
            }
            if (cur.Length > 0) tokens.Add(cur.ToString());
            return tokens;
        }

        private static bool CommandLineMatchesExactScript(string commandLine, string expectedScriptPath)
        {
            if (string.IsNullOrWhiteSpace(commandLine) || string.IsNullOrWhiteSpace(expectedScriptPath)) return false;
            string expectedNorm;
            try { expectedNorm = Path.GetFullPath(expectedScriptPath); } catch { return false; }
            List<string> tokens = ExtractCommandLineTokens(commandLine);
            if (tokens.Count < 2) return false;
            for (int i = 1; i < tokens.Count; i++)
            {
                string arg = tokens[i];
                if (string.IsNullOrWhiteSpace(arg) || arg.StartsWith("-", StringComparison.Ordinal)) continue;
                try
                {
                    if (string.Equals(Path.GetFullPath(arg), expectedNorm, StringComparison.OrdinalIgnoreCase))
                    {
                        return true;
                    }
                }
                catch { }
            }
            return false;
        }

        private static bool VerifyStrictBackendIdentity(
            WinProcInfo info,
            int expectedPid,
            string expectedNodeExe,
            string expectedServerPath,
            string currentSid,
            string spawnedStartedAt,
            out string issue)
        {
            issue = null;
            if (info == null || info.Status == "INSPECTION_FAILED")
            {
                issue = "backend PID " + expectedPid + " inspection failed (" + (info != null ? (info.Error ?? "unknown") : "null") + ")";
                return false;
            }
            if (info.Status != "FOUND" || info.Pid != expectedPid)
            {
                issue = "backend PID " + expectedPid + " status/PID mismatch (" + info.Status + ", pid=" + info.Pid + ")";
                return false;
            }
            if (string.IsNullOrWhiteSpace(expectedNodeExe) || string.IsNullOrWhiteSpace(expectedServerPath))
            {
                issue = "missing expected Node executable or server.js path for PID " + expectedPid;
                return false;
            }
            if (string.IsNullOrWhiteSpace(info.Name) ||
                string.IsNullOrWhiteSpace(info.ExecutablePath) ||
                string.IsNullOrWhiteSpace(info.CommandLine) ||
                string.IsNullOrWhiteSpace(info.OwnerSid) ||
                string.IsNullOrWhiteSpace(info.CreationDate))
            {
                issue = "backend PID " + expectedPid + " has incomplete identity fields";
                return false;
            }

            string expectedBase = Path.GetFileName(expectedNodeExe);
            if (!string.Equals(info.Name.Trim(), expectedBase, StringComparison.OrdinalIgnoreCase))
            {
                issue = "backend PID " + expectedPid + " executable name mismatch";
                return false;
            }
            try
            {
                if (!string.Equals(Path.GetFullPath(info.ExecutablePath), Path.GetFullPath(expectedNodeExe), StringComparison.OrdinalIgnoreCase))
                {
                    issue = "backend PID " + expectedPid + " executablePath mismatch";
                    return false;
                }
            }
            catch
            {
                issue = "backend PID " + expectedPid + " executablePath invalid";
                return false;
            }
            if (!string.Equals(info.OwnerSid, currentSid, StringComparison.Ordinal))
            {
                issue = "backend PID " + expectedPid + " SID mismatch";
                return false;
            }
            if (!CommandLineMatchesExactScript(info.CommandLine, expectedServerPath))
            {
                issue = "backend PID " + expectedPid + " commandLine does not match exact server.js";
                return false;
            }

            DateTime procCreated;
            if (!DateTime.TryParse(info.CreationDate, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out procCreated))
            {
                issue = "backend PID " + expectedPid + " has invalid CreationDate";
                return false;
            }
            if (string.IsNullOrWhiteSpace(spawnedStartedAt))
            {
                issue = "missing spawnedStartedAt timestamp for PID " + expectedPid;
                return false;
            }
            DateTime spawnDt;
            if (!DateTime.TryParse(spawnedStartedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out spawnDt))
            {
                issue = "invalid spawnedStartedAt timestamp for PID " + expectedPid;
                return false;
            }
            // Reject both pre-existing processes (created >5s before spawn) and PID-reused processes (created >5s after spawn).
            if (procCreated < spawnDt.AddSeconds(-5) || procCreated > spawnDt.AddSeconds(5))
            {
                issue = "backend PID " + expectedPid + " CreationDate (" + info.CreationDate + ") is outside valid spawn window [" +
                    spawnDt.AddSeconds(-5).ToString("o") + ", " + spawnDt.AddSeconds(5).ToString("o") + "]";
                return false;
            }
            return true;
        }

        private static bool VerifyAndCleanupOwnedBackend(
            int serverPid,
            string expectedNodeExe,
            string expectedServerPath,
            string runtimeDir,
            string spawnedStartedAt,
            int coordPid,
            DateTime cleanupDeadlineUtc,
            out string issue)
        {
            issue = null;
            int rem = RemainingMs(cleanupDeadlineUtc);
            if (rem <= 0)
            {
                issue = "cleanup deadline expired before verifying backend PID " + serverPid;
                return false;
            }

            WinProcInfo initial = InspectWindowsProcess(serverPid, Math.Min(3500, rem));
            if (initial.Status == "NOT_FOUND")
            {
                CleanupAttemptFile(runtimeDir, coordPid);
                return true;
            }
            string currentSid = WindowsIdentity.GetCurrent().User.Value;
            if (!VerifyStrictBackendIdentity(initial, serverPid, expectedNodeExe, expectedServerPath, currentSid, spawnedStartedAt, out issue))
            {
                return false;
            }

            // Two-phase re-inspection immediately before termination to reject PID reuse / identity change.
            rem = RemainingMs(cleanupDeadlineUtc);
            if (rem <= 0)
            {
                issue = "cleanup deadline expired before pre-termination re-inspection of backend PID " + serverPid;
                return false;
            }
            WinProcInfo reverifyBeforeKill = InspectWindowsProcess(serverPid, Math.Min(2500, rem));
            if (reverifyBeforeKill.Status == "NOT_FOUND")
            {
                CleanupAttemptFile(runtimeDir, coordPid);
                return true;
            }
            string reverifyIssue;
            if (!VerifyStrictBackendIdentity(reverifyBeforeKill, serverPid, expectedNodeExe, expectedServerPath, currentSid, spawnedStartedAt, out reverifyIssue))
            {
                issue = "identity changed before termination (" + reverifyIssue + ")";
                return false;
            }
            if (!string.Equals(reverifyBeforeKill.CreationDate, initial.CreationDate, StringComparison.Ordinal) ||
                !string.Equals(reverifyBeforeKill.ExecutablePath, initial.ExecutablePath, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(reverifyBeforeKill.CommandLine, initial.CommandLine, StringComparison.Ordinal) ||
                !string.Equals(reverifyBeforeKill.OwnerSid, initial.OwnerSid, StringComparison.Ordinal))
            {
                issue = "backend PID " + serverPid + " identity/CreationDate changed before termination";
                return false;
            }

            rem = RemainingMs(cleanupDeadlineUtc);
            if (rem <= 0)
            {
                issue = "cleanup deadline expired before terminating backend PID " + serverPid;
                return false;
            }
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "taskkill.exe",
                    Arguments = "/PID " + serverPid + " /T /F",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using (var tk = Process.Start(psi))
                {
                    if (tk != null)
                    {
                        if (!tk.WaitForExit(Math.Min(3000, rem)))
                        {
                            try { tk.Kill(); } catch { }
                        }
                    }
                }
            }
            catch { }

            while (RemainingMs(cleanupDeadlineUtc) > 0)
            {
                int pollBudget = Math.Min(2500, Math.Max(200, RemainingMs(cleanupDeadlineUtc)));
                WinProcInfo post = InspectWindowsProcess(serverPid, pollBudget);
                if (post.Status == "NOT_FOUND")
                {
                    CleanupAttemptFile(runtimeDir, coordPid);
                    return true;
                }
                if (post.Status == "INSPECTION_FAILED")
                {
                    issue = "post-termination inspection failed for backend PID " + serverPid + " (" + (post.Error ?? "unknown") + ")";
                    return false;
                }
                if (RemainingMs(cleanupDeadlineUtc) <= 0) break;
                Thread.Sleep(Math.Min(150, RemainingMs(cleanupDeadlineUtc)));
            }

            issue = "backend PID " + serverPid + " remained alive or unverified before cleanup deadline";
            return false;
        }

        private static void CleanupAttemptFile(string runtimeDir, int coordPid)
        {
            if (string.IsNullOrWhiteSpace(runtimeDir) || coordPid <= 0) return;
            try
            {
                string attemptPath = Path.Combine(runtimeDir, ".launcher.attempt." + coordPid + ".json");
                if (File.Exists(attemptPath)) File.Delete(attemptPath);
            }
            catch { }
        }

        private static WinProcInfo InspectWindowsProcess(int pid, int timeoutMs)
        {
            int boundedTimeout = Math.Max(200, Math.Min(8000, timeoutMs));
            string testInspectScript = Environment.GetEnvironmentVariable("GOVERNANCE_TEST_INSPECT_SCRIPT");
            string ps;
            if (!string.IsNullOrWhiteSpace(testInspectScript) && File.Exists(testInspectScript.Trim()))
            {
                ps = "& '" + testInspectScript.Trim().Replace("'", "''") + "' " + pid;
            }
            else
            {
                ps = string.Join("\n", new[]
                {
                    "$ErrorActionPreference = 'Stop'",
                    "$p = Get-CimInstance Win32_Process -Filter \"ProcessId = " + pid + "\"",
                    "if (-not $p) { @{ status = 'NOT_FOUND' } | ConvertTo-Json -Compress; exit 0 }",
                    "$sid = $null",
                    "try { $o = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid; if ($o -and $o.Sid) { $sid = [string]$o.Sid } } catch {}",
                    "$created = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') } else { $null }",
                    "@{ status = 'FOUND'; pid = [int]$p.ProcessId; name = $p.Name; executablePath = $p.ExecutablePath; commandLine = $p.CommandLine; ownerSid = $sid; creationDate = $created } | ConvertTo-Json -Compress"
                });
            }

            var psi = new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = "-NoProfile -NonInteractive -Command \"" + ps.Replace("\"", "\\\"") + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };

            Process p = null;
            try
            {
                p = new Process { StartInfo = psi };
                var outSb = new StringBuilder();
                var errSb = new StringBuilder();
                var outDone = new ManualResetEvent(false);
                var errDone = new ManualResetEvent(false);

                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data == null) { try { outDone.Set(); } catch { } return; }
                    lock (outSb) { if (outSb.Length < MaxStderrChars) outSb.AppendLine(e.Data); }
                };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data == null) { try { errDone.Set(); } catch { } return; }
                    lock (errSb) { if (errSb.Length < MaxStderrChars) errSb.AppendLine(e.Data); }
                };

                if (!p.Start())
                {
                    return new WinProcInfo { Status = "INSPECTION_FAILED", Error = "powershell start failed" };
                }
                try { p.StandardInput.Close(); } catch { }
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();

                if (!p.WaitForExit(boundedTimeout))
                {
                    // Kill ONLY this exact PowerShell inspection process on timeout.
                    try { if (!p.HasExited) { p.Kill(); p.WaitForExit(500); } } catch { }
                    return new WinProcInfo { Status = "INSPECTION_FAILED", Error = "PowerShell process inspection timed out after " + boundedTimeout + " ms" };
                }

                outDone.WaitOne(250);
                errDone.WaitOne(250);
                string stdout = outSb.ToString().Trim();
                string stderr = errSb.ToString().Trim();

                if (p.ExitCode != 0 || string.IsNullOrWhiteSpace(stdout))
                {
                    return new WinProcInfo { Status = "INSPECTION_FAILED", Error = string.IsNullOrWhiteSpace(stderr) ? "CIM query failed" : stderr };
                }

                Dictionary<string, object> obj = StrictJsonParser.ParseSingleObject(stdout);
                object stObj;
                string st = obj.TryGetValue("status", out stObj) ? (stObj as string) : null;
                if (st == "NOT_FOUND") return new WinProcInfo { Status = "NOT_FOUND", Pid = pid };
                if (st != "FOUND") return new WinProcInfo { Status = "INSPECTION_FAILED", Error = "Unexpected inspection status" };

                object pidObj;
                if (!obj.TryGetValue("pid", out pidObj) || !(pidObj is long))
                {
                    return new WinProcInfo { Status = "INSPECTION_FAILED", Error = "Inspection FOUND response missing integer pid" };
                }
                long foundPid = (long)pidObj;
                if (foundPid <= 0 || foundPid != (long)pid)
                {
                    return new WinProcInfo { Status = "INSPECTION_FAILED", Error = "Inspection FOUND pid (" + foundPid + ") does not match requested pid (" + pid + ")" };
                }
                return new WinProcInfo
                {
                    Status = "FOUND",
                    Pid = foundPid,
                    Name = obj.ContainsKey("name") ? obj["name"] as string : null,
                    ExecutablePath = obj.ContainsKey("executablePath") ? obj["executablePath"] as string : null,
                    CommandLine = obj.ContainsKey("commandLine") ? obj["commandLine"] as string : null,
                    OwnerSid = obj.ContainsKey("ownerSid") ? obj["ownerSid"] as string : null,
                    CreationDate = obj.ContainsKey("creationDate") ? obj["creationDate"] as string : null
                };
            }
            catch (Exception ex)
            {
                return new WinProcInfo { Status = "INSPECTION_FAILED", Error = ex.Message };
            }
            finally
            {
                if (p != null) { try { p.Dispose(); } catch { } }
            }
        }

        private static void TryRecordSpawnedInfo(string json, int expectedPid, object handshakeLock, ref int srvPid, ref string srvPath, ref string nodeExe, ref string runtimeDir, ref string startedAt)
        {
            if (expectedPid <= 0) return;
            try
            {
                Dictionary<string, object> obj = StrictJsonParser.ParseSingleObject(json);
                object pObj, sObj;
                if (!obj.TryGetValue("pid", out pObj) || !(pObj is long) || (long)pObj != (long)expectedPid) return;
                if (!obj.TryGetValue("serverPid", out sObj) || !(sObj is long) || (long)sObj <= 0) return;
                lock (handshakeLock)
                {
                    // Reject duplicate SPAWNED records once a valid record has been captured.
                    if (srvPid > 0) return;
                    srvPid = (int)(long)sObj;
                    srvPath = obj.ContainsKey("serverPath") ? obj["serverPath"] as string : null;
                    nodeExe = obj.ContainsKey("nodeExecutable") ? obj["nodeExecutable"] as string : null;
                    runtimeDir = obj.ContainsKey("runtimeDir") ? obj["runtimeDir"] as string : null;
                    startedAt = obj.ContainsKey("startedAt") ? obj["startedAt"] as string : null;
                }
            }
            catch { }
        }

        private static void TryRecordCancelAck(string json, int expectedPid, object handshakeLock, ref bool rec, ref bool ok, ref bool gone, ref string code, ref string err, ManualResetEvent evt)
        {
            if (expectedPid <= 0) return;
            try
            {
                Dictionary<string, object> obj = StrictJsonParser.ParseSingleObject(json);
                object pObj, okObj, gObj;
                if (!obj.TryGetValue("pid", out pObj) || !(pObj is long) || (long)pObj != (long)expectedPid) return;
                if (!obj.TryGetValue("ok", out okObj) || !(okObj is bool)) return;
                if (!obj.TryGetValue("backendVerifiedGone", out gObj) || !(gObj is bool)) return;
                lock (handshakeLock)
                {
                    rec = true;
                    ok = (bool)okObj;
                    gone = (bool)gObj;
                    code = obj.ContainsKey("code") ? obj["code"] as string : null;
                    err = obj.ContainsKey("error") ? obj["error"] as string : null;
                }
                try { evt.Set(); } catch { }
            }
            catch { }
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

        private static int ReadIntEnv(string name, int defaultValue, int minValue, int maxValue)
        {
            string raw = Environment.GetEnvironmentVariable(name);
            int parsed;
            if (!string.IsNullOrWhiteSpace(raw) && int.TryParse(raw.Trim(), out parsed) && parsed >= minValue && parsed <= maxValue)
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

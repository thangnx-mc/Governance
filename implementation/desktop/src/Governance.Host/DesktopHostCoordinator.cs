using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using Governance.Client;

namespace Governance.Host;

public sealed class DesktopHostOptions
{
    public string? InstallRoot { get; set; }
    public string? RuntimeDir { get; set; }
    public string? NodeExecutable { get; set; }
    public string? ConsoleExecutable { get; set; }
    public int Port { get; set; } = 5762;
    public int? BrokerPort { get; set; }
    public string? BrokerStateDir { get; set; }
    public string? CredentialDir { get; set; }
    public bool AutoStartOnLaunch { get; set; } = true;
    public bool HeadlessNoUi { get; set; }
    public int StartupTimeoutMs { get; set; } = 30000;
    public ICompanionHook CompanionHook { get; set; } = new NoOpCompanionHook();
}

public sealed record HostStartResult(
    bool Ok,
    string Mode,
    int ServerPid,
    int ServerPort,
    string PipePath,
    int? ConsolePid,
    string? Error = null);

public sealed partial class DesktopHostCoordinator : IAsyncDisposable
{
    private static readonly string[] AllowedSystemEnvKeys =
    [
        "SystemRoot", "ComSpec", "PATH", "Path", "TEMP", "TMP",
        "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
        "PATHEXT", "WINDIR", "APPDATA", "NODE_ENV"
    ];

    private readonly DesktopHostOptions _options;
    private readonly string _runtimeDir;
    private readonly string _lockPath;
    private readonly string _runtimeHash;
    private Process? _serverProcess;
    private Process? _consoleProcess;
    private ConsoleActivationChannel? _hostChannel;
    private GovernanceLockInfo? _activeLock;
    private bool _disposed;

    public string RuntimeDir => _runtimeDir;
    public string LockPath => _lockPath;
    public int? ServerPid => _serverProcess?.Id ?? _activeLock?.ServerPid;
    public int? ConsolePid => _consoleProcess is { HasExited: false } ? _consoleProcess.Id : _activeLock?.ConsolePid;
    public string? LastCompanionError { get; private set; }

    [GeneratedRegex(@"listening on http://127\.0\.0\.1:(\d+)\s+\(.*pipe:\s*([^)]+)\)", RegexOptions.CultureInvariant)]
    private static partial Regex ServerReadyRegex();

    public static readonly string[] RequiredCoreRelativePaths =
    [
        Path.Combine("implementation", "owner-console", "src", "server.js"),
        Path.Combine("implementation", "broker", "src", "broker.js"),
        Path.Combine("implementation", "extension-host", "src", "dpapi.js"),
        Path.Combine("implementation", "extension-host", "src", "browser-pairing.js"),
    ];

    public static IReadOnlyList<string> GetMissingCoreFiles(string installRoot)
    {
        var missing = new List<string>();
        foreach (var rel in RequiredCoreRelativePaths)
        {
            var full = Path.Combine(installRoot, rel);
            if (!File.Exists(full))
            {
                missing.Add(rel);
            }
        }
        return missing;
    }

    public DesktopHostCoordinator(DesktopHostOptions? options = null)
    {
        _options = options ?? new DesktopHostOptions();
        _runtimeDir = GovernanceRuntimePaths.GetRuntimeDir(_options.RuntimeDir);
        _lockPath = GovernanceRuntimePaths.GetLockFilePath(_runtimeDir);
        _runtimeHash = GovernanceRuntimePaths.ComputeRuntimeHash(_runtimeDir);
    }

    public async Task<HostStartResult> StartOrActivateAsync(CancellationToken ct = default)
    {
        using var coordMutex = new Mutex(false, $@"Local\Governance.DesktopHost.Coord.{_runtimeHash}");
        var acquired = false;
        try
        {
            try { acquired = coordMutex.WaitOne(TimeSpan.FromSeconds(10)); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, "Timed out waiting for Governance Desktop single-instance lock.");
            }

            // 1. Reuse verified active BFF if already running.
            var existing = GovernanceRuntimePaths.ReadLockFile(_lockPath);
            if (existing is not null && await IsExistingServerValidAsync(existing, ct).ConfigureAwait(false))
            {
                var consolePipe = new ConsoleActivationChannel(_runtimeHash, "console").PipePath;
                var focused = await ConsoleActivationChannel.SendActionAsync(consolePipe, "ACTIVATE_CONSOLE", 1200, ct).ConfigureAwait(false);
                if (focused)
                {
                    return new HostStartResult(true, "focused_existing", existing.ServerPid, existing.ServerPort, existing.PipePath, existing.ConsolePid);
                }

                int? relaunchedPid = existing.ConsolePid;
                if (!_options.HeadlessNoUi)
                {
                    var proc = LaunchConsoleProcess();
                    relaunchedPid = proc.Id;
                    existing.ConsolePid = relaunchedPid;
                    GovernanceRuntimePaths.WriteLockFileAtomic(_lockPath, existing);
                }
                return new HostStartResult(true, "reused_existing_bff", existing.ServerPid, existing.ServerPort, existing.PipePath, relaunchedPid);
            }

            // Remove stale lock if present and unverified.
            if (existing is not null)
            {
                GovernanceRuntimePaths.TryDeleteLockFile(_lockPath);
            }

            // 2. Validate installation paths & Node.js runtime (no browser checks).
            var installRoot = ResolveInstallRoot(_options.InstallRoot);
            var missingCoreFiles = GetMissingCoreFiles(installRoot);
            if (missingCoreFiles.Count > 0)
            {
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, $"Governance Core files missing under {installRoot}: {string.Join(", ", missingCoreFiles)}.");
            }
            var serverScript = Path.Combine(installRoot, "implementation", "owner-console", "src", "server.js");

            var nodeExe = ResolveNodeExecutable(_options.NodeExecutable);
            if (string.IsNullOrWhiteSpace(nodeExe) || !File.Exists(nodeExe))
            {
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, "Node.js v20+ runtime was not found.");
            }

            // 3. Start Owner Console BFF (server.js) with hidden console and zero secrets in args/env.
            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = $"\"{serverScript}\"",
                WorkingDirectory = Path.GetDirectoryName(serverScript)!,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            psi.Environment.Clear();
            foreach (var key in AllowedSystemEnvKeys)
            {
                var val = Environment.GetEnvironmentVariable(key);
                if (val is not null) psi.Environment[key] = val;
            }
            psi.Environment["OWNER_CONSOLE_PORT"] = _options.Port.ToString();
            psi.Environment["GOVERNANCE_AUTOSTART"] = _options.AutoStartOnLaunch ? "1" : "0";
            if (_options.BrokerPort.HasValue) psi.Environment["BROKER_PORT"] = _options.BrokerPort.Value.ToString();
            if (!string.IsNullOrWhiteSpace(_options.BrokerStateDir)) psi.Environment["BROKER_STATE_DIR"] = _options.BrokerStateDir!;
            if (!string.IsNullOrWhiteSpace(_options.CredentialDir)) psi.Environment["BROKER_CREDENTIAL_DIR"] = _options.CredentialDir!;

            var readyTcs = new TaskCompletionSource<(int port, string pipePath)>(TaskCreationOptions.RunContinuationsAsynchronously);
            var stderrLines = new List<string>();
            var serverProc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            serverProc.OutputDataReceived += (_, e) =>
            {
                if (string.IsNullOrEmpty(e.Data)) return;
                var m = ServerReadyRegex().Match(e.Data);
                if (m.Success && int.TryParse(m.Groups[1].Value, out var boundPort))
                {
                    readyTcs.TrySetResult((boundPort, m.Groups[2].Value.Trim()));
                }
            };
            serverProc.ErrorDataReceived += (_, e) =>
            {
                if (!string.IsNullOrEmpty(e.Data))
                {
                    lock (stderrLines)
                    {
                        if (stderrLines.Count < 20) stderrLines.Add(e.Data);
                    }
                }
            };
            serverProc.Exited += (_, _) =>
            {
                readyTcs.TrySetException(new InvalidOperationException($"Owner Console BFF exited early (code={serverProc.ExitCode})."));
            };

            if (!serverProc.Start())
            {
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, "Failed to start Owner Console BFF process.");
            }
            _serverProcess = serverProc;
            serverProc.BeginOutputReadLine();
            serverProc.BeginErrorReadLine();

            int actualPort;
            string pipePath;
            try
            {
                using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeoutCts.CancelAfter(_options.StartupTimeoutMs);
                (actualPort, pipePath) = await readyTcs.Task.WaitAsync(timeoutCts.Token).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                await CleanupFailedServerStartupAsync().ConfigureAwait(false);
                string errTail;
                lock (stderrLines) { errTail = string.Join(" | ", stderrLines); }
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, $"Owner Console startup failed: {ex.Message} {errTail}".Trim());
            }

            if (!pipePath.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase))
            {
                await CleanupFailedServerStartupAsync().ConfigureAwait(false);
                return new HostStartResult(false, "error", 0, 0, string.Empty, null, "Invalid Named Pipe path emitted by Owner Console BFF.");
            }

            var lockInfo = new GovernanceLockInfo
            {
                LockVersion = 1,
                HostType = "desktop-host",
                HostPid = Environment.ProcessId,
                LauncherPid = Environment.ProcessId,
                ServerPid = serverProc.Id,
                ServerPort = actualPort,
                PipePath = pipePath,
                StartedAt = DateTimeOffset.UtcNow.ToString("o"),
            };

            if (!_options.HeadlessNoUi)
            {
                var consoleProc = LaunchConsoleProcess();
                _consoleProcess = consoleProc;
                lockInfo.ConsolePid = consoleProc.Id;
                MonitorConsoleProcess(consoleProc, lockInfo);
            }

            _activeLock = lockInfo;
            GovernanceRuntimePaths.WriteLockFileAtomic(_lockPath, lockInfo);

            // Start host IPC channel for single-instance reactivation.
            _hostChannel = new ConsoleActivationChannel(_runtimeHash, "host");
            _hostChannel.StartListening(HandleHostIpcAsync);

            // Phase 4 Companion boundary: failure isolated; never aborts Host/Console/Broker.
            try
            {
                await _options.CompanionHook.StartCompanionAsync(
                    new HostRuntimeContext(_runtimeDir, actualPort, serverProc.Id, pipePath),
                    ct).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                LastCompanionError = ex.Message;
            }

            return new HostStartResult(true, "started_new", serverProc.Id, actualPort, pipePath, lockInfo.ConsolePid);
        }
        finally
        {
            if (acquired)
            {
                try { coordMutex.ReleaseMutex(); } catch { }
            }
        }
    }

    public async Task RunUntilQuitAsync(CancellationToken ct = default)
    {
        if (_serverProcess is null) return;
        try
        {
            await _serverProcess.WaitForExitAsync(ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // Host cancellation requested; do not stop Broker.
        }
        finally
        {
            await ShutdownUiAndCleanLockAsync().ConfigureAwait(false);
        }
    }

    private async Task HandleHostIpcAsync(string action)
    {
        if (action == "ACTIVATE_CONSOLE" && !_options.HeadlessNoUi && _activeLock is not null)
        {
            var consolePipe = new ConsoleActivationChannel(_runtimeHash, "console").PipePath;
            var focused = await ConsoleActivationChannel.SendActionAsync(consolePipe, "ACTIVATE_CONSOLE", 1000).ConfigureAwait(false);
            if (!focused && (_consoleProcess is null || _consoleProcess.HasExited))
            {
                var proc = LaunchConsoleProcess();
                _consoleProcess = proc;
                _activeLock.ConsolePid = proc.Id;
                GovernanceRuntimePaths.WriteLockFileAtomic(_lockPath, _activeLock);
                MonitorConsoleProcess(proc, _activeLock);
            }
        }
    }

    private void MonitorConsoleProcess(Process consoleProc, GovernanceLockInfo lockInfo)
    {
        consoleProc.EnableRaisingEvents = true;
        consoleProc.Exited += (_, _) =>
        {
            // Console crash/close must NOT terminate Host, BFF, Companion, or Broker.
            if (lockInfo.ConsolePid == consoleProc.Id && _serverProcess is { HasExited: false })
            {
                lockInfo.ConsolePid = null;
                try { GovernanceRuntimePaths.WriteLockFileAtomic(_lockPath, lockInfo); } catch { }
            }
        };
    }

    private Process LaunchConsoleProcess()
    {
        var consoleExe = ResolveConsoleExecutable(_options.ConsoleExecutable);
        if (string.IsNullOrWhiteSpace(consoleExe) || !File.Exists(consoleExe))
        {
            throw new FileNotFoundException("GovernanceConsole.exe was not found.", consoleExe);
        }

        var args = string.IsNullOrWhiteSpace(_options.RuntimeDir)
            ? string.Empty
            : $"--runtime-dir \"{_runtimeDir}\"";

        var psi = new ProcessStartInfo
        {
            FileName = consoleExe,
            Arguments = args,
            WorkingDirectory = Path.GetDirectoryName(consoleExe)!,
            UseShellExecute = false,
            CreateNoWindow = false,
        };
        var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to launch GovernanceConsole.exe.");
        return proc;
    }

    private async Task ShutdownUiAndCleanLockAsync()
    {
        var consolePipe = new ConsoleActivationChannel(_runtimeHash, "console").PipePath;
        await ConsoleActivationChannel.SendActionAsync(consolePipe, "QUIT_ALL", 1000).ConfigureAwait(false);

        try { await _options.CompanionHook.StopCompanionAsync().ConfigureAwait(false); } catch { }

        if (_serverProcess is { HasExited: true })
        {
            GovernanceRuntimePaths.TryDeleteLockFile(_lockPath);
        }
    }

    private async Task CleanupFailedServerStartupAsync()
    {
        if (_serverProcess is not null)
        {
            try
            {
                if (!_serverProcess.HasExited)
                {
                    _serverProcess.Kill(entireProcessTree: false);
                    using var cts = new CancellationTokenSource(5000);
                    await _serverProcess.WaitForExitAsync(cts.Token).ConfigureAwait(false);
                }
            }
            catch { }
            if (_serverProcess.HasExited)
            {
                GovernanceRuntimePaths.TryDeleteLockFile(_lockPath);
            }
        }
    }

    private static async Task<bool> IsExistingServerValidAsync(GovernanceLockInfo lockInfo, CancellationToken ct)
    {
        if (!WindowsProcessVerifier.VerifyExpectedProcess(lockInfo.ServerPid, "node.exe", lockInfo.StartedAt))
        {
            return false;
        }
        if (!lockInfo.PipePath.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(1200) };
            var req = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{lockInfo.ServerPort}/api/session");
            req.Headers.Host = $"127.0.0.1:{lockInfo.ServerPort}";
            using var res = await http.SendAsync(req, ct).ConfigureAwait(false);
            return res.StatusCode == HttpStatusCode.Unauthorized || res.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    public static string ResolveInstallRoot(string? overrideRoot)
    {
        if (!string.IsNullOrWhiteSpace(overrideRoot)) return Path.GetFullPath(overrideRoot.Trim());
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 8 && dir is not null; i++)
        {
            if (File.Exists(Path.Combine(dir.FullName, "implementation", "owner-console", "src", "server.js")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }
        return Path.GetFullPath(AppContext.BaseDirectory);
    }

    public static string? ResolveNodeExecutable(string? overrideNode)
    {
        if (!string.IsNullOrWhiteSpace(overrideNode) && File.Exists(overrideNode)) return overrideNode;
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pfCandidate = Path.Combine(pf, "nodejs", "node.exe");
        if (File.Exists(pfCandidate)) return pfCandidate;

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (var seg in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(seg.Trim(), "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    public static string ResolveConsoleExecutable(string? overrideExe)
    {
        if (!string.IsNullOrWhiteSpace(overrideExe)) return Path.GetFullPath(overrideExe);
        var local = Path.Combine(AppContext.BaseDirectory, "GovernanceConsole.exe");
        if (File.Exists(local)) return local;

        var devCandidate = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "Governance.Console", "bin", "Release", "net10.0-windows", "GovernanceConsole.exe"));
        if (File.Exists(devCandidate)) return devCandidate;
        return local;
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;
        _hostChannel?.Dispose();
        var serverExited = _serverProcess is null;
        if (_serverProcess is not null)
        {
            try
            {
                if (!_serverProcess.HasExited)
                {
                    _serverProcess.Kill(entireProcessTree: false);
                    using var cts = new CancellationTokenSource(3000);
                    await _serverProcess.WaitForExitAsync(cts.Token).ConfigureAwait(false);
                }
                serverExited = _serverProcess.HasExited;
            }
            catch { }
            _serverProcess.Dispose();
            _serverProcess = null;
        }
        if (serverExited)
        {
            GovernanceRuntimePaths.TryDeleteLockFile(_lockPath);
        }
    }
}

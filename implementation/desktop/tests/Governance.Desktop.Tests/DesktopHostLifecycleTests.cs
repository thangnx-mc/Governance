using System.IO;
using System.Net.Http;
using Governance.Client;
using Governance.Host;
using Xunit;

namespace Governance.Desktop.Tests;

[Collection("SerialIntegration")]
public sealed class DesktopHostLifecycleTests
{
    private sealed class ThrowingCompanionHook : ICompanionHook
    {
        public bool IsRunning => false;
        public Task StartCompanionAsync(HostRuntimeContext context, CancellationToken ct = default) =>
            throw new InvalidOperationException("Simulated Companion startup crash");
        public Task StopCompanionAsync(CancellationToken ct = default) => Task.CompletedTask;
    }

    [Fact]
    public async Task DesktopHost_StartsBrowserless_PreventsDuplicates_IsolatesCompanionCrash_AndPreservesBrokerOnQuit()
    {
        var repoRoot = TestHelpers.FindRepoRoot();
        var tmpRoot = TestHelpers.MakeTempDir("gov-p3-host-");
        var runtimeDir = Path.Combine(tmpRoot, "runtime");
        var stateDir = Path.Combine(tmpRoot, "broker-state");
        var credDir = Path.Combine(tmpRoot, "creds");
        Directory.CreateDirectory(runtimeDir);
        Directory.CreateDirectory(stateDir);
        Directory.CreateDirectory(credDir);

        await TestHelpers.ProvisionTestCredentialsAsync(repoRoot, credDir);

        var consolePort = TestHelpers.GetFreePort();
        var brokerPort = TestHelpers.GetFreePort();

        await using var host1 = new DesktopHostCoordinator(new DesktopHostOptions
        {
            InstallRoot = repoRoot,
            RuntimeDir = runtimeDir,
            Port = consolePort,
            BrokerPort = brokerPort,
            BrokerStateDir = stateDir,
            CredentialDir = credDir,
            AutoStartOnLaunch = true,
            HeadlessNoUi = true,
            CompanionHook = new ThrowingCompanionHook(),
        });

        try
        {
            // 1. Starts browserless, even with ThrowingCompanionHook (Companion crash is isolated).
            var res1 = await host1.StartOrActivateAsync();
            Assert.True(res1.Ok, res1.Error);
            Assert.Equal("started_new", res1.Mode);
            Assert.NotNull(host1.LastCompanionError);
            Assert.True(File.Exists(host1.LockPath));

            // 2. Second DesktopHostCoordinator reuses existing BFF without spawning a duplicate BFF.
            await using var host2 = new DesktopHostCoordinator(new DesktopHostOptions
            {
                InstallRoot = repoRoot,
                RuntimeDir = runtimeDir,
                Port = consolePort,
                BrokerPort = brokerPort,
                HeadlessNoUi = true,
            });
            var res2 = await host2.StartOrActivateAsync();
            Assert.True(res2.Ok, res2.Error);
            Assert.Equal("reused_existing_bff", res2.Mode);
            Assert.Equal(res1.ServerPid, res2.ServerPid);

            // 3. Authenticate and wait for Auto-start Broker to become RUNNING_SUPERVISED.
            using var auth = new GovernanceAuthClient();
            await auth.AuthenticateAsync(res1.PipePath, res1.ServerPort, res1.ServerPid);
            using var api = new GovernanceApiClient(auth);

            BrokerStatusResponse? brokerStatus = null;
            for (var i = 0; i < 30; i++)
            {
                brokerStatus = await api.GetBrokerStatusAsync(forceRefresh: true);
                if (brokerStatus.State == "RUNNING_SUPERVISED" && brokerStatus.Pid.HasValue) break;
                await Task.Delay(300);
            }
            Assert.NotNull(brokerStatus);
            Assert.Equal("RUNNING_SUPERVISED", brokerStatus!.State);
            var brokerPid = brokerStatus.Pid!.Value;

            // Verify PET policy remains enabled (petEnabled: true).
            var petStatus = await api.GetPetStatusAsync(forceRefresh: true);
            Assert.True(petStatus.Policy?.PetEnabled);

            // 4. Quit Governance shuts down BFF and Host, while Broker remains alive!
            var runTask = host1.RunUntilQuitAsync();
            var quitRes = await api.QuitGovernanceAsync();
            Assert.True(quitRes.Ok);
            Assert.True(quitRes.Quitting);
            Assert.False(quitRes.BrokerStopped);

            await runTask.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.False(File.Exists(host1.LockPath));
            Assert.Equal("NOT_FOUND", WindowsProcessVerifier.Inspect(res1.ServerPid).Status);
            Assert.Equal("FOUND", WindowsProcessVerifier.Inspect(brokerPid).Status);

            // Clean up isolated test Broker directly via POST /shutdown or PID kill.
            try
            {
                var brokerProc = System.Diagnostics.Process.GetProcessById(brokerPid);
                brokerProc.Kill(entireProcessTree: false);
                await brokerProc.WaitForExitAsync();
            }
            catch { }
        }
        finally
        {
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task DesktopHost_ConsoleSessionClose_LeavesHostBffAndBrokerAlive()
    {
        var repoRoot = TestHelpers.FindRepoRoot();
        var tmpRoot = TestHelpers.MakeTempDir("gov-p3-iso-");
        var runtimeDir = Path.Combine(tmpRoot, "runtime");
        var stateDir = Path.Combine(tmpRoot, "broker-state");
        var credDir = Path.Combine(tmpRoot, "creds");
        Directory.CreateDirectory(runtimeDir);
        Directory.CreateDirectory(stateDir);
        Directory.CreateDirectory(credDir);

        await TestHelpers.ProvisionTestCredentialsAsync(repoRoot, credDir);

        var consolePort = TestHelpers.GetFreePort();
        var brokerPort = TestHelpers.GetFreePort();

        await using var host = new DesktopHostCoordinator(new DesktopHostOptions
        {
            InstallRoot = repoRoot,
            RuntimeDir = runtimeDir,
            Port = consolePort,
            BrokerPort = brokerPort,
            BrokerStateDir = stateDir,
            CredentialDir = credDir,
            AutoStartOnLaunch = true,
            HeadlessNoUi = true,
        });

        int? brokerPid = null;
        try
        {
            var res = await host.StartOrActivateAsync();
            Assert.True(res.Ok, res.Error);

            using var auth1 = new GovernanceAuthClient();
            await auth1.AuthenticateAsync(res.PipePath, res.ServerPort, res.ServerPid);
            using var api1 = new GovernanceApiClient(auth1);

            for (var i = 0; i < 30; i++)
            {
                var b = await api1.GetBrokerStatusAsync(forceRefresh: true);
                if (b.State == "RUNNING_SUPERVISED" && b.Pid.HasValue)
                {
                    brokerPid = b.Pid.Value;
                    break;
                }
                await Task.Delay(300);
            }
            Assert.NotNull(brokerPid);

            // Simulate Console window close: LogoutAsync revokes only Console's session.
            await api1.LogoutAsync();
            Assert.False(auth1.IsAuthenticated);

            // Host, BFF, and Broker must remain alive; a new Console client can authenticate cleanly.
            Assert.Equal("FOUND", WindowsProcessVerifier.Inspect(res.ServerPid).Status);
            Assert.Equal("FOUND", WindowsProcessVerifier.Inspect(brokerPid.Value).Status);

            using var auth2 = new GovernanceAuthClient();
            await auth2.AuthenticateAsync(res.PipePath, res.ServerPort, res.ServerPid);
            using var api2 = new GovernanceApiClient(auth2);
            var b2 = await api2.GetBrokerStatusAsync(forceRefresh: true);
            Assert.Equal("RUNNING_SUPERVISED", b2.State);
            Assert.Equal(brokerPid.Value, b2.Pid);
        }
        finally
        {
            if (brokerPid.HasValue)
            {
                try
                {
                    var p = System.Diagnostics.Process.GetProcessById(brokerPid.Value);
                    p.Kill(entireProcessTree: false);
                    await p.WaitForExitAsync();
                }
                catch { }
            }
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task DesktopHost_FailsClosed_WhenCoreFilesMissing()
    {
        var tmpRoot = TestHelpers.MakeTempDir("gov-p3-missing-");
        try
        {
            await using var host = new DesktopHostCoordinator(new DesktopHostOptions
            {
                InstallRoot = tmpRoot,
                RuntimeDir = Path.Combine(tmpRoot, "runtime"),
                HeadlessNoUi = true,
            });
            var res = await host.StartOrActivateAsync();
            Assert.False(res.Ok);
            Assert.False(File.Exists(host.LockPath));
        }
        finally
        {
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task DesktopHost_MissingCoreFiles_ReportsExactMissingRelativePaths()
    {
        var tmpRoot = TestHelpers.MakeTempDir("gov-c6r2-missing-");
        try
        {
            // Case 1: only broker.js missing (reproduces C6-R2 production symptom).
            var serverPath = Path.Combine(tmpRoot, "implementation", "owner-console", "src", "server.js");
            var dpapiPath = Path.Combine(tmpRoot, "implementation", "extension-host", "src", "dpapi.js");
            var pairingPath = Path.Combine(tmpRoot, "implementation", "extension-host", "src", "browser-pairing.js");
            foreach (var p in new[] { serverPath, dpapiPath, pairingPath })
            {
                Directory.CreateDirectory(Path.GetDirectoryName(p)!);
                await File.WriteAllTextAsync(p, "// stub");
            }

            await using var host1 = new DesktopHostCoordinator(new DesktopHostOptions
            {
                InstallRoot = tmpRoot,
                RuntimeDir = Path.Combine(tmpRoot, "runtime1"),
                HeadlessNoUi = true,
            });
            var res1 = await host1.StartOrActivateAsync();
            Assert.False(res1.Ok);
            Assert.NotNull(res1.Error);
            Assert.Contains(@"implementation\broker\src\broker.js", res1.Error!);
            Assert.DoesNotContain(@"implementation\owner-console\src\server.js", res1.Error!);

            // Case 2: multiple Core files missing -> all missing relative paths are listed.
            File.Delete(dpapiPath);
            await using var host2 = new DesktopHostCoordinator(new DesktopHostOptions
            {
                InstallRoot = tmpRoot,
                RuntimeDir = Path.Combine(tmpRoot, "runtime2"),
                HeadlessNoUi = true,
            });
            var res2 = await host2.StartOrActivateAsync();
            Assert.False(res2.Ok);
            Assert.NotNull(res2.Error);
            Assert.Contains(@"implementation\broker\src\broker.js", res2.Error!);
            Assert.Contains(@"implementation\extension-host\src\dpapi.js", res2.Error!);
        }
        finally
        {
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task DesktopHost_InstalledLayout_PassesRealStartupSmokeTest()
    {
        var repoRoot = TestHelpers.FindRepoRoot();
        var installScript = Path.Combine(repoRoot, "implementation", "desktop", "packaging", "install-desktop.ps1");
        var tmpRoot = TestHelpers.MakeTempDir("gov-c6r2-smoke-");
        var installDir = Path.Combine(tmpRoot, "Desktop");
        var runtimeDir = Path.Combine(tmpRoot, "runtime");
        var stateDir = Path.Combine(tmpRoot, "broker-state");
        var credDir = Path.Combine(tmpRoot, "creds");
        Directory.CreateDirectory(runtimeDir);
        Directory.CreateDirectory(stateDir);
        Directory.CreateDirectory(credDir);

        await TestHelpers.ProvisionTestCredentialsAsync(repoRoot, credDir);

        var psCommand = $"& '{installScript.Replace("'", "''")}' -InstallDir '{installDir.Replace("'", "''")}' -CreateDesktopShortcut:$false -CreateStartMenuShortcut:$false";
        var psi = new System.Diagnostics.ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments = $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"{psCommand.Replace("\"", "\\\"")}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using (var instProc = System.Diagnostics.Process.Start(psi)!)
        {
            await instProc.WaitForExitAsync();
            if (instProc.ExitCode != 0)
            {
                var err = await instProc.StandardError.ReadToEndAsync();
                var stdout = await instProc.StandardOutput.ReadToEndAsync();
                throw new InvalidOperationException($"install-desktop.ps1 failed ({instProc.ExitCode}): {err}\n{stdout}");
            }
        }

        Assert.Empty(DesktopHostCoordinator.GetMissingCoreFiles(installDir));

        var consolePort = TestHelpers.GetFreePort();
        var brokerPort = TestHelpers.GetFreePort();
        int? brokerPid = null;

        await using var host = new DesktopHostCoordinator(new DesktopHostOptions
        {
            InstallRoot = installDir,
            RuntimeDir = runtimeDir,
            Port = consolePort,
            BrokerPort = brokerPort,
            BrokerStateDir = stateDir,
            CredentialDir = credDir,
            AutoStartOnLaunch = false,
            HeadlessNoUi = true,
        });

        try
        {
            var res = await host.StartOrActivateAsync();
            Assert.True(res.Ok, res.Error);
            Assert.Equal("started_new", res.Mode);
            Assert.True(res.ServerPid > 0);
            Assert.Equal("FOUND", WindowsProcessVerifier.Inspect(res.ServerPid).Status);

            using var auth = new GovernanceAuthClient();
            await auth.AuthenticateAsync(res.PipePath, res.ServerPort, res.ServerPid);
            using var api = new GovernanceApiClient(auth);
            var status = await api.GetBrokerStatusAsync(forceRefresh: true);
            brokerPid = status.Pid;

            var runTask = host.RunUntilQuitAsync();
            var quitRes = await api.QuitGovernanceAsync();
            Assert.True(quitRes.Ok);
            await runTask.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal("NOT_FOUND", WindowsProcessVerifier.Inspect(res.ServerPid).Status);
        }
        finally
        {
            if (brokerPid.HasValue)
            {
                try { System.Diagnostics.Process.GetProcessById(brokerPid.Value).Kill(entireProcessTree: false); } catch { }
            }
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }
}

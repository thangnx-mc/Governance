using Governance.Client;
using Governance.Console.ViewModels;
using Xunit;

namespace Governance.Desktop.Tests;

public sealed class ConsoleViewModelTests
{
    private sealed class FakeConfirm : IConfirmationService
    {
        public bool NextResult { get; set; } = true;
        public Task<bool> ConfirmAsync(string title, string body, string meta, string confirmLabel = "Confirm", bool danger = false) =>
            Task.FromResult(NextResult);
    }

    private sealed class FakeClipboard : IClipboardService
    {
        public string? LastText { get; private set; }
        public void SetText(string text) => LastText = text;
    }

    private sealed class FakeApiClient : IGovernanceApiClient
    {
        public List<string> Calls { get; } = new();
        public TaskCompletionSource<bool>? SlowOverviewGate { get; set; }
        public bool IsAuthenticated => true;

        public async Task<OverviewResponse> GetOverviewAsync(bool forceRefresh = false, CancellationToken ct = default)
        {
            Calls.Add($"overview:{forceRefresh}");
            if (SlowOverviewGate is not null)
            {
                var gate = SlowOverviewGate;
                SlowOverviewGate = null;
                await gate.Task;
                return new OverviewResponse { CheckedAt = "1999-01-01T00:00:00Z", BrokerTarget = "STALE" };
            }
            return new OverviewResponse { CheckedAt = "2026-12-10T04:00:00Z", BrokerTarget = "http://127.0.0.1:5761" };
        }

        public Task<ComponentsResponse> GetComponentsStatusAsync(bool forceRefresh = false, CancellationToken ct = default)
        {
            Calls.Add($"components:{forceRefresh}");
            return Task.FromResult(new ComponentsResponse
            {
                ManualStopFlags = new ManualStopFlagsInfo(),
                Components = new ComponentsMap
                {
                    Broker = new BrokerComponentInfo { State = "RUNNING_SUPERVISED", Ownership = "SUPERVISED", HealthVerified = true, Pid = 4321, Capabilities = new ComponentCapabilities { CanStop = true, CanRestart = true } },
                    Mcp = new McpComponentInfo { State = "READY", Details = new McpDetailsInfo { ToolCount = 7 } },
                    Extension = new ExtensionComponentInfo { State = "READY", PetEnabled = true, ExtensionConnected = null },
                }
            });
        }

        public Task<BrokerStatusResponse> GetBrokerStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
            Task.FromResult(new BrokerStatusResponse { State = "RUNNING_SUPERVISED", Pid = 4321, Port = 5761 });

        public Task<CredentialsStatusResponse> GetCredentialsStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
            Task.FromResult(new CredentialsStatusResponse
            {
                Ok = true,
                Roles = new Dictionary<string, CredentialRoleInfo>
                {
                    ["owner"] = new() { Role = "owner", Status = "PROVISIONED", Ok = true, AclOk = true, KeyId = "own-1" },
                    ["worker"] = new() { Role = "worker", Status = "PROVISIONED", Ok = true, AclOk = true, KeyId = "wrk-1" },
                    ["pet"] = new() { Role = "pet", Status = "PROVISIONED", Ok = true, AclOk = true, KeyId = "pet-1" },
                }
            });

        public Task<EdgeNativeMessagingResponse> GetEdgeNativeMessagingStatusAsync(bool forceRefresh = false, CancellationToken ct = default)
        {
            Calls.Add($"edge:{forceRefresh}");
            return Task.FromResult(new EdgeNativeMessagingResponse { Status = "VERIFIED_OK", RegistryStatus = "REGISTERED" });
        }

        public Task<ConnectionsResponse> GetConnectionsAsync(CancellationToken ct = default) =>
            Task.FromResult(new ConnectionsResponse());

        public Task<PetStatusResponse> GetPetStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
            Task.FromResult(new PetStatusResponse { Ok = true, Policy = new PetPolicyInfo { PetEnabled = true, Authoritative = true } });

        public Task<TasksResponse> GetTasksAsync(CancellationToken ct = default) =>
            Task.FromResult(new TasksResponse { Ok = true });

        public Task<EventsResponse> GetEventsAsync(long sinceSeq = 0, int limit = 100, CancellationToken ct = default) =>
            Task.FromResult(new EventsResponse { Ok = true });

        public Task<CompanionSummaryResponse> GetCompanionSummaryAsync(CancellationToken ct = default) =>
            Task.FromResult(new CompanionSummaryResponse());

        public Task<DiagnosticsRunResponse> RunDiagnosticsAsync(CancellationToken ct = default) =>
            Task.FromResult(new DiagnosticsRunResponse());

        public Task<ActionResultResponse> RunAutostartAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> StartBrokerAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> StopBrokerAsync(bool allowExternalStop = false, CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> RestartBrokerAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> AdoptExternalBrokerAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> RecoverStaleLockAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> ProbeMcpAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> PauseMcpMonitoringAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> ProbeExtensionAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> PauseExtensionMonitoringAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true });
        public Task<ActionResultResponse> QuitGovernanceAsync(CancellationToken ct = default) => Task.FromResult(new ActionResultResponse { Ok = true, Quitting = true, BrokerStopped = false });
        public Task<bool> TryManualBootstrapAsync(string code, CancellationToken ct = default) => Task.FromResult(true);
        public Task LogoutAsync(CancellationToken ct = default) => Task.CompletedTask;
        public void Dispose() { }
    }

    [Fact]
    public async Task ViewModel_PreservesPhase2Rules_InstantNavigation_NoPetToggle_CollapsedTelemetry_AndForceRefresh()
    {
        var api = new FakeApiClient();
        var confirm = new FakeConfirm();
        var clip = new FakeClipboard();
        var vm = new ConsoleViewModel(api, confirm, clip);

        await vm.RefreshCurrentViewAsync(forceRefresh: false);

        // 1. Honest overall status and UNKNOWN external attachments.
        Assert.Equal("READY", vm.OverallVerdict.Label);
        Assert.Equal("UNKNOWN", vm.AntigravityStateLabel);
        Assert.Equal("UNKNOWN", vm.ExtensionAttachmentLabel);
        Assert.Equal("ENABLED", vm.PetPolicyLabel);

        // 2. Command Palette has no user-facing PET Enable/Disable controls.
        var cmds = vm.GetCommandPaletteItems();
        Assert.DoesNotContain(cmds, c => c.Label.Contains("Disable PET", StringComparison.OrdinalIgnoreCase) || c.Label.Contains("Enable PET", StringComparison.OrdinalIgnoreCase));

        // 3. Diagnostics telemetry collapsed by default and CopyTelemetry copies sanitized JSON.
        Assert.False(vm.IsTelemetryExpanded);
        vm.CopyTelemetry();
        Assert.Contains("\"mcp\"", clip.LastText);
        Assert.DoesNotContain("own_", clip.LastText);

        // 4. Synchronous tab switch updates ActiveView immediately even while background refresh is pending.
        api.SlowOverviewGate = new TaskCompletionSource<bool>();
        var navTask = vm.SwitchViewAsync(ConsoleViewSection.Services);
        Assert.Equal(ConsoleViewSection.Services, vm.ActiveView);
        Assert.Equal("Services & Integrations", vm.ViewTitle);

        // 5. Manual Refresh sends forceRefresh=true and supersedes stale in-flight response.
        api.Calls.Clear();
        await vm.RefreshCurrentViewAsync(forceRefresh: true);
        Assert.Contains("overview:True", api.Calls);
        Assert.Contains("components:True", api.Calls);
        Assert.Contains("edge:True", api.Calls);
        Assert.Equal("http://127.0.0.1:5761", vm.BrokerTarget);
    }

    [Fact]
    public void ComputeOverallStatus_NeverReportsReadyWhenMonitoringPaused()
    {
        var pausedMcp = new ComponentsResponse
        {
            ManualStopFlags = new ManualStopFlagsInfo { Mcp = true },
            Components = new ComponentsMap
            {
                Broker = new BrokerComponentInfo { State = "RUNNING_SUPERVISED" },
                Mcp = new McpComponentInfo { State = "STOPPED", MonitoringPaused = true },
                Extension = new ExtensionComponentInfo { State = "READY", PetEnabled = true },
            }
        };
        var verdict = ConsoleViewModel.ComputeOverallStatus(pausedMcp, new EdgeNativeMessagingResponse { Status = "VERIFIED_OK" });
        Assert.Equal("PAUSED_IN_SESSION", verdict.Label);
    }
}

using System.IO;
using System.Windows.Data;
using System.Windows.Threading;
using Governance.Client;
using Governance.Console.Services;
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
        public bool PetEnabled { get; set; } = true;
        public bool ExtensionEnabled { get; set; } = true;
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
            return new OverviewResponse
            {
                CheckedAt = "2026-12-10T04:00:00Z",
                BrokerTarget = "http://127.0.0.1:5761",
                BrokerHealth = new BrokerHealthInfo { Ok = true, Paused = false, TaskCount = 1, LatencyMs = 4 },
                Warnings = new List<string> { "Sample warning" },
            };
        }

        public Task<ComponentsResponse> GetComponentsStatusAsync(bool forceRefresh = false, CancellationToken ct = default)
        {
            Calls.Add($"components:{forceRefresh}");
            return Task.FromResult(new ComponentsResponse
            {
                ManualStopFlags = new ManualStopFlagsInfo(),
                Policies = new PoliciesMap
                {
                    Pet = new PetPolicyInfo { PetEnabled = PetEnabled, Authoritative = true },
                    Extension = new ExtensionPolicyInfo { BrowserExtensionEnabled = ExtensionEnabled, Authoritative = true },
                },
                Components = new ComponentsMap
                {
                    Broker = new BrokerComponentInfo { State = "RUNNING_SUPERVISED", Ownership = "SUPERVISED", HealthVerified = true, Pid = 4321, Capabilities = new ComponentCapabilities { CanStop = true, CanRestart = true } },
                    Mcp = new McpComponentInfo { State = "READY", Details = new McpDetailsInfo { ToolCount = 7 } },
                    Extension = new ExtensionComponentInfo
                    {
                        State = ExtensionEnabled ? "READY" : "DISABLED_BY_OWNER",
                        PetEnabled = PetEnabled,
                        PetPolicyAuthoritative = true,
                        BrowserExtensionEnabled = ExtensionEnabled,
                        ExtensionPolicyAuthoritative = true,
                        ExtensionConnected = null,
                    },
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
                    ["extension"] = new() { Role = "extension", Status = "PROVISIONED", Ok = true, AclOk = true, KeyId = "ext-1" },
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
            Task.FromResult(new PetStatusResponse { Ok = true, Policy = new PetPolicyInfo { PetEnabled = PetEnabled, Authoritative = true } });

        public Task<ActionResultResponse> EnablePetAsync(CancellationToken ct = default)
        {
            Calls.Add("pet:enable");
            PetEnabled = true;
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> DisablePetAsync(CancellationToken ct = default)
        {
            Calls.Add("pet:disable");
            PetEnabled = false;
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<BrowserExtensionsStatusResponse> GetBrowserExtensionsStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
            Task.FromResult(new BrowserExtensionsStatusResponse
            {
                Ok = true,
                Policy = new ExtensionPolicyInfo { BrowserExtensionEnabled = ExtensionEnabled, Authoritative = true },
                Browsers = new List<BrowserIntegrationInfo>
                {
                    new() { BrowserId = "edge", DisplayName = "Microsoft Edge", Installed = true, RegistrationStatus = "VERIFIED_OK", PairingState = "PAIRED_CONNECTED", Paired = true, Connected = true, IntegrationEnabled = ExtensionEnabled },
                    new() { BrowserId = "opera_gx", DisplayName = "Opera GX", Installed = true, RegistrationStatus = "NOT_REGISTERED", PairingState = "UNPAIRED", Paired = false, Connected = false, IntegrationEnabled = ExtensionEnabled },
                    new() { BrowserId = "chrome", DisplayName = "Google Chrome", Installed = false, RegistrationStatus = "NOT_REGISTERED", PairingState = "REPAIR_REQUIRED", Paired = true, Connected = false, IntegrationEnabled = ExtensionEnabled },
                },
            });

        public Task<ActionResultResponse> EnableBrowserExtensionsAsync(CancellationToken ct = default)
        {
            Calls.Add("ext:enable");
            ExtensionEnabled = true;
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> DisableBrowserExtensionsAsync(CancellationToken ct = default)
        {
            Calls.Add("ext:disable");
            ExtensionEnabled = false;
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> StartBrowserPairingAsync(string browserId, CancellationToken ct = default)
        {
            Calls.Add($"pair:start:{browserId}");
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> CancelBrowserPairingAsync(string browserId, CancellationToken ct = default)
        {
            Calls.Add($"pair:cancel:{browserId}");
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> RepairBrowserIntegrationAsync(string browserId, CancellationToken ct = default)
        {
            Calls.Add($"pair:repair:{browserId}");
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<ActionResultResponse> ForgetBrowserAsync(string browserId, CancellationToken ct = default)
        {
            Calls.Add($"pair:forget:{browserId}");
            return Task.FromResult(new ActionResultResponse { Ok = true });
        }

        public Task<TasksResponse> GetTasksAsync(CancellationToken ct = default) =>
            Task.FromResult(new TasksResponse
            {
                Ok = true,
                Tasks = new List<TaskRecord> { new() { Id = "tsk-1", State = "COMPLETED", Summary = "Readiness check" } }
            });

        public Task<EventsResponse> GetEventsAsync(long sinceSeq = 0, int limit = 100, CancellationToken ct = default) =>
            Task.FromResult(new EventsResponse
            {
                Ok = true,
                Events = new List<EventRecord> { new() { Seq = 1, EventType = "task.completed", Outcome = "committed", Summary = "Done" } }
            });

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
    public async Task ViewModel_ConsumerSections_IndependentToggles_CollapsedTelemetry_AndForceRefresh()
    {
        var api = new FakeApiClient();
        var confirm = new FakeConfirm();
        var clip = new FakeClipboard();
        var prefsPath = Path.Combine(TestHelpers.MakeTempDir("gov-prefs-"), "prefs.json");
        var vm = new ConsoleViewModel(api, confirm, clip, prefsStore: new ConsolePreferencesStore(prefsPath));

        await vm.RefreshCurrentViewAsync(forceRefresh: false);

        // 1. Consumer status and UNKNOWN external attachments.
        Assert.Equal("Ready", vm.OverallVerdict.Label);
        Assert.Equal("UNKNOWN", vm.AntigravityStateLabel);
        Assert.Equal("UNKNOWN", vm.ExtensionAttachmentLabel);
        Assert.Equal("Enabled", vm.PetConsumerStatusLabel);
        Assert.Equal("Enabled", vm.BrowserExtensionsConsumerStatusLabel);

        // 2. Toggle PET OFF independently: Browser Extensions remains Enabled.
        await vm.TogglePetCommand.ExecuteAsyncForTest();
        Assert.Contains("pet:disable", api.Calls);
        Assert.False(vm.IsPetEnabled);
        Assert.Equal("Disabled", vm.PetConsumerStatusLabel);
        Assert.True(vm.IsBrowserExtensionsEnabled);
        Assert.Equal("Enabled", vm.BrowserExtensionsConsumerStatusLabel);

        // 3. Toggle Browser Extensions OFF independently while PET is OFF, then turn PET back ON.
        await vm.ToggleBrowserExtensionsCommand.ExecuteAsyncForTest();
        Assert.Contains("ext:disable", api.Calls);
        Assert.False(vm.IsBrowserExtensionsEnabled);
        await vm.TogglePetCommand.ExecuteAsyncForTest();
        Assert.Contains("pet:enable", api.Calls);
        Assert.True(vm.IsPetEnabled);
        Assert.False(vm.IsBrowserExtensionsEnabled);

        // 4. Diagnostics telemetry collapsed by default and CopyTelemetry copies sanitized JSON.
        Assert.False(vm.IsTelemetryExpanded);
        vm.CopyTelemetry();
        Assert.Contains("\"mcp\"", clip.LastText);
        Assert.DoesNotContain("own_", clip.LastText);
        Assert.DoesNotContain("ext_", clip.LastText);

        // 5. Synchronous view switch updates ActiveView immediately even while background refresh is pending.
        api.SlowOverviewGate = new TaskCompletionSource<bool>();
        var navTask = vm.SwitchViewAsync(ConsoleViewSection.BrowserExtensions);
        Assert.Equal(ConsoleViewSection.BrowserExtensions, vm.ActiveView);
        Assert.Equal("Browser Extensions", vm.ViewTitle);

        // 6. Multi-browser cards expose Connect (unpaired), Reconnect (recovery-only), Forget (paired), and invoke BFF endpoints.
        Assert.Equal(3, vm.BrowserCards.Count);
        var edgeCard = vm.BrowserCards.First(b => b.BrowserId == "edge");
        var operaCard = vm.BrowserCards.First(b => b.BrowserId == "opera_gx");
        var chromeCard = vm.BrowserCards.First(b => b.BrowserId == "chrome");
        Assert.False(edgeCard.ShowConnect);
        Assert.False(edgeCard.ShowReconnectRecovery);
        Assert.True(edgeCard.ShowForget);
        Assert.True(operaCard.ShowConnect);
        Assert.False(operaCard.ShowForget);
        Assert.True(chromeCard.ShowReconnectRecovery);

        await vm.StartBrowserPairingAsync("opera_gx", "Opera GX");
        Assert.Contains("pair:start:opera_gx", api.Calls);
        await vm.ForgetBrowserAsync("edge", "Microsoft Edge");
        Assert.Contains("pair:forget:edge", api.Calls);

        // 7. Manual Refresh sends forceRefresh=true and supersedes stale in-flight response.
        api.Calls.Clear();
        await vm.RefreshCurrentViewAsync(forceRefresh: true);
        Assert.Contains("overview:True", api.Calls);
        Assert.Contains("components:True", api.Calls);
        Assert.Contains("edge:True", api.Calls);
        Assert.Equal("http://127.0.0.1:5761", vm.BrokerTarget);
    }

    [Fact]
    public void ComputeOverallStatus_NeverReportsReadyWhenPausedOrHealthContradictory()
    {
        var pausedMcp = new ComponentsResponse
        {
            ManualStopFlags = new ManualStopFlagsInfo { Mcp = true },
            Components = new ComponentsMap
            {
                Broker = new BrokerComponentInfo { State = "RUNNING_SUPERVISED", HealthVerified = true },
                Mcp = new McpComponentInfo { State = "STOPPED", MonitoringPaused = true },
                Extension = new ExtensionComponentInfo { State = "READY", BrowserExtensionEnabled = true },
            }
        };
        var verdictPaused = ConsoleViewModel.ComputeOverallStatus(pausedMcp, new EdgeNativeMessagingResponse { Status = "VERIFIED_OK" });
        Assert.Equal("Paused", verdictPaused.Label);

        var contradictoryOverview = new OverviewResponse { BrokerHealth = null };
        var healthyComponents = new ComponentsResponse
        {
            Components = new ComponentsMap
            {
                Broker = new BrokerComponentInfo { State = "RUNNING_SUPERVISED", HealthVerified = true },
                Mcp = new McpComponentInfo { State = "READY" },
                Extension = new ExtensionComponentInfo { State = "READY", BrowserExtensionEnabled = true },
            }
        };
        var verdictMismatch = ConsoleViewModel.ComputeOverallStatus(
            healthyComponents,
            new EdgeNativeMessagingResponse { Status = "VERIFIED_OK" },
            contradictoryOverview);
        Assert.Equal("Attention Needed", verdictMismatch.Label);
    }

    [Fact]
    public void PreferencesStore_PersistsNonSecretThemePreference()
    {
        var dir = TestHelpers.MakeTempDir("gov-theme-");
        var prefsPath = Path.Combine(dir, "prefs.json");
        var store = new ConsolePreferencesStore(prefsPath);

        Assert.True(store.Load().IsDarkTheme);
        store.Save(new ConsolePreferences(IsDarkTheme: false));
        Assert.False(store.Load().IsDarkTheme);

        var raw = File.ReadAllText(prefsPath);
        Assert.DoesNotContain("token", raw, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("csrf", raw, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task RefreshCurrentView_WithRealWpfCollectionView_CommitsSafelyOnUiDispatcher()
    {
        Exception? staException = null;
        string? verdictLabel = null;
        int warningsCount = 0;
        int tasksCount = 0;
        int eventsCount = 0;

        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var staThread = new Thread(() =>
        {
            try
            {
                var dispatcher = Dispatcher.CurrentDispatcher;
                var api = new FakeApiClient();
                var vm = new ConsoleViewModel(
                    api,
                    new FakeConfirm(),
                    new FakeClipboard(),
                    dispatcher: new WpfUiDispatcher(dispatcher),
                    prefsStore: new ConsolePreferencesStore(Path.Combine(TestHelpers.MakeTempDir("gov-sta-"), "prefs.json")));

                // Bind real WPF CollectionViews on the STA thread (this throws NotSupportedException if mutated off-thread).
                var warningsView = CollectionViewSource.GetDefaultView(vm.Warnings);
                var tasksView = CollectionViewSource.GetDefaultView(vm.FilteredTasks);
                var eventsView = CollectionViewSource.GetDefaultView(vm.FilteredEvents);
                Assert.NotNull(warningsView);
                Assert.NotNull(tasksView);
                Assert.NotNull(eventsView);

                var frame = new DispatcherFrame();
                Task.Run(async () =>
                {
                    await vm.RefreshCurrentViewAsync(forceRefresh: true);
                }).ContinueWith(t =>
                {
                    if (t.IsFaulted) staException = t.Exception?.GetBaseException();
                    verdictLabel = vm.OverallVerdict.Label;
                    warningsCount = vm.Warnings.Count;
                    tasksCount = vm.FilteredTasks.Count;
                    eventsCount = vm.FilteredEvents.Count;
                    frame.Continue = false;
                });

                Dispatcher.PushFrame(frame);
                done.TrySetResult(true);
            }
            catch (Exception ex)
            {
                staException = ex;
                done.TrySetResult(false);
            }
        });
        staThread.SetApartmentState(ApartmentState.STA);
        staThread.IsBackground = true;
        staThread.Start();

        await done.Task;
        Assert.Null(staException);
        Assert.Equal(1, warningsCount);
        Assert.Equal(1, tasksCount);
        Assert.Equal(1, eventsCount);
        Assert.Equal("Ready", verdictLabel);
    }
}

internal static class TestCommandExtensions
{
    public static Task ExecuteAsyncForTest(this AsyncRelayCommand cmd)
    {
        var method = typeof(AsyncRelayCommand).GetField("_execute", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance);
        var fn = (Func<Task>)method!.GetValue(cmd)!;
        return fn();
    }
}

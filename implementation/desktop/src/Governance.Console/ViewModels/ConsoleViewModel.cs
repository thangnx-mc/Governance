using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Windows.Input;
using Governance.Client;

namespace Governance.Console.ViewModels;

public enum ConsoleViewSection
{
    Overview,
    Services,
    Activity,
    Security,
    Diagnostics
}

public interface IConfirmationService
{
    Task<bool> ConfirmAsync(string title, string body, string meta, string confirmLabel = "Confirm", bool danger = false);
}

public interface IClipboardService
{
    void SetText(string text);
}

public sealed record OverallVerdict(string Label, string Tone, string Detail);

public sealed record CommandPaletteItem(string Id, string Label, string Hint, Func<Task> Run);

public sealed class AsyncRelayCommand : ICommand
{
    private readonly Func<Task> _execute;
    private readonly Func<bool>? _canExecute;

    public AsyncRelayCommand(Func<Task> execute, Func<bool>? canExecute = null)
    {
        _execute = execute;
        _canExecute = canExecute;
    }

    public event EventHandler? CanExecuteChanged;
    public bool CanExecute(object? parameter) => _canExecute?.Invoke() ?? true;
    public async void Execute(object? parameter) => await _execute();
    public void RaiseCanExecuteChanged() => CanExecuteChanged?.Invoke(this, EventArgs.Empty);
}

public sealed class ConsoleViewModel : INotifyPropertyChanged
{
    private readonly IGovernanceApiClient _api;
    private readonly IConfirmationService _confirm;
    private readonly IClipboardService _clipboard;
    private readonly Action<bool>? _onThemeChanged;
    private readonly Action? _onQuitCompleted;

    private ConsoleViewSection _activeView = ConsoleViewSection.Overview;
    private bool _isDarkTheme = true;
    private bool _isAuthenticated;
    private bool _hasQuit;
    private bool _isTelemetryExpanded;
    private int _activeActivityTab; // 0 = Tasks, 1 = Events
    private int _refreshSeq;

    private string _viewTitle = "Overview";
    private string _viewSubtitle = "System health, active integrations, and required Owner actions";
    private string _brokerTarget = "127.0.0.1:5761";
    private string _lastPollText = "Not yet polled";
    private string _bannerMessage = string.Empty;
    private bool _bannerIsError;
    private string _toastMessage = string.Empty;
    private string _enginePillText = "Engine: Checking...";
    private string _quitMessage = string.Empty;
    private string _authFallbackMessage = string.Empty;
    private string _taskStateFilter = "ALL";
    private string _eventSearch = string.Empty;
    private string _telemetryJson = "{}";

    private bool _brokerBusy;
    private bool _mcpBusy;
    private bool _extensionBusy;
    private bool _autostartBusy;
    private bool _diagnosticsBusy;
    private bool _quitBusy;

    private OverviewResponse? _overview;
    private ComponentsResponse? _components;
    private BrokerStatusResponse? _brokerStatus;
    private EdgeNativeMessagingResponse? _edgeStatus;
    private CredentialsStatusResponse? _credsStatus;
    private ConnectionsResponse? _connections;
    private PetStatusResponse? _petStatus;
    private TasksResponse? _tasks;
    private EventsResponse? _events;
    private DiagnosticsRunResponse? _diagnosticsRun;
    private OverallVerdict _overallVerdict = new("UNKNOWN", "unk", "Broker status unavailable.");

    public event PropertyChangedEventHandler? PropertyChanged;

    public ObservableCollection<string> Warnings { get; } = new();
    public ObservableCollection<TaskRecord> FilteredTasks { get; } = new();
    public ObservableCollection<EventRecord> FilteredEvents { get; } = new();
    public ObservableCollection<CredentialRoleInfo> CredentialRoles { get; } = new();
    public ObservableCollection<DiagnosticCheckRecord> DiagnosticChecks { get; } = new();
    public ObservableCollection<ConnectionRecord> WebhookConnections { get; } = new();

    public ConsoleViewSection ActiveView
    {
        get => _activeView;
        private set => SetField(ref _activeView, value);
    }

    public bool IsDarkTheme
    {
        get => _isDarkTheme;
        private set
        {
            if (SetField(ref _isDarkTheme, value))
            {
                OnPropertyChanged(nameof(ThemeToggleLabel));
            }
        }
    }

    public string ThemeToggleLabel => IsDarkTheme ? "Light Mode" : "Dark Mode";
    public bool IsAuthenticated { get => _isAuthenticated; private set => SetField(ref _isAuthenticated, value); }
    public bool HasQuit { get => _hasQuit; private set => SetField(ref _hasQuit, value); }
    public bool IsTelemetryExpanded { get => _isTelemetryExpanded; set => SetField(ref _isTelemetryExpanded, value); }

    public int ActiveActivityTab
    {
        get => _activeActivityTab;
        set
        {
            if (SetField(ref _activeActivityTab, value))
            {
                OnPropertyChanged(nameof(IsTasksTab));
                OnPropertyChanged(nameof(IsEventsTab));
            }
        }
    }

    public bool IsTasksTab => ActiveActivityTab == 0;
    public bool IsEventsTab => ActiveActivityTab == 1;

    public string ViewTitle { get => _viewTitle; private set => SetField(ref _viewTitle, value); }
    public string ViewSubtitle { get => _viewSubtitle; private set => SetField(ref _viewSubtitle, value); }
    public string BrokerTarget { get => _brokerTarget; private set => SetField(ref _brokerTarget, value); }
    public string LastPollText { get => _lastPollText; private set => SetField(ref _lastPollText, value); }
    public string BannerMessage { get => _bannerMessage; private set => SetField(ref _bannerMessage, value); }
    public bool BannerIsError { get => _bannerIsError; private set => SetField(ref _bannerIsError, value); }
    public string ToastMessage { get => _toastMessage; private set => SetField(ref _toastMessage, value); }
    public string EnginePillText { get => _enginePillText; private set => SetField(ref _enginePillText, value); }
    public string QuitMessage { get => _quitMessage; private set => SetField(ref _quitMessage, value); }
    public string AuthFallbackMessage { get => _authFallbackMessage; private set => SetField(ref _authFallbackMessage, value); }
    public string TelemetryJson { get => _telemetryJson; private set => SetField(ref _telemetryJson, value); }

    public string TaskStateFilter
    {
        get => _taskStateFilter;
        set { if (SetField(ref _taskStateFilter, value)) ApplyActivityFilters(); }
    }

    public string EventSearch
    {
        get => _eventSearch;
        set { if (SetField(ref _eventSearch, value)) ApplyActivityFilters(); }
    }

    public bool BrokerBusy { get => _brokerBusy; private set { if (SetField(ref _brokerBusy, value)) NotifyCanExecute(); } }
    public bool McpBusy { get => _mcpBusy; private set { if (SetField(ref _mcpBusy, value)) NotifyCanExecute(); } }
    public bool ExtensionBusy { get => _extensionBusy; private set { if (SetField(ref _extensionBusy, value)) NotifyCanExecute(); } }
    public bool AutostartBusy { get => _autostartBusy; private set { if (SetField(ref _autostartBusy, value)) NotifyCanExecute(); } }
    public bool DiagnosticsBusy { get => _diagnosticsBusy; private set { if (SetField(ref _diagnosticsBusy, value)) NotifyCanExecute(); } }
    public bool QuitBusy { get => _quitBusy; private set { if (SetField(ref _quitBusy, value)) NotifyCanExecute(); } }

    public OverallVerdict OverallVerdict { get => _overallVerdict; private set => SetField(ref _overallVerdict, value); }
    public OverviewResponse? Overview => _overview;
    public ComponentsResponse? Components => _components;
    public BrokerStatusResponse? BrokerStatus => _brokerStatus;
    public EdgeNativeMessagingResponse? EdgeStatus => _edgeStatus;
    public PetStatusResponse? PetStatus => _petStatus;

    // Derived view properties for clean XAML binding
    public string BrokerRowSummary => _components?.Components?.Broker is { } b
        ? $"Ownership: {b.Ownership}{(b.Pid.HasValue ? $" · PID {b.Pid}" : "")}{(_overview?.BrokerHealth is { } h ? $" · {h.LatencyMs} ms" : "")}"
        : "Status unavailable";
    public string BrokerStateLabel => _components?.Components?.Broker?.State ?? "UNKNOWN";
    public string BrokerOwnershipLabel => _components?.Components?.Broker?.Ownership ?? "NONE";
    public string BrokerPidLabel => _components?.Components?.Broker?.Pid?.ToString() ?? "Not running";
    public string BrokerSessionPolicyLabel => _components?.ManualStopFlags?.Broker == true
        ? "Manually stopped in this session (auto-start suppressed)"
        : "Auto-start enabled on launch";
    public string BrokerLastOpLabel => _components?.Components?.Broker?.LastOperation is { } op
        ? $"{op.Action} ({op.Status}) — {op.Detail}"
        : "None";
    public string BrokerLastErrorLabel => _components?.Components?.Broker?.LastError is { } err && !string.IsNullOrWhiteSpace(err.Message)
        ? $"{err.Code}: {err.Message}"
        : string.Empty;

    public string PetPolicyLabel => _components?.Components?.Extension?.PetEnabled switch
    {
        true => "ENABLED",
        false => "DISABLED_BY_OWNER",
        _ => "UNKNOWN"
    };
    public string PetRowSummary => _components?.Components?.Extension is { } ext
        ? $"Policy: {(ext.PetEnabled == true ? "Enabled" : (ext.PetEnabled == false ? "Disabled by Owner" : "Unknown"))} · Edge NM: {_edgeStatus?.Status ?? "UNKNOWN"} · Extension Attachment: UNKNOWN"
        : "Status unavailable";
    public string ExtensionStateLabel => _components?.Components?.Extension?.State ?? "UNKNOWN";
    public string ExtensionHostProbeLabel => _components?.Components?.Extension?.MonitoringPaused == true
        ? "PAUSED_IN_SESSION"
        : (_components?.Components?.Extension?.State ?? "STOPPED");
    public string ExtensionAttachmentLabel => _components?.Components?.Extension?.ExtensionConnected == true ? "VERIFIED_OK" : "UNKNOWN";
    public string EdgeNmStatusLabel => _edgeStatus?.Status ?? "UNKNOWN";
    public string EdgeNmDetailLabel => _edgeStatus?.Detail ?? "—";
    public string EdgeNmAllowedIdsLabel => (_edgeStatus?.AllowedExtensionIds is { Count: > 0 } ids) ? string.Join(", ", ids) : "NONE";

    public string McpStateLabel => _components?.Components?.Mcp?.MonitoringPaused == true
        ? "PAUSED_IN_SESSION"
        : (_components?.Components?.Mcp?.State ?? "STOPPED");
    public string McpRowSummary => _components?.Components?.Mcp is { } m
        ? $"Readiness Probe: {m.State}{(m.Details?.ToolCount > 0 ? $" ({m.Details.ToolCount} tools)" : "")} · Antigravity Client: UNKNOWN"
        : "Status unavailable";
    public string AntigravityStateLabel => _components?.Components?.Mcp?.ExternalClientConnected == true ? "VERIFIED_OK" : "UNKNOWN";

    public bool CanStartBroker => !BrokerBusy && (_components?.Components?.Broker?.Capabilities?.CanStart ?? false);
    public bool CanStopBroker => !BrokerBusy && (_components?.Components?.Broker?.Capabilities?.CanStop ?? false);
    public bool CanRestartBroker => !BrokerBusy && (_components?.Components?.Broker?.Capabilities?.CanRestart ?? false);
    public bool CanAdoptExternal => !BrokerBusy && BrokerStateLabel == "ATTACHED_EXTERNAL";
    public bool CanRecoverStaleLock => !BrokerBusy && BrokerStateLabel == "STALE_LOCK_DETECTED";
    public bool CanPauseMcp => !McpBusy && !(_components?.Components?.Mcp?.MonitoringPaused ?? false);
    public bool CanPauseExtension => !ExtensionBusy && !(_components?.Components?.Extension?.MonitoringPaused ?? false);
    public bool ShowStartGovernanceOverview => !AutostartBusy && BrokerStateLabel == "STOPPED";
    public string ActivitySummaryLabel => $"Active queue tasks: {(_tasks?.Tasks.Count(t => t.State is "RUNNING" or "QUEUED" or "AWAITING_APPROVAL") ?? 0)} · Recent events: {(_events?.Events.Count ?? 0)}";

    public AsyncRelayCommand RefreshForceCommand { get; }
    public AsyncRelayCommand AutostartCommand { get; }
    public AsyncRelayCommand StartBrokerCommand { get; }
    public AsyncRelayCommand StopBrokerCommand { get; }
    public AsyncRelayCommand RestartBrokerCommand { get; }
    public AsyncRelayCommand AdoptBrokerCommand { get; }
    public AsyncRelayCommand RecoverStaleLockCommand { get; }
    public AsyncRelayCommand ProbeMcpCommand { get; }
    public AsyncRelayCommand PauseMcpCommand { get; }
    public AsyncRelayCommand ProbeExtensionCommand { get; }
    public AsyncRelayCommand PauseExtensionCommand { get; }
    public AsyncRelayCommand RunDiagnosticsCommand { get; }
    public AsyncRelayCommand QuitGovernanceCommand { get; }

    public ConsoleViewModel(
        IGovernanceApiClient api,
        IConfirmationService confirm,
        IClipboardService clipboard,
        Action<bool>? onThemeChanged = null,
        Action? onQuitCompleted = null)
    {
        _api = api ?? throw new ArgumentNullException(nameof(api));
        _confirm = confirm ?? throw new ArgumentNullException(nameof(confirm));
        _clipboard = clipboard ?? throw new ArgumentNullException(nameof(clipboard));
        _onThemeChanged = onThemeChanged;
        _onQuitCompleted = onQuitCompleted;

        RefreshForceCommand = new AsyncRelayCommand(() => RefreshCurrentViewAsync(forceRefresh: true));
        AutostartCommand = new AsyncRelayCommand(RunAutostartAsync, () => !AutostartBusy);
        StartBrokerCommand = new AsyncRelayCommand(StartBrokerAsync, () => CanStartBroker);
        StopBrokerCommand = new AsyncRelayCommand(StopBrokerAsync, () => CanStopBroker);
        RestartBrokerCommand = new AsyncRelayCommand(RestartBrokerAsync, () => CanRestartBroker);
        AdoptBrokerCommand = new AsyncRelayCommand(AdoptExternalAsync, () => CanAdoptExternal);
        RecoverStaleLockCommand = new AsyncRelayCommand(RecoverStaleLockAsync, () => CanRecoverStaleLock);
        ProbeMcpCommand = new AsyncRelayCommand(ProbeMcpAsync, () => !McpBusy);
        PauseMcpCommand = new AsyncRelayCommand(PauseMcpAsync, () => CanPauseMcp);
        ProbeExtensionCommand = new AsyncRelayCommand(ProbeExtensionAsync, () => !ExtensionBusy);
        PauseExtensionCommand = new AsyncRelayCommand(PauseExtensionAsync, () => CanPauseExtension);
        RunDiagnosticsCommand = new AsyncRelayCommand(RunDiagnosticsAsync, () => !DiagnosticsBusy);
        QuitGovernanceCommand = new AsyncRelayCommand(QuitGovernanceAsync, () => !QuitBusy);
    }

    public static OverallVerdict ComputeOverallStatus(ComponentsResponse? componentsData, EdgeNativeMessagingResponse? edgeStatus)
    {
        var broker = componentsData?.Components?.Broker;
        var mcp = componentsData?.Components?.Mcp;
        var ext = componentsData?.Components?.Extension;
        var flags = componentsData?.ManualStopFlags;

        if (broker is null) return new OverallVerdict("UNKNOWN", "unk", "Broker status unavailable.");
        if (broker.State is "RUNNING_SUPERVISED" or "ATTACHED_EXTERNAL")
        {
            var mcpPaused = (flags?.Mcp ?? false) || (mcp?.MonitoringPaused ?? false);
            var extPaused = (flags?.Extension ?? false) || (ext?.MonitoringPaused ?? false);
            var mcpReady = mcp is not null && mcp.State == "READY" && !mcpPaused;
            var extDisabled = ext is not null && (ext.State == "DISABLED_BY_OWNER" || ext.PetEnabled == false);
            var extReady = ext is not null && ext.State == "READY" && !extPaused && !extDisabled;

            if (mcpReady && extReady && (edgeStatus is null || edgeStatus.Status == "VERIFIED_OK"))
            {
                return new OverallVerdict(
                    "READY",
                    "ok",
                    "Broker, MCP Bridge, and PET Extension Host are healthy. External Antigravity Desktop and Edge Extension remain UNKNOWN.");
            }
            if (extDisabled)
            {
                return new OverallVerdict(
                    "DEGRADED",
                    "warn",
                    "Broker is running, but PET access is DISABLED_BY_OWNER. External Antigravity Desktop and Edge Extension remain UNKNOWN.");
            }
            if (mcpPaused || extPaused)
            {
                var pausedNames = new List<string>();
                if (mcpPaused) pausedNames.Add("MCP Bridge");
                if (extPaused) pausedNames.Add("Extension Bridge");
                var otherDegraded = (!mcpPaused && !mcpReady) || (!extPaused && !extReady);
                return new OverallVerdict(
                    otherDegraded ? "DEGRADED" : "PAUSED_IN_SESSION",
                    "warn",
                    $"Broker is running; {string.Join(" and ", pausedNames)} readiness monitoring is paused for this session. External Antigravity Desktop and Edge Extension remain UNKNOWN.");
            }
            if (flags?.Broker == true)
            {
                return new OverallVerdict("PAUSED_IN_SESSION", "warn", "Broker manually stopped in current session.");
            }
            return new OverallVerdict("DEGRADED", "warn", "Broker is running; review Services & Integrations or Diagnostics for integration status.");
        }
        if (broker.State == "STOPPED")
        {
            return new OverallVerdict(
                flags?.Broker == true ? "PAUSED_IN_SESSION" : "STOPPED",
                "warn",
                flags?.Broker == true ? "Broker manually stopped in this session." : "Governance Broker is stopped.");
        }
        return new OverallVerdict(
            broker.State ?? "ERROR",
            "err",
            broker.RecoveryGuidance ?? broker.LastError?.Message ?? "Broker requires attention.");
    }

    public Task SwitchViewAsync(ConsoleViewSection section, bool triggerBackgroundRefresh = true)
    {
        if (HasQuit) return Task.CompletedTask;
        ActiveView = section;
        (ViewTitle, ViewSubtitle) = section switch
        {
            ConsoleViewSection.Overview => ("Overview", "System health, active integrations, and required Owner actions"),
            ConsoleViewSection.Services => ("Services & Integrations", "Lifecycle controls for Broker, PET Extension Bridge, and MCP Bridge"),
            ConsoleViewSection.Activity => ("Activity", "Live task queue and audited Event Foundation timeline"),
            ConsoleViewSection.Security => ("Security & Credentials", "Windows DPAPI role credentials, NTFS ACL health, and session boundaries"),
            ConsoleViewSection.Diagnostics => ("Diagnostics & Recovery", "Connectivity layers, Native Messaging inspection, and recovery tools"),
            _ => ("Overview", string.Empty)
        };
        // Synchronous UI state refresh from cached ViewModel data happens immediately above.
        return triggerBackgroundRefresh ? RefreshCurrentViewAsync(forceRefresh: false) : Task.CompletedTask;
    }

    public async Task RefreshCurrentViewAsync(bool forceRefresh = false)
    {
        if (HasQuit) return;
        var seq = ++_refreshSeq;
        try
        {
            var ovTask = _api.GetOverviewAsync(forceRefresh);
            var compTask = _api.GetComponentsStatusAsync(forceRefresh);
            var edgeTask = _api.GetEdgeNativeMessagingStatusAsync(forceRefresh);
            await Task.WhenAll(ovTask, compTask, edgeTask).ConfigureAwait(false);
            if (seq != _refreshSeq) return;

            var overview = ovTask.Result;
            var components = compTask.Result;
            var edge = edgeTask.Result;

            CredentialsStatusResponse? creds = _credsStatus;
            try { creds = await _api.GetCredentialsStatusAsync(forceRefresh).ConfigureAwait(false); } catch { }
            if (seq != _refreshSeq) return;

            IsAuthenticated = true;
            _overview = overview;
            _components = components;
            _edgeStatus = edge;
            _credsStatus = creds;
            BannerMessage = string.Empty;
            BannerIsError = false;
            BrokerTarget = overview.BrokerTarget ?? "127.0.0.1:5761";
            LastPollText = $"Updated {DateTime.Now:HH:mm:ss}";
            UpdateDerivedOverviewAndTelemetry();

            if (ActiveView == ConsoleViewSection.Overview)
            {
                try { _tasks = await _api.GetTasksAsync().ConfigureAwait(false); } catch { }
                try { _events = await _api.GetEventsAsync(0, 25).ConfigureAwait(false); } catch { }
                if (seq != _refreshSeq) return;
                ApplyActivityFilters();
            }
            else if (ActiveView == ConsoleViewSection.Services)
            {
                var bTask = _api.GetBrokerStatusAsync(forceRefresh);
                var cTask = _api.GetConnectionsAsync();
                var pTask = _api.GetPetStatusAsync(forceRefresh);
                await Task.WhenAll(bTask, cTask, pTask).ConfigureAwait(false);
                if (seq != _refreshSeq) return;
                _brokerStatus = bTask.Result;
                _connections = cTask.Result;
                _petStatus = pTask.Result;
                UpdateWebhooks();
            }
            else if (ActiveView == ConsoleViewSection.Activity)
            {
                var tTask = _api.GetTasksAsync();
                var eTask = _api.GetEventsAsync(0, 100);
                await Task.WhenAll(tTask, eTask).ConfigureAwait(false);
                if (seq != _refreshSeq) return;
                _tasks = tTask.Result;
                _events = eTask.Result;
                ApplyActivityFilters();
            }
            else if (ActiveView == ConsoleViewSection.Security)
            {
                UpdateCredentialRoles();
            }
            else if (ActiveView == ConsoleViewSection.Diagnostics)
            {
                _brokerStatus = await _api.GetBrokerStatusAsync(forceRefresh).ConfigureAwait(false);
            }

            NotifyAllDerived();
        }
        catch (GovernanceApiException ex) when (ex.StatusCode == 401)
        {
            IsAuthenticated = false;
            AuthFallbackMessage = "Owner session locked. Enter a single-use Named Pipe bootstrap code to unlock.";
        }
        catch (Exception ex)
        {
            BannerMessage = ex.Message;
            BannerIsError = true;
        }
    }

    public async Task<bool> UnlockWithBootstrapCodeAsync(string code)
    {
        try
        {
            var ok = await _api.TryManualBootstrapAsync(code).ConfigureAwait(false);
            if (ok)
            {
                IsAuthenticated = true;
                AuthFallbackMessage = string.Empty;
                await RefreshCurrentViewAsync(forceRefresh: true).ConfigureAwait(false);
            }
            return ok;
        }
        catch (Exception ex)
        {
            AuthFallbackMessage = ex.Message;
            return false;
        }
    }

    public void CopyTelemetry()
    {
        _clipboard.SetText(TelemetryJson);
        ToastMessage = "Bridge telemetry copied to clipboard.";
    }

    public void ToggleTheme()
    {
        IsDarkTheme = !IsDarkTheme;
        _onThemeChanged?.Invoke(IsDarkTheme);
    }

    public IReadOnlyList<CommandPaletteItem> GetCommandPaletteItems() =>
    [
        new("nav-overview", "Go to Overview", "View", () => SwitchViewAsync(ConsoleViewSection.Overview)),
        new("nav-services", "Go to Services & Integrations", "View", () => SwitchViewAsync(ConsoleViewSection.Services)),
        new("nav-activity", "Go to Activity (Tasks & Events)", "View", () => SwitchViewAsync(ConsoleViewSection.Activity)),
        new("nav-security", "Go to Security & Credentials", "View", () => SwitchViewAsync(ConsoleViewSection.Security)),
        new("nav-diagnostics", "Go to Diagnostics & Recovery", "View", () => SwitchViewAsync(ConsoleViewSection.Diagnostics)),
        new("act-refresh", "Refresh All Status", "Action", () => RefreshCurrentViewAsync(forceRefresh: true)),
        new("act-autostart", "Run Auto-start All", "Lifecycle", RunAutostartAsync),
        new("act-probe-mcp", "Probe MCP Bridge", "Probe", ProbeMcpAsync),
        new("act-probe-ext", "Probe Extension Host (PET)", "Probe", ProbeExtensionAsync),
        new("act-diag", "Run Full Diagnostics", "Diagnostics", RunDiagnosticsAsync),
        new("act-theme", IsDarkTheme ? "Switch to Light Theme" : "Switch to Dark Theme", "Appearance", () => { ToggleTheme(); return Task.CompletedTask; }),
        new("act-quit", "Quit Governance Owner Console", "Session", QuitGovernanceAsync),
    ];

    private async Task RunAutostartAsync()
    {
        if (AutostartBusy) return;
        AutostartBusy = true;
        try { await ExecuteActionAsync(() => _api.RunAutostartAsync(), "Auto-start All completed.").ConfigureAwait(false); }
        finally { AutostartBusy = false; }
    }

    private async Task StartBrokerAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Start Governance Broker", "Start the supervised Governance Broker process on 127.0.0.1:5761 using the Owner DPAPI credential.", "Reversible: Yes. Clears session manual-stop flag.", "Start Broker").ConfigureAwait(false))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.StartBrokerAsync(), "Broker started.").ConfigureAwait(false); }
        finally { BrokerBusy = false; }
    }

    private async Task StopBrokerAsync()
    {
        if (BrokerBusy) return;
        var isExternal = BrokerStateLabel == "ATTACHED_EXTERNAL";
        if (!await _confirm.ConfirmAsync(
            isExternal ? "Stop Externally Owned Broker?" : "Stop Governance Broker?",
            isExternal ? "This Broker was started externally. Stopping it disconnects all active clients." : "Stopping Governance Broker disconnects all clients and sets the session manual-stop flag.",
            "Reversible: Yes (Start Broker remains available).",
            isExternal ? "Stop External Broker" : "Stop Broker",
            danger: true).ConfigureAwait(false))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.StopBrokerAsync(isExternal), "Broker stopped.").ConfigureAwait(false); }
        finally { BrokerBusy = false; }
    }

    private async Task RestartBrokerAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Restart Governance Broker?", "Gracefully stop and relaunch the supervised Broker process. Persisted tasks, events, and PET policy remain intact.", "Brief interruption while Broker restarts.", "Restart Broker").ConfigureAwait(false))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.RestartBrokerAsync(), "Broker restarted.").ConfigureAwait(false); }
        finally { BrokerBusy = false; }
    }

    private async Task AdoptExternalAsync()
    {
        if (BrokerBusy) return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.AdoptExternalBrokerAsync(), "External Broker verified.").ConfigureAwait(false); }
        finally { BrokerBusy = false; }
    }

    private async Task RecoverStaleLockAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Recover Stale Broker Lock?", "Verify the recorded lock PID no longer exists and archive the stale .broker.lock file.", "Fails closed if a live process is still detected.", "Recover Stale Lock", danger: true).ConfigureAwait(false))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.RecoverStaleLockAsync(), "Stale lock recovered.").ConfigureAwait(false); }
        finally { BrokerBusy = false; }
    }

    private async Task ProbeMcpAsync()
    {
        if (McpBusy) return;
        McpBusy = true;
        try { await ExecuteActionAsync(() => _api.ProbeMcpAsync(), "MCP Bridge probe completed.").ConfigureAwait(false); }
        finally { McpBusy = false; }
    }

    private async Task PauseMcpAsync()
    {
        if (McpBusy) return;
        if (!await _confirm.ConfirmAsync("Pause MCP Monitoring?", "Pauses MCP readiness probes in this session only. Does NOT affect Antigravity Desktop.", "Reversible: Click Probe MCP to resume.", "Pause Monitoring").ConfigureAwait(false))
            return;
        McpBusy = true;
        try { await ExecuteActionAsync(() => _api.PauseMcpMonitoringAsync(), "MCP monitoring paused.").ConfigureAwait(false); }
        finally { McpBusy = false; }
    }

    private async Task ProbeExtensionAsync()
    {
        if (ExtensionBusy) return;
        ExtensionBusy = true;
        try { await ExecuteActionAsync(() => _api.ProbeExtensionAsync(), "Extension Host probe completed.").ConfigureAwait(false); }
        finally { ExtensionBusy = false; }
    }

    private async Task PauseExtensionAsync()
    {
        if (ExtensionBusy) return;
        if (!await _confirm.ConfirmAsync("Pause Extension Monitoring?", "Pauses periodic Host readiness probes in this session only. Does NOT disable PET on Broker or stop Edge Extension.", "Reversible: Click Probe Host to resume.", "Pause Monitoring").ConfigureAwait(false))
            return;
        ExtensionBusy = true;
        try { await ExecuteActionAsync(() => _api.PauseExtensionMonitoringAsync(), "Extension monitoring paused.").ConfigureAwait(false); }
        finally { ExtensionBusy = false; }
    }

    private async Task RunDiagnosticsAsync()
    {
        if (DiagnosticsBusy) return;
        DiagnosticsBusy = true;
        try
        {
            _diagnosticsRun = await _api.RunDiagnosticsAsync().ConfigureAwait(false);
            DiagnosticChecks.Clear();
            foreach (var chk in _diagnosticsRun.Checks) DiagnosticChecks.Add(chk);
            ToastMessage = "Diagnostics run completed.";
            await RefreshCurrentViewAsync(forceRefresh: true).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            BannerMessage = ex.Message;
            BannerIsError = true;
        }
        finally { DiagnosticsBusy = false; }
    }

    private async Task QuitGovernanceAsync()
    {
        if (HasQuit || QuitBusy) return;
        if (!await _confirm.ConfirmAsync("Quit Governance Owner Console?", "Shuts down the Owner Console, Desktop Host, and Companion. Governance Broker (if running) continues running independently.", "Reversible: Relaunch Governance from the Desktop or Start Menu shortcut.", "Quit Governance", danger: true).ConfigureAwait(false))
            return;
        QuitBusy = true;
        try
        {
            var res = await _api.QuitGovernanceAsync().ConfigureAwait(false);
            HasQuit = true;
            QuitMessage = res.Message ?? "Owner Console shut down cleanly. Governance Broker remains running.";
            _onQuitCompleted?.Invoke();
        }
        catch (Exception ex)
        {
            BannerMessage = ex.Message;
            BannerIsError = true;
        }
        finally { QuitBusy = false; }
    }

    private async Task ExecuteActionAsync(Func<Task<ActionResultResponse>> action, string successMsg)
    {
        try
        {
            var res = await action().ConfigureAwait(false);
            if (!res.Ok)
            {
                BannerMessage = res.Error ?? "Operation failed.";
                BannerIsError = true;
            }
            else
            {
                BannerMessage = string.Empty;
                BannerIsError = false;
                ToastMessage = successMsg;
            }
        }
        catch (Exception ex)
        {
            BannerMessage = ex.Message;
            BannerIsError = true;
        }
        finally
        {
            if (!HasQuit) await RefreshCurrentViewAsync(forceRefresh: true).ConfigureAwait(false);
        }
    }

    private void UpdateDerivedOverviewAndTelemetry()
    {
        OverallVerdict = ComputeOverallStatus(_components, _edgeStatus);
        var b = _components?.Components?.Broker;
        EnginePillText = b is null
            ? "Engine: Checking..."
            : b.HealthVerified && b.State is "RUNNING_SUPERVISED" or "ATTACHED_EXTERNAL"
                ? $"Broker Running ({b.Pid?.ToString() ?? "OK"})"
                : b.State == "STOPPED" ? "Broker Stopped" : $"Broker: {b.State}";

        Warnings.Clear();
        if (_overview?.Warnings is not null)
        {
            foreach (var w in _overview.Warnings) Warnings.Add(w);
        }
        if (_edgeStatus is not null && !string.IsNullOrWhiteSpace(_edgeStatus.Status) && _edgeStatus.Status != "VERIFIED_OK")
        {
            Warnings.Add($"Edge Native Messaging requires attention ({_edgeStatus.Status}).");
        }
        if (b?.LastError?.Message is { Length: > 0 } errMsg)
        {
            Warnings.Add($"Broker error: {errMsg}");
        }

        TelemetryJson = JsonSerializer.Serialize(new
        {
            mcp = _components?.Components?.Mcp,
            extension = _components?.Components?.Extension,
            missingInterfaces = _overview?.MissingInterfaces ?? new List<string>()
        }, new JsonSerializerOptions { WriteIndented = true });
    }

    private void ApplyActivityFilters()
    {
        FilteredTasks.Clear();
        if (_tasks?.Tasks is not null)
        {
            foreach (var t in _tasks.Tasks)
            {
                if (TaskStateFilter == "ALL" || string.Equals(t.State, TaskStateFilter, StringComparison.OrdinalIgnoreCase))
                    FilteredTasks.Add(t);
            }
        }
        FilteredEvents.Clear();
        if (_events?.Events is not null)
        {
            var q = EventSearch.Trim();
            foreach (var ev in _events.Events)
            {
                if (string.IsNullOrEmpty(q) ||
                    (ev.EventType?.Contains(q, StringComparison.OrdinalIgnoreCase) ?? false) ||
                    (ev.Summary?.Contains(q, StringComparison.OrdinalIgnoreCase) ?? false) ||
                    (ev.CorrelationId?.Contains(q, StringComparison.OrdinalIgnoreCase) ?? false))
                {
                    FilteredEvents.Add(ev);
                }
            }
        }
        OnPropertyChanged(nameof(ActivitySummaryLabel));
    }

    private void UpdateCredentialRoles()
    {
        CredentialRoles.Clear();
        if (_credsStatus?.Roles is null) return;
        foreach (var role in new[] { "owner", "worker", "pet" })
        {
            if (_credsStatus.Roles.TryGetValue(role, out var info)) CredentialRoles.Add(info);
        }
    }

    private void UpdateWebhooks()
    {
        WebhookConnections.Clear();
        if (_connections?.Connections is null) return;
        foreach (var c in _connections.Connections)
        {
            if (c.Component?.StartsWith("Webhook Consumer", StringComparison.Ordinal) == true)
                WebhookConnections.Add(c);
        }
    }

    private void NotifyAllDerived()
    {
        OnPropertyChanged(nameof(Overview));
        OnPropertyChanged(nameof(Components));
        OnPropertyChanged(nameof(BrokerStatus));
        OnPropertyChanged(nameof(EdgeStatus));
        OnPropertyChanged(nameof(PetStatus));
        OnPropertyChanged(nameof(BrokerRowSummary));
        OnPropertyChanged(nameof(BrokerStateLabel));
        OnPropertyChanged(nameof(BrokerOwnershipLabel));
        OnPropertyChanged(nameof(BrokerPidLabel));
        OnPropertyChanged(nameof(BrokerSessionPolicyLabel));
        OnPropertyChanged(nameof(BrokerLastOpLabel));
        OnPropertyChanged(nameof(BrokerLastErrorLabel));
        OnPropertyChanged(nameof(PetPolicyLabel));
        OnPropertyChanged(nameof(PetRowSummary));
        OnPropertyChanged(nameof(ExtensionStateLabel));
        OnPropertyChanged(nameof(ExtensionHostProbeLabel));
        OnPropertyChanged(nameof(ExtensionAttachmentLabel));
        OnPropertyChanged(nameof(EdgeNmStatusLabel));
        OnPropertyChanged(nameof(EdgeNmDetailLabel));
        OnPropertyChanged(nameof(EdgeNmAllowedIdsLabel));
        OnPropertyChanged(nameof(McpStateLabel));
        OnPropertyChanged(nameof(McpRowSummary));
        OnPropertyChanged(nameof(AntigravityStateLabel));
        OnPropertyChanged(nameof(ShowStartGovernanceOverview));
        NotifyCanExecute();
    }

    private void NotifyCanExecute()
    {
        OnPropertyChanged(nameof(CanStartBroker));
        OnPropertyChanged(nameof(CanStopBroker));
        OnPropertyChanged(nameof(CanRestartBroker));
        OnPropertyChanged(nameof(CanAdoptExternal));
        OnPropertyChanged(nameof(CanRecoverStaleLock));
        OnPropertyChanged(nameof(CanPauseMcp));
        OnPropertyChanged(nameof(CanPauseExtension));
        OnPropertyChanged(nameof(ShowStartGovernanceOverview));
        AutostartCommand.RaiseCanExecuteChanged();
        StartBrokerCommand.RaiseCanExecuteChanged();
        StopBrokerCommand.RaiseCanExecuteChanged();
        RestartBrokerCommand.RaiseCanExecuteChanged();
        AdoptBrokerCommand.RaiseCanExecuteChanged();
        RecoverStaleLockCommand.RaiseCanExecuteChanged();
        ProbeMcpCommand.RaiseCanExecuteChanged();
        PauseMcpCommand.RaiseCanExecuteChanged();
        ProbeExtensionCommand.RaiseCanExecuteChanged();
        PauseExtensionCommand.RaiseCanExecuteChanged();
        RunDiagnosticsCommand.RaiseCanExecuteChanged();
        QuitGovernanceCommand.RaiseCanExecuteChanged();
    }

    private bool SetField<T>(ref T field, T value, [CallerMemberName] string? prop = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value;
        OnPropertyChanged(prop);
        return true;
    }

    private void OnPropertyChanged([CallerMemberName] string? prop = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(prop));
}

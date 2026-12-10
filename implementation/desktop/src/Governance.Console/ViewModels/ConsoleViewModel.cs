using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Windows.Input;
using Governance.Client;
using Governance.Console.Services;

namespace Governance.Console.ViewModels;

public enum ConsoleViewSection
{
    Home,
    Pet,
    BrowserExtensions,
    Activity,
    Settings,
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

public sealed record ConsoleStateSnapshot(
    OverviewResponse? Overview,
    ComponentsResponse? Components,
    BrokerStatusResponse? BrokerStatus,
    EdgeNativeMessagingResponse? EdgeStatus,
    CredentialsStatusResponse? CredsStatus,
    ConnectionsResponse? Connections,
    PetStatusResponse? PetStatus,
    BrowserExtensionsStatusResponse? BrowserExtensionsStatus,
    TasksResponse? Tasks,
    EventsResponse? Events,
    OverallVerdict Verdict,
    string EnginePillText,
    string LastPollText);

public sealed class BrowserCardViewModel
{
    public string BrowserId { get; }
    public string DisplayName { get; }
    public bool Installed { get; }
    public string PairingState { get; }
    public bool Paired { get; }
    public bool Connected { get; }
    public string BadgeLabel { get; }
    public string BadgeTone { get; }
    public string InstalledLabel { get; }
    public string PairingLabel { get; }
    public string ConnectionLabel { get; }
    public string IntegrationLabel { get; }
    public string LastConnectedLabel { get; }
    public string GuidanceText { get; }
    public bool ShowConnect { get; }
    public bool ShowCancelPairing { get; }
    public bool ShowReconnectRecovery { get; }
    public bool ShowForget { get; }
    public ICommand ConnectCommand { get; }
    public ICommand CancelPairingCommand { get; }
    public ICommand ReconnectRecoveryCommand { get; }
    public ICommand ForgetBrowserCommand { get; }

    public BrowserCardViewModel(
        BrowserIntegrationInfo info,
        bool? policyEnabled,
        ICommand connectCommand,
        ICommand cancelPairingCommand,
        ICommand reconnectRecoveryCommand,
        ICommand forgetBrowserCommand)
    {
        BrowserId = info.BrowserId ?? string.Empty;
        DisplayName = info.DisplayName ?? BrowserId;
        Installed = info.Installed;
        PairingState = info.PairingState ?? "UNPAIRED";
        Paired = info.Paired;
        Connected = info.Connected;

        InstalledLabel = Installed ? "Installed" : "Not Installed";
        PairingLabel = PairingState switch
        {
            "PAIRED_CONNECTED" or "PAIRED_OFFLINE" or "PAIRED_CONNECTING" => "Paired",
            "PAIRING_PENDING" => "Pairing...",
            "REPAIR_REQUIRED" => "Repair Needed",
            "PAIRING_INVALID" => "Invalid",
            _ => "Unpaired"
        };
        ConnectionLabel = PairingState switch
        {
            "PAIRED_CONNECTED" => "Connected",
            "PAIRED_CONNECTING" => "Connecting...",
            "PAIRED_OFFLINE" => "Offline",
            _ => "Not Connected"
        };
        var effectivePolicy = info.IntegrationEnabled ?? policyEnabled;
        IntegrationLabel = effectivePolicy switch
        {
            true => "Enabled",
            false => "Disabled",
            _ => "Unavailable"
        };
        LastConnectedLabel = FormatTimestamp(info.LastConnectedAt);

        (BadgeLabel, BadgeTone) = PairingState switch
        {
            "PAIRED_CONNECTED" => effectivePolicy == false ? ("Paired · Disabled", "warn") : ("Connected", "ok"),
            "PAIRED_CONNECTING" => ("Connecting...", "muted"),
            "PAIRED_OFFLINE" => ("Paired · Offline", "muted"),
            "PAIRING_PENDING" => ("Waiting to Pair...", "warn"),
            "REPAIR_REQUIRED" => ("Repair Needed", "warn"),
            "PAIRING_INVALID" => ("Pairing Invalid", "err"),
            _ => Installed ? ("Not Paired", "muted") : ("Not Installed", "muted")
        };

        GuidanceText = PairingState switch
        {
            "PAIRING_PENDING" => info.RecoveryGuidance ?? $"Open {DisplayName} with the Governance extension installed to finish pairing.",
            "REPAIR_REQUIRED" or "PAIRING_INVALID" => info.RecoveryGuidance ?? $"Click Reconnect to repair {DisplayName} integration.",
            "PAIRED_CONNECTED" => effectivePolicy == false
                ? "Browser Extensions are turned off. Your pairing is preserved and will resume when turned back on."
                : $"{DisplayName} is paired and connected.",
            "PAIRED_OFFLINE" => $"{DisplayName} is paired. It reconnects automatically whenever the browser is open.",
            _ => Installed
                ? $"{info.InstallGuidance} Then click Connect."
                : $"{DisplayName} was not detected on this PC. {info.InstallGuidance}"
        };

        ShowConnect = Installed && PairingState == "UNPAIRED";
        ShowCancelPairing = PairingState == "PAIRING_PENDING";
        ShowReconnectRecovery = PairingState is "REPAIR_REQUIRED" or "PAIRING_INVALID";
        ShowForget = Paired || PairingState == "PAIRING_INVALID";

        ConnectCommand = connectCommand;
        CancelPairingCommand = cancelPairingCommand;
        ReconnectRecoveryCommand = reconnectRecoveryCommand;
        ForgetBrowserCommand = forgetBrowserCommand;
    }

    private static string FormatTimestamp(string? iso)
    {
        if (string.IsNullOrWhiteSpace(iso)) return "Never";
        return DateTimeOffset.TryParse(iso, out var dto)
            ? dto.LocalDateTime.ToString("g")
            : "Recently";
    }
}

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
    private readonly IUiDispatcher _dispatcher;
    private readonly IConsolePreferencesStore _prefsStore;
    private readonly Action<bool>? _onThemeChanged;
    private readonly Action? _onQuitCompleted;

    private ConsoleViewSection _activeView = ConsoleViewSection.Home;
    private bool _isDarkTheme = true;
    private bool _isAuthenticated;
    private bool _hasQuit;
    private bool _isTelemetryExpanded;
    private int _activeActivityTab; // 0 = Tasks, 1 = Recent Activity
    private int _refreshSeq;
    private CancellationTokenSource? _toastCts;
    private CancellationTokenSource? _pairingPollCts;

    private string _viewTitle = "Home";
    private string _viewSubtitle = "Governance status, active features, and recent activity";
    private string _brokerTarget = "127.0.0.1:5761";
    private string _lastPollText = "Checking status...";
    private string _bannerMessage = string.Empty;
    private bool _bannerIsError;
    private string _toastMessage = string.Empty;
    private string _enginePillText = "Governance: Checking...";
    private string _quitMessage = string.Empty;
    private string _authFallbackMessage = string.Empty;
    private string _taskStateFilter = "ALL";
    private string _eventSearch = string.Empty;
    private string _telemetryJson = "{}";

    private bool _brokerBusy;
    private bool _mcpBusy;
    private bool _extensionBusy;
    private bool _petToggleBusy;
    private bool _extensionToggleBusy;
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
    private BrowserExtensionsStatusResponse? _browserExtensionsStatus;
    private TasksResponse? _tasks;
    private EventsResponse? _events;
    private DiagnosticsRunResponse? _diagnosticsRun;
    private OverallVerdict _overallVerdict = new("Checking...", "muted", "Checking Governance availability.");

    public event PropertyChangedEventHandler? PropertyChanged;

    public ObservableCollection<string> Warnings { get; } = new();
    public ObservableCollection<TaskRecord> FilteredTasks { get; } = new();
    public ObservableCollection<EventRecord> FilteredEvents { get; } = new();
    public ObservableCollection<CredentialRoleInfo> CredentialRoles { get; } = new();
    public ObservableCollection<DiagnosticCheckRecord> DiagnosticChecks { get; } = new();
    public ObservableCollection<ConnectionRecord> WebhookConnections { get; } = new();
    public ObservableCollection<BrowserCardViewModel> BrowserCards { get; } = new();

    public ConsoleViewSection ActiveView
    {
        get => _activeView;
        private set
        {
            if (SetField(ref _activeView, value))
            {
                OnPropertyChanged(nameof(IsHomeView));
                OnPropertyChanged(nameof(IsPetView));
                OnPropertyChanged(nameof(IsBrowserExtensionsView));
                OnPropertyChanged(nameof(IsActivityView));
                OnPropertyChanged(nameof(IsSettingsView));
                OnPropertyChanged(nameof(IsDiagnosticsView));
            }
        }
    }

    public bool IsHomeView => ActiveView == ConsoleViewSection.Home;
    public bool IsPetView => ActiveView == ConsoleViewSection.Pet;
    public bool IsBrowserExtensionsView => ActiveView == ConsoleViewSection.BrowserExtensions;
    public bool IsActivityView => ActiveView == ConsoleViewSection.Activity;
    public bool IsSettingsView => ActiveView == ConsoleViewSection.Settings;
    public bool IsDiagnosticsView => ActiveView == ConsoleViewSection.Diagnostics;

    public bool IsDarkTheme
    {
        get => _isDarkTheme;
        private set
        {
            if (SetField(ref _isDarkTheme, value))
            {
                OnPropertyChanged(nameof(ThemeToggleLabel));
                OnPropertyChanged(nameof(ThemeDisplayLabel));
            }
        }
    }

    public string ThemeToggleLabel => IsDarkTheme ? "Light Mode" : "Dark Mode";
    public string ThemeDisplayLabel => IsDarkTheme ? "Dark" : "Light";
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
    public string TaskStateFilter { get => _taskStateFilter; set { if (SetField(ref _taskStateFilter, value)) ApplyActivityFilters(); } }
    public string EventSearch { get => _eventSearch; set { if (SetField(ref _eventSearch, value)) ApplyActivityFilters(); } }
    public string TelemetryJson { get => _telemetryJson; private set => SetField(ref _telemetryJson, value); }

    public bool BrokerBusy { get => _brokerBusy; private set { if (SetField(ref _brokerBusy, value)) NotifyCanExecute(); } }
    public bool McpBusy { get => _mcpBusy; private set { if (SetField(ref _mcpBusy, value)) NotifyCanExecute(); } }
    public bool ExtensionBusy { get => _extensionBusy; private set { if (SetField(ref _extensionBusy, value)) NotifyCanExecute(); } }
    public bool PetToggleBusy { get => _petToggleBusy; private set { if (SetField(ref _petToggleBusy, value)) NotifyCanExecute(); } }
    public bool ExtensionToggleBusy { get => _extensionToggleBusy; private set { if (SetField(ref _extensionToggleBusy, value)) NotifyCanExecute(); } }
    public bool AutostartBusy { get => _autostartBusy; private set { if (SetField(ref _autostartBusy, value)) NotifyCanExecute(); } }
    public bool DiagnosticsBusy { get => _diagnosticsBusy; private set { if (SetField(ref _diagnosticsBusy, value)) NotifyCanExecute(); } }
    public bool QuitBusy { get => _quitBusy; private set { if (SetField(ref _quitBusy, value)) NotifyCanExecute(); } }

    public OverallVerdict OverallVerdict { get => _overallVerdict; private set => SetField(ref _overallVerdict, value); }
    public OverviewResponse? Overview => _overview;
    public ComponentsResponse? Components => _components;
    public BrokerStatusResponse? BrokerStatus => _brokerStatus;
    public EdgeNativeMessagingResponse? EdgeStatus => _edgeStatus;
    public PetStatusResponse? PetStatus => _petStatus;
    public BrowserExtensionsStatusResponse? BrowserExtensionsStatus => _browserExtensionsStatus;

    // Consumer-friendly derived properties (zero raw infrastructure jargon on ordinary screens)
    public bool IsPetEnabled =>
        _petStatus?.Policy?.PetEnabled
        ?? _components?.Policies?.Pet?.PetEnabled
        ?? _components?.Components?.Extension?.PetEnabled
        ?? false;

    public bool IsPetPolicyKnown =>
        (_petStatus?.Policy?.Authoritative == true && _petStatus.Policy.PetEnabled.HasValue)
        || (_components?.Policies?.Pet?.Authoritative == true && _components.Policies.Pet.PetEnabled.HasValue)
        || (_components?.Components?.Extension?.PetPolicyAuthoritative == true && _components.Components.Extension.PetEnabled.HasValue);

    public string PetConsumerStatusLabel => !IsPetPolicyKnown
        ? "Unavailable"
        : (IsPetEnabled ? "Enabled" : "Disabled");

    public string PetConsumerSummary => !IsPetPolicyKnown
        ? "Start Governance to view or change PET status."
        : (IsPetEnabled
            ? "PET is enabled and ready for authorized read-only companion requests."
            : "PET is turned off. Existing credentials and settings remain safely preserved.");

    public bool IsBrowserExtensionsEnabled =>
        _browserExtensionsStatus?.Policy?.BrowserExtensionEnabled
        ?? _components?.Policies?.Extension?.BrowserExtensionEnabled
        ?? _components?.Components?.Extension?.BrowserExtensionEnabled
        ?? false;

    public bool IsBrowserExtensionsPolicyKnown =>
        (_browserExtensionsStatus?.Policy?.Authoritative == true && _browserExtensionsStatus.Policy.BrowserExtensionEnabled.HasValue)
        || (_components?.Policies?.Extension?.Authoritative == true && _components.Policies.Extension.BrowserExtensionEnabled.HasValue)
        || (_components?.Components?.Extension?.ExtensionPolicyAuthoritative == true && _components.Components.Extension.BrowserExtensionEnabled.HasValue);

    public string BrowserExtensionsConsumerStatusLabel => !IsBrowserExtensionsPolicyKnown
        ? "Unavailable"
        : (IsBrowserExtensionsEnabled ? "Enabled" : "Disabled");

    public string EdgeIntegrationStatusLabel
    {
        get
        {
            if (_edgeStatus is null) return "Checking...";
            if (_edgeStatus.Status != "VERIFIED_OK") return "Setup Needed";
            if (!IsBrowserExtensionsPolicyKnown) return "Installed (Offline)";
            if (!IsBrowserExtensionsEnabled) return "Disabled";
            return _components?.Components?.Extension?.State == "READY" ? "Ready" : "Installed";
        }
    }

    public string EdgeIntegrationDetailLabel
    {
        get
        {
            if (IsBrowserExtensionsPolicyKnown && !IsBrowserExtensionsEnabled)
            {
                return "Browser Extensions are turned off. Existing browser pairings are preserved.";
            }
            if (BrowserCards.Count > 0)
            {
                var connected = BrowserCards.Count(b => b.Connected);
                var paired = BrowserCards.Count(b => b.Paired);
                if (connected > 0) return $"{connected} connected · {paired} paired browser(s)";
                if (paired > 0) return $"{paired} paired browser(s) · reconnects automatically when open";
                return "No browsers paired yet. Open Manage Browsers to connect Edge, Chrome, Opera GX, or Firefox.";
            }
            return _edgeStatus?.Status == "VERIFIED_OK"
                ? "Microsoft Edge extension bridge is configured and ready when the browser is open."
                : "Open Manage Browsers to pair Edge, Chrome, Opera GX, or Firefox.";
        }
    }

    public string GovernanceServiceConsumerLabel => _components?.Components?.Broker is { } b
        ? (b.HealthVerified && b.State is "RUNNING_SUPERVISED" or "ATTACHED_EXTERNAL"
            ? "Running"
            : b.State == "STOPPED" ? "Stopped" : "Needs Attention")
        : "Unavailable";

    public string ActivitySummaryLabel =>
        $"{_tasks?.Tasks.Count(t => t.State is "RUNNING" or "QUEUED" or "AWAITING_APPROVAL") ?? 0} active tasks · {_events?.Events.Count ?? 0} recent updates";

    public bool ShowStartGovernanceOverview => !AutostartBusy && (_components?.Components?.Broker?.State is "STOPPED" or null);

    // Advanced Diagnostics technical properties (kept strictly in Advanced Diagnostics view)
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

    public string PetPolicyLabel => !IsPetPolicyKnown ? "UNKNOWN" : (IsPetEnabled ? "ENABLED" : "DISABLED_BY_OWNER");
    public string ExtensionPolicyLabel => !IsBrowserExtensionsPolicyKnown ? "UNKNOWN" : (IsBrowserExtensionsEnabled ? "ENABLED" : "DISABLED_BY_OWNER");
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
    public bool CanTogglePet => !PetToggleBusy && IsAuthenticated && IsPetPolicyKnown;
    public bool CanToggleBrowserExtensions => !ExtensionToggleBusy && IsAuthenticated && IsBrowserExtensionsPolicyKnown;

    public AsyncRelayCommand RefreshForceCommand { get; }
    public AsyncRelayCommand AutostartCommand { get; }
    public AsyncRelayCommand TogglePetCommand { get; }
    public AsyncRelayCommand ToggleBrowserExtensionsCommand { get; }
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
        Action? onQuitCompleted = null,
        IUiDispatcher? dispatcher = null,
        IConsolePreferencesStore? prefsStore = null)
    {
        _api = api ?? throw new ArgumentNullException(nameof(api));
        _confirm = confirm ?? throw new ArgumentNullException(nameof(confirm));
        _clipboard = clipboard ?? throw new ArgumentNullException(nameof(clipboard));
        _dispatcher = dispatcher ?? new InlineUiDispatcher();
        _prefsStore = prefsStore ?? new ConsolePreferencesStore();
        _onThemeChanged = onThemeChanged;
        _onQuitCompleted = onQuitCompleted;

        var prefs = _prefsStore.Load();
        _isDarkTheme = prefs.IsDarkTheme;

        RefreshForceCommand = new AsyncRelayCommand(() => RefreshCurrentViewAsync(forceRefresh: true));
        AutostartCommand = new AsyncRelayCommand(RunAutostartAsync, () => !AutostartBusy);
        TogglePetCommand = new AsyncRelayCommand(TogglePetAsync, () => CanTogglePet);
        ToggleBrowserExtensionsCommand = new AsyncRelayCommand(ToggleBrowserExtensionsAsync, () => CanToggleBrowserExtensions);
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

    public static OverallVerdict ComputeOverallStatus(
        ComponentsResponse? componentsData,
        EdgeNativeMessagingResponse? edgeStatus,
        OverviewResponse? overviewData = null)
    {
        var broker = componentsData?.Components?.Broker;
        var mcp = componentsData?.Components?.Mcp;
        var ext = componentsData?.Components?.Extension;
        var flags = componentsData?.ManualStopFlags;

        if (broker is null)
        {
            return new OverallVerdict("Unavailable", "err", "Governance status is currently unavailable.");
        }

        var healthMismatch = overviewData is not null && overviewData.BrokerHealth is null;
        if (broker.State is "RUNNING_SUPERVISED" or "ATTACHED_EXTERNAL")
        {
            if (!broker.HealthVerified || healthMismatch)
            {
                return new OverallVerdict(
                    "Attention Needed",
                    "warn",
                    "Governance is running, but service health could not be verified.");
            }

            var mcpPaused = (flags?.Mcp ?? false) || (mcp?.MonitoringPaused ?? false);
            var extPaused = (flags?.Extension ?? false) || (ext?.MonitoringPaused ?? false);
            var mcpReady = mcp is not null && mcp.State == "READY" && !mcpPaused;
            var extDisabled = ext is not null && (ext.State == "DISABLED_BY_OWNER" || ext.BrowserExtensionEnabled == false);
            var extReady = ext is not null && ext.State == "READY" && !extPaused && !extDisabled;

            if (mcpReady && (extReady || extDisabled) && (edgeStatus is null || edgeStatus.Status == "VERIFIED_OK"))
            {
                return extDisabled
                    ? new OverallVerdict("Ready", "ok", "Governance is running. Browser Extensions are turned off.")
                    : new OverallVerdict("Ready", "ok", "Governance and active integrations are ready.");
            }

            if (mcpPaused || extPaused)
            {
                return new OverallVerdict(
                    "Paused",
                    "warn",
                    "Governance is running, with background health checks paused for this session.");
            }

            return new OverallVerdict(
                "Attention Needed",
                "warn",
                "Governance is running, but one or more integrations need attention.");
        }

        if (broker.State == "STOPPED")
        {
            return flags?.Broker == true
                ? new OverallVerdict("Paused", "warn", "Governance was stopped for this session.")
                : new OverallVerdict("Stopped", "warn", "Governance is currently stopped. Click Start Governance to begin.");
        }

        return new OverallVerdict(
            "Attention Needed",
            "err",
            broker.RecoveryGuidance ?? broker.LastError?.Message ?? "Governance requires attention.");
    }

    public Task SwitchViewAsync(ConsoleViewSection section, bool triggerBackgroundRefresh = true)
    {
        if (HasQuit) return Task.CompletedTask;
        ActiveView = section;
        (ViewTitle, ViewSubtitle) = section switch
        {
            ConsoleViewSection.Home => ("Home", "Governance status, active features, and recent activity"),
            ConsoleViewSection.Pet => ("PET", "Manage companion access and view current status"),
            ConsoleViewSection.BrowserExtensions => ("Browser Extensions", "Manage browser integration and supported browsers"),
            ConsoleViewSection.Activity => ("Activity", "Tasks and recent Governance updates"),
            ConsoleViewSection.Settings => ("Settings", "Appearance and application preferences"),
            ConsoleViewSection.Diagnostics => ("Advanced Diagnostics", "Technical controls, process inspection, and recovery tools"),
            _ => ("Home", string.Empty)
        };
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
            await Task.WhenAll(ovTask, compTask, edgeTask);
            if (seq != _refreshSeq) return;

            var overview = ovTask.Result;
            var components = compTask.Result;
            var edge = edgeTask.Result;

            CredentialsStatusResponse? creds = _credsStatus;
            try { creds = await _api.GetCredentialsStatusAsync(forceRefresh); } catch { }

            PetStatusResponse? petStatus = _petStatus;
            BrowserExtensionsStatusResponse? extStatus = _browserExtensionsStatus;
            try { petStatus = await _api.GetPetStatusAsync(forceRefresh); } catch { }
            try { extStatus = await _api.GetBrowserExtensionsStatusAsync(forceRefresh); } catch { }

            TasksResponse? tasks = _tasks;
            EventsResponse? events = _events;
            BrokerStatusResponse? brokerStatus = _brokerStatus;
            ConnectionsResponse? connections = _connections;

            if (ActiveView is ConsoleViewSection.Home or ConsoleViewSection.Activity)
            {
                try { tasks = await _api.GetTasksAsync(); } catch { }
                try { events = await _api.GetEventsAsync(0, ActiveView == ConsoleViewSection.Home ? 25 : 100); } catch { }
            }
            if (ActiveView == ConsoleViewSection.Diagnostics)
            {
                try { brokerStatus = await _api.GetBrokerStatusAsync(forceRefresh); } catch { }
                try { connections = await _api.GetConnectionsAsync(); } catch { }
            }

            if (seq != _refreshSeq) return;

            var verdict = ComputeOverallStatus(components, edge, overview);
            var b = components.Components?.Broker;
            var pill = b is null
                ? "Governance: Unavailable"
                : b.HealthVerified && b.State is "RUNNING_SUPERVISED" or "ATTACHED_EXTERNAL"
                    ? "Governance: Running"
                    : b.State == "STOPPED" ? "Governance: Stopped" : "Governance: Needs Attention";

            var snapshot = new ConsoleStateSnapshot(
                overview,
                components,
                brokerStatus,
                edge,
                creds,
                connections,
                petStatus,
                extStatus,
                tasks,
                events,
                verdict,
                pill,
                $"Updated {DateTime.Now:HH:mm:ss}");

            await _dispatcher.InvokeAsync(() => CommitSnapshot(snapshot));
        }
        catch (GovernanceApiException ex) when (ex.StatusCode == 401)
        {
            await _dispatcher.InvokeAsync(() =>
            {
                IsAuthenticated = false;
                AuthFallbackMessage = "Your Governance session is locked. Enter a bootstrap code to unlock.";
            });
        }
        catch (Exception ex)
        {
            await _dispatcher.InvokeAsync(() =>
            {
                BannerMessage = ex.Message;
                BannerIsError = true;
            });
        }
    }

    private void CommitSnapshot(ConsoleStateSnapshot s)
    {
        IsAuthenticated = true;
        _overview = s.Overview;
        _components = s.Components;
        _brokerStatus = s.BrokerStatus;
        _edgeStatus = s.EdgeStatus;
        _credsStatus = s.CredsStatus;
        _connections = s.Connections;
        _petStatus = s.PetStatus;
        _browserExtensionsStatus = s.BrowserExtensionsStatus;
        _tasks = s.Tasks;
        _events = s.Events;

        BannerMessage = string.Empty;
        BannerIsError = false;
        BrokerTarget = s.Overview?.BrokerTarget ?? "127.0.0.1:5761";
        LastPollText = s.LastPollText;
        OverallVerdict = s.Verdict;
        EnginePillText = s.EnginePillText;

        Warnings.Clear();
        if (s.Overview?.Warnings is not null)
        {
            foreach (var w in s.Overview.Warnings) Warnings.Add(w);
        }
        if (s.EdgeStatus is not null && !string.IsNullOrWhiteSpace(s.EdgeStatus.Status) && s.EdgeStatus.Status != "VERIFIED_OK")
        {
            Warnings.Add($"Microsoft Edge integration needs attention ({s.EdgeStatus.Status}).");
        }
        if (s.Components?.Components?.Broker?.LastError?.Message is { Length: > 0 } errMsg)
        {
            Warnings.Add(errMsg);
        }

        TelemetryJson = JsonSerializer.Serialize(new
        {
            mcp = s.Components?.Components?.Mcp,
            extension = s.Components?.Components?.Extension,
            missingInterfaces = s.Overview?.MissingInterfaces ?? new List<string>()
        }, new JsonSerializerOptions { WriteIndented = true });

        ApplyActivityFilters();
        UpdateCredentialRoles();
        UpdateWebhooks();
        UpdateBrowserCards(s.BrowserExtensionsStatus);
        NotifyAllDerived();
    }

    private void UpdateBrowserCards(BrowserExtensionsStatusResponse? extStatus)
    {
        BrowserCards.Clear();
        var list = extStatus?.Browsers;
        if (list is null || list.Count == 0) return;
        var policyEnabled = IsBrowserExtensionsPolicyKnown ? IsBrowserExtensionsEnabled : (bool?)null;
        foreach (var b in list)
        {
            var id = b.BrowserId ?? string.Empty;
            var name = b.DisplayName ?? id;
            BrowserCards.Add(new BrowserCardViewModel(
                b,
                policyEnabled,
                new AsyncRelayCommand(() => StartBrowserPairingAsync(id, name)),
                new AsyncRelayCommand(() => CancelBrowserPairingAsync(id, name)),
                new AsyncRelayCommand(() => RepairBrowserAsync(id, name)),
                new AsyncRelayCommand(() => ForgetBrowserAsync(id, name))));
        }

        if (list.Any(b => b.PairingState == "PAIRING_PENDING"))
        {
            EnsurePairingPollRunning();
        }
        else
        {
            _pairingPollCts?.Cancel();
        }
    }

    private void EnsurePairingPollRunning()
    {
        if (_pairingPollCts is not null && !_pairingPollCts.IsCancellationRequested) return;
        _pairingPollCts?.Dispose();
        _pairingPollCts = new CancellationTokenSource();
        var token = _pairingPollCts.Token;
        _ = PollPendingPairingAsync(token);
    }

    private async Task PollPendingPairingAsync(CancellationToken token)
    {
        try
        {
            while (!token.IsCancellationRequested && !HasQuit)
            {
                await Task.Delay(2000, token);
                if (token.IsCancellationRequested || HasQuit) break;
                await RefreshCurrentViewAsync(forceRefresh: true);
                if (!BrowserCards.Any(b => b.PairingState == "PAIRING_PENDING")) break;
            }
        }
        catch (OperationCanceledException) { }
    }

    public async Task StartBrowserPairingAsync(string browserId, string displayName)
    {
        await ExecuteActionAsync(
            () => _api.StartBrowserPairingAsync(browserId),
            $"Waiting to pair with {displayName}. Open {displayName} with the Governance extension installed.");
    }

    public async Task CancelBrowserPairingAsync(string browserId, string displayName)
    {
        await ExecuteActionAsync(
            () => _api.CancelBrowserPairingAsync(browserId),
            $"Cancelled pairing for {displayName}.");
    }

    public async Task RepairBrowserAsync(string browserId, string displayName)
    {
        await ExecuteActionAsync(
            () => _api.RepairBrowserIntegrationAsync(browserId),
            $"Repaired integration for {displayName}.");
    }

    public async Task ForgetBrowserAsync(string browserId, string displayName)
    {
        var confirmed = await _confirm.ConfirmAsync(
            $"Forget {displayName}?",
            $"Removes {displayName} pairing from Governance Desktop and unregisters its browser integration. Other browsers are not affected.",
            "You can pair this browser again anytime.",
            "Forget Browser",
            danger: true);
        if (!confirmed) return;
        await ExecuteActionAsync(
            () => _api.ForgetBrowserAsync(browserId),
            $"Removed pairing for {displayName}.");
    }

    public async Task<bool> UnlockWithBootstrapCodeAsync(string code)
    {
        try
        {
            var ok = await _api.TryManualBootstrapAsync(code);
            if (ok)
            {
                IsAuthenticated = true;
                AuthFallbackMessage = string.Empty;
                await RefreshCurrentViewAsync(forceRefresh: true);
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
        ShowToast("Diagnostics telemetry copied to clipboard.");
    }

    public void ToggleTheme()
    {
        IsDarkTheme = !IsDarkTheme;
        _prefsStore.Save(new ConsolePreferences(IsDarkTheme));
        _onThemeChanged?.Invoke(IsDarkTheme);
    }

    public void DismissToast() => ToastMessage = string.Empty;

    private void ShowToast(string message)
    {
        _toastCts?.Cancel();
        _toastCts?.Dispose();
        _toastCts = new CancellationTokenSource();
        var token = _toastCts.Token;
        ToastMessage = message;
        _ = AutoClearToastAsync(token);
    }

    private async Task AutoClearToastAsync(CancellationToken token)
    {
        try
        {
            await Task.Delay(4000, token);
            if (!token.IsCancellationRequested)
            {
                await _dispatcher.InvokeAsync(() => ToastMessage = string.Empty);
            }
        }
        catch (OperationCanceledException) { }
    }

    public IReadOnlyList<CommandPaletteItem> GetCommandPaletteItems() =>
    [
        new("nav-home", "Go to Home", "Section", () => SwitchViewAsync(ConsoleViewSection.Home)),
        new("nav-pet", "Go to PET", "Section", () => SwitchViewAsync(ConsoleViewSection.Pet)),
        new("nav-ext", "Go to Browser Extensions", "Section", () => SwitchViewAsync(ConsoleViewSection.BrowserExtensions)),
        new("nav-activity", "Go to Activity", "Section", () => SwitchViewAsync(ConsoleViewSection.Activity)),
        new("nav-settings", "Go to Settings", "Section", () => SwitchViewAsync(ConsoleViewSection.Settings)),
        new("nav-diagnostics", "Go to Advanced Diagnostics", "Diagnostics", () => SwitchViewAsync(ConsoleViewSection.Diagnostics)),
        new("act-refresh", "Refresh Status", "Action", () => RefreshCurrentViewAsync(forceRefresh: true)),
        new("act-autostart", "Start Governance", "Action", RunAutostartAsync),
        new("act-theme", IsDarkTheme ? "Switch to Light Mode" : "Switch to Dark Mode", "Appearance", () => { ToggleTheme(); return Task.CompletedTask; }),
        new("act-quit", "Quit Governance", "App", QuitGovernanceAsync),
    ];

    private async Task TogglePetAsync()
    {
        if (PetToggleBusy || !IsPetPolicyKnown) return;
        var targetEnable = !IsPetEnabled;
        var confirmed = await _confirm.ConfirmAsync(
            targetEnable ? "Turn on PET?" : "Turn off PET?",
            targetEnable
                ? "PET will be allowed to read Governance status and tasks."
                : "PET access will be turned off immediately. Your PET credentials and Browser Extensions are not affected.",
            "You can change this anytime from the PET page.",
            targetEnable ? "Turn On" : "Turn Off",
            danger: !targetEnable);
        if (!confirmed)
        {
            OnPropertyChanged(nameof(IsPetEnabled));
            return;
        }
        PetToggleBusy = true;
        try
        {
            await ExecuteActionAsync(
                () => targetEnable ? _api.EnablePetAsync() : _api.DisablePetAsync(),
                targetEnable ? "PET turned on." : "PET turned off.");
        }
        finally
        {
            PetToggleBusy = false;
            OnPropertyChanged(nameof(IsPetEnabled));
        }
    }

    private async Task ToggleBrowserExtensionsAsync()
    {
        if (ExtensionToggleBusy || !IsBrowserExtensionsPolicyKnown) return;
        var targetEnable = !IsBrowserExtensionsEnabled;
        var confirmed = await _confirm.ConfirmAsync(
            targetEnable ? "Turn on Browser Extensions?" : "Turn off Browser Extensions?",
            targetEnable
                ? "Authorized browser extensions will be able to read Governance status and activity."
                : "Browser extension integration will be turned off immediately. PET and Governance Desktop are not affected.",
            "You can change this anytime from Browser Extensions.",
            targetEnable ? "Turn On" : "Turn Off",
            danger: !targetEnable);
        if (!confirmed)
        {
            OnPropertyChanged(nameof(IsBrowserExtensionsEnabled));
            return;
        }
        ExtensionToggleBusy = true;
        try
        {
            await ExecuteActionAsync(
                () => targetEnable ? _api.EnableBrowserExtensionsAsync() : _api.DisableBrowserExtensionsAsync(),
                targetEnable ? "Browser Extensions turned on." : "Browser Extensions turned off.");
        }
        finally
        {
            ExtensionToggleBusy = false;
            OnPropertyChanged(nameof(IsBrowserExtensionsEnabled));
        }
    }

    private async Task RunAutostartAsync()
    {
        if (AutostartBusy) return;
        AutostartBusy = true;
        try { await ExecuteActionAsync(() => _api.RunAutostartAsync(), "Governance started."); }
        finally { AutostartBusy = false; }
    }

    private async Task StartBrokerAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Start Governance Broker", "Start the supervised Governance Broker process on 127.0.0.1:5761 using the Owner DPAPI credential.", "Reversible: Yes. Clears session manual-stop flag.", "Start Broker"))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.StartBrokerAsync(), "Broker started."); }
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
            danger: true))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.StopBrokerAsync(isExternal), "Broker stopped."); }
        finally { BrokerBusy = false; }
    }

    private async Task RestartBrokerAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Restart Governance Broker?", "Gracefully stop and relaunch the supervised Broker process. Persisted tasks, events, and policies remain intact.", "Brief interruption while Broker restarts.", "Restart Broker"))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.RestartBrokerAsync(), "Broker restarted."); }
        finally { BrokerBusy = false; }
    }

    private async Task AdoptExternalAsync()
    {
        if (BrokerBusy) return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.AdoptExternalBrokerAsync(), "External Broker verified."); }
        finally { BrokerBusy = false; }
    }

    private async Task RecoverStaleLockAsync()
    {
        if (BrokerBusy) return;
        if (!await _confirm.ConfirmAsync("Recover Stale Broker Lock?", "Verify the recorded lock PID no longer exists and archive the stale .broker.lock file.", "Fails closed if a live process is still detected.", "Recover Stale Lock", danger: true))
            return;
        BrokerBusy = true;
        try { await ExecuteActionAsync(() => _api.RecoverStaleLockAsync(), "Stale lock recovered."); }
        finally { BrokerBusy = false; }
    }

    private async Task ProbeMcpAsync()
    {
        if (McpBusy) return;
        McpBusy = true;
        try { await ExecuteActionAsync(() => _api.ProbeMcpAsync(), "MCP Bridge probe completed."); }
        finally { McpBusy = false; }
    }

    private async Task PauseMcpAsync()
    {
        if (McpBusy) return;
        if (!await _confirm.ConfirmAsync("Pause MCP Monitoring?", "Pauses MCP readiness probes in this session only. Does NOT affect Antigravity Desktop.", "Reversible: Click Probe MCP to resume.", "Pause Monitoring"))
            return;
        McpBusy = true;
        try { await ExecuteActionAsync(() => _api.PauseMcpMonitoringAsync(), "MCP monitoring paused."); }
        finally { McpBusy = false; }
    }

    private async Task ProbeExtensionAsync()
    {
        if (ExtensionBusy) return;
        ExtensionBusy = true;
        try { await ExecuteActionAsync(() => _api.ProbeExtensionAsync(), "Extension Host probe completed."); }
        finally { ExtensionBusy = false; }
    }

    private async Task PauseExtensionAsync()
    {
        if (ExtensionBusy) return;
        if (!await _confirm.ConfirmAsync("Pause Extension Monitoring?", "Pauses periodic Host readiness probes in this session only. Does NOT change Browser Extension policy.", "Reversible: Click Probe Host to resume.", "Pause Monitoring"))
            return;
        ExtensionBusy = true;
        try { await ExecuteActionAsync(() => _api.PauseExtensionMonitoringAsync(), "Extension monitoring paused."); }
        finally { ExtensionBusy = false; }
    }

    private async Task RunDiagnosticsAsync()
    {
        if (DiagnosticsBusy) return;
        DiagnosticsBusy = true;
        try
        {
            var run = await _api.RunDiagnosticsAsync();
            await _dispatcher.InvokeAsync(() =>
            {
                _diagnosticsRun = run;
                DiagnosticChecks.Clear();
                foreach (var chk in run.Checks) DiagnosticChecks.Add(chk);
            });
            ShowToast("Diagnostics run completed.");
            await RefreshCurrentViewAsync(forceRefresh: true);
        }
        catch (Exception ex)
        {
            await _dispatcher.InvokeAsync(() =>
            {
                BannerMessage = ex.Message;
                BannerIsError = true;
            });
        }
        finally { DiagnosticsBusy = false; }
    }

    private async Task QuitGovernanceAsync()
    {
        if (HasQuit || QuitBusy) return;
        if (!await _confirm.ConfirmAsync("Quit Governance Desktop?", "Closes Governance Desktop. Background Governance services continue running until explicitly stopped.", "You can reopen Governance anytime from the Desktop or Start Menu.", "Quit Governance", danger: true))
            return;
        QuitBusy = true;
        try
        {
            var res = await _api.QuitGovernanceAsync();
            HasQuit = true;
            QuitMessage = res.Message ?? "Governance Desktop closed cleanly.";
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
            var res = await action();
            await _dispatcher.InvokeAsync(() =>
            {
                if (!res.Ok)
                {
                    BannerMessage = res.Error ?? "Operation failed.";
                    BannerIsError = true;
                }
                else
                {
                    BannerMessage = string.Empty;
                    BannerIsError = false;
                    ShowToast(successMsg);
                }
            });
        }
        catch (Exception ex)
        {
            await _dispatcher.InvokeAsync(() =>
            {
                BannerMessage = ex.Message;
                BannerIsError = true;
            });
        }
        finally
        {
            if (!HasQuit) await RefreshCurrentViewAsync(forceRefresh: true);
        }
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
        foreach (var role in new[] { "owner", "worker", "pet", "extension" })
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
        OnPropertyChanged(nameof(BrowserExtensionsStatus));
        OnPropertyChanged(nameof(IsPetEnabled));
        OnPropertyChanged(nameof(IsPetPolicyKnown));
        OnPropertyChanged(nameof(PetConsumerStatusLabel));
        OnPropertyChanged(nameof(PetConsumerSummary));
        OnPropertyChanged(nameof(IsBrowserExtensionsEnabled));
        OnPropertyChanged(nameof(IsBrowserExtensionsPolicyKnown));
        OnPropertyChanged(nameof(BrowserExtensionsConsumerStatusLabel));
        OnPropertyChanged(nameof(EdgeIntegrationStatusLabel));
        OnPropertyChanged(nameof(EdgeIntegrationDetailLabel));
        OnPropertyChanged(nameof(GovernanceServiceConsumerLabel));
        OnPropertyChanged(nameof(BrokerRowSummary));
        OnPropertyChanged(nameof(BrokerStateLabel));
        OnPropertyChanged(nameof(BrokerOwnershipLabel));
        OnPropertyChanged(nameof(BrokerPidLabel));
        OnPropertyChanged(nameof(BrokerSessionPolicyLabel));
        OnPropertyChanged(nameof(BrokerLastOpLabel));
        OnPropertyChanged(nameof(BrokerLastErrorLabel));
        OnPropertyChanged(nameof(PetPolicyLabel));
        OnPropertyChanged(nameof(ExtensionPolicyLabel));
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
        OnPropertyChanged(nameof(CanTogglePet));
        OnPropertyChanged(nameof(CanToggleBrowserExtensions));
        OnPropertyChanged(nameof(ShowStartGovernanceOverview));
        AutostartCommand.RaiseCanExecuteChanged();
        TogglePetCommand.RaiseCanExecuteChanged();
        ToggleBrowserExtensionsCommand.RaiseCanExecuteChanged();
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

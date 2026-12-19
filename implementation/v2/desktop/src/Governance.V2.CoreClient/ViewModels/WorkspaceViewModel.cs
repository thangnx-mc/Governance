using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using Governance.V2.CoreClient.Models;
using Governance.V2.CoreClient.Services;

namespace Governance.V2.CoreClient.ViewModels;

public sealed class WorkspaceViewModel : INotifyPropertyChanged
{
    private readonly ICoreBridgeClient _client;

    private WorkspaceSection _activeSection = WorkspaceSection.Dashboard;
    private bool _isBusy;
    private string _statusMessage = "Ready";
    private string _errorBanner = "";

    private string _systemHealth = "UNKNOWN";
    private string _coreRuntimeHealth = "UNKNOWN";
    private int _projectCount;
    private int _pendingApprovalsCount;

    private ProjectInfo? _selectedProject;
    private string _newProjectId = "";
    private string _newProjectName = "";
    private string _newProjectPath = "";
    private DocEntry? _selectedDoc;
    private string _docContent = "";
    private string _docHeader = "Select a project and document to inspect.";

    private TaskRecord? _selectedInboxTask;
    private string _rejectionReason = "";

    private string _selectedEvidenceCategory = "ALL";
    private EvidenceRecord? _runtimeState;
    private McpStatusInfo _mcpStatus = new();
    private OwnerEnrollmentPreview? _ownerPreview;

    public WorkspaceViewModel(ICoreBridgeClient client)
    {
        _client = client ?? throw new ArgumentNullException(nameof(client));
    }

    public event PropertyChangedEventHandler? PropertyChanged;

    public ObservableCollection<ProjectInfo> Projects { get; } = new();
    public ObservableCollection<DocEntry> Documents { get; } = new();
    public ObservableCollection<TaskRecord> Tasks { get; } = new();
    public ObservableCollection<TaskRecord> InboxTasks { get; } = new();
    public ObservableCollection<EvidenceRecord> EvidenceRecords { get; } = new();
    public ObservableCollection<ActivityEntry> RecentActivity { get; } = new();
    public ObservableCollection<ActivityEntry> ActivityEntries { get; } = new();

    public IReadOnlyList<string> EvidenceCategories { get; } = new[]
    {
        "ALL", "runtime_state", "service_health", "log_tail", "build_test_result", "process_status"
    };

    public WorkspaceSection ActiveSection
    {
        get => _activeSection;
        set { if (SetField(ref _activeSection, value)) NotifySectionProperties(); }
    }

    public bool IsDashboard => _activeSection == WorkspaceSection.Dashboard;
    public bool IsProjects => _activeSection == WorkspaceSection.Projects;
    public bool IsDocuments => _activeSection == WorkspaceSection.Documents;
    public bool IsTasks => _activeSection == WorkspaceSection.Tasks;
    public bool IsEvidence => _activeSection == WorkspaceSection.Evidence;
    public bool IsMcpStatus => _activeSection == WorkspaceSection.McpStatus;
    public bool IsActivity => _activeSection == WorkspaceSection.Activity;

    public bool IsBusy { get => _isBusy; private set => SetField(ref _isBusy, value); }
    public string StatusMessage { get => _statusMessage; private set => SetField(ref _statusMessage, value); }
    public string ErrorBanner
    {
        get => _errorBanner;
        private set
        {
            if (SetField(ref _errorBanner, value))
            {
                OnPropertyChanged(nameof(HasError));
            }
        }
    }
    public bool HasError => !string.IsNullOrEmpty(_errorBanner);

    public string SystemHealth { get => _systemHealth; private set => SetField(ref _systemHealth, value); }
    public string CoreRuntimeHealth { get => _coreRuntimeHealth; private set => SetField(ref _coreRuntimeHealth, value); }
    public int ProjectCount { get => _projectCount; private set => SetField(ref _projectCount, value); }
    public int PendingApprovalsCount { get => _pendingApprovalsCount; private set => SetField(ref _pendingApprovalsCount, value); }

    public ProjectInfo? SelectedProject
    {
        get => _selectedProject;
        set => SetField(ref _selectedProject, value);
    }

    public string NewProjectId { get => _newProjectId; set => SetField(ref _newProjectId, value); }
    public string NewProjectName { get => _newProjectName; set => SetField(ref _newProjectName, value); }
    public string NewProjectPath { get => _newProjectPath; set => SetField(ref _newProjectPath, value); }

    public bool HasNoProjects => Projects.Count == 0;
    public bool HasNoDocuments => Documents.Count == 0;
    public bool HasNoInboxTasks => InboxTasks.Count == 0;
    public bool HasNoTasks => Tasks.Count == 0;
    public bool HasNoEvidence => EvidenceRecords.Count == 0;
    public bool HasNoActivity => ActivityEntries.Count == 0;
    public bool HasMcpError => !string.IsNullOrWhiteSpace(McpStatus.Error);

    public DocEntry? SelectedDoc
    {
        get => _selectedDoc;
        set => SetField(ref _selectedDoc, value);
    }

    public string DocContent { get => _docContent; private set => SetField(ref _docContent, value); }
    public string DocHeader { get => _docHeader; private set => SetField(ref _docHeader, value); }

    public TaskRecord? SelectedInboxTask
    {
        get => _selectedInboxTask;
        set => SetField(ref _selectedInboxTask, value);
    }

    public string RejectionReason
    {
        get => _rejectionReason;
        set => SetField(ref _rejectionReason, value);
    }

    public string SelectedEvidenceCategory
    {
        get => _selectedEvidenceCategory;
        set => SetField(ref _selectedEvidenceCategory, value);
    }

    public EvidenceRecord? RuntimeState { get => _runtimeState; private set => SetField(ref _runtimeState, value); }
    public McpStatusInfo McpStatus
    {
        get => _mcpStatus;
        private set
        {
            if (SetField(ref _mcpStatus, value)) OnPropertyChanged(nameof(HasMcpError));
        }
    }
    public OwnerEnrollmentPreview? OwnerPreview { get => _ownerPreview; private set => SetField(ref _ownerPreview, value); }

    public async Task InitializeWorkspaceAsync(CancellationToken ct = default)
    {
        await RunBusyAsync(async () =>
        {
            await RefreshDashboardAsync(ct);
            await RefreshProjectsAsync(ct);
            await RefreshTasksAsync(ct);
            await RefreshEvidenceAsync(ct);
            await RefreshMcpStatusAsync(ct);
            await RefreshActivityAsync(ct);
            StatusMessage = "Workspace loaded (direct launch — no login required).";
        });
    }

    public async Task RefreshDashboardAsync(CancellationToken ct = default)
    {
        var summary = await _client.GetDashboardSummaryAsync(ct);
        SystemHealth = string.IsNullOrWhiteSpace(summary.SystemHealth) ? "UNKNOWN" : summary.SystemHealth;
        CoreRuntimeHealth = string.IsNullOrWhiteSpace(summary.CoreRuntimeHealth) ? "UNKNOWN" : summary.CoreRuntimeHealth;
        ProjectCount = summary.ProjectCount;
        PendingApprovalsCount = summary.PendingApprovalsCount;
        RuntimeState = summary.RuntimeState;
        if (summary.McpStatus is not null) McpStatus = summary.McpStatus;
        RecentActivity.Clear();
        foreach (var item in summary.RecentActivity) RecentActivity.Add(item);
    }

    public async Task RefreshProjectsAsync(CancellationToken ct = default)
    {
        var projects = await _client.ListProjectsAsync(ct);
        Projects.Clear();
        foreach (var p in projects) Projects.Add(p);
        OnPropertyChanged(nameof(HasNoProjects));
        if (SelectedProject is null && Projects.Count > 0)
        {
            SelectedProject = Projects[0];
        }
    }

    public async Task<OperationResult> RegisterProjectAsync(CancellationToken ct = default)
    {
        var id = NewProjectId.Trim();
        var name = NewProjectName.Trim();
        var root = NewProjectPath.Trim();
        if (string.IsNullOrWhiteSpace(id) || string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(root))
        {
            var err = new OperationResult { Ok = false, Code = "VALIDATION_FAILED", Message = "Project ID, Name, and Canonical Root Path are required." };
            ErrorBanner = $"{err.Code}: {err.Message}";
            return err;
        }

        OperationResult res = new();
        await RunBusyAsync(async () =>
        {
            res = await _client.RegisterProjectAsync(id, name, root, ct);
            if (!res.Ok)
            {
                ErrorBanner = $"{res.Code}: {res.Message}";
            }
            else
            {
                StatusMessage = $"Registered project '{name}' ({id}).";
                NewProjectId = "";
                NewProjectName = "";
                NewProjectPath = "";
                await RefreshProjectsAsync(ct);
                await RefreshDashboardAsync(ct);
                SelectedProject = Projects.FirstOrDefault(p => p.ProjectId == id) ?? SelectedProject;
            }
        });
        return res;
    }

    public async Task LoadSelectedProjectDocsAsync(CancellationToken ct = default)
    {
        SelectedDoc = null;
        DocContent = "";
        if (SelectedProject is null)
        {
            Documents.Clear();
            OnPropertyChanged(nameof(HasNoDocuments));
            DocHeader = "No project selected.";
            return;
        }
        await RunBusyAsync(async () =>
        {
            var (files, truncated, reason) = await _client.ListProjectDocsAsync(SelectedProject.ProjectId, ct);
            Documents.Clear();
            foreach (var f in files) Documents.Add(f);
            OnPropertyChanged(nameof(HasNoDocuments));
            DocHeader = truncated
                ? $"{SelectedProject.Name} — {files.Count} file(s) listed (truncated: {reason})"
                : $"{SelectedProject.Name} — {files.Count} file(s) listed";
            if (Documents.Count > 0)
            {
                SelectedDoc = Documents[0];
                await ReadSelectedDocumentCoreAsync(ct);
            }
        });
    }

    public async Task ReadSelectedDocumentAsync(CancellationToken ct = default)
    {
        if (SelectedProject is null || SelectedDoc is null) return;
        await RunBusyAsync(() => ReadSelectedDocumentCoreAsync(ct));
    }

    private async Task ReadSelectedDocumentCoreAsync(CancellationToken ct)
    {
        if (SelectedProject is null || SelectedDoc is null) return;
        var res = await _client.ReadProjectFileAsync(SelectedProject.ProjectId, SelectedDoc.RelativePath, ct);
        if (!res.Ok)
        {
            ErrorBanner = $"{res.Code}: {res.Message}";
            DocHeader = $"Failed to read {SelectedDoc.RelativePath}";
            DocContent = "";
            return;
        }
        DocHeader = res.Truncated
            ? $"{res.RelativePath} ({res.ByteLength} / {res.TotalFileBytes} bytes — truncated at 128 KB)"
            : $"{res.RelativePath} ({res.ByteLength} bytes)";
        DocContent = res.Content;
    }

    public async Task RefreshTasksAsync(CancellationToken ct = default)
    {
        var (tasks, inbox, _) = await _client.ListTasksAsync(null, ct);
        Tasks.Clear();
        foreach (var t in tasks) Tasks.Add(t);
        InboxTasks.Clear();
        foreach (var i in inbox) InboxTasks.Add(i);
        OnPropertyChanged(nameof(HasNoTasks));
        OnPropertyChanged(nameof(HasNoInboxTasks));
    }

    public Task SafeRefreshTasksAsync(CancellationToken ct = default) => RunBusyAsync(() => RefreshTasksAsync(ct));

    public async Task<OperationResult> ApproveSelectedInboxTaskAsync(bool ownerConfirmed, CancellationToken ct = default)
    {
        if (SelectedInboxTask is null)
        {
            return new OperationResult { Ok = false, Code = "NO_SELECTION", Message = "Select a Task Inbox item first." };
        }
        if (!ownerConfirmed)
        {
            return new OperationResult { Ok = false, Code = "CONFIRMATION_REQUIRED", Message = "Explicit Owner confirmation is required." };
        }

        OperationResult res = new();
        await RunBusyAsync(async () =>
        {
            res = await _client.ApproveInboxTaskAsync(SelectedInboxTask.ProjectId, SelectedInboxTask.TaskId, true, ct);
            if (!res.Ok)
            {
                ErrorBanner = $"{res.Code}: {res.Message}";
            }
            else
            {
                StatusMessage = $"Approved {SelectedInboxTask.TaskId} for execution.";
                await RefreshTasksAsync(ct);
                await RefreshDashboardAsync(ct);
            }
        });
        return res;
    }

    public async Task<OperationResult> RejectSelectedInboxTaskAsync(bool ownerConfirmed, string reason, CancellationToken ct = default)
    {
        if (SelectedInboxTask is null)
        {
            return new OperationResult { Ok = false, Code = "NO_SELECTION", Message = "Select a Task Inbox item first." };
        }
        if (!ownerConfirmed)
        {
            return new OperationResult { Ok = false, Code = "CONFIRMATION_REQUIRED", Message = "Explicit Owner confirmation is required." };
        }

        OperationResult res = new();
        await RunBusyAsync(async () =>
        {
            res = await _client.RejectInboxTaskAsync(SelectedInboxTask.ProjectId, SelectedInboxTask.TaskId, true, reason, ct);
            if (!res.Ok)
            {
                ErrorBanner = $"{res.Code}: {res.Message}";
            }
            else
            {
                StatusMessage = $"Rejected {SelectedInboxTask.TaskId}.";
                RejectionReason = "";
                await RefreshTasksAsync(ct);
                await RefreshDashboardAsync(ct);
            }
        });
        return res;
    }

    public async Task RefreshEvidenceAsync(CancellationToken ct = default)
    {
        var (records, runtime) = await _client.ListEvidenceAsync(SelectedEvidenceCategory, ct);
        RuntimeState = runtime;
        EvidenceRecords.Clear();
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        if (runtime is not null && (SelectedEvidenceCategory == "ALL" || SelectedEvidenceCategory == "runtime_state"))
        {
            EvidenceRecords.Add(runtime);
            if (!string.IsNullOrEmpty(runtime.EvidenceId)) seenIds.Add(runtime.EvidenceId);
        }
        foreach (var r in records)
        {
            if (!string.IsNullOrEmpty(r.EvidenceId) && !seenIds.Add(r.EvidenceId)) continue;
            EvidenceRecords.Add(r);
        }
        OnPropertyChanged(nameof(HasNoEvidence));
    }

    public Task SafeRefreshEvidenceAsync(CancellationToken ct = default) => RunBusyAsync(() => RefreshEvidenceAsync(ct));

    public async Task RefreshMcpStatusAsync(CancellationToken ct = default)
    {
        McpStatus = await _client.GetMcpStatusAsync(ct);
    }

    public Task SafeRefreshMcpStatusAsync(CancellationToken ct = default) => RunBusyAsync(() => RefreshMcpStatusAsync(ct));

    public async Task RefreshActivityAsync(CancellationToken ct = default)
    {
        var entries = await _client.ListActivityAsync(100, ct);
        ActivityEntries.Clear();
        foreach (var e in entries) ActivityEntries.Add(e);
        OnPropertyChanged(nameof(HasNoActivity));
    }

    public Task SafeRefreshActivityAsync(CancellationToken ct = default) => RunBusyAsync(() => RefreshActivityAsync(ct));

    public void ReportStartupError(string message)
    {
        ErrorBanner = message;
        StatusMessage = "Startup error — see banner above.";
        SystemHealth = "UNKNOWN";
        CoreRuntimeHealth = "UNKNOWN";
    }

    public async Task LoadOwnerPreviewAsync(CancellationToken ct = default)
    {
        OwnerPreview = await _client.PrepareOwnerEnrollmentAsync(ct);
    }

    public async Task<OperationResult> EnrollOwnerSidAsync(bool ownerConfirmed, CancellationToken ct = default)
    {
        if (!ownerConfirmed || OwnerPreview is null)
        {
            return new OperationResult { Ok = false, Code = "CONFIRMATION_REQUIRED", Message = "Explicit Owner confirmation is required." };
        }
        var res = await _client.EnrollOwnerSidAsync(true, OwnerPreview.Sid, ct);
        if (!res.Ok) ErrorBanner = $"{res.Code}: {res.Message}";
        else StatusMessage = $"Enrolled Owner Windows SID {OwnerPreview.Sid}.";
        await LoadOwnerPreviewAsync(ct);
        return res;
    }

    private async Task RunBusyAsync(Func<Task> action)
    {
        ErrorBanner = "";
        IsBusy = true;
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            ErrorBanner = ex.Message;
            SystemHealth = "UNKNOWN";
            CoreRuntimeHealth = "UNKNOWN";
        }
        finally
        {
            IsBusy = false;
        }
    }

    private void NotifySectionProperties()
    {
        OnPropertyChanged(nameof(IsDashboard));
        OnPropertyChanged(nameof(IsProjects));
        OnPropertyChanged(nameof(IsDocuments));
        OnPropertyChanged(nameof(IsTasks));
        OnPropertyChanged(nameof(IsEvidence));
        OnPropertyChanged(nameof(IsMcpStatus));
        OnPropertyChanged(nameof(IsActivity));
    }

    private bool SetField<T>(ref T field, T value, [CallerMemberName] string? name = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value;
        OnPropertyChanged(name);
        return true;
    }

    private void OnPropertyChanged([CallerMemberName] string? name = null)
        => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
}

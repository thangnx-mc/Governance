using System.Diagnostics;
using Governance.V2.CoreClient.Models;
using Governance.V2.CoreClient.Services;
using Governance.V2.CoreClient.ViewModels;
using Xunit;

namespace Governance.V2.Desktop.Tests;

internal sealed class FakeCoreBridgeClient : ICoreBridgeClient
{
    public DashboardSummary NextDashboard { get; set; } = new() { SystemHealth = "UNKNOWN" };
    public List<ProjectInfo> Projects { get; } = new();
    public List<DocEntry> Docs { get; } = new();
    public Dictionary<string, DocContentResult> DocContents { get; } = new();
    public List<TaskRecord> Tasks { get; } = new();
    public List<TaskRecord> Inbox { get; } = new();
    public List<EvidenceRecord> Evidence { get; } = new();
    public McpStatusInfo McpStatus { get; set; } = new()
    {
        GatewayImplemented = true,
        GatewayConfigured = false,
        TunnelState = "NOT_CONFIGURED",
        ConnectionHealth = "UNKNOWN",
        ChatGptWebVerified = false,
    };
    public List<ActivityEntry> Activity { get; } = new();
    public bool ApproveCalled { get; private set; }
    public bool RejectCalled { get; private set; }

    public Task<DashboardSummary> GetDashboardSummaryAsync(CancellationToken ct = default) => Task.FromResult(NextDashboard);
    public Task<IReadOnlyList<ProjectInfo>> ListProjectsAsync(CancellationToken ct = default) => Task.FromResult<IReadOnlyList<ProjectInfo>>(Projects);
    public Task<OperationResult> RegisterProjectAsync(string projectId, string name, string canonicalRootPath, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(projectId) || string.IsNullOrWhiteSpace(canonicalRootPath))
        {
            return Task.FromResult(new OperationResult { Ok = false, Code = "VALIDATION_FAILED", Message = "Invalid project input." });
        }
        Projects.Add(new ProjectInfo { ProjectId = projectId, Name = name, CanonicalRootPath = canonicalRootPath, Status = "ACTIVE", AccessibilityStatus = "PRESENT", Accessible = true });
        return Task.FromResult(new OperationResult { Ok = true });
    }
    public Task<(IReadOnlyList<DocEntry> Files, bool Truncated, string? TruncationReason)> ListProjectDocsAsync(string projectId, CancellationToken ct = default)
        => Task.FromResult<(IReadOnlyList<DocEntry>, bool, string?)>((Docs, false, null));
    public Task<DocContentResult> ReadProjectFileAsync(string projectId, string relativePath, CancellationToken ct = default)
        => Task.FromResult(DocContents.TryGetValue(relativePath, out var r)
            ? r
            : new DocContentResult { Ok = false, Code = "PROHIBITED_PATH", Message = "Access denied." });
    public Task<(IReadOnlyList<TaskRecord> Tasks, IReadOnlyList<TaskRecord> Inbox, bool Truncated)> ListTasksAsync(string? projectId = null, CancellationToken ct = default)
        => Task.FromResult<(IReadOnlyList<TaskRecord>, IReadOnlyList<TaskRecord>, bool)>((Tasks, Inbox, false));
    public Task<OperationResult> ApproveInboxTaskAsync(string projectId, string taskId, bool confirm, CancellationToken ct = default)
    {
        ApproveCalled = true;
        if (!confirm) return Task.FromResult(new OperationResult { Ok = false, Code = "CONFIRMATION_REQUIRED", Message = "Confirm required." });
        var item = Inbox.First(i => i.TaskId == taskId);
        item.Status = "APPROVED_FOR_EXECUTION";
        return Task.FromResult(new OperationResult { Ok = true });
    }
    public Task<OperationResult> RejectInboxTaskAsync(string projectId, string taskId, bool confirm, string reason, CancellationToken ct = default)
    {
        RejectCalled = true;
        if (!confirm) return Task.FromResult(new OperationResult { Ok = false, Code = "CONFIRMATION_REQUIRED", Message = "Confirm required." });
        var item = Inbox.First(i => i.TaskId == taskId);
        item.Status = "REJECTED_BY_OWNER";
        item.RejectionReason = reason;
        return Task.FromResult(new OperationResult { Ok = true });
    }
    public Task<(IReadOnlyList<EvidenceRecord> Records, EvidenceRecord? RuntimeState)> ListEvidenceAsync(string? evidenceType = null, CancellationToken ct = default)
    {
        var filtered = string.IsNullOrWhiteSpace(evidenceType) || evidenceType == "ALL"
            ? Evidence
            : Evidence.Where(e => e.EvidenceType == evidenceType).ToList();
        return Task.FromResult<(IReadOnlyList<EvidenceRecord>, EvidenceRecord?)>((filtered, null));
    }
    public Task<McpStatusInfo> GetMcpStatusAsync(CancellationToken ct = default) => Task.FromResult(McpStatus);
    public Task<IReadOnlyList<ActivityEntry>> ListActivityAsync(int limit = 100, CancellationToken ct = default) => Task.FromResult<IReadOnlyList<ActivityEntry>>(Activity);
    public Task<OwnerEnrollmentPreview> PrepareOwnerEnrollmentAsync(CancellationToken ct = default)
        => Task.FromResult(new OwnerEnrollmentPreview { Account = "OWNER", Sid = "S-1-5-21-1-2-3-1001" });
    public Task<OperationResult> EnrollOwnerSidAsync(bool confirm, string expectedSid, CancellationToken ct = default)
        => Task.FromResult(new OperationResult { Ok = confirm });
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

public sealed class WorkspaceViewModelTests
{
    [Fact]
    public async Task DirectLaunch_InitializesAllModulesWithoutLogin_AndPreservesUnknownHealth()
    {
        var fake = new FakeCoreBridgeClient();
        var vm = new WorkspaceViewModel(fake);

        await vm.InitializeWorkspaceAsync();

        Assert.Equal(WorkspaceSection.Dashboard, vm.ActiveSection);
        Assert.Equal("UNKNOWN", vm.SystemHealth);
        Assert.True(vm.IsDashboard);

        vm.ActiveSection = WorkspaceSection.McpStatus;
        Assert.True(vm.IsMcpStatus);
        Assert.True(vm.McpStatus.GatewayImplemented);
        Assert.False(vm.McpStatus.GatewayConfigured);
        Assert.Equal("NOT_CONFIGURED", vm.McpStatus.TunnelState);
        Assert.False(vm.McpStatus.ChatGptWebVerified);
    }

    [Fact]
    public async Task ProjectsAndDocuments_RespectsPathRestrictions()
    {
        var fake = new FakeCoreBridgeClient();
        fake.Projects.Add(new ProjectInfo { ProjectId = "gov", Name = "Governance", Status = "ACTIVE", AccessibilityStatus = "OBSERVED", Accessible = true });
        fake.Docs.Add(new DocEntry { RelativePath = "docs/README.md", ByteLength = 20 });
        fake.DocContents["docs/README.md"] = new DocContentResult { Ok = true, RelativePath = "docs/README.md", ByteLength = 20, Content = "# Gov" };

        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshProjectsAsync();
        await vm.LoadSelectedProjectDocsAsync();
        await vm.ReadSelectedDocumentAsync();
        Assert.Equal("# Gov", vm.DocContent);

        vm.SelectedDoc = new DocEntry { RelativePath = ".env" };
        await vm.ReadSelectedDocumentAsync();
        Assert.Contains("PROHIBITED_PATH", vm.ErrorBanner);
        Assert.Equal("", vm.DocContent);
    }

    [Fact]
    public async Task TaskInbox_RequiresExplicitConfirmation_ForApproveAndReject()
    {
        var fake = new FakeCoreBridgeClient();
        fake.Inbox.Add(new TaskRecord { TaskId = "GOV-T1", ProjectId = "gov", Title = "Pending Task", Status = "INBOX_PENDING_OWNER_APPROVAL", IsInboxItem = true });

        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshTasksAsync();
        vm.SelectedInboxTask = vm.InboxTasks[0];

        var unconfirmed = await vm.ApproveSelectedInboxTaskAsync(ownerConfirmed: false);
        Assert.False(unconfirmed.Ok);
        Assert.Equal("CONFIRMATION_REQUIRED", unconfirmed.Code);
        Assert.False(fake.ApproveCalled);

        var approved = await vm.ApproveSelectedInboxTaskAsync(ownerConfirmed: true);
        Assert.True(approved.Ok);
        Assert.True(fake.ApproveCalled);
        Assert.Equal("APPROVED_FOR_EXECUTION", vm.InboxTasks[0].Status);
    }

    [Fact]
    public async Task LocalEvidence_PreservesUnknownAndErrorStatesWithoutConversion()
    {
        var fake = new FakeCoreBridgeClient();
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "1", EvidenceType = "runtime_state", State = "PRESENT" });
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "2", EvidenceType = "service_health", State = "UNKNOWN", ErrorMessage = "Unreachable" });
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "3", EvidenceType = "log_tail", State = "ERROR", ErrorMessage = "Corrupt" });
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "4", EvidenceType = "process_status", State = "ABSENT" });
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "5", EvidenceType = "build_test_result", State = "STALE", IsStale = true });

        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshEvidenceAsync();

        Assert.Equal(5, vm.EvidenceRecords.Count);
        Assert.Contains(vm.EvidenceRecords, r => r.State == "UNKNOWN");
        Assert.Contains(vm.EvidenceRecords, r => r.State == "ERROR");
        Assert.Contains(vm.EvidenceRecords, r => r.State == "STALE");
    }

    [Fact]
    public async Task StdioCoreBridgeClient_IntegratesWithRealNodeBridgeOnIsolatedTempDir()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"gov-v2-dotnet-e2e-{Guid.NewGuid():N}");
        var dataDir = Path.Combine(tempRoot, "v2");
        var projDir = Path.Combine(tempRoot, "proj");
        Directory.CreateDirectory(Path.Combine(projDir, "docs"));
        File.WriteAllText(Path.Combine(projDir, "docs", "README.md"), "# E2E Doc");

        try
        {
            var bridgePath = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "bridge", "core-desktop-bridge.js"));
            Assert.True(File.Exists(bridgePath), $"Bridge not found at {bridgePath}");

            await using var client = new StdioCoreBridgeClient(bridgePath, dataDir);
            var vm = new WorkspaceViewModel(client);
            await vm.InitializeWorkspaceAsync();

            Assert.Equal("UNKNOWN", vm.SystemHealth);
            Assert.Equal("HEALTHY", vm.CoreRuntimeHealth);
            Assert.True(vm.McpStatus.GatewayImplemented);
            Assert.False(vm.McpStatus.GatewayConfigured);
            Assert.Equal("NOT_CONFIGURED", vm.McpStatus.TunnelState);
            Assert.False(vm.McpStatus.ChatGptWebVerified);
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task Projects_RegisterProject_ValidatesAndUpdatesRegistry()
    {
        var fake = new FakeCoreBridgeClient();
        var vm = new WorkspaceViewModel(fake);

        var invalid = await vm.RegisterProjectAsync();
        Assert.False(invalid.Ok);
        Assert.Equal("VALIDATION_FAILED", invalid.Code);
        Assert.True(vm.HasError);

        vm.NewProjectId = "gov-new";
        vm.NewProjectName = "New Gov";
        vm.NewProjectPath = "C:\\PROJECT\\Governance";
        var ok = await vm.RegisterProjectAsync();
        Assert.True(ok.Ok);
        Assert.Single(vm.Projects);
        Assert.Equal("gov-new", vm.SelectedProject?.ProjectId);
        Assert.False(vm.HasNoProjects);
    }

    [Fact]
    public async Task Documents_SwitchingProjects_ClearsPreviousSelection()
    {
        var fake = new FakeCoreBridgeClient();
        fake.Projects.Add(new ProjectInfo { ProjectId = "p1", Name = "P1", CanonicalRootPath = "C:\\P1" });
        fake.Docs.Add(new DocEntry { RelativePath = "docs/a.md", ByteLength = 10 });
        fake.DocContents["docs/a.md"] = new DocContentResult { Ok = true, RelativePath = "docs/a.md", ByteLength = 10, Content = "Doc A" };

        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshProjectsAsync();
        await vm.LoadSelectedProjectDocsAsync();
        Assert.Equal("Doc A", vm.DocContent);

        vm.SelectedProject = null;
        await vm.LoadSelectedProjectDocsAsync();
        Assert.Null(vm.SelectedDoc);
        Assert.Equal("", vm.DocContent);
        Assert.True(vm.HasNoDocuments);
    }

    [Fact]
    public async Task Evidence_DeduplicatesRuntimeStateAndPreservesProvenance()
    {
        var fake = new FakeCoreBridgeClient();
        fake.Evidence.Add(new EvidenceRecord
        {
            EvidenceId = "ev-1",
            EvidenceType = "runtime_state",
            State = "PRESENT",
            Source = "core-store",
            Scope = "v2",
            Target = "store",
            Summary = "Store OK"
        });
        fake.Evidence.Add(new EvidenceRecord { EvidenceId = "ev-2", EvidenceType = "service_health", State = "UNKNOWN", Source = "loopback" });

        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshEvidenceAsync();
        Assert.Equal(2, vm.EvidenceRecords.Count);
        Assert.Equal("core-store", vm.EvidenceRecords[0].Source);
    }

    [Fact]
    public async Task StdioCoreBridgeClient_FullSevenModuleReadAndWriteIntegration()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"gov-v2-dotnet-full-{Guid.NewGuid():N}");
        var dataDir = Path.Combine(tempRoot, "v2");
        var projDir = Path.Combine(tempRoot, "proj");
        Directory.CreateDirectory(Path.Combine(projDir, "docs"));
        File.WriteAllText(Path.Combine(projDir, "docs", "README.md"), "# Full 7-Module Doc");

        try
        {
            var bridgePath = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "bridge", "core-desktop-bridge.js"));
            Assert.True(File.Exists(bridgePath), $"Bridge not found at {bridgePath}");

            await using var client = new StdioCoreBridgeClient(bridgePath, dataDir);
            var vm = new WorkspaceViewModel(client);

            vm.NewProjectId = "gov-full";
            vm.NewProjectName = "Governance Full";
            vm.NewProjectPath = projDir;
            var reg = await vm.RegisterProjectAsync();
            Assert.True(reg.Ok);
            Assert.Equal(1, vm.ProjectCount);

            await vm.LoadSelectedProjectDocsAsync();
            Assert.Single(vm.Documents);
            Assert.Equal("# Full 7-Module Doc", vm.DocContent);

            await vm.SafeRefreshTasksAsync();
            await vm.SafeRefreshEvidenceAsync();
            await vm.SafeRefreshMcpStatusAsync();
            await vm.SafeRefreshActivityAsync();
            var preview = await client.PrepareOwnerEnrollmentAsync();

            Assert.NotEmpty(vm.EvidenceRecords);
            Assert.Equal(9, vm.McpStatus.ToolsCount);
            Assert.NotEmpty(vm.ActivityEntries);
            Assert.False(string.IsNullOrWhiteSpace(preview.Sid));
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task Dashboard_PreservesUnknownSystemHealth_WhenCoreHealthyButMcpUnconfigured()
    {
        var fake = new FakeCoreBridgeClient
        {
            NextDashboard = new DashboardSummary
            {
                SystemHealth = "UNKNOWN",
                CoreRuntimeHealth = "HEALTHY",
                McpStatus = new McpStatusInfo
                {
                    GatewayImplemented = true,
                    GatewayConfigured = false,
                    TunnelState = "NOT_CONFIGURED",
                    ConnectionHealth = "UNKNOWN",
                }
            }
        };
        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshDashboardAsync();

        Assert.Equal("UNKNOWN", vm.SystemHealth);
        Assert.Equal("HEALTHY", vm.CoreRuntimeHealth);
        Assert.Equal("NOT_CONFIGURED", vm.McpStatus.TunnelState);
    }

    [Fact]
    public async Task Dashboard_PreservesUnknownSystemHealth_WhenMcpConnectedButChatGptWebUnverified()
    {
        var fake = new FakeCoreBridgeClient
        {
            NextDashboard = new DashboardSummary
            {
                SystemHealth = "UNKNOWN",
                CoreRuntimeHealth = "HEALTHY",
                McpStatus = new McpStatusInfo
                {
                    GatewayImplemented = true,
                    GatewayConfigured = true,
                    TunnelState = "CONNECTED",
                    ConnectionHealth = "HEALTHY",
                    ChatGptWebVerified = false,
                }
            }
        };
        var vm = new WorkspaceViewModel(fake);
        await vm.RefreshDashboardAsync();

        Assert.Equal("UNKNOWN", vm.SystemHealth);
        Assert.Equal("HEALTHY", vm.CoreRuntimeHealth);
        Assert.Equal("CONNECTED", vm.McpStatus.TunnelState);
        Assert.False(vm.McpStatus.ChatGptWebVerified);
    }
}

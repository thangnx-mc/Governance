using Governance.V2.CoreClient.Models;

namespace Governance.V2.CoreClient.Services;

public interface ICoreBridgeClient : IAsyncDisposable
{
    Task<DashboardSummary> GetDashboardSummaryAsync(CancellationToken ct = default);
    Task<IReadOnlyList<ProjectInfo>> ListProjectsAsync(CancellationToken ct = default);
    Task<OperationResult> RegisterProjectAsync(string projectId, string name, string canonicalRootPath, CancellationToken ct = default);
    Task<(IReadOnlyList<DocEntry> Files, bool Truncated, string? TruncationReason)> ListProjectDocsAsync(string projectId, CancellationToken ct = default);
    Task<DocContentResult> ReadProjectFileAsync(string projectId, string relativePath, CancellationToken ct = default);
    Task<(IReadOnlyList<TaskRecord> Tasks, IReadOnlyList<TaskRecord> Inbox, bool Truncated)> ListTasksAsync(string? projectId = null, CancellationToken ct = default);
    Task<OperationResult> ApproveInboxTaskAsync(string projectId, string taskId, bool confirm, CancellationToken ct = default);
    Task<OperationResult> RejectInboxTaskAsync(string projectId, string taskId, bool confirm, string reason, CancellationToken ct = default);
    Task<(IReadOnlyList<EvidenceRecord> Records, EvidenceRecord? RuntimeState)> ListEvidenceAsync(string? evidenceType = null, CancellationToken ct = default);
    Task<McpStatusInfo> GetMcpStatusAsync(CancellationToken ct = default);
    Task<IReadOnlyList<ActivityEntry>> ListActivityAsync(int limit = 100, CancellationToken ct = default);
    Task<OwnerEnrollmentPreview> PrepareOwnerEnrollmentAsync(CancellationToken ct = default);
    Task<OperationResult> EnrollOwnerSidAsync(bool confirm, string expectedSid, CancellationToken ct = default);
}

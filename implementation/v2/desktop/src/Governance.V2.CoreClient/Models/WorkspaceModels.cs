namespace Governance.V2.CoreClient.Models;

public enum WorkspaceSection
{
    Dashboard,
    Projects,
    Documents,
    Tasks,
    Evidence,
    McpStatus,
    Activity
}

public sealed class ProjectInfo
{
    public string ProjectId { get; set; } = "";
    public string Name { get; set; } = "";
    public string CanonicalRootPath { get; set; } = "";
    public string DocsRoot { get; set; } = "docs";
    public string ReportsRoot { get; set; } = "reports";
    public string Status { get; set; } = "";
    public string RegisteredAtUtc { get; set; } = "";
    public string AccessibilityStatus { get; set; } = "UNKNOWN";
    public bool Accessible { get; set; }
    public List<string> AllowedReadRoots { get; set; } = new();
}

public sealed class DocEntry
{
    public string RelativePath { get; set; } = "";
    public long ByteLength { get; set; }
}

public sealed class DocContentResult
{
    public bool Ok { get; set; }
    public string Code { get; set; } = "";
    public string Message { get; set; } = "";
    public string RelativePath { get; set; } = "";
    public long ByteLength { get; set; }
    public long TotalFileBytes { get; set; }
    public bool Truncated { get; set; }
    public string Content { get; set; } = "";
}

public sealed class TaskRecord
{
    public string TaskId { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string Phase { get; set; } = "";
    public string Title { get; set; } = "";
    public string Scope { get; set; } = "";
    public string Status { get; set; } = "";
    public string SubmissionSource { get; set; } = "";
    public string SubmittedBy { get; set; } = "";
    public string SubmittedAtUtc { get; set; } = "";
    public string ApprovalSource { get; set; } = "";
    public string ApprovedPrincipal { get; set; } = "";
    public string RejectionReason { get; set; } = "";
    public bool IsInboxItem { get; set; }
}

public sealed class EvidenceRecord
{
    public string EvidenceId { get; set; } = "";
    public string EvidenceType { get; set; } = "";
    public string State { get; set; } = "UNKNOWN";
    public string CollectedState { get; set; } = "UNKNOWN";
    public string Source { get; set; } = "";
    public string CollectedAtUtc { get; set; } = "";
    public string Scope { get; set; } = "";
    public string Target { get; set; } = "";
    public string Summary { get; set; } = "";
    public bool IsStale { get; set; }
    public int TtlSeconds { get; set; }
    public bool IntegrityComplete { get; set; }
    public string ErrorCode { get; set; } = "";
    public string ErrorMessage { get; set; } = "";
}

public sealed class McpStatusInfo
{
    public bool GatewayImplemented { get; set; }
    public bool GatewayConfigured { get; set; }
    public string TunnelState { get; set; } = "UNKNOWN";
    public string ConnectionHealth { get; set; } = "UNKNOWN";
    public bool ChatGptWebVerified { get; set; }
    public string? LastHeartbeatUtc { get; set; }
    public int ToolsCount { get; set; }
    public int ReadOnlyToolsCount { get; set; }
    public int WriteToolsCount { get; set; }
    public string ExchangeChannel { get; set; } = "";
    public string? Error { get; set; }
}

public sealed class ActivityEntry
{
    public string TimestampUtc { get; set; } = "";
    public string EventType { get; set; } = "";
    public string DetailsJson { get; set; } = "";
}

public sealed class DashboardSummary
{
    public string SystemHealth { get; set; } = "UNKNOWN";
    public string CoreRuntimeHealth { get; set; } = "UNKNOWN";
    public int ProjectCount { get; set; }
    public int PendingApprovalsCount { get; set; }
    public EvidenceRecord? RuntimeState { get; set; }
    public McpStatusInfo? McpStatus { get; set; }
    public List<ActivityEntry> RecentActivity { get; set; } = new();
}

public sealed class OwnerEnrollmentPreview
{
    public string Account { get; set; } = "";
    public string Sid { get; set; } = "";
    public string PolicyPath { get; set; } = "";
    public bool AlreadyEnrolled { get; set; }
    public string TrustLimitation { get; set; } = "";
}

public sealed class OperationResult
{
    public bool Ok { get; set; }
    public string Code { get; set; } = "";
    public string Message { get; set; } = "";
}

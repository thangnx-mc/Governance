using System.Diagnostics;
using System.Text.Json;
using Governance.V2.CoreClient.Models;

namespace Governance.V2.CoreClient.Services;

public sealed class StdioCoreBridgeClient : ICoreBridgeClient
{
    private readonly string _bridgeScriptPath;
    private readonly string? _dataDir;
    private readonly string _nodeExecutable;
    private readonly SemaphoreSlim _rpcLock = new(1, 1);
    private Process? _process;
    private int _nextId = 1;
    private bool _disposed;

    public StdioCoreBridgeClient(string bridgeScriptPath, string? dataDir = null, string nodeExecutable = "node")
    {
        _bridgeScriptPath = bridgeScriptPath ?? throw new ArgumentNullException(nameof(bridgeScriptPath));
        _dataDir = dataDir;
        _nodeExecutable = nodeExecutable;
    }

    private void EnsureStarted()
    {
        if (_disposed) throw new ObjectDisposedException(nameof(StdioCoreBridgeClient));
        if (_process is { HasExited: false }) return;

        var psi = new ProcessStartInfo
        {
            FileName = _nodeExecutable,
            Arguments = $"\"{_bridgeScriptPath}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8,
        };
        if (!string.IsNullOrWhiteSpace(_dataDir))
        {
            psi.Environment["GOVERNANCE_V2_DIR"] = _dataDir;
        }

        _process = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start Governance Core Desktop Bridge.");
        _process.BeginErrorReadLine();
    }

    private async Task<JsonElement> InvokeAsync(string method, object? @params, CancellationToken ct)
    {
        await _rpcLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            EnsureStarted();
            var proc = _process!;
            var id = _nextId++;
            var payload = JsonSerializer.Serialize(new { jsonrpc = "2.0", id, method, @params = @params ?? new { } });

            await proc.StandardInput.WriteLineAsync(payload.AsMemory(), ct).ConfigureAwait(false);
            await proc.StandardInput.FlushAsync(ct).ConfigureAwait(false);

            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(10));

            var line = await proc.StandardOutput.ReadLineAsync(timeoutCts.Token).ConfigureAwait(false);
            if (line is null)
            {
                throw new InvalidOperationException("Core Desktop Bridge closed stdout unexpectedly.");
            }

            using var doc = JsonDocument.Parse(line);
            if (doc.RootElement.TryGetProperty("error", out var errProp))
            {
                var msg = errProp.TryGetProperty("message", out var m) ? m.GetString() : "Bridge JSON-RPC error";
                throw new InvalidOperationException(msg);
            }
            if (!doc.RootElement.TryGetProperty("result", out var resultProp))
            {
                throw new InvalidOperationException("Bridge response missing result.");
            }
            return resultProp.Clone();
        }
        finally
        {
            _rpcLock.Release();
        }
    }

    private static string GetStr(JsonElement el, string prop, string fallback = "")
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String
            ? v.GetString() ?? fallback
            : fallback;

    private static bool GetBool(JsonElement el, string prop, bool fallback = false)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False)
            ? v.GetBoolean()
            : fallback;

    private static int GetInt(JsonElement el, string prop, int fallback = 0)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) && v.TryGetInt32(out var i)
            ? i
            : fallback;

    private static long GetLong(JsonElement el, string prop, long fallback = 0)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) && v.TryGetInt64(out var l)
            ? l
            : fallback;

    private static EvidenceRecord ParseEvidence(JsonElement el)
    {
        var rec = new EvidenceRecord
        {
            EvidenceId = GetStr(el, "evidenceId"),
            EvidenceType = GetStr(el, "evidenceType"),
            State = GetStr(el, "state", "UNKNOWN"),
            CollectedState = GetStr(el, "collectedState", "UNKNOWN"),
            Source = GetStr(el, "source"),
            CollectedAtUtc = GetStr(el, "collectedAtUtc"),
            Scope = GetStr(el, "scope"),
            Target = GetStr(el, "target"),
            Summary = GetStr(el, "summary"),
        };
        if (el.TryGetProperty("freshness", out var f) && f.ValueKind == JsonValueKind.Object)
        {
            rec.IsStale = GetBool(f, "isStale");
            rec.TtlSeconds = GetInt(f, "ttlSeconds");
        }
        if (el.TryGetProperty("integrity", out var integ) && integ.ValueKind == JsonValueKind.Object)
        {
            rec.IntegrityComplete = GetBool(integ, "complete");
        }
        if (el.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.Object)
        {
            rec.ErrorCode = GetStr(err, "code");
            rec.ErrorMessage = GetStr(err, "message");
        }
        return rec;
    }

    private static McpStatusInfo ParseMcpStatus(JsonElement el) => new()
    {
        GatewayImplemented = GetBool(el, "gatewayImplemented"),
        GatewayConfigured = GetBool(el, "gatewayConfigured"),
        TunnelState = GetStr(el, "tunnelState", "UNKNOWN"),
        ConnectionHealth = GetStr(el, "connectionHealth", "UNKNOWN"),
        ChatGptWebVerified = GetBool(el, "chatGptWebVerified"),
        LastHeartbeatUtc = el.TryGetProperty("lastHeartbeatUtc", out var hb) && hb.ValueKind == JsonValueKind.String ? hb.GetString() : null,
        ToolsCount = GetInt(el, "toolsCount"),
        ReadOnlyToolsCount = GetInt(el, "readOnlyToolsCount"),
        WriteToolsCount = GetInt(el, "writeToolsCount"),
        ExchangeChannel = GetStr(el, "exchangeChannel"),
        Error = el.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String ? err.GetString() : null,
    };

    private static TaskRecord ParseTask(JsonElement el, bool isInbox) => new()
    {
        TaskId = GetStr(el, "taskId"),
        ProjectId = GetStr(el, "projectId"),
        Phase = GetStr(el, "phase"),
        Title = GetStr(el, "title"),
        Scope = GetStr(el, "scope"),
        Status = GetStr(el, "status"),
        SubmissionSource = GetStr(el, "submissionSource"),
        SubmittedBy = GetStr(el, "submittedBy"),
        SubmittedAtUtc = GetStr(el, "submittedAtUtc"),
        ApprovalSource = GetStr(el, "approvalSource"),
        ApprovedPrincipal = GetStr(el, "approvedPrincipal"),
        RejectionReason = GetStr(el, "rejectionReason"),
        IsInboxItem = isInbox,
    };

    private static ActivityEntry ParseActivity(JsonElement el) => new()
    {
        TimestampUtc = GetStr(el, "timestampUtc"),
        EventType = GetStr(el, "eventType"),
        DetailsJson = el.TryGetProperty("details", out var d) ? d.GetRawText() : "{}",
    };

    public async Task<DashboardSummary> GetDashboardSummaryAsync(CancellationToken ct = default)
    {
        var el = await InvokeAsync("dashboard.summary", null, ct).ConfigureAwait(false);
        var summary = new DashboardSummary
        {
            SystemHealth = GetStr(el, "systemHealth", "UNKNOWN"),
            CoreRuntimeHealth = GetStr(el, "coreRuntimeHealth", "UNKNOWN"),
            ProjectCount = GetInt(el, "projectCount"),
            PendingApprovalsCount = GetInt(el, "pendingApprovalsCount"),
            RuntimeState = el.TryGetProperty("runtimeState", out var rs) && rs.ValueKind == JsonValueKind.Object ? ParseEvidence(rs) : null,
            McpStatus = el.TryGetProperty("mcpStatus", out var ms) && ms.ValueKind == JsonValueKind.Object ? ParseMcpStatus(ms) : null,
        };
        if (el.TryGetProperty("recentActivity", out var ra) && ra.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in ra.EnumerateArray()) summary.RecentActivity.Add(ParseActivity(item));
        }
        return summary;
    }

    public async Task<IReadOnlyList<ProjectInfo>> ListProjectsAsync(CancellationToken ct = default)
    {
        var el = await InvokeAsync("projects.list", null, ct).ConfigureAwait(false);
        var list = new List<ProjectInfo>();
        if (el.TryGetProperty("projects", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in arr.EnumerateArray())
            {
                var info = new ProjectInfo
                {
                    ProjectId = GetStr(p, "projectId"),
                    Name = GetStr(p, "name"),
                    CanonicalRootPath = GetStr(p, "canonicalRootPath"),
                    DocsRoot = GetStr(p, "docsRoot", "docs"),
                    ReportsRoot = GetStr(p, "reportsRoot", "reports"),
                    Status = GetStr(p, "status"),
                    RegisteredAtUtc = GetStr(p, "registeredAtUtc"),
                };
                if (p.TryGetProperty("accessibility", out var acc) && acc.ValueKind == JsonValueKind.Object)
                {
                    info.AccessibilityStatus = GetStr(acc, "status", "UNKNOWN");
                    info.Accessible = GetBool(acc, "accessible");
                }
                if (p.TryGetProperty("allowedReadRoots", out var roots) && roots.ValueKind == JsonValueKind.Array)
                {
                    foreach (var r in roots.EnumerateArray())
                    {
                        if (r.ValueKind == JsonValueKind.String && r.GetString() is { } s) info.AllowedReadRoots.Add(s);
                    }
                }
                list.Add(info);
            }
        }
        return list;
    }

    public async Task<OperationResult> RegisterProjectAsync(string projectId, string name, string canonicalRootPath, CancellationToken ct = default)
    {
        var el = await InvokeAsync("projects.register", new { projectId, name, canonicalRootPath }, ct).ConfigureAwait(false);
        return new OperationResult
        {
            Ok = GetBool(el, "ok"),
            Code = GetStr(el, "code"),
            Message = GetStr(el, "message", GetStr(el, "error")),
        };
    }

    public async Task<(IReadOnlyList<DocEntry> Files, bool Truncated, string? TruncationReason)> ListProjectDocsAsync(string projectId, CancellationToken ct = default)
    {
        var el = await InvokeAsync("docs.list", new { projectId }, ct).ConfigureAwait(false);
        var files = new List<DocEntry>();
        if (el.TryGetProperty("files", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var f in arr.EnumerateArray())
            {
                files.Add(new DocEntry { RelativePath = GetStr(f, "relativePath"), ByteLength = GetLong(f, "byteLength") });
            }
        }
        var reason = el.TryGetProperty("truncationReason", out var tr) && tr.ValueKind == JsonValueKind.String ? tr.GetString() : null;
        return (files, GetBool(el, "truncated"), reason);
    }

    public async Task<DocContentResult> ReadProjectFileAsync(string projectId, string relativePath, CancellationToken ct = default)
    {
        var el = await InvokeAsync("docs.read", new { projectId, relativePath }, ct).ConfigureAwait(false);
        return new DocContentResult
        {
            Ok = GetBool(el, "ok"),
            Code = GetStr(el, "code"),
            Message = GetStr(el, "message"),
            RelativePath = GetStr(el, "relativePath", relativePath),
            ByteLength = GetLong(el, "byteLength"),
            TotalFileBytes = GetLong(el, "totalFileBytes"),
            Truncated = GetBool(el, "truncated"),
            Content = GetStr(el, "content"),
        };
    }

    public async Task<(IReadOnlyList<TaskRecord> Tasks, IReadOnlyList<TaskRecord> Inbox, bool Truncated)> ListTasksAsync(string? projectId = null, CancellationToken ct = default)
    {
        var @params = string.IsNullOrWhiteSpace(projectId) ? (object)new { } : new { projectId };
        var el = await InvokeAsync("tasks.list", @params, ct).ConfigureAwait(false);
        var tasks = new List<TaskRecord>();
        var inbox = new List<TaskRecord>();
        if (el.TryGetProperty("tasks", out var tArr) && tArr.ValueKind == JsonValueKind.Array)
        {
            foreach (var t in tArr.EnumerateArray()) tasks.Add(ParseTask(t, false));
        }
        if (el.TryGetProperty("inbox", out var iArr) && iArr.ValueKind == JsonValueKind.Array)
        {
            foreach (var i in iArr.EnumerateArray()) inbox.Add(ParseTask(i, true));
        }
        return (tasks, inbox, GetBool(el, "truncated"));
    }

    public async Task<OperationResult> ApproveInboxTaskAsync(string projectId, string taskId, bool confirm, CancellationToken ct = default)
    {
        var el = await InvokeAsync("tasks.approve", new { projectId, taskId, confirm }, ct).ConfigureAwait(false);
        return new OperationResult { Ok = GetBool(el, "ok"), Code = GetStr(el, "code"), Message = GetStr(el, "error", GetStr(el, "message")) };
    }

    public async Task<OperationResult> RejectInboxTaskAsync(string projectId, string taskId, bool confirm, string reason, CancellationToken ct = default)
    {
        var el = await InvokeAsync("tasks.reject", new { projectId, taskId, confirm, reason }, ct).ConfigureAwait(false);
        return new OperationResult { Ok = GetBool(el, "ok"), Code = GetStr(el, "code"), Message = GetStr(el, "error", GetStr(el, "message")) };
    }

    public async Task<(IReadOnlyList<EvidenceRecord> Records, EvidenceRecord? RuntimeState)> ListEvidenceAsync(string? evidenceType = null, CancellationToken ct = default)
    {
        var @params = string.IsNullOrWhiteSpace(evidenceType) || evidenceType == "ALL" ? (object)new { } : new { evidenceType };
        var el = await InvokeAsync("evidence.list", @params, ct).ConfigureAwait(false);
        var records = new List<EvidenceRecord>();
        if (el.TryGetProperty("records", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var r in arr.EnumerateArray()) records.Add(ParseEvidence(r));
        }
        var rs = el.TryGetProperty("runtimeState", out var rsEl) && rsEl.ValueKind == JsonValueKind.Object ? ParseEvidence(rsEl) : null;
        return (records, rs);
    }

    public async Task<McpStatusInfo> GetMcpStatusAsync(CancellationToken ct = default)
        => ParseMcpStatus(await InvokeAsync("mcp.status", null, ct).ConfigureAwait(false));

    public async Task<IReadOnlyList<ActivityEntry>> ListActivityAsync(int limit = 100, CancellationToken ct = default)
    {
        var el = await InvokeAsync("activity.list", new { limit }, ct).ConfigureAwait(false);
        var entries = new List<ActivityEntry>();
        if (el.TryGetProperty("entries", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray()) entries.Add(ParseActivity(item));
        }
        return entries;
    }

    public async Task<OwnerEnrollmentPreview> PrepareOwnerEnrollmentAsync(CancellationToken ct = default)
    {
        var el = await InvokeAsync("owner.preview", null, ct).ConfigureAwait(false);
        var p = el.TryGetProperty("preview", out var prev) ? prev : el;
        return new OwnerEnrollmentPreview
        {
            Account = GetStr(p, "account"),
            Sid = GetStr(p, "sid"),
            PolicyPath = GetStr(p, "policyPath"),
            AlreadyEnrolled = GetBool(p, "alreadyEnrolled"),
            TrustLimitation = GetStr(p, "trustLimitation"),
        };
    }

    public async Task<OperationResult> EnrollOwnerSidAsync(bool confirm, string expectedSid, CancellationToken ct = default)
    {
        var el = await InvokeAsync("owner.enroll", new { confirm, expectedSid }, ct).ConfigureAwait(false);
        return new OperationResult { Ok = GetBool(el, "ok"), Code = GetStr(el, "code"), Message = GetStr(el, "error", GetStr(el, "message")) };
    }

    public ValueTask DisposeAsync()
    {
        if (_disposed) return ValueTask.CompletedTask;
        _disposed = true;
        try
        {
            if (_process is { HasExited: false })
            {
                _process.StandardInput.Close();
                if (!_process.WaitForExit(1500))
                {
                    _process.Kill(entireProcessTree: true);
                }
            }
        }
        catch
        {
            // Ignore shutdown races
        }
        finally
        {
            try { _process?.Dispose(); } catch { }
        }
        return ValueTask.CompletedTask;
    }
}

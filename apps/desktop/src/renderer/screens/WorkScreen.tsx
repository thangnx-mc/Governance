import type {
  EvidenceSummaryItem,
  OrchestratorRunSummary,
  PendingApprovalSummary,
} from '../../shared/ipc-schema.ts';
import { formatEvidenceSentenceVi, formatLocalTime } from '../utils/formatters.ts';

interface WorkScreenProps {
  readonly totalPendingCount: number;
  readonly pendingApprovals: readonly PendingApprovalSummary[];
  readonly pendingMerges: readonly {
    readonly run: OrchestratorRunSummary;
    readonly merge: OrchestratorRunSummary['pendingMerges'][number];
  }[];
  readonly evidenceItems: readonly EvidenceSummaryItem[];
  readonly onRefresh: () => void;
  readonly onDecideApproval: (approvalId: string, actionHash: string, approved: boolean) => Promise<void>;
  readonly onApproveMerge: (mergeId: string, mergeHash: string) => Promise<void>;
}

export function WorkScreen({
  totalPendingCount,
  pendingApprovals,
  pendingMerges,
  evidenceItems,
  onRefresh,
  onDecideApproval,
  onApproveMerge,
}: WorkScreenProps) {
  return (
    <div data-testid="work-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px', color: '#e2e8f0' }}>
      <div
        data-testid="pending-approvals-section"
        style={{
          padding: '14px',
          background: '#111827',
          border: '1px solid #334155',
          borderRadius: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '16px' }}>Chờ bạn duyệt ({totalPendingCount})</h2>
          <button
            type="button"
            data-testid="refresh-evidence-btn"
            onClick={onRefresh}
            style={{ fontSize: '11px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
          >
            Làm mới
          </button>
        </div>

        {totalPendingCount === 0 ? (
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>
            Hiện không có lệnh hoặc thay đổi nhánh nào đang chờ bạn duyệt.
          </div>
        ) : null}

        {pendingApprovals.map((apr) => (
          <div
            key={apr.approvalId}
            data-testid="approval-card"
            style={{
              padding: '10px 12px',
              background: '#1e1b4b',
              border: '1px solid #6366f1',
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ fontSize: '13px' }}>
                <div style={{ fontWeight: 600 }}>Yêu cầu duyệt thực thi</div>
                <div>{apr.summary}</div>
                <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '2px' }}>
                  Hết hạn lúc: {formatLocalTime(apr.expiresAtUtc)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  data-testid="approve-action-btn"
                  onClick={() => void onDecideApproval(apr.approvalId, apr.actionHash, true)}
                  style={{ background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                >
                  Duyệt
                </button>
                <button
                  type="button"
                  data-testid="deny-action-btn"
                  onClick={() => void onDecideApproval(apr.approvalId, apr.actionHash, false)}
                  style={{ background: '#dc2626', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                >
                  Từ chối
                </button>
              </div>
            </div>
            <details style={{ fontSize: '11px', color: '#cbd5e1' }}>
              <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
              <div style={{ marginTop: '4px' }}>
                Mã duyệt: {apr.approvalId} | Nguồn: {apr.actor} | Hash: {apr.actionHash}
              </div>
            </details>
          </div>
        ))}

        {pendingMerges.map(({ run, merge }) => (
          <div
            key={merge.mergeId}
            style={{
              padding: '10px 12px',
              background: '#0b1220',
              border: '1px solid #334155',
              borderRadius: '6px',
              fontSize: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <strong>Chờ duyệt gộp nhánh:</strong> {run.goal} ({merge.branchName} → {merge.targetBranch})
              </div>
              <button
                type="button"
                data-testid="approve-merge-btn"
                onClick={() => void onApproveMerge(merge.mergeId, merge.mergeHash)}
                style={{ background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
              >
                Duyệt gộp nhánh
              </button>
            </div>
            <pre
              data-testid="merge-diff-preview"
              style={{
                margin: 0,
                padding: '8px',
                background: '#020617',
                borderRadius: '4px',
                maxHeight: '140px',
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {merge.diffText || '(không có thay đổi)'}
            </pre>
          </div>
        ))}
      </div>

      <div
        style={{
          padding: '14px',
          background: '#111827',
          border: '1px solid #334155',
          borderRadius: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <h2 style={{ margin: 0, fontSize: '16px' }}>Lịch sử hoạt động &amp; Bằng chứng</h2>
        <div data-testid="evidence-list" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {evidenceItems.length === 0 ? (
            <div style={{ fontSize: '12px', color: '#94a3b8' }}>
              Chưa có lịch sử hoạt động nào. Khi hoàn thành tác vụ hoặc gộp nhánh, lịch sử sẽ hiển thị tại đây.
            </div>
          ) : (
            evidenceItems.map((ev) => (
              <div
                key={ev.evidenceId}
                data-testid="evidence-row"
                style={{
                  padding: '10px',
                  background: '#0b1220',
                  border: '1px solid #1e293b',
                  borderRadius: '6px',
                  fontSize: '12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span>{formatEvidenceSentenceVi(ev)}</span>
                  <span style={{ color: ev.integrityStatus === 'VERIFIED' ? '#4ade80' : '#fbbf24', fontWeight: 600 }}>
                    {ev.integrityStatus === 'VERIFIED' ? 'Đã xác minh' : 'Chờ xác minh'}
                  </span>
                </div>
                <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                  Thời gian: {formatLocalTime(ev.timestampUtc)}
                </div>
                <details style={{ fontSize: '11px', color: '#94a3b8' }}>
                  <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
                  <div style={{ marginTop: '4px' }}>
                    Mã bằng chứng: {ev.evidenceId} | Vai trò: {ev.producedByRole} | Đường dẫn: {ev.executionPath} | Liên kết: {ev.correlationId}
                  </div>
                </details>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

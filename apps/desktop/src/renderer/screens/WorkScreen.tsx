import { useState } from 'react';
import type {
  EvidenceSummaryItem,
  OrchestratorRunSummary,
  PendingApprovalSummary,
} from '../../shared/ipc-schema.ts';
import { extractEvidenceDetailsVi, formatLocalTime } from '../utils/formatters.ts';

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
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<string, boolean>>({});
  return (
    <div data-testid="work-panel" className="screen-container">
      <div data-testid="pending-approvals-section" className="screen-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="screen-title">Chờ bạn duyệt ({totalPendingCount})</h2>
          <button
            type="button"
            data-testid="refresh-evidence-btn"
            className="btn-secondary"
            onClick={onRefresh}
          >
            Làm mới
          </button>
        </div>

        {totalPendingCount === 0 ? (
          <div className="screen-muted">
            Hiện không có lệnh hoặc thay đổi nhánh nào đang chờ bạn duyệt.
          </div>
        ) : null}

        {pendingApprovals.map((apr) => (
          <div
            key={apr.approvalId}
            data-testid="approval-card"
            className="screen-subcard"
            style={{ borderColor: 'var(--accent)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ fontSize: '13px' }}>
                <div style={{ fontWeight: 600 }}>Yêu cầu duyệt thực thi</div>
                <div>{apr.summary}</div>
                <div className="screen-muted" style={{ marginTop: '2px' }}>
                  Hết hạn lúc: {formatLocalTime(apr.expiresAtUtc)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  data-testid="approve-action-btn"
                  className="btn-primary"
                  style={{ background: 'var(--success)', color: '#fff' }}
                  onClick={() => void onDecideApproval(apr.approvalId, apr.actionHash, true)}
                >
                  Duyệt
                </button>
                <button
                  type="button"
                  data-testid="deny-action-btn"
                  className="kill-btn active"
                  onClick={() => void onDecideApproval(apr.approvalId, apr.actionHash, false)}
                >
                  Từ chối
                </button>
              </div>
            </div>
            <details className="screen-muted" style={{ fontSize: '11.5px' }}>
              <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
              <div style={{ marginTop: '4px', wordBreak: 'break-all' }}>
                Mã duyệt: {apr.approvalId} | Nguồn: {apr.actor} | Hash: {apr.actionHash}
              </div>
            </details>
          </div>
        ))}

        {pendingMerges.map(({ run, merge }) => {
          const isExpanded = Boolean(expandedDiffIds[merge.mergeId]);
          const isLongDiff = (merge.diffText ?? '').length > 600;
          return (
            <div key={merge.mergeId} className="screen-subcard">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  position: 'sticky',
                  top: 0,
                  background: 'var(--bg-surface)',
                  padding: '4px 0',
                  zIndex: 2,
                }}
              >
                <div style={{ fontSize: '13px' }}>
                  <strong>Chờ duyệt gộp nhánh:</strong> {run.goal} (<code>{merge.branchName}</code> → <code>{merge.targetBranch}</code>)
                </div>
                <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                  {isLongDiff ? (
                    <button
                      type="button"
                      data-testid="toggle-full-diff-btn"
                      className="btn-secondary"
                      onClick={() =>
                        setExpandedDiffIds((prev) => ({ ...prev, [merge.mergeId]: !isExpanded }))
                      }
                    >
                      {isExpanded ? 'Thu gọn diff' : 'Xem đầy đủ diff'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-testid="approve-merge-btn"
                    className="btn-primary"
                    style={{ background: 'var(--success)', color: '#fff' }}
                    onClick={() => void onApproveMerge(merge.mergeId, merge.mergeHash)}
                  >
                    Duyệt gộp nhánh
                  </button>
                </div>
              </div>
              <pre
                data-testid="merge-diff-preview"
                style={{
                  margin: 0,
                  padding: '8px 10px',
                  background: 'var(--bg-code)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '6px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12px',
                  maxHeight: isExpanded ? 'none' : '180px',
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {merge.diffText || '(không có thay đổi)'}
              </pre>
            </div>
          );
        })}
      </div>

      <div className="screen-card">
        <h2 className="screen-title">Lịch sử hoạt động &amp; Bằng chứng</h2>
        <div data-testid="evidence-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {evidenceItems.length === 0 ? (
            <div className="screen-muted">
              Chưa có lịch sử hoạt động nào. Khi hoàn thành tác vụ hoặc gộp nhánh, lịch sử sẽ hiển thị tại đây.
            </div>
          ) : (
            evidenceItems.map((ev) => {
              const details = extractEvidenceDetailsVi(ev);
              return (
                <div key={ev.evidenceId} data-testid="evidence-row" className="screen-subcard">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                    <span>{details.sentence}</span>
                    <span
                      style={{
                        color: ev.integrityStatus === 'VERIFIED' ? 'var(--success)' : 'var(--warn)',
                        fontWeight: 600,
                        fontSize: '12px',
                        flexShrink: 0,
                      }}
                    >
                      {ev.integrityStatus === 'VERIFIED' ? 'Đã xác minh' : 'Chờ xác minh'}
                    </span>
                  </div>
                  {details.files.length > 0 ? (
                    <div data-testid="evidence-files" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {details.files.map((f) => (
                        <code key={f} className="md-inline-code" style={{ fontSize: '11px' }}>
                          {f}
                        </code>
                      ))}
                    </div>
                  ) : null}
                  <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                    Thời gian: {formatLocalTime(ev.timestampUtc)}
                  </div>
                  <details className="screen-muted" style={{ fontSize: '11.5px' }}>
                    <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
                    <div style={{ marginTop: '4px', wordBreak: 'break-all' }}>
                      Mã bằng chứng: {ev.evidenceId} | Vai trò: {ev.producedByRole} | Đường dẫn: {ev.executionPath} | Liên kết: {ev.correlationId}
                    </div>
                  </details>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

import type { UsageBreakdownRow, UsageSummarySnapshot } from '../../shared/ipc-schema.ts';
import { formatProviderDisplay } from '../utils/formatters.ts';

interface UsageScreenProps {
  readonly summary: UsageSummarySnapshot | null;
  readonly onRefresh: () => void;
}

function UsageTable({
  title,
  testId,
  rows,
  formatLabel,
}: {
  readonly title: string;
  readonly testId: string;
  readonly rows: readonly UsageBreakdownRow[];
  readonly formatLabel?: (row: UsageBreakdownRow) => string;
}) {
  return (
    <div className="screen-card" data-testid={testId}>
      <h2 className="screen-title">{title}</h2>
      {rows.length === 0 ? (
        <div className="screen-muted">Chưa có dữ liệu sử dụng.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' }}>
                <th style={{ padding: '6px 8px' }}>Mục</th>
                <th style={{ padding: '6px 8px' }}>Lượt gọi</th>
                <th style={{ padding: '6px 8px' }}>Lỗi</th>
                <th style={{ padding: '6px 8px' }}>Token vào</th>
                <th style={{ padding: '6px 8px' }}>Token ra</th>
                <th style={{ padding: '6px 8px' }}>Tổng token</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '6px 8px', fontWeight: 500 }}>
                    {formatLabel ? formatLabel(r) : r.label}
                  </td>
                  <td style={{ padding: '6px 8px' }}>{r.requestCount}</td>
                  <td style={{ padding: '6px 8px', color: r.errorCount > 0 ? 'var(--danger)' : 'inherit' }}>
                    {r.errorCount}
                  </td>
                  <td style={{ padding: '6px 8px' }}>{r.inputTokens.toLocaleString('vi-VN')}</td>
                  <td style={{ padding: '6px 8px' }}>{r.outputTokens.toLocaleString('vi-VN')}</td>
                  <td style={{ padding: '6px 8px' }}>
                    {r.totalTokens.toLocaleString('vi-VN')}
                    {r.hasEstimated ? ' (ước lượng)' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function UsageScreen({ summary, onRefresh }: UsageScreenProps) {
  return (
    <div data-testid="usage-panel" className="screen-container">
      <div className="screen-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="screen-title">Thống kê sử dụng Token &amp; Yêu cầu</h2>
          <button
            type="button"
            data-testid="refresh-usage-btn"
            className="btn-secondary"
            onClick={onRefresh}
          >
            Làm mới
          </button>
        </div>

        {!summary ? (
          <div className="screen-muted">Đang tải dữ liệu sử dụng...</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px' }}>
            <div className="screen-subcard" data-testid="usage-total-tokens">
              <div className="screen-muted">Tổng token</div>
              <div style={{ fontSize: '18px', fontWeight: 600 }}>
                {summary.totalTokens.toLocaleString('vi-VN')}
                {summary.hasEstimated ? ' (có ước lượng)' : ''}
              </div>
            </div>
            <div className="screen-subcard" data-testid="usage-total-requests">
              <div className="screen-muted">Tổng lượt gọi</div>
              <div style={{ fontSize: '18px', fontWeight: 600 }}>{summary.totalRequests}</div>
            </div>
            <div className="screen-subcard" data-testid="usage-total-errors">
              <div className="screen-muted">Số lỗi</div>
              <div
                style={{
                  fontSize: '18px',
                  fontWeight: 600,
                  color: summary.errorCount > 0 ? 'var(--danger)' : 'var(--text-primary)',
                }}
              >
                {summary.errorCount}
              </div>
            </div>
          </div>
        )}
      </div>

      {summary ? (
        <>
          <UsageTable title="Theo phiên chat" testId="usage-by-session" rows={summary.bySession} />
          <UsageTable title="Theo ngày" testId="usage-by-day" rows={summary.byDay} />
          <UsageTable
            title="Theo Provider"
            testId="usage-by-provider"
            rows={summary.byProvider}
            formatLabel={(r) => formatProviderDisplay(r.key)}
          />
        </>
      ) : null}
    </div>
  );
}

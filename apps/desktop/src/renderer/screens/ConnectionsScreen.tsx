import { useState } from 'react';
import type { ConnectionStatusSnapshot, PairingCodeSnapshot } from '../../shared/ipc-schema.ts';
import { formatLocalTime } from '../utils/formatters.ts';

interface ConnectionsScreenProps {
  readonly connectionStatus: ConnectionStatusSnapshot | null;
  readonly customPublicUrlInput: string;
  readonly onChangeCustomPublicUrlInput: (val: string) => void;
  readonly onSetConnectionStatus: (status: ConnectionStatusSnapshot | null) => void;
  readonly onRefreshConnection: () => Promise<void>;
  readonly onError: (msg: string) => void;
}

export function ConnectionsScreen({
  connectionStatus,
  customPublicUrlInput,
  onChangeCustomPublicUrlInput,
  onSetConnectionStatus,
  onRefreshConnection,
  onError,
}: ConnectionsScreenProps) {
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [copiedUrlMsg, setCopiedUrlMsg] = useState<string | null>(null);
  const [pairingCodeInfo, setPairingCodeInfo] = useState<PairingCodeSnapshot | null>(null);
  const [customPublicUrlError, setCustomPublicUrlError] = useState<string | null>(null);

  const pendingClients = connectionStatus?.clients.filter((c) => !c.approvedByOwner) ?? [];
  const connectedClients = connectionStatus?.clients.filter((c) => c.approvedByOwner) ?? [];

  return (
    <div data-testid="connections-panel" className="screen-container">
      <div className="screen-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <h2 className="screen-title">Kết nối AI ngoài (4 bước tuần tự)</h2>
          <button
            type="button"
            data-testid="refresh-connection-btn"
            className="btn-secondary"
            onClick={() => void onRefreshConnection()}
          >
            Làm mới
          </button>
        </div>

        <div
          data-testid="connections-doc-tools-note"
          className="screen-subcard"
          style={{ fontSize: '12.5px' }}
        >
          <div>
            <strong>Quyền ghi của AI ngoài:</strong> Nhóm tool tài liệu (<code>create_doc_file</code>, <code>update_doc_file</code>, <code>patch_doc_file</code>) ghi thẳng trong thư mục được phép, không hỏi (tự động sao lưu và ghi evidence). Yêu cầu sửa mã nguồn / công việc luôn chờ bạn duyệt qua hộp thoại của ứng dụng.
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="screen-muted">Loại tunnel / địa chỉ:</span>
          <button
            type="button"
            data-testid="connection-mode-tailscale"
            disabled={connectionBusy}
            className={`icon-btn${(connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL' ? ' active' : ''}`}
            onClick={async () => {
              setCustomPublicUrlError(null);
              setConnectionBusy(true);
              try {
                const res = await window.governance.connectionSetPublicUrl({ mode: 'TAILSCALE_FUNNEL' });
                if (res.ok) onSetConnectionStatus(res);
                else setCustomPublicUrlError(`${res.code}: ${res.message}`);
              } finally {
                setConnectionBusy(false);
              }
            }}
          >
            Tailscale Funnel (Chính)
          </button>
          <button
            type="button"
            data-testid="connection-mode-quick"
            disabled={connectionBusy}
            className={`icon-btn${connectionStatus?.publicUrlMode === 'QUICK_TUNNEL' ? ' active' : ''}`}
            onClick={async () => {
              setCustomPublicUrlError(null);
              setConnectionBusy(true);
              try {
                const res = await window.governance.connectionSetPublicUrl({ mode: 'QUICK_TUNNEL' });
                if (res.ok) onSetConnectionStatus(res);
                else setCustomPublicUrlError(`${res.code}: ${res.message}`);
              } finally {
                setConnectionBusy(false);
              }
            }}
          >
            Cloudflare Quick Tunnel (Dự phòng)
          </button>
          <button
            type="button"
            data-testid="connection-mode-custom"
            disabled={connectionBusy}
            className={`icon-btn${connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? ' active' : ''}`}
            onClick={async () => {
              setCustomPublicUrlError(null);
              if (connectionStatus?.customPublicBaseUrl) {
                setConnectionBusy(true);
                try {
                  const res = await window.governance.connectionSetPublicUrl({
                    mode: 'CUSTOM_PUBLIC_URL',
                    customPublicBaseUrl: connectionStatus.customPublicBaseUrl,
                  });
                  if (res.ok) onSetConnectionStatus(res);
                  else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                } finally {
                  setConnectionBusy(false);
                }
              } else {
                onSetConnectionStatus(
                  connectionStatus ? { ...connectionStatus, publicUrlMode: 'CUSTOM_PUBLIC_URL' } : null,
                );
              }
            }}
          >
            Địa chỉ công khai riêng
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div className="screen-subcard" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: '12.5px' }}>
              <strong>Bước 1. Bật máy chủ MCP cục bộ:</strong>{' '}
              <span className="screen-muted">{connectionStatus?.mcpRunning ? `Đang chạy (${connectionStatus.bindUrl})` : 'Đang tắt'}</span>
            </div>
            <button
              type="button"
              data-testid="toggle-mcp-btn"
              disabled={connectionBusy}
              className={connectionStatus?.mcpRunning ? 'kill-btn active' : 'btn-primary'}
              onClick={async () => {
                setConnectionBusy(true);
                try {
                  const res = connectionStatus?.mcpRunning
                    ? await window.governance.connectionStopMcp()
                    : await window.governance.connectionStartMcp({ port: 3871 });
                  if (res.ok) onSetConnectionStatus(res);
                  else onError(`${res.code}: ${res.message}`);
                } finally {
                  setConnectionBusy(false);
                }
              }}
            >
              {connectionStatus?.mcpRunning ? 'Tắt MCP Server' : 'Bật MCP Server'}
            </button>
          </div>

          {connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? (
            <div className="screen-subcard" style={{ opacity: connectionStatus?.mcpRunning ? 1 : 0.6 }}>
              <div style={{ fontSize: '12.5px' }}>
                <strong>Bước 2. Nhập địa chỉ công khai riêng (tự chạy Tailscale Funnel / tunnel riêng):</strong>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  data-testid="custom-public-url-input"
                  placeholder="https://ten-may.tailnet.ts.net"
                  value={customPublicUrlInput}
                  onChange={(e) => onChangeCustomPublicUrlInput(e.target.value)}
                  className="field-input"
                  style={{ flex: 1, minWidth: '240px' }}
                />
                <button
                  type="button"
                  data-testid="save-custom-public-url-btn"
                  disabled={connectionBusy}
                  className="btn-primary"
                  onClick={async () => {
                    setCustomPublicUrlError(null);
                    setConnectionBusy(true);
                    try {
                      const res = await window.governance.connectionSetPublicUrl({
                        mode: 'CUSTOM_PUBLIC_URL',
                        customPublicBaseUrl: customPublicUrlInput,
                      });
                      if (res.ok) onSetConnectionStatus(res);
                      else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                    } finally {
                      setConnectionBusy(false);
                    }
                  }}
                >
                  Lưu địa chỉ
                </button>
              </div>
              {customPublicUrlError ? (
                <div data-testid="custom-public-url-error" style={{ fontSize: '12px', color: 'var(--danger)' }}>
                  {customPublicUrlError}
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className="screen-subcard"
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                opacity: connectionStatus?.mcpRunning ? 1 : 0.6,
              }}
            >
              <div style={{ fontSize: '12.5px', flex: 1 }}>
                <strong>
                  {(connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL'
                    ? 'Bước 2. Bật Tailscale Funnel:'
                    : 'Bước 2. Bật Cloudflare Tunnel:'}
                </strong>{' '}
                <span className="screen-muted">{connectionStatus?.tunnelRunning ? `Đang chạy (${connectionStatus.tunnelUrl})` : 'Cần bật Bước 1 trước'}</span>
                {connectionStatus?.tunnelRunning ? (
                  <div
                    data-testid="tunnel-dns-status"
                    style={{
                      marginTop: '3px',
                      color:
                        connectionStatus.tunnelDnsState === 'READY'
                          ? 'var(--success)'
                          : connectionStatus.tunnelDnsState === 'FAILED'
                            ? 'var(--danger)'
                            : 'var(--warn)',
                    }}
                  >
                    {connectionStatus.tunnelDnsState === 'READY'
                      ? 'Sẵn sàng (đã kiểm tra metadata OAuth qua URL công khai)'
                      : connectionStatus.tunnelDnsState === 'FAILED'
                        ? 'DNS chưa sẵn sàng — hãy kiểm tra lại cấu hình hoặc đổi loại tunnel'
                        : connectionStatus.activeTunnelKind === 'QUICK_TUNNEL'
                          ? 'Đang chờ DNS (tránh hỏi dồn trong 30 giây đầu)...'
                          : 'Đang chờ DNS / kiểm tra URL công khai...'}
                  </div>
                ) : null}
                {connectionStatus?.tunnelError ? (
                  <div style={{ color: 'var(--danger)', marginTop: '2px' }}>Lỗi Tunnel: {connectionStatus.tunnelError}</div>
                ) : null}
                {connectionStatus?.tunnelGuidance ? (
                  <div
                    data-testid="tunnel-guidance"
                    style={{
                      marginTop: '6px',
                      padding: '8px 10px',
                      background: 'var(--accent-soft)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: '6px',
                    }}
                  >
                    {connectionStatus.tunnelGuidance}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                data-testid="toggle-tunnel-btn"
                disabled={connectionBusy || !connectionStatus?.mcpRunning}
                className={connectionStatus?.tunnelRunning ? 'kill-btn active' : 'btn-primary'}
                onClick={async () => {
                  setConnectionBusy(true);
                  try {
                    const res = connectionStatus?.tunnelRunning
                      ? await window.governance.connectionStopTunnel()
                      : await window.governance.connectionStartTunnel();
                    if (res.ok) {
                      onSetConnectionStatus(res);
                    } else {
                      await onRefreshConnection();
                      onError(`${res.code}: ${res.message}`);
                    }
                  } finally {
                    setConnectionBusy(false);
                  }
                }}
              >
                {connectionStatus?.tunnelRunning
                  ? (connectionStatus.activeTunnelKind === 'TAILSCALE_FUNNEL'
                      ? 'Tắt Tailscale Funnel'
                      : 'Tắt Cloudflare Tunnel')
                  : ((connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL'
                      ? 'Bật Tailscale Funnel'
                      : 'Bật Cloudflare Tunnel')}
              </button>
            </div>
          )}

          <div
            className="screen-subcard"
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              opacity: connectionStatus?.tunnelReady ? 1 : 0.6,
            }}
          >
            <div style={{ fontSize: '12.5px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>Bước 3. Sao chép URL gắn vào ChatGPT Web:</strong>
              <code data-testid="mcp-url-display" className="md-inline-code">
                {connectionStatus?.mcpEndpointUrl ?? '(Chưa bật Bước 1 & 2)'}
              </code>
              {copiedUrlMsg ? <span style={{ color: 'var(--success)' }}>{copiedUrlMsg}</span> : null}
            </div>
            <button
              type="button"
              data-testid="copy-mcp-url-btn"
              disabled={!connectionStatus?.tunnelReady || !connectionStatus?.mcpEndpointUrl}
              className="btn-secondary"
              onClick={() => {
                if (!connectionStatus?.mcpEndpointUrl) return;
                void navigator.clipboard?.writeText(connectionStatus.mcpEndpointUrl);
                setCopiedUrlMsg('Đã sao chép URL');
              }}
            >
              Sao chép URL
            </button>
          </div>

          <div
            className="screen-subcard"
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              opacity: connectionStatus?.tunnelReady ? 1 : 0.6,
            }}
          >
            <div style={{ fontSize: '12.5px' }}>
              <strong>Bước 4. Tạo mã ghép nối (dùng 1 lần):</strong>{' '}
              <span className="screen-muted">Hết hạn sau 5 phút, chỉ cấp cho client bạn tin cậy.</span>
            </div>
            <button
              type="button"
              data-testid="create-pairing-code-btn"
              disabled={!connectionStatus?.tunnelReady}
              className="btn-primary"
              onClick={async () => {
                const res = await window.governance.connectionCreatePairingCode();
                if (res.ok) setPairingCodeInfo(res);
                else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
              }}
            >
              Tạo mã ghép nối
            </button>
          </div>
        </div>

        {pairingCodeInfo ? (
          <div
            data-testid="pairing-code-display"
            className="screen-subcard"
            style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}
          >
            <div style={{ fontSize: '13px' }}>
              <strong>Mã ghép nối (dùng 1 lần):</strong> <code className="md-inline-code">{pairingCodeInfo.pairingCode}</code>
            </div>
            <div className="screen-muted">
              Hết hạn lúc: {formatLocalTime(pairingCodeInfo.expiresAtUtc)} | Số lần thử tối đa: {pairingCodeInfo.maxAttempts}
            </div>
          </div>
        ) : null}
      </div>

      <div className="screen-card">
        <div data-testid="clients-pending-section" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>Đang chờ ghép nối ({pendingClients.length})</div>
          {pendingClients.length === 0 ? (
            <div className="screen-muted">Không có client nào đang chờ ghép nối.</div>
          ) : (
            pendingClients.map((c) => (
              <div
                key={c.clientId}
                data-testid="oauth-client-row"
                className="screen-subcard"
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <div style={{ fontSize: '12.5px' }}>
                  <div>
                    <strong>{c.clientName}</strong> — Đang chờ xác nhận ghép nối
                  </div>
                  <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                    Đăng ký lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={`revoke-client-btn-${c.clientId}`}
                  className="kill-btn"
                  onClick={async () => {
                    const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                    if (res.ok) onSetConnectionStatus(res);
                    else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                  }}
                >
                  Thu hồi
                </button>
              </div>
            ))
          )}
        </div>

        <div data-testid="clients-connected-section" style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderTop: '1px solid var(--border-subtle)', paddingTop: '12px' }}>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>Đã kết nối ({connectedClients.length})</div>
          {connectedClients.length === 0 ? (
            <div className="screen-muted">Chưa có client nào hoàn tất ghép nối.</div>
          ) : (
            connectedClients.map((c) => (
              <div
                key={c.clientId}
                data-testid="oauth-client-row"
                className="screen-subcard"
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderColor: 'var(--success)' }}
              >
                <div style={{ fontSize: '12.5px' }}>
                  <div>
                    <strong>{c.clientName}</strong> — Đã kết nối
                  </div>
                  <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                    Kết nối lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={`revoke-client-btn-${c.clientId}`}
                  className="kill-btn"
                  onClick={async () => {
                    const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                    if (res.ok) onSetConnectionStatus(res);
                    else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                  }}
                >
                  Thu hồi
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

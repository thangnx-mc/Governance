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
    <div
      data-testid="connections-panel"
      style={{
        padding: '16px',
        background: '#111827',
        border: '1px solid #334155',
        borderRadius: '8px',
        color: '#e2e8f0',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
        <h2 style={{ margin: 0, fontSize: '16px' }}>Kết nối AI ngoài (4 bước tuần tự)</h2>
        <button
          type="button"
          data-testid="refresh-connection-btn"
          onClick={() => void onRefreshConnection()}
          style={{ fontSize: '11px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
        >
          Làm mới
        </button>
      </div>

      <div
        data-testid="connections-doc-tools-note"
        style={{
          padding: '8px 10px',
          background: '#0f172a',
          border: '1px solid #334155',
          borderRadius: '6px',
          fontSize: '12px',
          color: '#cbd5e1',
        }}
      >
        <strong>Quyền ghi của AI ngoài:</strong> Nhóm tool tài liệu (<code>create_doc_file</code>, <code>update_doc_file</code>, <code>patch_doc_file</code>) ghi thẳng trong thư mục được phép, không hỏi (tự động sao lưu và ghi evidence). Yêu cầu sửa mã nguồn / công việc luôn chờ bạn duyệt qua hộp thoại của ứng dụng.
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: '12px', color: '#94a3b8' }}>Loại tunnel / địa chỉ:</span>
        <button
          type="button"
          data-testid="connection-mode-tailscale"
          disabled={connectionBusy}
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
          style={{
            fontSize: '12px',
            padding: '5px 10px',
            borderRadius: '4px',
            border: '1px solid #334155',
            background: (connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL' ? '#2563eb' : '#1e293b',
            color: '#fff',
            cursor: 'pointer',
          }}
        >
          Tailscale Funnel (Chính)
        </button>
        <button
          type="button"
          data-testid="connection-mode-quick"
          disabled={connectionBusy}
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
          style={{
            fontSize: '12px',
            padding: '5px 10px',
            borderRadius: '4px',
            border: '1px solid #334155',
            background: connectionStatus?.publicUrlMode === 'QUICK_TUNNEL' ? '#2563eb' : '#1e293b',
            color: '#fff',
            cursor: 'pointer',
          }}
        >
          Cloudflare Quick Tunnel (Dự phòng)
        </button>
        <button
          type="button"
          data-testid="connection-mode-custom"
          disabled={connectionBusy}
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
          style={{
            fontSize: '12px',
            padding: '5px 10px',
            borderRadius: '4px',
            border: '1px solid #334155',
            background: connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? '#2563eb' : '#1e293b',
            color: '#fff',
            cursor: 'pointer',
          }}
        >
          Địa chỉ công khai riêng
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <div style={{ fontSize: '12px' }}>
            <strong>Bước 1. Bật máy chủ MCP cục bộ:</strong>{' '}
            <span>{connectionStatus?.mcpRunning ? `Đang chạy (${connectionStatus.bindUrl})` : 'Đang tắt'}</span>
          </div>
          <button
            type="button"
            data-testid="toggle-mcp-btn"
            disabled={connectionBusy}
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
            style={{
              background: connectionStatus?.mcpRunning ? '#dc2626' : '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              padding: '6px 12px',
              cursor: 'pointer',
              fontSize: '12px',
            }}
          >
            {connectionStatus?.mcpRunning ? 'Tắt MCP Server' : 'Bật MCP Server'}
          </button>
        </div>

        {connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? (
          <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px', opacity: connectionStatus?.mcpRunning ? 1 : 0.55 }}>
            <div style={{ fontSize: '12px' }}>
              <strong>Bước 2. Nhập địa chỉ công khai riêng (tự chạy Tailscale Funnel / tunnel riêng):</strong>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                data-testid="custom-public-url-input"
                placeholder="https://ten-may.tailnet.ts.net"
                value={customPublicUrlInput}
                onChange={(e) => onChangeCustomPublicUrlInput(e.target.value)}
                style={{ flex: 1, minWidth: '240px', background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '5px 8px', fontSize: '12px' }}
              />
              <button
                type="button"
                data-testid="save-custom-public-url-btn"
                disabled={connectionBusy}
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
                style={{ background: '#0f766e', color: '#fff', border: 'none', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontSize: '12px' }}
              >
                Lưu địa chỉ
              </button>
            </div>
            {customPublicUrlError ? (
              <div data-testid="custom-public-url-error" style={{ fontSize: '12px', color: '#f87171' }}>
                {customPublicUrlError}
              </div>
            ) : null}
          </div>
        ) : (
          <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', opacity: connectionStatus?.mcpRunning ? 1 : 0.55 }}>
            <div style={{ fontSize: '12px' }}>
              <strong>
                {(connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL'
                  ? 'Bước 2. Bật Tailscale Funnel:'
                  : 'Bước 2. Bật Cloudflare Tunnel:'}
              </strong>{' '}
              <span>{connectionStatus?.tunnelRunning ? `Đang chạy (${connectionStatus.tunnelUrl})` : 'Cần bật Bước 1 trước'}</span>
              {connectionStatus?.tunnelRunning ? (
                <div
                  data-testid="tunnel-dns-status"
                  style={{
                    marginTop: '3px',
                    color:
                      connectionStatus.tunnelDnsState === 'READY'
                        ? '#4ade80'
                        : connectionStatus.tunnelDnsState === 'FAILED'
                          ? '#f87171'
                          : '#fbbf24',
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
                <div style={{ color: '#f87171', marginTop: '2px' }}>Lỗi Tunnel: {connectionStatus.tunnelError}</div>
              ) : null}
              {connectionStatus?.tunnelGuidance ? (
                <div
                  data-testid="tunnel-guidance"
                  style={{
                    marginTop: '6px',
                    padding: '8px',
                    background: '#1e1b4b',
                    border: '1px solid #6366f1',
                    borderRadius: '4px',
                    color: '#e2e8f0',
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
              style={{
                background: connectionStatus?.tunnelRunning ? '#dc2626' : '#0f766e',
                color: '#fff',
                border: 'none',
                borderRadius: '4px',
                padding: '6px 12px',
                cursor: connectionBusy || !connectionStatus?.mcpRunning ? 'not-allowed' : 'pointer',
                fontSize: '12px',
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

        <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', opacity: connectionStatus?.tunnelReady ? 1 : 0.55 }}>
          <div style={{ fontSize: '12px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>Bước 3. Sao chép URL gắn vào ChatGPT Web:</strong>
            <code data-testid="mcp-url-display" style={{ background: '#1e293b', padding: '3px 6px', borderRadius: '4px' }}>
              {connectionStatus?.mcpEndpointUrl ?? '(Chưa bật Bước 1 & 2)'}
            </code>
            {copiedUrlMsg ? <span style={{ color: '#4ade80' }}>{copiedUrlMsg}</span> : null}
          </div>
          <button
            type="button"
            data-testid="copy-mcp-url-btn"
            disabled={!connectionStatus?.tunnelReady || !connectionStatus?.mcpEndpointUrl}
            onClick={() => {
              if (!connectionStatus?.mcpEndpointUrl) return;
              void navigator.clipboard?.writeText(connectionStatus.mcpEndpointUrl);
              setCopiedUrlMsg('Đã sao chép URL');
            }}
            style={{
              fontSize: '12px',
              background: '#1e293b',
              color: '#e2e8f0',
              border: '1px solid #334155',
              borderRadius: '4px',
              padding: '6px 12px',
              cursor: !connectionStatus?.tunnelReady || !connectionStatus?.mcpEndpointUrl ? 'not-allowed' : 'pointer',
            }}
          >
            Sao chép URL
          </button>
        </div>

        <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', opacity: connectionStatus?.tunnelReady ? 1 : 0.55 }}>
          <div style={{ fontSize: '12px' }}>
            <strong>Bước 4. Tạo mã ghép nối (dùng 1 lần):</strong>{' '}
            <span>Hết hạn sau 5 phút, chỉ cấp cho client bạn tin cậy.</span>
          </div>
          <button
            type="button"
            data-testid="create-pairing-code-btn"
            disabled={!connectionStatus?.tunnelReady}
            onClick={async () => {
              const res = await window.governance.connectionCreatePairingCode();
              if (res.ok) setPairingCodeInfo(res);
              else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
            }}
            style={{
              background: '#4f46e5',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              padding: '6px 12px',
              cursor: !connectionStatus?.tunnelReady ? 'not-allowed' : 'pointer',
              fontSize: '12px',
            }}
          >
            Tạo mã ghép nối
          </button>
        </div>
      </div>

      {pairingCodeInfo ? (
        <div data-testid="pairing-code-display" style={{ padding: '10px', background: '#1e1b4b', border: '1px solid #6366f1', borderRadius: '6px', fontSize: '12px' }}>
          <div>
            <strong>Mã ghép nối (dùng 1 lần):</strong> <code>{pairingCodeInfo.pairingCode}</code>
          </div>
          <div style={{ color: '#cbd5e1', marginTop: '4px' }}>
            Hết hạn lúc: {formatLocalTime(pairingCodeInfo.expiresAtUtc)} | Số lần thử tối đa: {pairingCodeInfo.maxAttempts}
          </div>
        </div>
      ) : null}

      <div data-testid="clients-pending-section" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div style={{ fontSize: '13px', fontWeight: 600 }}>Đang chờ ghép nối ({pendingClients.length})</div>
        {pendingClients.length === 0 ? (
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>Không có client nào đang chờ ghép nối.</div>
        ) : (
          pendingClients.map((c) => (
            <div
              key={c.clientId}
              data-testid="oauth-client-row"
              style={{
                padding: '8px 10px',
                background: '#0b1220',
                border: '1px solid #1e293b',
                borderRadius: '6px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '12px',
              }}
            >
              <div>
                <div>
                  <strong>{c.clientName}</strong> — Đang chờ xác nhận ghép nối
                </div>
                <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                  Đăng ký lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                </div>
              </div>
              <button
                type="button"
                data-testid={`revoke-client-btn-${c.clientId}`}
                onClick={async () => {
                  const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                  if (res.ok) onSetConnectionStatus(res);
                  else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                }}
                style={{ fontSize: '11px', background: '#991b1b', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
              >
                Thu hồi
              </button>
            </div>
          ))
        )}
      </div>

      <div data-testid="clients-connected-section" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div style={{ fontSize: '13px', fontWeight: 600 }}>Đã kết nối ({connectedClients.length})</div>
        {connectedClients.length === 0 ? (
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>Chưa có client nào hoàn tất ghép nối.</div>
        ) : (
          connectedClients.map((c) => (
            <div
              key={c.clientId}
              data-testid="oauth-client-row"
              style={{
                padding: '8px 10px',
                background: '#0b1220',
                border: '1px solid #166534',
                borderRadius: '6px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '12px',
              }}
            >
              <div>
                <div>
                  <strong>{c.clientName}</strong> — Đã kết nối
                </div>
                <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                  Kết nối lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                </div>
              </div>
              <button
                type="button"
                data-testid={`revoke-client-btn-${c.clientId}`}
                onClick={async () => {
                  const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                  if (res.ok) onSetConnectionStatus(res);
                  else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                }}
                style={{ fontSize: '11px', background: '#991b1b', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
              >
                Thu hồi
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

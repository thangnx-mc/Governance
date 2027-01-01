import { useState } from 'react';
import type {
  DiscoveredMcpTool,
  ExternalMcpServerRecord,
  InstalledSkillRecord,
  ProjectRecord,
  SkillPreviewSnapshot,
} from '../../shared/ipc-schema.ts';
import { formatLocalTime } from '../utils/formatters.ts';

interface ExtensionsScreenProps {
  readonly projects: readonly ProjectRecord[];
  readonly skills: readonly InstalledSkillRecord[];
  readonly mcpServers: readonly ExternalMcpServerRecord[];
  readonly onRefresh: () => Promise<void>;
  readonly onError: (msg: string) => void;
}

export function ExtensionsScreen({
  projects,
  skills,
  mcpServers,
  onRefresh,
  onError,
}: ExtensionsScreenProps) {
  const [skillPreview, setSkillPreview] = useState<SkillPreviewSnapshot | null>(null);
  const [extNotice, setExtNotice] = useState<string | null>(null);

  const [httpName, setHttpName] = useState('');
  const [httpUrl, setHttpUrl] = useState('');

  const [stdioName, setStdioName] = useState('');
  const [stdioCmd, setStdioCmd] = useState('');
  const [stdioArgs, setStdioArgs] = useState('');

  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.projectId ?? '');
  const [toolsByServer, setToolsByServer] = useState<Record<string, readonly DiscoveredMcpTool[]>>({});
  const [toolArgsInput, setToolArgsInput] = useState<Record<string, string>>({});
  const [toolCallResult, setToolCallResult] = useState<string | null>(null);

  const effectiveProjectId = selectedProjectId || projects[0]?.projectId || '';

  return (
    <div data-testid="extensions-panel" className="screen-container">
      {extNotice ? (
        <div data-testid="extensions-notice" className="notice-banner" style={{ borderColor: 'var(--accent)' }}>
          <span>{extNotice}</span>
        </div>
      ) : null}

      <div className="screen-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <div>
            <h2 className="screen-title">Kỹ năng cục bộ (Skills — SKILL.md)</h2>
            <div className="screen-muted" style={{ fontSize: '12px' }}>
              Cài từ thư mục cục bộ qua xác nhận native. Script đi kèm không bao giờ tự động chạy.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              data-testid="pick-skill-dir-btn"
              className="btn-primary"
              onClick={async () => {
                setExtNotice(null);
                const picked = await window.governance.extensionsPickSkillDir();
                if (!picked.ok) {
                  if (picked.code !== 'PICK_CANCELLED') onError(`${picked.code}: ${picked.message}`);
                  return;
                }
                const prev = await window.governance.extensionsPreviewSkill({ sourcePath: picked.sourcePath });
                if (prev.ok) {
                  setSkillPreview(prev);
                } else {
                  onError(`${prev.code}: ${prev.message}`);
                }
              }}
            >
              Chọn thư mục Skill...
            </button>
            <button
              type="button"
              data-testid="refresh-extensions-btn"
              className="btn-secondary"
              onClick={() => void onRefresh()}
            >
              Làm mới
            </button>
          </div>
        </div>

        {skillPreview ? (
          <div data-testid="skill-preview-card" className="screen-subcard" style={{ borderColor: 'var(--accent)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <strong>Xem trước: {skillPreview.name}</strong>
                {skillPreview.description ? (
                  <div className="screen-muted">{skillPreview.description}</div>
                ) : null}
                <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                  Nguồn: {skillPreview.sourcePath}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  data-testid="install-skill-confirm-btn"
                  className="btn-primary"
                  onClick={async () => {
                    const res = await window.governance.extensionsInstallSkill({
                      sourcePath: skillPreview.sourcePath,
                    });
                    if (res.ok) {
                      setSkillPreview(null);
                      setExtNotice(`Đã cài đặt Skill "${res.skill.name}".`);
                      await onRefresh();
                    } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                      onError(`${res.code}: ${res.message}`);
                    }
                  }}
                >
                  Cài đặt Skill
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setSkillPreview(null)}
                >
                  Đóng
                </button>
              </div>
            </div>
            {skillPreview.hasScripts ? (
              <div data-testid="skill-script-warning" style={{ color: 'var(--warn)', fontSize: '12px', fontWeight: 500 }}>
                Cảnh báo: Phát hiện script ({skillPreview.scriptFiles.join(', ')}). Hệ thống KHÔNG sao chép hay tự chạy các script này.
              </div>
            ) : null}
            <pre
              style={{
                margin: 0,
                padding: '8px',
                background: 'var(--bg-code)',
                borderRadius: '6px',
                fontSize: '11.5px',
                maxHeight: '140px',
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {skillPreview.bodyPreview}
            </pre>
          </div>
        ) : null}

        {skills.length === 0 ? (
          <div className="screen-muted">Chưa cài đặt Skill nào.</div>
        ) : (
          <div data-testid="installed-skills-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {skills.map((sk) => (
              <div key={sk.skillId} data-testid={`skill-row-${sk.name}`} className="screen-subcard">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div>
                    <strong>{sk.name}</strong>{' '}
                    <span className="screen-muted">({sk.enabled ? 'Đang bật' : 'Đang tắt'})</span>
                    {sk.description ? <div className="screen-muted">{sk.description}</div> : null}
                    <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                      Cài lúc: {formatLocalTime(sk.installedAtUtc)}
                      {sk.hasScripts ? ' · Có script nguồn (không tự chạy)' : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      data-testid={`toggle-skill-btn-${sk.name}`}
                      className="btn-secondary"
                      onClick={async () => {
                        const res = await window.governance.extensionsToggleSkill({
                          skillId: sk.skillId,
                          enabled: !sk.enabled,
                        });
                        if (res.ok) await onRefresh();
                        else onError(`${res.code}: ${res.message}`);
                      }}
                    >
                      {sk.enabled ? 'Tắt' : 'Bật'}
                    </button>
                    <button
                      type="button"
                      data-testid={`remove-skill-btn-${sk.name}`}
                      className="btn-secondary"
                      onClick={async () => {
                        const res = await window.governance.extensionsRemoveSkill({ skillId: sk.skillId });
                        if (res.ok) await onRefresh();
                        else onError(`${res.code}: ${res.message}`);
                      }}
                    >
                      Xoá
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="screen-card">
        <h2 className="screen-title">MCP Server ngoài (HTTP &amp; stdio)</h2>
        <div className="screen-muted" style={{ fontSize: '12px' }}>
          Mọi tool ngoài luôn mặc định <strong>&quot;Hỏi&quot;</strong> ở mọi chế độ (kể cả AUTO và TURBO) và gắn với hash định nghĩa tool.
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <div className="screen-subcard">
            <div style={{ fontWeight: 600, fontSize: '13px' }}>Thêm MCP HTTP (HTTPS hoặc loopback)</div>
            <input
              data-testid="mcp-http-name-input"
              className="field-input"
              placeholder="Tên server (ví dụ: Docs MCP)"
              value={httpName}
              onChange={(e) => setHttpName(e.target.value)}
            />
            <input
              data-testid="mcp-http-url-input"
              className="field-input"
              placeholder="https://... hoặc http://127.0.0.1:4100/mcp"
              value={httpUrl}
              onChange={(e) => setHttpUrl(e.target.value)}
            />
            <button
              type="button"
              data-testid="add-mcp-http-btn"
              className="btn-primary"
              disabled={!httpName.trim() || !httpUrl.trim()}
              onClick={async () => {
                const res = await window.governance.extensionsAddMcpServer({
                  name: httpName.trim(),
                  transport: 'HTTP',
                  endpointUrl: httpUrl.trim(),
                  args: [],
                });
                if (res.ok) {
                  setHttpName('');
                  setHttpUrl('');
                  setExtNotice(`Đã thêm MCP HTTP "${res.server.name}".`);
                  await onRefresh();
                } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                  onError(`${res.code}: ${res.message}`);
                }
              }}
            >
              Thêm MCP HTTP
            </button>
          </div>

          <div className="screen-subcard">
            <div style={{ fontWeight: 600, fontSize: '13px' }}>Thêm MCP stdio (đường dẫn tuyệt đối)</div>
            <div style={{ fontSize: '11.5px', color: 'var(--warn)' }}>
              Cảnh báo: MCP stdio KHÔNG bị sandbox và chạy cùng user Windows, nên có thể giải mã secret DPAPI trên đĩa. Cấm npx/uvx/@latest.
            </div>
            <input
              data-testid="mcp-stdio-name-input"
              className="field-input"
              placeholder="Tên server (ví dụ: Local Stdio)"
              value={stdioName}
              onChange={(e) => setStdioName(e.target.value)}
            />
            <input
              data-testid="mcp-stdio-cmd-input"
              className="field-input"
              placeholder="C:\\Program Files\\nodejs\\node.exe"
              value={stdioCmd}
              onChange={(e) => setStdioCmd(e.target.value)}
            />
            <input
              data-testid="mcp-stdio-args-input"
              className="field-input"
              placeholder="Tham số (cách nhau bởi dấu cách)"
              value={stdioArgs}
              onChange={(e) => setStdioArgs(e.target.value)}
            />
            <button
              type="button"
              data-testid="add-mcp-stdio-btn"
              className="btn-primary"
              disabled={!stdioName.trim() || !stdioCmd.trim()}
              onClick={async () => {
                const args = stdioArgs
                  .split(/\s+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                const res = await window.governance.extensionsAddMcpServer({
                  name: stdioName.trim(),
                  transport: 'STDIO',
                  commandPath: stdioCmd.trim(),
                  args,
                });
                if (res.ok) {
                  setStdioName('');
                  setStdioCmd('');
                  setStdioArgs('');
                  setExtNotice(`Đã thêm MCP stdio "${res.server.name}".`);
                  await onRefresh();
                } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                  onError(`${res.code}: ${res.message}`);
                }
              }}
            >
              Thêm MCP stdio
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
          <label style={{ fontSize: '12px', fontWeight: 600 }}>Áp dụng quyền tool theo dự án:</label>
          <select
            data-testid="extensions-project-select"
            className="field-select"
            value={effectiveProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {mcpServers.length === 0 ? (
          <div className="screen-muted">Chưa có MCP Server ngoài nào.</div>
        ) : (
          <div data-testid="mcp-servers-list" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {mcpServers.map((srv) => {
              const tools = toolsByServer[srv.serverId] ?? [];
              return (
                <div key={srv.serverId} data-testid={`mcp-server-row-${srv.name}`} className="screen-subcard">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div>
                      <strong>{srv.name}</strong> [{srv.transport}]
                      <div className="screen-muted" style={{ fontSize: '11.5px', wordBreak: 'break-all' }}>
                        {srv.transport === 'HTTP'
                          ? srv.endpointUrl
                          : `${srv.commandPath} ${srv.args.join(' ')}`.trim()}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        data-testid={`discover-tools-btn-${srv.name}`}
                        className="btn-secondary"
                        onClick={async () => {
                          const res = await window.governance.extensionsDiscoverMcpTools({
                            serverId: srv.serverId,
                            projectId: effectiveProjectId || undefined,
                          });
                          if (res.ok) {
                            setToolsByServer((prev) => ({ ...prev, [srv.serverId]: res.tools }));
                          } else {
                            onError(`${res.code}: ${res.message}`);
                          }
                        }}
                      >
                        Tải danh sách tool
                      </button>
                      <button
                        type="button"
                        data-testid={`remove-mcp-btn-${srv.name}`}
                        className="btn-secondary"
                        onClick={async () => {
                          const res = await window.governance.extensionsRemoveMcpServer({
                            serverId: srv.serverId,
                          });
                          if (res.ok) await onRefresh();
                          else onError(`${res.code}: ${res.message}`);
                        }}
                      >
                        Xoá
                      </button>
                    </div>
                  </div>

                  {tools.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                      {tools.map((t) => {
                        const toolKey = `${srv.serverId}:${t.toolName}`;
                        return (
                          <div
                            key={t.toolName}
                            data-testid={`mcp-tool-row-${t.toolName}`}
                            style={{
                              padding: '8px',
                              borderRadius: '6px',
                              border: '1px solid var(--border-subtle)',
                              background: 'var(--bg-canvas)',
                              fontSize: '12px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span>
                                <strong>{t.toolName}</strong> · Quyền:{' '}
                                <strong
                                  data-testid={`mcp-tool-perm-${t.toolName}`}
                                  style={{
                                    color: t.effectivePermission === 'ALLOW' ? 'var(--success)' : 'var(--warn)',
                                  }}
                                >
                                  {t.effectivePermission === 'ALLOW' ? 'Cho phép (riêng dự án)' : 'Hỏi (mặc định)'}
                                </strong>
                                {t.hashChanged ? ' · (Định nghĩa đổi → về Hỏi)' : ''}
                              </span>
                              <div style={{ display: 'flex', gap: '6px' }}>
                                <button
                                  type="button"
                                  data-testid={`toggle-tool-perm-btn-${t.toolName}`}
                                  className="btn-secondary"
                                  disabled={!effectiveProjectId}
                                  onClick={async () => {
                                    const nextDecision = t.effectivePermission === 'ALLOW' ? 'ASK' : 'ALLOW';
                                    const res = await window.governance.extensionsSetToolPermission({
                                      projectId: effectiveProjectId,
                                      serverId: srv.serverId,
                                      toolName: t.toolName,
                                      definitionHash: t.definitionHash,
                                      decision: nextDecision,
                                      untrustedDescription: t.description,
                                    });
                                    if (res.ok) {
                                      const refreshed = await window.governance.extensionsDiscoverMcpTools({
                                        serverId: srv.serverId,
                                        projectId: effectiveProjectId,
                                      });
                                      if (refreshed.ok) {
                                        setToolsByServer((prev) => ({ ...prev, [srv.serverId]: refreshed.tools }));
                                      }
                                    } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                                      onError(`${res.code}: ${res.message}`);
                                    }
                                  }}
                                >
                                  {t.effectivePermission === 'ALLOW' ? 'Đặt lại Hỏi' : 'Cho phép cho dự án'}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`call-mcp-tool-btn-${t.toolName}`}
                                  className="btn-primary"
                                  disabled={!effectiveProjectId}
                                  onClick={async () => {
                                    let parsedArgs: Record<string, unknown> = {};
                                    const rawArgs = (toolArgsInput[toolKey] ?? '').trim();
                                    if (rawArgs) {
                                      try {
                                        parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
                                      } catch {
                                        onError('INVALID_TOOL_ARGS: Tham số JSON không hợp lệ.');
                                        return;
                                      }
                                    }
                                    const res = await window.governance.extensionsCallMcpTool({
                                      projectId: effectiveProjectId,
                                      serverId: srv.serverId,
                                      toolName: t.toolName,
                                      arguments: parsedArgs,
                                    });
                                    if (res.ok) {
                                      setToolCallResult(res.framedOutput);
                                    } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                                      onError(`${res.code}: ${res.message}`);
                                    }
                                  }}
                                >
                                  Gọi thử
                                </button>
                              </div>
                            </div>
                            <div className="screen-muted" style={{ fontSize: '11.5px' }}>
                              Mô tả (không tin cậy): {t.description || '(không có)'} · Hash:{' '}
                              <code>{t.definitionHash.slice(0, 12)}</code>
                            </div>
                            <input
                              data-testid={`mcp-tool-args-${t.toolName}`}
                              className="field-input"
                              placeholder='Tham số JSON (ví dụ: {"text":"hi"})'
                              value={toolArgsInput[toolKey] ?? ''}
                              onChange={(e) =>
                                setToolArgsInput((prev) => ({ ...prev, [toolKey]: e.target.value }))
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {toolCallResult ? (
          <pre
            data-testid="mcp-tool-call-output"
            style={{
              margin: 0,
              padding: '8px',
              background: 'var(--bg-code)',
              borderRadius: '6px',
              fontSize: '11.5px',
              whiteSpace: 'pre-wrap',
            }}
          >
            {toolCallResult}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

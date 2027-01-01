import { useState } from 'react';
import type { AppStateResponse, ProjectRecord } from '../../shared/ipc-schema.ts';

const COMMON_READ_ROOTS = ['README.md', 'docs', 'reports', 'src'] as const;
const COMMON_DOC_ROOTS = ['docs', 'reports'] as const;

interface ProjectsScreenProps {
  readonly appState: AppStateResponse | null;
  readonly projects: readonly ProjectRecord[];
  readonly onPickProjectsRoot: () => void;
  readonly onCreateSession: (projectId: string, projectName: string) => void;
  readonly onRefreshTree: () => Promise<void>;
  readonly onError: (msg: string) => void;
}

export function ProjectsScreen({
  appState,
  projects,
  onPickProjectsRoot,
  onCreateSession,
  onRefreshTree,
  onError,
}: ProjectsScreenProps) {
  const [scopePickerProjectId, setScopePickerProjectId] = useState<string | null>(null);
  const [selectedReadRoots, setSelectedReadRoots] = useState<string[]>(['README.md', 'docs', 'reports']);
  const [selectedDocRoots, setSelectedDocRoots] = useState<string[]>(['docs']);
  const [customReadRootsInput, setCustomReadRootsInput] = useState('');
  const [customDocRootsInput, setCustomDocRootsInput] = useState('');

  return (
    <div data-testid="projects-panel" className="screen-container">
      <div className="screen-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="screen-title">Quản lý Dự án &amp; Quyền MCP</h2>
            <div className="screen-muted" style={{ marginTop: '2px' }}>
              Thư mục tổng hiện tại: {appState?.projectsRootDir ?? 'Chưa chọn thư mục tổng'}
            </div>
          </div>
          <button
            type="button"
            data-testid="pick-projects-root-btn"
            className="btn-primary"
            onClick={onPickProjectsRoot}
          >
            Chọn thư mục tổng...
          </button>
        </div>

        {projects.length === 0 ? (
          <div data-testid="projects-empty-state" className="screen-subcard screen-muted">
            Chưa có dự án nào. Hãy bấm <strong>Chọn thư mục tổng...</strong> và chọn thư mục chứa các repo/dự án của bạn.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {projects.map((p) => {
              const isPickingScope = scopePickerProjectId === p.projectId;
              return (
                <div key={p.projectId} data-testid={`projects-row-${p.name}`} className="screen-subcard">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span
                          className={`status-dot ${p.mcpApproved ? 'approved' : 'unapproved'}`}
                          title={p.mcpApproved ? 'Đã duyệt MCP' : 'Chưa duyệt MCP'}
                        />
                        <span style={{ fontWeight: 600, fontSize: '14px' }}>{p.name}</span>
                      </div>
                      <div className="screen-muted" style={{ marginTop: '2px', wordBreak: 'break-all' }}>
                        {p.canonicalPath}
                      </div>
                      <div
                        style={{
                          fontSize: '12px',
                          color: p.mcpApproved ? 'var(--success)' : 'var(--warn)',
                          marginTop: '3px',
                        }}
                      >
                        {p.mcpApproved
                          ? 'Đã duyệt MCP (AI ngoài được phép truy cập theo phạm vi)'
                          : 'Chưa duyệt MCP — AI ngoài chưa thể truy cập'}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => onCreateSession(p.projectId, p.name)}
                      >
                        + Phiên mới
                      </button>
                      {p.mcpApproved ? (
                        <button
                          type="button"
                          data-testid={`revoke-mcp-btn-${p.name}`}
                          className="kill-btn"
                          onClick={async () => {
                            const res = await window.governance.projectSetMcpApproval({ projectId: p.projectId, approved: false });
                            if (res.ok) await onRefreshTree();
                            else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                          }}
                        >
                          Thu hồi MCP
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid={`approve-mcp-btn-${p.name}`}
                          className="btn-primary"
                          style={{ background: 'var(--success)', color: '#fff' }}
                          onClick={() => {
                            setScopePickerProjectId(isPickingScope ? null : p.projectId);
                            setSelectedReadRoots(['README.md', 'docs', 'reports']);
                            setSelectedDocRoots(['docs']);
                            setCustomReadRootsInput('');
                            setCustomDocRootsInput('');
                          }}
                        >
                          Duyệt MCP
                        </button>
                      )}
                    </div>
                  </div>

                  {isPickingScope ? (
                    <div
                      data-testid={`mcp-scope-picker-${p.name}`}
                      style={{
                        padding: '12px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-strong)',
                        borderRadius: '8px',
                        fontSize: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                      }}
                    >
                      <div style={{ fontWeight: 600 }}>Chọn thư mục được phép đọc/ghi trước khi xác nhận</div>
                      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="screen-muted">Thư mục được phép đọc:</span>
                        {COMMON_READ_ROOTS.map((root) => (
                          <label key={root} style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              data-testid={`scope-read-checkbox-${root}`}
                              checked={selectedReadRoots.includes(root)}
                              onChange={(e) => {
                                setSelectedReadRoots((prev) =>
                                  e.target.checked ? [...prev, root] : prev.filter((item) => item !== root),
                                );
                              }}
                            />
                            <span>{root}</span>
                          </label>
                        ))}
                        <input
                          data-testid="scope-custom-read-input"
                          placeholder="Thêm thư mục đọc (cách bởi dấu phẩy)"
                          value={customReadRootsInput}
                          onChange={(e) => setCustomReadRootsInput(e.target.value)}
                          className="field-input"
                          style={{ fontSize: '11.5px', padding: '4px 7px' }}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="screen-muted">Thư mục được phép ghi tài liệu:</span>
                        {COMMON_DOC_ROOTS.map((root) => (
                          <label key={root} style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              data-testid={`scope-doc-checkbox-${root}`}
                              checked={selectedDocRoots.includes(root)}
                              onChange={(e) => {
                                setSelectedDocRoots((prev) =>
                                  e.target.checked ? [...prev, root] : prev.filter((item) => item !== root),
                                );
                              }}
                            />
                            <span>{root}</span>
                          </label>
                        ))}
                        <input
                          data-testid="scope-custom-doc-input"
                          placeholder="Thêm thư mục ghi (cách bởi dấu phẩy)"
                          value={customDocRootsInput}
                          onChange={(e) => setCustomDocRootsInput(e.target.value)}
                          className="field-input"
                          style={{ fontSize: '11.5px', padding: '4px 7px' }}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          type="button"
                          data-testid="confirm-mcp-scope-btn"
                          className="btn-primary"
                          style={{ background: 'var(--success)', color: '#fff' }}
                          onClick={async () => {
                            const extraRead = customReadRootsInput
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            const extraDoc = customDocRootsInput
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            const allowedReadRoots = Array.from(new Set([...selectedReadRoots, ...extraRead]));
                            const allowedDocRoots = Array.from(new Set([...selectedDocRoots, ...extraDoc]));
                            const res = await window.governance.projectSetMcpApproval({
                              projectId: p.projectId,
                              approved: true,
                              allowedReadRoots: allowedReadRoots.length > 0 ? allowedReadRoots : ['README.md', 'docs'],
                              allowedDocRoots: allowedDocRoots.length > 0 ? allowedDocRoots : ['docs'],
                            });
                            if (res.ok) {
                              setScopePickerProjectId(null);
                              await onRefreshTree();
                            } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                              onError(`${res.code}: ${res.message}`);
                            }
                          }}
                        >
                          Xác nhận &amp; mở hộp thoại duyệt
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => setScopePickerProjectId(null)}
                        >
                          Huỷ
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

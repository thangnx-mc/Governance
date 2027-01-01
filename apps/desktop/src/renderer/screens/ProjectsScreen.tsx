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
    <div
      data-testid="projects-panel"
      style={{
        padding: '16px',
        background: '#111827',
        border: '1px solid #334155',
        borderRadius: '8px',
        color: '#e2e8f0',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '16px' }}>Quản lý Dự án &amp; Quyền MCP</h2>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>
            Thư mục tổng hiện tại: {appState?.projectsRootDir ?? 'Chưa chọn thư mục tổng'}
          </div>
        </div>
        <button
          type="button"
          data-testid="pick-projects-root-btn"
          onClick={onPickProjectsRoot}
          style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontSize: '12px' }}
        >
          Chọn thư mục tổng...
        </button>
      </div>
      {projects.length === 0 ? (
        <div data-testid="projects-empty-state" style={{ padding: '14px', background: '#0b1220', borderRadius: '6px', fontSize: '13px', color: '#94a3b8' }}>
          Chưa có dự án nào. Hãy bấm <strong>Chọn thư mục tổng...</strong> và chọn thư mục chứa các repo/dự án của bạn.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {projects.map((p) => {
            const isPickingScope = scopePickerProjectId === p.projectId;
            return (
              <div
                key={p.projectId}
                data-testid={`projects-row-${p.name}`}
                style={{
                  padding: '12px',
                  background: '#0b1220',
                  border: '1px solid #1e293b',
                  borderRadius: '6px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '14px' }}>{p.name}</div>
                    <div style={{ fontSize: '11px', color: '#94a3b8' }}>{p.canonicalPath}</div>
                    <div style={{ fontSize: '11px', color: p.mcpApproved ? '#4ade80' : '#fbbf24', marginTop: '2px' }}>
                      {p.mcpApproved ? 'Đã duyệt MCP (AI ngoài được phép truy cập theo phạm vi)' : 'Chưa duyệt MCP — AI ngoài chưa thể truy cập'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => onCreateSession(p.projectId, p.name)}
                      style={{ fontSize: '12px', background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
                    >
                      + Phiên mới
                    </button>
                    {p.mcpApproved ? (
                      <button
                        type="button"
                        data-testid={`revoke-mcp-btn-${p.name}`}
                        onClick={async () => {
                          const res = await window.governance.projectSetMcpApproval({ projectId: p.projectId, approved: false });
                          if (res.ok) await onRefreshTree();
                          else if (res.code !== 'OWNER_DIALOG_CANCELLED') onError(`${res.code}: ${res.message}`);
                        }}
                        style={{ fontSize: '12px', background: '#991b1b', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
                      >
                        Thu hồi MCP
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid={`approve-mcp-btn-${p.name}`}
                        onClick={() => {
                          setScopePickerProjectId(isPickingScope ? null : p.projectId);
                          setSelectedReadRoots(['README.md', 'docs', 'reports']);
                          setSelectedDocRoots(['docs']);
                          setCustomReadRootsInput('');
                          setCustomDocRootsInput('');
                        }}
                        style={{ fontSize: '12px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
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
                      padding: '10px',
                      background: '#111827',
                      border: '1px solid #334155',
                      borderRadius: '6px',
                      fontSize: '12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>Chọn thư mục được phép đọc/ghi trước khi xác nhận</div>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={{ color: '#cbd5e1' }}>Thư mục được phép đọc:</span>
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
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '3px 6px', fontSize: '11px' }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={{ color: '#cbd5e1' }}>Thư mục được phép ghi tài liệu:</span>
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
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '3px 6px', fontSize: '11px' }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        data-testid="confirm-mcp-scope-btn"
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
                        style={{ fontSize: '12px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
                      >
                        Xác nhận &amp; mở hộp thoại duyệt
                      </button>
                      <button
                        type="button"
                        onClick={() => setScopePickerProjectId(null)}
                        style={{ fontSize: '12px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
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
  );
}

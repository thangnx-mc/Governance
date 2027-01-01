import type {
  AppStateResponse,
  PingCoreResponse,
  ProjectRecord,
  SessionRecord,
} from '../../shared/ipc-schema.ts';
import type { NavTab } from '../utils/formatters.ts';
import { IconPlus, IconRefresh, IconSidebar, IconSplit } from './Icons.tsx';

interface SidebarProps {
  readonly collapsed: boolean;
  readonly activeTab: NavTab;
  readonly projects: readonly ProjectRecord[];
  readonly sessions: readonly SessionRecord[];
  readonly selectedSessionId: string | null;
  readonly splitSessionId: string | null;
  readonly hideUnderscoreFolders: boolean;
  readonly totalPendingCount: number;
  readonly appState: AppStateResponse | null;
  readonly pingResult: PingCoreResponse | null;
  readonly onToggleCollapse: () => void;
  readonly onRefreshTree: () => void;
  readonly onNewChat: () => void;
  readonly onToggleHideUnderscore: () => void;
  readonly onCreateSession: (projectId: string, projectName: string) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onSplitSession: (sessionId: string) => void;
  readonly onSelectTab: (tab: NavTab) => void;
}

export function Sidebar({
  collapsed,
  activeTab,
  projects,
  sessions,
  selectedSessionId,
  splitSessionId,
  hideUnderscoreFolders,
  totalPendingCount,
  appState,
  pingResult,
  onToggleCollapse,
  onRefreshTree,
  onNewChat,
  onToggleHideUnderscore,
  onCreateSession,
  onSelectSession,
  onSplitSession,
  onSelectTab,
}: SidebarProps) {
  const visibleProjects = projects.filter((proj) => !hideUnderscoreFolders || !proj.name.startsWith('_'));
  const hiddenCount = projects.filter((p) => p.name.startsWith('_')).length;

  return (
    <aside
      data-testid="sidebar"
      aria-hidden={collapsed}
      className={`sidebar${collapsed ? ' collapsed' : ''}`}
    >
      <div className="sidebar-header">
        <span className="sidebar-brand">Governance</span>
        <div className="sidebar-actions">
          <button
            type="button"
            data-testid="toggle-sidebar-btn"
            className="icon-only-btn"
            aria-label="Thu gọn thanh bên"
            title="Thu gọn thanh bên (Ctrl+B)"
            onClick={onToggleCollapse}
          >
            <IconSidebar />
          </button>
        </div>
      </div>

      <button
        type="button"
        data-testid="new-chat-btn"
        className="new-chat-btn"
        disabled={projects.length === 0}
        onClick={onNewChat}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <IconPlus />
          <span>Chat mới</span>
        </span>
        <span className="kbd-hint">Ctrl+N</span>
      </button>

      <div className="sidebar-tree">
        <div className="sidebar-tree-header">
          <span>Dự án &amp; Phiên chat</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              data-testid="refresh-projects-btn"
              className="icon-only-btn hover-action"
              style={{ width: '22px', height: '22px' }}
              aria-label="Làm mới danh sách dự án"
              title="Làm mới danh sách dự án"
              onClick={onRefreshTree}
            >
              <IconRefresh />
            </button>
            {hiddenCount > 0 ? (
              <button
                type="button"
                data-testid="toggle-hidden-projects-btn"
                className="icon-btn"
                style={{ padding: '2px 6px', fontSize: '11px' }}
                onClick={onToggleHideUnderscore}
              >
                {hideUnderscoreFolders ? `Hiện _ (${hiddenCount})` : 'Ẩn _'}
              </button>
            ) : null}
          </div>
        </div>

        {visibleProjects.map((proj) => {
          const projSessions = sessions.filter((s) => s.projectId === proj.projectId);
          return (
            <div key={proj.projectId} data-testid={`project-branch-${proj.name}`} className="project-group">
              <div className="project-group-header">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                  <span
                    className={`status-dot ${proj.mcpApproved ? 'approved' : 'unapproved'}`}
                    title={proj.mcpApproved ? 'Đã duyệt MCP' : 'Chưa duyệt MCP'}
                    aria-label={proj.mcpApproved ? 'Đã duyệt MCP' : 'Chưa duyệt MCP'}
                  />
                  <span className="project-group-name" title={proj.canonicalPath}>
                    {proj.name}
                  </span>
                </span>
                <div className="project-group-meta">
                  <button
                    type="button"
                    data-testid={`new-session-btn-${proj.name}`}
                    className="icon-only-btn hover-action"
                    style={{ width: '22px', height: '22px' }}
                    aria-label={`Tạo phiên chat mới cho ${proj.name}`}
                    title={`Tạo phiên chat mới cho ${proj.name}`}
                    onClick={() => onCreateSession(proj.projectId, proj.name)}
                  >
                    <IconPlus size={12} />
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                {projSessions.map((sess) => (
                  <div
                    key={sess.sessionId}
                    className="session-row"
                    style={{ paddingLeft: sess.parentSessionId ? '26px' : '14px' }}
                  >
                    <button
                      type="button"
                      data-testid={`session-item-${sess.sessionId}`}
                      className={`session-btn${selectedSessionId === sess.sessionId ? ' active' : ''}${sess.archived ? ' archived' : ''}`}
                      onClick={() => onSelectSession(sess.sessionId)}
                    >
                      {sess.forkedFromSessionId ? '[Nhánh] ' : ''}
                      {sess.title}
                      {sess.archived ? ' (Lưu trữ)' : ''}
                    </button>
                    <button
                      type="button"
                      data-testid={`split-session-btn-${sess.sessionId}`}
                      className={`icon-only-btn hover-action${splitSessionId === sess.sessionId ? ' active' : ''}`}
                      style={{ width: '22px', height: '22px' }}
                      aria-label={`Mở song song ${sess.title}`}
                      title={`Mở song song ${sess.title}`}
                      onClick={() => onSplitSession(sess.sessionId)}
                    >
                      <IconSplit size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer" style={{ padding: '6px 8px', gap: '2px' }}>
        <nav data-testid="sidebar-nav" className="sidebar-nav" style={{ gap: '1px' }}>
          <button
            type="button"
            data-testid="nav-workspace"
            className={`nav-item-btn${activeTab === 'workspace' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('workspace')}
          >
            <span>Làm việc</span>
          </button>
          <button
            type="button"
            data-testid="nav-projects"
            className={`nav-item-btn${activeTab === 'projects' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('projects')}
          >
            <span>Dự án</span>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{projects.length}</span>
          </button>
          <button
            type="button"
            data-testid="nav-work"
            className={`nav-item-btn${activeTab === 'work' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('work')}
          >
            <span>Công việc</span>
            {totalPendingCount > 0 ? (
              <span
                style={{
                  fontSize: '11px',
                  background: 'var(--danger)',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '0 6px',
                }}
              >
                {totalPendingCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            data-testid="nav-connections"
            className={`nav-item-btn${activeTab === 'connections' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('connections')}
          >
            <span>Kết nối</span>
          </button>
          <button
            type="button"
            data-testid="nav-usage"
            className={`nav-item-btn${activeTab === 'usage' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('usage')}
          >
            <span>Sử dụng</span>
          </button>
          <button
            type="button"
            data-testid="nav-extensions"
            className={`nav-item-btn${activeTab === 'extensions' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab('extensions')}
          >
            <span>Mở rộng</span>
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            className={`nav-item-btn${activeTab === 'settings' ? ' active' : ''}`}
            style={{ padding: '5px 8px', fontSize: '12.5px' }}
            onClick={() => onSelectTab(activeTab === 'settings' ? 'workspace' : 'settings')}
          >
            <span>Cài đặt</span>
          </button>
        </nav>

        <details
          data-testid="technical-details"
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: '5px',
            marginTop: '2px',
            fontSize: '11px',
            color: 'var(--text-muted)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontWeight: 500 }}>Chi tiết kỹ thuật</summary>
          <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '2px', wordBreak: 'break-all' }}>
            <div data-testid="projects-root-status">
              Thư mục tổng: {appState?.projectsRootDir ?? 'Chưa chọn'}
            </div>
            <div data-testid="data-dir-status">Thư mục dữ liệu: {appState?.dataDir ?? 'Đang tải...'}</div>
            <div data-testid="core-sqlite-status">
              Core UtilityProcess: {pingResult?.inUtilityProcess ? 'ONLINE' : 'STARTING'} | SQLite v
              {pingResult?.sqliteSchemaVersion ?? appState?.sqliteSchemaVersion ?? '?'}
            </div>
          </div>
        </details>
      </div>
    </aside>
  );
}

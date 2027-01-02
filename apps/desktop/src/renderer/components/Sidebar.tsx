import { useState } from 'react';
import type {
  ProjectRecord,
  SessionRecord,
} from '../../shared/ipc-schema.ts';
import type { NavTab } from '../utils/formatters.ts';
import { IconMore, IconPin, IconPlus, IconRefresh, IconSearch, IconSidebar, IconSplit } from './Icons.tsx';

interface SidebarProps {
  readonly collapsed: boolean;
  readonly activeTab: NavTab;
  readonly projects: readonly ProjectRecord[];
  readonly sessions: readonly SessionRecord[];
  readonly selectedSessionId: string | null;
  readonly splitSessionId: string | null;
  readonly hideUnderscoreFolders: boolean;
  readonly totalPendingCount: number;
  readonly onToggleCollapse: () => void;
  readonly onRefreshTree: () => void;
  readonly onNewChat: () => void;
  readonly onOpenSearchPalette: () => void;
  readonly onToggleHideUnderscore: () => void;
  readonly onCreateSession: (projectId: string, projectName: string) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onSplitSession: (sessionId: string) => void;
  readonly onRenameSession: (sessionId: string, newTitle: string) => Promise<void>;
  readonly onPinSession: (sessionId: string, pinned: boolean) => Promise<void>;
  readonly onArchiveSession: (sessionId: string, archived: boolean) => Promise<void>;
  readonly onDeleteSession: (sessionId: string) => Promise<void>;
  readonly onOpenPendingApprovals: () => void;
  readonly onOpenSettings: () => void;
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
  onToggleCollapse,
  onRefreshTree,
  onNewChat,
  onOpenSearchPalette,
  onToggleHideUnderscore,
  onCreateSession,
  onSelectSession,
  onSplitSession,
  onRenameSession,
  onPinSession,
  onArchiveSession,
  onDeleteSession,
  onOpenPendingApprovals,
  onOpenSettings,
}: SidebarProps) {
  const [filterText, setFilterText] = useState('');
  const [openMenuSessionId, setOpenMenuSessionId] = useState<string | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const visibleProjects = projects.filter((proj) => !hideUnderscoreFolders || !proj.name.startsWith('_'));
  const hiddenCount = projects.filter((p) => p.name.startsWith('_')).length;
  const query = filterText.trim().toLowerCase();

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

      <div className="sidebar-top-actions">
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

        <div className="sidebar-search-row">
          <IconSearch size={13} />
          <input
            data-testid="sidebar-search-input"
            className="sidebar-search-input"
            placeholder="Tìm chat hoặc dự án..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
          <button
            type="button"
            data-testid="command-palette-btn"
            className="sidebar-search-kbd"
            title="Tìm nhanh (Ctrl+K)"
            aria-label="Tìm nhanh"
            onClick={onOpenSearchPalette}
          >
            Ctrl+K
          </button>
        </div>
      </div>

      <div className="sidebar-tree">
        <div className="sidebar-tree-header">
          <span>Dự án &amp; Hội thoại</span>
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
          const allProjSessions = sessions.filter((s) => s.projectId === proj.projectId);
          const projMatches = !query || proj.name.toLowerCase().includes(query);
          const projSessions = projMatches
            ? allProjSessions
            : allProjSessions.filter((s) => s.title.toLowerCase().includes(query));
          if (query && !projMatches && projSessions.length === 0) {
            return null;
          }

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
                {projSessions.map((sess) => {
                  const menuOpen = openMenuSessionId === sess.sessionId;
                  const isRenaming = renamingSessionId === sess.sessionId;
                  return (
                    <div
                      key={sess.sessionId}
                      className="session-row"
                      style={{
                        paddingLeft: sess.parentSessionId ? '24px' : '12px',
                        position: 'relative',
                      }}
                    >
                      {isRenaming ? (
                        <form
                          style={{ display: 'flex', gap: '4px', width: '100%' }}
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (renameDraft.trim()) {
                              await onRenameSession(sess.sessionId, renameDraft.trim());
                            }
                            setRenamingSessionId(null);
                          }}
                        >
                          <input
                            data-testid="session-rename-input"
                            className="field-input"
                            style={{ height: '24px', fontSize: '12px', padding: '2px 6px', flex: 1 }}
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setRenamingSessionId(null);
                            }}
                          />
                          <button type="submit" data-testid="session-rename-save-btn" className="icon-btn" style={{ height: '24px', padding: '0 6px', fontSize: '11px' }}>
                            Lưu
                          </button>
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            data-testid={`session-item-${sess.sessionId}`}
                            className={`session-btn${selectedSessionId === sess.sessionId ? ' active' : ''}${sess.archived ? ' archived' : ''}`}
                            onClick={() => {
                              setOpenMenuSessionId(null);
                              onSelectSession(sess.sessionId);
                            }}
                          >
                            {sess.pinned ? (
                              <span className="session-pin-badge" title="Đã ghim">
                                <IconPin size={11} />
                              </span>
                            ) : null}
                            <span className="session-title-ellipsis">
                              {sess.forkedFromSessionId ? '[Nhánh] ' : ''}
                              {sess.title}
                              {sess.archived ? ' (Lưu trữ)' : ''}
                            </span>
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
                          <button
                            type="button"
                            data-testid={`session-menu-btn-${sess.sessionId}`}
                            className={`icon-only-btn hover-action${menuOpen ? ' active' : ''}`}
                            style={{ width: '22px', height: '22px' }}
                            aria-label={`Tuỳ chọn cho ${sess.title}`}
                            title="Tuỳ chọn hội thoại"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuSessionId((prev) => (prev === sess.sessionId ? null : sess.sessionId));
                            }}
                          >
                            <IconMore size={13} />
                          </button>
                        </>
                      )}

                      {menuOpen ? (
                        <div data-testid="session-menu-popover" className="session-menu-popover">
                          <button
                            type="button"
                            data-testid="session-action-rename"
                            className="session-menu-item"
                            onClick={() => {
                              setOpenMenuSessionId(null);
                              setRenameDraft(sess.title);
                              setRenamingSessionId(sess.sessionId);
                            }}
                          >
                            Đổi tên
                          </button>
                          <button
                            type="button"
                            data-testid="session-action-pin"
                            className="session-menu-item"
                            onClick={async () => {
                              setOpenMenuSessionId(null);
                              await onPinSession(sess.sessionId, !sess.pinned);
                            }}
                          >
                            {sess.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}
                          </button>
                          <button
                            type="button"
                            data-testid="session-action-archive"
                            className="session-menu-item"
                            onClick={async () => {
                              setOpenMenuSessionId(null);
                              await onArchiveSession(sess.sessionId, !sess.archived);
                            }}
                          >
                            {sess.archived ? 'Bỏ lưu trữ' : 'Lưu trữ'}
                          </button>
                          <button
                            type="button"
                            data-testid="session-action-delete"
                            className="session-menu-item danger"
                            onClick={async () => {
                              setOpenMenuSessionId(null);
                              await onDeleteSession(sess.sessionId);
                            }}
                          >
                            Xoá hội thoại
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <nav data-testid="sidebar-nav" className="sidebar-nav">
          <button
            type="button"
            data-testid="nav-pending-approvals"
            className="nav-item-btn"
            onClick={onOpenPendingApprovals}
          >
            <span>Chờ duyệt</span>
            {totalPendingCount > 0 ? (
              <span className="nav-pending-badge">{totalPendingCount}</span>
            ) : (
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>0</span>
            )}
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            className={`nav-item-btn${activeTab === 'settings' ? ' active' : ''}`}
            onClick={onOpenSettings}
          >
            <span>Cài đặt</span>
          </button>
        </nav>
      </div>
    </aside>
  );
}

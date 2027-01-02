import { useState, type ReactNode } from 'react';
import type { SettingsSection, ThemeMode } from '../utils/formatters.ts';
import { IconArrowLeft, IconMoon, IconSearch, IconSun } from '../components/Icons.tsx';

interface SettingsGroupDef {
  readonly id: SettingsSection;
  readonly label: string;
  readonly description: string;
  readonly keywords: string;
  readonly testId: string;
  readonly badge?: number;
}

interface SettingsHubScreenProps {
  readonly activeSection: SettingsSection;
  readonly theme: ThemeMode;
  readonly projectsCount: number;
  readonly totalPendingCount: number;
  readonly onSelectSection: (section: SettingsSection) => void;
  readonly onToggleTheme: () => void;
  readonly onBackToChat: () => void;
  readonly children: ReactNode;
}

export function SettingsHubScreen({
  activeSection,
  theme,
  projectsCount,
  totalPendingCount,
  onSelectSection,
  onToggleTheme,
  onBackToChat,
  children,
}: SettingsHubScreenProps) {
  const [searchQuery, setSearchQuery] = useState('');

  const groups: readonly SettingsGroupDef[] = [
    {
      id: 'models',
      label: 'Model & Quyền',
      description: 'Provider, API key DPAPI, luật quyền',
      keywords: 'model provider gemini ollama anthropic api key quyền policy allow deny ask',
      testId: 'settings-tab-models',
    },
    {
      id: 'projects',
      label: 'Dự án',
      description: 'Thư mục tổng & duyệt MCP',
      keywords: 'dự án project thư mục tổng mcp root',
      testId: 'nav-projects',
      badge: projectsCount,
    },
    {
      id: 'connections',
      label: 'Kết nối',
      description: 'MCP Server, Tunnel, ghép nối',
      keywords: 'kết nối tunnel tailscale cloudflare mcp server pairing oauth',
      testId: 'nav-connections',
    },
    {
      id: 'extensions',
      label: 'Mở rộng',
      description: 'Skill cục bộ & MCP ngoài',
      keywords: 'mở rộng extensions skill mcp stdio http tool',
      testId: 'nav-extensions',
    },
    {
      id: 'usage',
      label: 'Sử dụng',
      description: 'Token theo phiên, ngày, provider',
      keywords: 'sử dụng usage token thống kê lỗi request',
      testId: 'nav-usage',
    },
    {
      id: 'work',
      label: 'Lịch sử công việc',
      description: 'Chờ duyệt, diff, bằng chứng',
      keywords: 'công việc work lịch sử duyệt diff merge evidence',
      testId: 'nav-work',
      badge: totalPendingCount > 0 ? totalPendingCount : undefined,
    },
  ];

  const q = searchQuery.trim().toLowerCase();
  const filteredGroups = q
    ? groups.filter(
        (g) =>
          g.label.toLowerCase().includes(q) ||
          g.description.toLowerCase().includes(q) ||
          g.keywords.toLowerCase().includes(q),
      )
    : groups;

  return (
    <div data-testid="settings-hub" className="settings-hub">
      <aside className="settings-rail">
        <div className="settings-rail-top">
          <button
            type="button"
            data-testid="back-to-chat-btn"
            className="btn-secondary"
            style={{ width: '100%', justifyContent: 'flex-start', gap: '6px' }}
            onClick={onBackToChat}
          >
            <IconArrowLeft size={14} />
            <span>Quay lại Chat</span>
          </button>

          <div className="settings-search-box">
            <IconSearch size={13} />
            <input
              data-testid="settings-search-input"
              className="settings-search-input"
              placeholder="Tìm trong Cài đặt..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <nav className="settings-rail-nav" aria-label="Nhóm cài đặt">
          {filteredGroups.map((g) => (
            <button
              key={g.id}
              type="button"
              data-testid={g.testId}
              className={`settings-rail-item${activeSection === g.id ? ' active' : ''}`}
              onClick={() => onSelectSection(g.id)}
            >
              <div className="settings-rail-item-main">
                <span className="settings-rail-label">{g.label}</span>
                <span className="settings-rail-desc">{g.description}</span>
              </div>
              {g.badge !== undefined ? (
                <span className={`settings-rail-badge${g.id === 'work' ? ' alert' : ''}`}>
                  {g.badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="settings-rail-footer">
          <button
            type="button"
            data-testid="theme-toggle-btn"
            className="btn-secondary"
            style={{ width: '100%', justifyContent: 'space-between' }}
            onClick={onToggleTheme}
          >
            <span>Giao diện: {theme === 'dark' ? 'Tối' : 'Sáng'}</span>
            {theme === 'dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
          </button>
        </div>
      </aside>

      <div className="settings-hub-content">{children}</div>
    </div>
  );
}

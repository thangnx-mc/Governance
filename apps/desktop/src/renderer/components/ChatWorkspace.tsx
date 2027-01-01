import type {
  ChatMessageRecord,
  EventBusEnvelope,
  PermissionMode,
  ProjectRecord,
  SessionRecord,
} from '../../shared/ipc-schema.ts';
import {
  formatLocalTime,
  formatMessageStatusVi,
  formatPermissionSourceVi,
} from '../utils/formatters.ts';
import { SafeMarkdown } from './SafeMarkdown.tsx';

export interface DelegationCardItem {
  readonly taskId: string;
  readonly childSessionId: string;
  readonly childSessionTitle: string;
  readonly goal: string;
  readonly worktreeBranch: string;
  readonly status: string;
  readonly summary: string;
  readonly evidenceId: string | null;
}

interface ChatWorkspaceProps {
  readonly projects: readonly ProjectRecord[];
  readonly selectedSession: SessionRecord | null;
  readonly splitSession: SessionRecord | null;
  readonly messages: readonly ChatMessageRecord[];
  readonly splitSessionMessages: readonly ChatMessageRecord[];
  readonly splitSessionEvents: readonly EventBusEnvelope[];
  readonly delegationCards: readonly DelegationCardItem[];
  readonly chatInput: string;
  readonly isStreaming: boolean;
  readonly onPickProjectsRoot: () => void;
  readonly onSelectProjectInComposer: (projectId: string) => void;
  readonly onChangePermissionMode: (mode: PermissionMode) => void;
  readonly onResetPermissionMode: () => void;
  readonly onChangeChatInput: (val: string) => void;
  readonly onSendChat: () => void;
  readonly onStopChat: () => void;
  readonly onOpenSplitSession: (sessionId: string) => void;
  readonly onCloseSplitSession: () => void;
}

export function ChatWorkspace({
  projects,
  selectedSession,
  splitSession,
  messages,
  splitSessionMessages,
  splitSessionEvents,
  delegationCards,
  chatInput,
  isStreaming,
  onPickProjectsRoot,
  onSelectProjectInComposer,
  onChangePermissionMode,
  onResetPermissionMode,
  onChangeChatInput,
  onSendChat,
  onStopChat,
  onOpenSplitSession,
  onCloseSplitSession,
}: ChatWorkspaceProps) {
  if (!selectedSession) {
    return (
      <div className="empty-stage">
        <div data-testid="workspace-empty-state" className="empty-card">
          {projects.length === 0 ? (
            <>
              <div style={{ fontSize: '16px', fontWeight: 600 }}>Bắt đầu với Governance</div>
              <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                Chọn thư mục tổng chứa các dự án của bạn để bắt đầu trò chuyện và kiểm soát quyền thực thi.
              </div>
              <div>
                <button
                  type="button"
                  data-testid="empty-pick-projects-root-btn"
                  className="btn-primary"
                  onClick={onPickProjectsRoot}
                >
                  Chọn thư mục tổng...
                </button>
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: '16px', fontWeight: 600 }}>Chưa chọn phiên chat</div>
              <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                Chọn một phiên ở thanh bên trái hoặc bấm &quot;+ Chat mới&quot; để bắt đầu hội thoại.
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="split-view-container"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: splitSession ? '1fr 1fr' : '1fr',
        overflow: 'hidden',
      }}
    >
      <div data-testid="primary-session-pane" className="chat-stage">
        <div data-testid="chat-panel" className="chat-stage">
          <div data-testid="chat-transcript" className="chat-scroll">
            <div className="chat-column">
              {messages.length === 0 ? (
                <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: '13px' }}>
                  Nhập câu hỏi bên dưới để trao đổi hoặc mở bảng Tiến trình bên phải để giao việc trên nhánh riêng.
                </div>
              ) : (
                messages.map((m) => {
                  const statusLabel = formatMessageStatusVi(m.status);
                  const isUser = m.role === 'user';
                  return (
                    <div
                      key={m.messageId}
                      data-testid={`chat-msg-${m.role}`}
                      data-status={m.status}
                      className={`chat-msg ${isUser ? 'user' : 'assistant'}`}
                    >
                      <div className="chat-msg-meta">
                        {isUser ? 'Bạn' : 'Trợ lý'}
                        {statusLabel ? ` · ${statusLabel}` : ''}
                      </div>
                      {isUser ? (
                        <div className="chat-bubble-user">{m.content}</div>
                      ) : (
                        <div className="chat-bubble-assistant">
                          <SafeMarkdown content={m.content} />
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {delegationCards.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                  {delegationCards.map((card) => (
                    <div
                      key={card.taskId}
                      data-testid="delegation-card"
                      style={{
                        padding: '10px 12px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: '8px',
                        fontSize: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <span>
                          <strong>{card.goal || card.taskId}</strong> [{card.status}]
                        </span>
                        {card.childSessionId ? (
                          <button
                            type="button"
                            data-testid="open-split-child-btn"
                            className="btn-secondary"
                            style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                            onClick={() => onOpenSplitSession(card.childSessionId)}
                          >
                            Mở song song
                          </button>
                        ) : null}
                      </div>
                      {card.summary ? (
                        <div style={{ color: 'var(--success)' }}>Báo cáo: {card.summary}</div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="composer-outer">
            <div data-testid="chat-composer" className="composer-box">
              <textarea
                data-testid="chat-input"
                className="composer-textarea"
                rows={2}
                placeholder="Nhập tin nhắn... (Enter để gửi, Shift+Enter xuống dòng)"
                value={chatInput}
                onChange={(e) => onChangeChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    onSendChat();
                  }
                }}
              />
              <div className="composer-toolbar">
                <div className="composer-controls-left">
                  <select
                    data-testid="composer-project-select"
                    className="composer-select"
                    aria-label="Chọn dự án"
                    value={selectedSession.projectId}
                    onChange={(e) => onSelectProjectInComposer(e.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.projectId} value={p.projectId}>
                        {p.name}
                      </option>
                    ))}
                  </select>

                  <div data-testid="session-permission-bar" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <select
                      data-testid="session-permission-select"
                      className="composer-select"
                      aria-label="Chế độ quyền"
                      title={`Chế độ quyền (${formatPermissionSourceVi(selectedSession.permissionModeSource)})`}
                      value={selectedSession.permissionMode}
                      onChange={(e) => onChangePermissionMode(e.target.value as PermissionMode)}
                    >
                      <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                      <option value="AUTO">Tự động (AUTO)</option>
                      <option value="TURBO">Nhanh (TURBO)</option>
                    </select>
                    {selectedSession.permissionModeSource === 'EXPLICIT_OVERRIDE' ? (
                      <button
                        type="button"
                        data-testid="reset-session-permission-btn"
                        className="icon-btn"
                        style={{ height: '28px', padding: '0 8px', fontSize: '11px' }}
                        onClick={onResetPermissionMode}
                      >
                        Về mặc định
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="reset-session-permission-btn"
                        className="icon-btn"
                        style={{ height: '28px', padding: '0 8px', fontSize: '11px' }}
                        onClick={onResetPermissionMode}
                      >
                        Về mặc định
                      </button>
                    )}
                  </div>
                </div>

                <div className="composer-controls-right">
                  {isStreaming ? (
                    <button
                      type="button"
                      data-testid="chat-stop-btn"
                      className="btn-secondary"
                      onClick={onStopChat}
                    >
                      Dừng
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="chat-stop-btn"
                      className="btn-secondary"
                      disabled
                      onClick={onStopChat}
                    >
                      Dừng
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="chat-send-btn"
                    className="btn-primary"
                    disabled={isStreaming || !chatInput.trim()}
                    onClick={onSendChat}
                  >
                    Gửi
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {splitSession ? (
        <div
          data-testid="secondary-session-pane"
          style={{
            borderLeft: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            padding: '14px',
            overflowY: 'auto',
            background: 'var(--bg-surface)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: '13px', fontWeight: 600 }}>
              {splitSession.title} ({splitSession.role === 'EXECUTOR' ? 'Thực thi' : 'Điều phối'})
            </div>
            <button
              type="button"
              data-testid="close-split-btn"
              className="btn-secondary"
              style={{ height: '26px', padding: '0 8px', fontSize: '11px' }}
              onClick={onCloseSplitSession}
            >
              Đóng chia đôi
            </button>
          </div>

          <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Diễn biến phiên tách riêng
          </div>
          <div style={{ maxHeight: '260px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {splitSessionEvents.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Chưa có sự kiện nào cho phiên này.</div>
            ) : (
              splitSessionEvents.map((ev) => (
                <div
                  key={ev.eventId}
                  data-testid="split-pane-event"
                  style={{
                    fontSize: '11px',
                    fontFamily: 'var(--font-mono)',
                    background: 'var(--bg-code)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '6px',
                    padding: '6px 8px',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  #{ev.seq} [{formatLocalTime(ev.timestampUtc)}] {ev.eventType} — {JSON.stringify(ev.payload)}
                </div>
              ))
            )}
          </div>

          {splitSessionMessages.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>Tin nhắn</div>
              {splitSessionMessages.map((m) => (
                <div
                  key={m.messageId}
                  style={{
                    fontSize: '12px',
                    background: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '6px',
                    padding: '8px 10px',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  <strong>{m.role === 'user' ? 'Bạn' : 'Trợ lý'}:</strong> {m.content}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

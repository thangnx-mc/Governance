import { useRef, useState } from 'react';
import type {
  EventBusEnvelope,
  OrchestratorRunSummary,
  ProjectFileEntry,
  ProjectRecord,
  SessionRecord,
  TerminalSessionSummary,
} from '../../shared/ipc-schema.ts';
import {
  formatLocalTime,
  formatRunStatusVi,
  type RightPanelTab,
} from '../utils/formatters.ts';

interface RightInspectorPanelProps {
  readonly open: boolean;
  readonly activeTab: RightPanelTab;
  readonly projects: readonly ProjectRecord[];
  readonly selectedSession: SessionRecord | null;
  readonly selectedProjectId: string | undefined;
  readonly inspectorEntries: readonly ProjectFileEntry[];
  readonly inspectorActiveFile: { readonly path: string; readonly line?: number } | null;
  readonly inspectorFileText: string;
  readonly inspectorDiffText: string;
  readonly activeTerminal: TerminalSessionSummary | null;
  readonly terminalOutput: string;
  readonly terminalInput: string;
  readonly orchestratorGoal: string;
  readonly orchestratorRuns: readonly OrchestratorRunSummary[];
  readonly eventLogs: readonly EventBusEnvelope[];
  readonly logSearchQuery: string;
  readonly onSelectTab: (tab: RightPanelTab) => void;
  readonly onReadFile: (projectId: string, relativePath: string) => void;
  readonly onStartTerminal: (projectId: string) => void;
  readonly onChangeTerminalInput: (val: string) => void;
  readonly onSendTerminalInput: () => void;
  readonly onChangeOrchestratorGoal: (val: string) => void;
  readonly onDelegateTask: () => void;
  readonly onDelegateParallelTasks: (goals: readonly string[]) => void;
  readonly onStopTask: (runId: string) => void;
  readonly onApproveMerge: (mergeId: string, mergeHash: string) => void;
  readonly onChangeLogSearchQuery: (val: string) => void;
  readonly onSearchLogs: (query: string) => void;
}

export function RightInspectorPanel({
  open,
  activeTab,
  projects,
  selectedSession,
  selectedProjectId,
  inspectorEntries,
  inspectorActiveFile,
  inspectorFileText,
  inspectorDiffText,
  activeTerminal,
  terminalOutput,
  terminalInput,
  orchestratorGoal,
  orchestratorRuns,
  eventLogs,
  logSearchQuery,
  onSelectTab,
  onReadFile,
  onStartTerminal,
  onChangeTerminalInput,
  onSendTerminalInput,
  onChangeOrchestratorGoal,
  onDelegateTask,
  onDelegateParallelTasks,
  onStopTask,
  onApproveMerge,
  onChangeLogSearchQuery,
  onSearchLogs,
}: RightInspectorPanelProps) {
  const [panelWidth, setPanelWidth] = useState(380);
  const [parallelMode, setParallelMode] = useState(false);
  const [parallelGoalsInput, setParallelGoalsInput] = useState('');
  const [expandedMergeIds, setExpandedMergeIds] = useState<Record<string, boolean>>({});
  const draggingRef = useRef(false);

  if (!open) return null;

  const startResize = (startX: number) => {
    draggingRef.current = true;
    const baseWidth = panelWidth;
    const onMove = (ev: MouseEvent) => {
      if (!draggingRef.current) return;
      const delta = startX - ev.clientX;
      const next = Math.min(680, Math.max(300, baseWidth + delta));
      setPanelWidth(next);
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const parallelGoals = parallelGoalsInput
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <div className="right-panel-shell">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Thay đổi độ rộng bảng phải"
        data-testid="right-panel-resizer"
        className="right-panel-resizer"
        onMouseDown={(e) => {
          e.preventDefault();
          startResize(e.clientX);
        }}
      />
      <aside
        data-testid="right-inspector-panel"
        className="right-panel"
        style={{ width: `${panelWidth}px`, minWidth: '300px', maxWidth: '680px', borderLeft: 'none' }}
      >
        <div className="right-panel-tabs">
          <button
            type="button"
            data-testid="right-tab-agent"
            className={`right-tab-btn${activeTab === 'agent' ? ' active' : ''}`}
            onClick={() => onSelectTab('agent')}
          >
            Tiến trình
          </button>
          <button
            type="button"
            data-testid="right-tab-files"
            disabled={projects.length === 0}
            className={`right-tab-btn${activeTab === 'files' ? ' active' : ''}`}
            onClick={() => onSelectTab('files')}
          >
            Tệp &amp; Diff
          </button>
          <button
            type="button"
            data-testid="right-tab-terminal"
            disabled={projects.length === 0}
            className={`right-tab-btn${activeTab === 'terminal' ? ' active' : ''}`}
            onClick={() => onSelectTab('terminal')}
          >
            Terminal
          </button>
          <button
            type="button"
            data-testid="right-tab-logs"
            className={`right-tab-btn${activeTab === 'logs' ? ' active' : ''}`}
            onClick={() => onSelectTab('logs')}
          >
            Nhật ký
          </button>
        </div>

        <div className="right-panel-body">
          {activeTab === 'agent' ? (
            projects.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Chọn thư mục tổng để giao việc cho nhánh làm việc riêng.
              </div>
            ) : (
              <div
                data-testid="orchestrator-panel"
                style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontWeight: 600, fontSize: '13px' }}>Giao việc trên nhánh riêng</span>
                  <button
                    type="button"
                    data-testid="toggle-parallel-mode-btn"
                    className="icon-btn"
                    style={{ fontSize: '11px', padding: '3px 7px' }}
                    onClick={() => setParallelMode((prev) => !prev)}
                  >
                    {parallelMode ? '1 tác vụ' : 'Nhiều tác vụ song song'}
                  </button>
                </div>

                {!parallelMode ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <input
                      data-testid="orchestrator-goal-input"
                      disabled={!selectedSession}
                      placeholder={
                        selectedSession
                          ? 'Mô tả tác vụ cần thực thi...'
                          : 'Chọn một phiên chat để giao việc'
                      }
                      value={orchestratorGoal}
                      onChange={(e) => onChangeOrchestratorGoal(e.target.value)}
                      className="field-input"
                    />
                    <button
                      type="button"
                      data-testid="delegate-task-btn"
                      className="btn-primary"
                      disabled={!selectedSession || !orchestratorGoal.trim()}
                      onClick={onDelegateTask}
                    >
                      Giao việc
                    </button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <textarea
                      data-testid="parallel-goals-input"
                      rows={3}
                      disabled={!selectedSession}
                      placeholder="Mỗi dòng là một tác vụ chạy song song trên worktree riêng..."
                      value={parallelGoalsInput}
                      onChange={(e) => setParallelGoalsInput(e.target.value)}
                      className="field-textarea"
                    />
                    <button
                      type="button"
                      data-testid="delegate-parallel-btn"
                      className="btn-primary"
                      disabled={!selectedSession || parallelGoals.length === 0}
                      onClick={() => {
                        onDelegateParallelTasks(parallelGoals);
                        setParallelGoalsInput('');
                      }}
                    >
                      Giao {parallelGoals.length > 0 ? `${parallelGoals.length} ` : ''}tác vụ song song
                    </button>
                  </div>
                )}

                {orchestratorRuns.length > 0 ? (
                  <div data-testid="orchestrator-runs" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {orchestratorRuns.map((run) => (
                      <div
                        key={run.runId}
                        data-testid={`orchestrator-run-${run.runId}`}
                        style={{
                          padding: '8px 10px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: '8px',
                          fontSize: '12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                          <span>
                            <strong>{formatRunStatusVi(run.status)}</strong> — {run.goal}
                          </span>
                          {run.status === 'RUNNING' ? (
                            <button
                              type="button"
                              data-testid="stop-task-btn"
                              className="kill-btn"
                              onClick={() => onStopTask(run.runId)}
                            >
                              Dừng
                            </button>
                          ) : null}
                        </div>

                        {run.pendingMerges.map((m) => {
                          const isExpanded = Boolean(expandedMergeIds[m.mergeId]);
                          const isLongDiff = (m.diffText ?? '').length > 600;
                          return (
                            <div
                              key={m.mergeId}
                              style={{
                                padding: '6px',
                                background: 'var(--bg-code)',
                                border: '1px solid var(--border-subtle)',
                                borderRadius: '6px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                              }}
                            >
                              <div style={{ fontSize: '11px' }}>
                                Nhánh: <code>{m.branchName}</code> → <code>{m.targetBranch}</code> (
                                {m.consumed ? 'Đã gộp' : 'Chờ duyệt gộp'})
                              </div>
                              {!m.consumed || isLongDiff ? (
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                  {!m.consumed ? (
                                    <button
                                      type="button"
                                      data-testid="approve-merge-btn"
                                      className="btn-primary"
                                      style={{ background: 'var(--success)', color: '#fff' }}
                                      onClick={() => onApproveMerge(m.mergeId, m.mergeHash)}
                                    >
                                      Duyệt gộp nhánh
                                    </button>
                                  ) : null}
                                  {isLongDiff ? (
                                    <button
                                      type="button"
                                      data-testid="toggle-full-diff-btn"
                                      className="btn-secondary"
                                      style={{ height: '28px', fontSize: '11px' }}
                                      onClick={() =>
                                        setExpandedMergeIds((prev) => ({
                                          ...prev,
                                          [m.mergeId]: !isExpanded,
                                        }))
                                      }
                                    >
                                      {isExpanded ? 'Thu gọn diff' : 'Xem đầy đủ diff'}
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                              <pre
                                data-testid="merge-diff-preview"
                                style={{
                                  margin: 0,
                                  padding: '6px',
                                  background: 'var(--bg-canvas)',
                                  borderRadius: '4px',
                                  maxHeight: isExpanded ? 'none' : '140px',
                                  overflow: 'auto',
                                  whiteSpace: 'pre-wrap',
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: '11px',
                                }}
                              >
                                {m.diffText || '(không có thay đổi)'}
                              </pre>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                    Chưa có tác vụ nào đang chạy.
                  </div>
                )}
              </div>
            )
          ) : null}

          {activeTab === 'files' ? (
            <div data-testid="file-inspector-panel" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ fontSize: '13px', fontWeight: 600 }}>Tệp trong dự án</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', maxHeight: '160px', overflowY: 'auto' }}>
                {inspectorEntries.map((entry) => (
                  <button
                    key={entry.relativePath}
                    type="button"
                    data-testid={`inspector-entry-${entry.name}`}
                    className="session-btn"
                    style={{ fontSize: '12px', padding: '4px 6px' }}
                    onClick={() => {
                      if (selectedProjectId && entry.kind === 'file') {
                        onReadFile(selectedProjectId, entry.relativePath);
                      }
                    }}
                  >
                    {entry.kind === 'dir' ? '[Thư mục] ' : ''}
                    {entry.name}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>Nội dung tệp</span>
                {inspectorActiveFile ? (
                  <code data-testid="inspector-active-file" className="md-inline-code" style={{ fontSize: '11px' }}>
                    {inspectorActiveFile.path}
                    {inspectorActiveFile.line ? `:${inspectorActiveFile.line}` : ''}
                  </code>
                ) : null}
              </div>
              <pre
                data-testid="file-preview"
                style={{
                  margin: 0,
                  padding: '8px',
                  background: 'var(--bg-code)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '6px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11.5px',
                  maxHeight: '200px',
                  overflow: 'auto',
                }}
              >
                {inspectorFileText || 'Chọn một tệp để xem nội dung.'}
              </pre>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>Diff chưa commit</div>
              <pre
                data-testid="diff-preview"
                style={{
                  margin: 0,
                  padding: '8px',
                  background: 'var(--bg-code)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '6px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11.5px',
                  maxHeight: '160px',
                  overflow: 'auto',
                }}
              >
                {inspectorDiffText || 'Không có thay đổi chưa commit.'}
              </pre>
            </div>
          ) : null}

          {activeTab === 'terminal' ? (
            <div data-testid="terminal-panel" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', fontWeight: 600 }}>
                  Terminal cục bộ
                  {activeTerminal
                    ? ` (PID ${activeTerminal.pid} | ${activeTerminal.status === 'RUNNING' ? 'Đang chạy' : 'Đã thoát'})`
                    : ''}
                </span>
                <button
                  type="button"
                  data-testid="start-terminal-btn"
                  className="btn-primary"
                  style={{ height: '26px', padding: '0 10px', fontSize: '11px' }}
                  onClick={() => {
                    if (selectedProjectId) onStartTerminal(selectedProjectId);
                  }}
                >
                  Mở Shell
                </button>
              </div>
              {activeTerminal ? (
                <div data-testid="terminal-exit-code" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                  Mã thoát: {activeTerminal.exitCode ?? 'đang chạy'}
                </div>
              ) : null}
              <pre
                data-testid="terminal-output"
                style={{
                  margin: 0,
                  padding: '8px',
                  background: 'var(--bg-code)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '6px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11.5px',
                  minHeight: '180px',
                  maxHeight: '300px',
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {terminalOutput || 'Chưa mở terminal.'}
              </pre>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  data-testid="terminal-input"
                  placeholder="Nhập lệnh..."
                  value={terminalInput}
                  onChange={(e) => onChangeTerminalInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && activeTerminal?.status === 'RUNNING' && terminalInput) {
                      onSendTerminalInput();
                    }
                  }}
                  className="field-input"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  data-testid="terminal-send-btn"
                  className="btn-secondary"
                  disabled={!activeTerminal || activeTerminal.status !== 'RUNNING'}
                  onClick={onSendTerminalInput}
                >
                  Chạy
                </button>
              </div>
            </div>
          ) : null}

          {activeTab === 'logs' ? (
            <div data-testid="event-log-panel" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  data-testid="event-log-search-input"
                  placeholder="Tìm nhật ký..."
                  value={logSearchQuery}
                  onChange={(e) => onChangeLogSearchQuery(e.target.value)}
                  className="field-input"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  data-testid="event-log-search-btn"
                  className="btn-secondary"
                  style={{ height: '28px', padding: '0 10px', fontSize: '11px' }}
                  onClick={() => onSearchLogs(logSearchQuery)}
                >
                  Tìm
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {eventLogs.length === 0 ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Không có nhật ký phù hợp.</div>
                ) : (
                  eventLogs.map((ev) => (
                    <div
                      key={ev.eventId}
                      data-testid="event-log-row"
                      style={{
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        background: 'var(--bg-code)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: '6px',
                        padding: '5px 7px',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      #{ev.seq} [{formatLocalTime(ev.timestampUtc)}] [{ev.sourceRole}] {ev.eventType} — {JSON.stringify(ev.payload)}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

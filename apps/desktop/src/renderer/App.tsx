import { useCallback, useEffect, useState } from 'react';
import type {
  AppStateResponse,
  ChatMessageRecord,
  EventBusEnvelope,
  OrchestratorRunSummary,
  PendingApprovalSummary,
  PermissionMode,
  PingCoreResponse,
  ProjectFileEntry,
  ProjectPolicyRecord,
  ProjectRecord,
  SessionRecord,
  SettingsSnapshot,
  TerminalSessionSummary,
} from '../shared/ipc-schema.ts';

export function App() {
  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [pingResult, setPingResult] = useState<PingCoreResponse | null>(null);
  const [projects, setProjects] = useState<readonly ProjectRecord[]>([]);
  const [sessions, setSessions] = useState<readonly SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [executorProviderInput, setExecutorProviderInput] = useState('');
  const [openaiBaseUrlInput, setOpenaiBaseUrlInput] = useState('http://127.0.0.1:11434');
  const [openaiModelInput, setOpenaiModelInput] = useState('');
  const [anthropicBaseUrlInput, setAnthropicBaseUrlInput] = useState('https://api.anthropic.com');
  const [anthropicModelInput, setAnthropicModelInput] = useState('');
  const [providerConfigMsg, setProviderConfigMsg] = useState<string | null>(null);
  const [secretProviderId, setSecretProviderId] = useState('openai-compatible');
  const [secretInput, setSecretInput] = useState('');
  const [secretStatusMsg, setSecretStatusMsg] = useState<string | null>(null);
  const [policyProjectId, setPolicyProjectId] = useState<string>('');
  const [projectPolicy, setProjectPolicy] = useState<ProjectPolicyRecord | null>(null);
  const [denyRulesInput, setDenyRulesInput] = useState('');
  const [allowRulesInput, setAllowRulesInput] = useState('');
  const [messages, setMessages] = useState<readonly ChatMessageRecord[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [inspectorEntries, setInspectorEntries] = useState<readonly ProjectFileEntry[]>([]);
  const [inspectorFileText, setInspectorFileText] = useState<string>('');
  const [inspectorDiffText, setInspectorDiffText] = useState<string>('');
  const [killSwitchActive, setKillSwitchActive] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<readonly PendingApprovalSummary[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const [activeTerminal, setActiveTerminal] = useState<TerminalSessionSummary | null>(null);
  const [terminalOutput, setTerminalOutput] = useState('');
  const [terminalInput, setTerminalInput] = useState('');
  const [orchestratorGoal, setOrchestratorGoal] = useState('');
  const [orchestratorRuns, setOrchestratorRuns] = useState<readonly OrchestratorRunSummary[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [eventLogs, setEventLogs] = useState<readonly EventBusEnvelope[]>([]);
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refreshTree = useCallback(async () => {
    const tree = await window.governance.getWorkspaceTree();
    if (tree.ok) {
      setProjects(tree.projects);
      setSessions(tree.sessions);
      if (!policyProjectId && tree.projects.length > 0) {
        setPolicyProjectId(tree.projects[0]!.projectId);
      }
    } else {
      setError(`${tree.code}: ${tree.message}`);
    }
  }, [policyProjectId]);

  const applySettingsSnapshot = useCallback((s: SettingsSnapshot) => {
    setSettings(s);
    setExecutorProviderInput(s.roleBindings.EXECUTOR ?? '');
    setOpenaiBaseUrlInput(s.providerConfigs['openai-compatible']?.baseUrl ?? 'http://127.0.0.1:11434');
    setOpenaiModelInput(s.providerConfigs['openai-compatible']?.model ?? '');
    setAnthropicBaseUrlInput(s.providerConfigs.anthropic?.baseUrl ?? 'https://api.anthropic.com');
    setAnthropicModelInput(s.providerConfigs.anthropic?.model ?? '');
  }, []);

  const refreshSettings = useCallback(async () => {
    const s = await window.governance.getSettings();
    if (s.ok) {
      applySettingsSnapshot(s);
    } else {
      setError(`${s.code}: ${s.message}`);
    }
  }, [applySettingsSnapshot]);

  const refreshGateway = useCallback(async () => {
    const [st, list] = await Promise.all([
      window.governance.gatewayGetStatus(),
      window.governance.gatewayListPendingApprovals(),
    ]);
    if (st.ok) setKillSwitchActive(st.killSwitchActive);
    if (list.ok) setPendingApprovals(list.approvals);
  }, []);

  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const [state, ping, tree, s, gwSt, gwList] = await Promise.all([
          window.governance.getAppState(),
          window.governance.pingCore({ nonce: 'boot' }),
          window.governance.getWorkspaceTree(),
          window.governance.getSettings(),
          window.governance.gatewayGetStatus(),
          window.governance.gatewayListPendingApprovals(),
        ]);
        if (!active) return;
        setAppState(state);
        if (ping.ok) {
          setPingResult(ping);
        } else {
          setError(`${ping.code}: ${ping.message}`);
        }
        if (tree.ok) {
          setProjects(tree.projects);
          setSessions(tree.sessions);
          if (tree.projects.length > 0) {
            setPolicyProjectId(tree.projects[0]!.projectId);
          }
        }
        if (s.ok) {
          applySettingsSnapshot(s);
        }
        if (gwSt.ok) {
          setKillSwitchActive(gwSt.killSwitchActive);
        }
        if (gwList.ok) {
          setPendingApprovals(gwList.approvals);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!policyProjectId) return;
    let active = true;
    void window.governance.getProjectPolicy({ projectId: policyProjectId }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setProjectPolicy(res.policy);
        setAllowRulesInput(res.policy.allowRules.join(', '));
        setDenyRulesInput(res.policy.denyRules.join(', '));
      }
    });
    return () => {
      active = false;
    };
  }, [policyProjectId]);

  useEffect(() => {
    if (!selectedSessionId) {
      setMessages([]);
      setIsStreaming(false);
      return;
    }
    let active = true;
    void window.governance.getSessionMessages({ sessionId: selectedSessionId }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setMessages(res.messages);
        setIsStreaming(res.messages.some((m) => m.status === 'STREAMING'));
      }
    });
    return () => {
      active = false;
    };
  }, [selectedSessionId]);

  useEffect(() => {
    void window.governance.orchestratorListRuns().then((res) => {
      if (res.ok) setOrchestratorRuns(res.runs);
    });
    const unsub = window.governance.onOrchestratorEvent((ev) => {
      setOrchestratorRuns((prev) => {
        const rest = prev.filter((r) => r.runId !== ev.runId);
        return [ev.summary, ...rest];
      });
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const unsubscribe = window.governance.onChatStreamEvent((ev) => {
      if (ev.sessionId !== selectedSessionId) return;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.messageId !== ev.messageId) return m;
          if (ev.eventType === 'TEXT_DELTA') {
            return { ...m, content: `${m.content}${ev.delta ?? ''}`, status: ev.status };
          }
          if (ev.eventType === 'ERROR') {
            const errSuffix = ev.errorMessage ? `\n[${ev.errorMessage}]` : '';
            return { ...m, content: `${m.content}${errSuffix}`, status: ev.status };
          }
          return { ...m, status: ev.status };
        }),
      );
      if (ev.eventType === 'TURN_COMPLETE') {
        setIsStreaming(false);
      }
    });
    return unsubscribe;
  }, [selectedSessionId]);

  const refreshEventLogs = useCallback(async (queryText?: string) => {
    const res = await window.governance.eventBusQuery({
      query: queryText !== undefined ? queryText : logSearchQuery || undefined,
      limit: 200,
    });
    if (res.ok) {
      setEventLogs(res.events);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }, [logSearchQuery]);

  useEffect(() => {
    const unsub = window.governance.onEventBusBatch((batch) => {
      if (logSearchQuery.trim()) return;
      setEventLogs((prev) => {
        const merged = [...prev, ...batch];
        return merged.length > 300 ? merged.slice(merged.length - 300) : merged;
      });
    });
    return unsub;
  }, [logSearchQuery]);

  useEffect(() => {
    const unsub = window.governance.onTerminalEvent((ev) => {
      setActiveTerminal((prev) => {
        if (!prev || prev.terminalId !== ev.terminalId) return prev;
        if (ev.eventType === 'EXITED') {
          return { ...prev, status: 'EXITED', exitCode: ev.exitCode ?? null };
        }
        return prev;
      });
      if (ev.eventType === 'OUTPUT' && ev.data) {
        setTerminalOutput((prev) => `${prev}${ev.data}`);
      }
    });
    return unsub;
  }, []);

  const selectedSession = sessions.find((s) => s.sessionId === selectedSessionId) ?? null;

  async function handleSendChat() {
    if (!selectedSessionId || !chatInput.trim() || isStreaming) return;
    const prompt = chatInput.trim();
    setChatInput('');
    setIsStreaming(true);
    const res = await window.governance.sendChatMessage({
      sessionId: selectedSessionId,
      prompt,
    });
    if (res.ok) {
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
    } else {
      setIsStreaming(false);
      setError(`${res.code}: ${res.message}`);
    }
  }

  async function handleStopChat() {
    if (!selectedSessionId) return;
    await window.governance.stopChatTurn({ sessionId: selectedSessionId });
  }

  async function handleOpenInspector(projectId: string) {
    setShowInspector(true);
    const [filesRes, diffRes] = await Promise.all([
      window.governance.listProjectFiles({ projectId }),
      window.governance.getProjectDiff({ projectId }),
    ]);
    if (filesRes.ok) {
      setInspectorEntries(filesRes.entries);
    } else {
      setError(`${filesRes.code}: ${filesRes.message}`);
    }
    if (diffRes.ok) {
      setInspectorDiffText(diffRes.diffText);
    }
  }

  async function handleReadInspectorFile(projectId: string, relativePath: string) {
    const res = await window.governance.readProjectFile({ projectId, relativePath });
    if (res.ok) {
      setInspectorFileText(res.fileText);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }

  async function handleSaveSecret() {
    if (!secretInput.trim()) return;
    const res = await window.governance.saveProviderSecret({
      providerId: secretProviderId,
      apiKey: secretInput,
    });
    setSecretInput('');
    if (res.ok) {
      setSecretStatusMsg(`Saved ${res.providerId} (${res.maskedPreview})`);
      await refreshSettings();
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }

  async function handleUpdateGlobalMode(mode: PermissionMode) {
    const res = await window.governance.updateGlobalSettings({ globalDefaultPermissionMode: mode });
    if (res.ok) {
      setSettings(res);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }

  async function handleSaveProjectPolicy(mode: PermissionMode) {
    if (!policyProjectId) return;
    const allowRules = allowRulesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const denyRules = denyRulesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await window.governance.updateProjectPolicy({
      projectId: policyProjectId,
      permissionMode: mode,
      allowRules,
      askRules: projectPolicy?.askRules ? [...projectPolicy.askRules] : [],
      denyRules,
    });
    if (res.ok) {
      setProjectPolicy(res.policy);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }

  return (
    <div
      data-testid="workspace-shell"
      style={{
        display: 'grid',
        gridTemplateColumns: '300px 1fr',
        height: '100vh',
        fontFamily: 'system-ui, sans-serif',
        backgroundColor: '#0f172a',
        color: '#e2e8f0',
      }}
    >
      <aside
        style={{
          borderRight: '1px solid #1e293b',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: '18px' }}>Governance</span>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="open-settings-btn"
              onClick={() => setShowSettings((prev) => !prev)}
              style={{
                fontSize: '11px',
                background: showSettings ? '#2563eb' : '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                cursor: 'pointer',
              }}
            >
              Settings
            </button>
            <button
              type="button"
              data-testid="open-inspector-btn"
              onClick={() => {
                const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
                if (showInspector) {
                  setShowInspector(false);
                } else if (targetProjId) {
                  void handleOpenInspector(targetProjId);
                }
              }}
              style={{
                fontSize: '11px',
                background: showInspector ? '#2563eb' : '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                cursor: 'pointer',
              }}
            >
              Files
            </button>
            <button
              type="button"
              data-testid="open-terminal-btn"
              onClick={() => setShowTerminal((prev) => !prev)}
              style={{
                fontSize: '11px',
                background: showTerminal ? '#2563eb' : '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                cursor: 'pointer',
              }}
            >
              Terminal
            </button>
            <button
              type="button"
              data-testid="open-logs-btn"
              onClick={() => {
                const next = !showLogs;
                setShowLogs(next);
                if (next) void refreshEventLogs();
              }}
              style={{
                fontSize: '11px',
                background: showLogs ? '#2563eb' : '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                cursor: 'pointer',
              }}
            >
              Logs
            </button>
            <button
              type="button"
              data-testid="refresh-projects-btn"
              onClick={() => void refreshTree()}
              style={{
                fontSize: '11px',
                background: '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                cursor: 'pointer',
              }}
            >
              Refresh
            </button>
          </div>
        </div>

        <div data-testid="projects-root-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          Projects Root: {appState?.projectsRootDir ?? 'Not selected'}
        </div>
        <div data-testid="data-dir-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          App DataDir: {appState?.dataDir ?? 'Loading...'}
        </div>

        <div
          style={{
            borderTop: '1px solid #1e293b',
            paddingTop: '10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {projects.map((proj) => {
            const projSessions = sessions.filter((s) => s.projectId === proj.projectId);
            return (
              <div
                key={proj.projectId}
                data-testid={`project-branch-${proj.name}`}
                style={{
                  background: '#111827',
                  border: '1px solid #1e293b',
                  borderRadius: '6px',
                  padding: '8px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: '13px',
                    fontWeight: 600,
                  }}
                >
                  <span>{proj.name}</span>
                  <span style={{ fontSize: '10px', color: proj.mcpApproved ? '#4ade80' : '#fbbf24' }}>
                    {proj.mcpApproved ? 'MCP: Approved' : 'MCP: Unapproved'}
                  </span>
                </div>
                <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {projSessions.map((sess) => (
                    <button
                      key={sess.sessionId}
                      type="button"
                      data-testid={`session-item-${sess.sessionId}`}
                      onClick={() => setSelectedSessionId(sess.sessionId)}
                      style={{
                        textAlign: 'left',
                        fontSize: '12px',
                        padding: '4px 6px',
                        marginLeft: sess.parentSessionId ? '12px' : '0px',
                        background: selectedSessionId === sess.sessionId ? '#1e293b' : 'transparent',
                        color: sess.archived ? '#64748b' : '#e2e8f0',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      {sess.forkedFromSessionId ? '[Fork] ' : ''}
                      {sess.title}
                      {sess.archived ? ' (Archived)' : ''}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      <main style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '20px', overflowY: 'auto' }}>
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h1 style={{ margin: '0 0 8px 0', fontSize: '20px' }}>Workspace</h1>
              <p style={{ margin: 0, color: '#94a3b8', fontSize: '14px' }}>
                Local-first Governance workspace shell. Ready without login.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                data-testid="kill-switch-btn"
                onClick={async () => {
                  const res = killSwitchActive
                    ? await window.governance.gatewayResetKillSwitch()
                    : await window.governance.gatewayActivateKillSwitch({ reason: 'UI_OWNER_CLICK' });
                  if (res.ok) setKillSwitchActive(res.killSwitchActive);
                }}
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  background: killSwitchActive ? '#dc2626' : '#7f1d1d',
                  color: '#fff',
                  border: '1px solid #ef4444',
                  borderRadius: '4px',
                  padding: '5px 10px',
                  cursor: 'pointer',
                }}
              >
                {killSwitchActive ? 'KILL SWITCH ACTIVE (Reset)' : 'Kill Switch'}
              </button>
              <button
                type="button"
                data-testid="refresh-gateway-btn"
                onClick={() => void refreshGateway()}
                style={{
                  fontSize: '11px',
                  background: '#1e293b',
                  color: '#cbd5e1',
                  border: '1px solid #334155',
                  borderRadius: '4px',
                  padding: '5px 8px',
                  cursor: 'pointer',
                }}
              >
                Approvals ({pendingApprovals.length})
              </button>
            </div>
            {selectedSession ? (
              <div data-testid="session-permission-bar" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Chat Mode ({selectedSession.permissionModeSource}):
                </span>
                <select
                  data-testid="session-permission-select"
                  value={selectedSession.permissionMode}
                  onChange={async (e) => {
                    const res = await window.governance.setSessionPermissionMode({
                      sessionId: selectedSession.sessionId,
                      permissionMode: e.target.value as PermissionMode,
                    });
                    if (res.ok) await refreshTree();
                  }}
                  style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                >
                  <option value="REVIEW">REVIEW</option>
                  <option value="AUTO">AUTO</option>
                  <option value="TURBO">TURBO</option>
                </select>
                <button
                  type="button"
                  data-testid="reset-session-permission-btn"
                  onClick={async () => {
                    const res = await window.governance.resetSessionPermissionMode({
                      sessionId: selectedSession.sessionId,
                    });
                    if (res.ok) await refreshTree();
                  }}
                  style={{
                    fontSize: '11px',
                    background: '#1e293b',
                    color: '#cbd5e1',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '4px 8px',
                    cursor: 'pointer',
                  }}
                >
                  Reset to Default
                </button>
              </div>
            ) : null}
          </div>

          {pendingApprovals.length > 0 ? (
            <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {pendingApprovals.map((apr) => (
                <div
                  key={apr.approvalId}
                  data-testid="approval-card"
                  style={{
                    padding: '10px 12px',
                    background: '#1e1b4b',
                    border: '1px solid #6366f1',
                    borderRadius: '6px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                  }}
                >
                  <div style={{ fontSize: '12px' }}>
                    <div style={{ fontWeight: 600 }}>Approval Required ({apr.actor})</div>
                    <div>{apr.summary}</div>
                    <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                      Hash: {apr.actionHash.slice(0, 16)}... | Expires: {apr.expiresAtUtc}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      data-testid="approve-action-btn"
                      onClick={async () => {
                        await window.governance.gatewayDecideApproval({
                          approvalId: apr.approvalId,
                          actionHash: apr.actionHash,
                          approved: true,
                        });
                        await refreshGateway();
                      }}
                      style={{
                        background: '#16a34a',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '4px',
                        padding: '5px 10px',
                        cursor: 'pointer',
                      }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      data-testid="deny-action-btn"
                      onClick={async () => {
                        await window.governance.gatewayDecideApproval({
                          approvalId: apr.approvalId,
                          actionHash: apr.actionHash,
                          approved: false,
                        });
                        await refreshGateway();
                      }}
                      style={{
                        background: '#dc2626',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '4px',
                        padding: '5px 10px',
                        cursor: 'pointer',
                      }}
                    >
                      Deny
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {showSettings && settings ? (
            <div
              data-testid="settings-panel"
              style={{
                marginTop: '16px',
                padding: '16px',
                background: '#111827',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <h2 style={{ margin: 0, fontSize: '16px' }}>Settings</h2>

              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <label style={{ fontSize: '13px' }}>Global Default Permission Mode:</label>
                <select
                  data-testid="global-permission-select"
                  value={settings.globalDefaultPermissionMode}
                  onChange={(e) => void handleUpdateGlobalMode(e.target.value as PermissionMode)}
                  style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                >
                  <option value="REVIEW">REVIEW</option>
                  <option value="AUTO">AUTO</option>
                  <option value="TURBO">TURBO</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ fontSize: '13px' }}>Provider:</label>
                <select
                  data-testid="settings-provider-select"
                  value={settings.activeProviderId}
                  onChange={async (e) => {
                    const res = await window.governance.updateGlobalSettings({ activeProviderId: e.target.value });
                    if (res.ok) applySettingsSnapshot(res);
                  }}
                  style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                >
                  <option value="antigravity-cli">antigravity-cli (agy plan-only)</option>
                  <option value="openai-compatible">openai-compatible</option>
                  <option value="anthropic">anthropic</option>
                </select>
                <label style={{ fontSize: '13px' }}>Model:</label>
                <input
                  data-testid="settings-model-input"
                  value={settings.activeModelId}
                  onChange={async (e) => {
                    const res = await window.governance.updateGlobalSettings({ activeModelId: e.target.value });
                    if (res.ok) applySettingsSnapshot(res);
                  }}
                  style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px' }}
                />
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600 }}>
                  Executor &amp; API Provider Configuration
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '12px' }}>Executor Adapter:</label>
                  <select
                    data-testid="settings-executor-select"
                    value={executorProviderInput}
                    onChange={(e) => setExecutorProviderInput(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                  >
                    <option value="">(Not configured — fail closed)</option>
                    <option value="openai-compatible">openai-compatible</option>
                    <option value="anthropic">anthropic</option>
                  </select>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '12px', minWidth: '130px' }}>OpenAI Base URL:</label>
                  <input
                    data-testid="settings-openai-baseurl-input"
                    value={openaiBaseUrlInput}
                    onChange={(e) => setOpenaiBaseUrlInput(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px' }}
                  />
                  <label style={{ fontSize: '12px' }}>Model:</label>
                  <input
                    data-testid="settings-openai-model-input"
                    value={openaiModelInput}
                    onChange={(e) => setOpenaiModelInput(e.target.value)}
                    placeholder="e.g. qwen2.5-coder:7b"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '180px' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '12px', minWidth: '130px' }}>Anthropic Base URL:</label>
                  <input
                    data-testid="settings-anthropic-baseurl-input"
                    value={anthropicBaseUrlInput}
                    onChange={(e) => setAnthropicBaseUrlInput(e.target.value)}
                    placeholder="https://api.anthropic.com"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px' }}
                  />
                  <label style={{ fontSize: '12px' }}>Model:</label>
                  <input
                    data-testid="settings-anthropic-model-input"
                    value={anthropicModelInput}
                    onChange={(e) => setAnthropicModelInput(e.target.value)}
                    placeholder="e.g. claude-sonnet-4-20250514"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '180px' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    data-testid="save-provider-config-btn"
                    onClick={async () => {
                      const res = await window.governance.updateGlobalSettings({
                        roleBindings: {
                          ORCHESTRATOR: settings.roleBindings.ORCHESTRATOR,
                          EXECUTOR: executorProviderInput,
                        },
                        providerConfigs: {
                          'openai-compatible': {
                            baseUrl: openaiBaseUrlInput.trim() || undefined,
                            model: openaiModelInput.trim(),
                          },
                          anthropic: {
                            baseUrl: anthropicBaseUrlInput.trim() || undefined,
                            model: anthropicModelInput.trim(),
                          },
                        },
                      });
                      if (res.ok) {
                        applySettingsSnapshot(res);
                        setProviderConfigMsg('Provider settings saved');
                      } else {
                        setError(`${res.code}: ${res.message}`);
                      }
                    }}
                    style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
                  >
                    Save Provider Settings
                  </button>
                  {providerConfigMsg ? (
                    <span data-testid="provider-config-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
                      {providerConfigMsg}
                    </span>
                  ) : null}
                </div>
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                  Provider API Key (Write-only DPAPI)
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    data-testid="secret-provider-select"
                    value={secretProviderId}
                    onChange={(e) => setSecretProviderId(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                  >
                    <option value="openai-compatible">openai-compatible</option>
                    <option value="anthropic">anthropic</option>
                  </select>
                  <input
                    type="password"
                    data-testid="secret-apikey-input"
                    placeholder="Enter API key (never readable back)"
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px' }}
                  />
                  <button
                    type="button"
                    data-testid="save-secret-btn"
                    onClick={() => void handleSaveSecret()}
                    style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer' }}
                  >
                    Save Secret
                  </button>
                  {secretStatusMsg ? (
                    <span data-testid="secret-status-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
                      {secretStatusMsg}
                    </span>
                  ) : null}
                </div>
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                  Independent Project Permission Policy
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    data-testid="policy-project-select"
                    value={policyProjectId}
                    onChange={(e) => setPolicyProjectId(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                  >
                    {projects.map((p) => (
                      <option key={p.projectId} value={p.projectId}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  {projectPolicy ? (
                    <>
                      <select
                        data-testid="project-policy-mode-select"
                        value={projectPolicy.permissionMode}
                        onChange={(e) => void handleSaveProjectPolicy(e.target.value as PermissionMode)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px' }}
                      >
                        <option value="REVIEW">REVIEW</option>
                        <option value="AUTO">AUTO</option>
                        <option value="TURBO">TURBO</option>
                      </select>
                      <input
                        data-testid="project-allow-rules-input"
                        placeholder="Allow rules (comma separated)"
                        value={allowRulesInput}
                        onChange={(e) => setAllowRulesInput(e.target.value)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px' }}
                      />
                      <input
                        data-testid="project-deny-rules-input"
                        placeholder="Deny rules (comma separated)"
                        value={denyRulesInput}
                        onChange={(e) => setDenyRulesInput(e.target.value)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px' }}
                      />
                      <button
                        type="button"
                        data-testid="save-project-policy-btn"
                        onClick={() => void handleSaveProjectPolicy(projectPolicy.permissionMode)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '4px 10px', cursor: 'pointer' }}
                      >
                        Save Policy
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {selectedSession && !showSettings ? (
            <div
              data-testid="chat-panel"
              style={{
                marginTop: '16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                background: '#111827',
                border: '1px solid #1e293b',
                borderRadius: '8px',
                padding: '14px',
              }}
            >
              <div
                data-testid="chat-transcript"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  minHeight: '220px',
                  maxHeight: '380px',
                  overflowY: 'auto',
                }}
              >
                {messages.map((m) => (
                  <div
                    key={m.messageId}
                    data-testid={`chat-msg-${m.role}`}
                    data-status={m.status}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '6px',
                      background: m.role === 'user' ? '#1e293b' : '#0b1220',
                      border: '1px solid #1e293b',
                      fontSize: '13px',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '4px' }}>
                      {m.role.toUpperCase()} ({m.status})
                    </div>
                    <div>{m.content}</div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <textarea
                  data-testid="chat-input"
                  rows={2}
                  placeholder="Type a message..."
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  style={{
                    flex: 1,
                    background: '#1e293b',
                    color: '#e2e8f0',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '8px',
                    resize: 'vertical',
                  }}
                />
                <button
                  type="button"
                  data-testid="chat-send-btn"
                  disabled={isStreaming || !chatInput.trim()}
                  onClick={() => void handleSendChat()}
                  style={{
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '4px',
                    padding: '8px 14px',
                    cursor: 'pointer',
                  }}
                >
                  Send
                </button>
                <button
                  type="button"
                  data-testid="chat-stop-btn"
                  disabled={!isStreaming}
                  onClick={() => void handleStopChat()}
                  style={{
                    background: isStreaming ? '#dc2626' : '#1e293b',
                    color: '#fff',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '8px 14px',
                    cursor: 'pointer',
                  }}
                >
                  Stop
                </button>
              </div>
            </div>
          ) : null}

          {showInspector ? (
            <div
              data-testid="file-inspector-panel"
              style={{
                marginTop: '16px',
                padding: '14px',
                background: '#111827',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'grid',
                gridTemplateColumns: '220px 1fr',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>Project Files</div>
                {inspectorEntries.map((entry) => (
                  <button
                    key={entry.relativePath}
                    type="button"
                    data-testid={`inspector-entry-${entry.name}`}
                    onClick={() => {
                      const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
                      if (targetProjId && entry.kind === 'file') {
                        void handleReadInspectorFile(targetProjId, entry.relativePath);
                      }
                    }}
                    style={{
                      textAlign: 'left',
                      fontSize: '12px',
                      background: '#1e293b',
                      color: '#e2e8f0',
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 6px',
                      cursor: 'pointer',
                    }}
                  >
                    {entry.kind === 'dir' ? '[D] ' : ''}
                    {entry.name}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <pre
                  data-testid="file-preview"
                  style={{
                    margin: 0,
                    padding: '8px',
                    background: '#0b1220',
                    borderRadius: '4px',
                    fontSize: '12px',
                    maxHeight: '180px',
                    overflow: 'auto',
                  }}
                >
                  {inspectorFileText || 'Select a file to preview.'}
                </pre>
                <pre
                  data-testid="diff-preview"
                  style={{
                    margin: 0,
                    padding: '8px',
                    background: '#0b1220',
                    borderRadius: '4px',
                    fontSize: '12px',
                    maxHeight: '180px',
                    overflow: 'auto',
                  }}
                >
                  {inspectorDiffText || 'No uncommitted diff.'}
                </pre>
              </div>
            </div>
          ) : null}

          {showTerminal ? (
            <div
              data-testid="terminal-panel"
              style={{
                marginTop: '16px',
                padding: '14px',
                background: '#0b1220',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 600 }}>
                  Interactive ConPTY Terminal
                  {activeTerminal
                    ? ` (PID ${activeTerminal.pid} | Job=${String(activeTerminal.isProcessInJob)} | ${activeTerminal.status})`
                    : ''}
                </span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    data-testid="start-terminal-btn"
                    onClick={async () => {
                      const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
                      if (!targetProjId) return;
                      setTerminalOutput('');
                      const res = await window.governance.terminalCreate({
                        projectId: targetProjId,
                        cols: 100,
                        rows: 30,
                      });
                      if (res.ok) {
                        setActiveTerminal(res.terminal);
                      } else {
                        setError(`${res.code}: ${res.message}`);
                      }
                    }}
                    style={{
                      fontSize: '11px',
                      background: '#2563eb',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 8px',
                      cursor: 'pointer',
                    }}
                  >
                    Start Shell
                  </button>
                  {activeTerminal ? (
                    <span data-testid="terminal-exit-code" style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Exit: {activeTerminal.exitCode ?? 'running'}
                    </span>
                  ) : null}
                </div>
              </div>
              <pre
                data-testid="terminal-output"
                style={{
                  margin: 0,
                  padding: '8px',
                  background: '#020617',
                  color: '#e2e8f0',
                  borderRadius: '4px',
                  fontSize: '12px',
                  minHeight: '140px',
                  maxHeight: '220px',
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {terminalOutput || 'Terminal not started.'}
              </pre>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  data-testid="terminal-input"
                  placeholder="Enter command..."
                  value={terminalInput}
                  onChange={(e) => setTerminalInput(e.target.value)}
                  style={{
                    flex: 1,
                    background: '#1e293b',
                    color: '#e2e8f0',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '6px 8px',
                  }}
                />
                <button
                  type="button"
                  data-testid="terminal-send-btn"
                  disabled={!activeTerminal || activeTerminal.status !== 'RUNNING'}
                  onClick={async () => {
                    if (!activeTerminal || !terminalInput) return;
                    const cmd = `${terminalInput}\r\n`;
                    setTerminalInput('');
                    await window.governance.terminalWrite({
                      terminalId: activeTerminal.terminalId,
                      data: cmd,
                    });
                  }}
                  style={{
                    background: '#1e293b',
                    color: '#e2e8f0',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '6px 12px',
                    cursor: 'pointer',
                  }}
                >
                  Run
                </button>
              </div>
            </div>
          ) : null}

          {showLogs ? (
            <div
              data-testid="event-log-panel"
              style={{
                marginTop: '16px',
                padding: '12px',
                background: '#0b1220',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 600 }}>Event Bus Logs</span>
                <input
                  data-testid="event-log-search-input"
                  placeholder="Search seq / type / payload..."
                  value={logSearchQuery}
                  onChange={(e) => setLogSearchQuery(e.target.value)}
                  style={{
                    flex: 1,
                    background: '#1e293b',
                    color: '#e2e8f0',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '4px 8px',
                    fontSize: '12px',
                  }}
                />
                <button
                  type="button"
                  data-testid="event-log-search-btn"
                  onClick={() => void refreshEventLogs(logSearchQuery)}
                  style={{
                    fontSize: '11px',
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '4px',
                    padding: '4px 10px',
                    cursor: 'pointer',
                  }}
                >
                  Search
                </button>
              </div>
              <div style={{ maxHeight: '220px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {eventLogs.length === 0 ? (
                  <div style={{ fontSize: '12px', color: '#64748b' }}>No matching events.</div>
                ) : (
                  eventLogs.map((ev) => (
                    <div
                      key={ev.eventId}
                      data-testid="event-log-row"
                      style={{
                        fontSize: '11px',
                        fontFamily: 'monospace',
                        background: '#0f172a',
                        border: '1px solid #1e293b',
                        borderRadius: '4px',
                        padding: '4px 6px',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      #{ev.seq} [{ev.sourceRole}] {ev.eventType} — {JSON.stringify(ev.payload)}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}

          <div
            data-testid="orchestrator-panel"
            style={{
              marginTop: '16px',
              padding: '12px',
              background: '#0b1220',
              border: '1px solid #334155',
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ fontWeight: 600, fontSize: '13px' }}>Orchestrator & Worktree Merge</div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                data-testid="orchestrator-goal-input"
                placeholder="Delegate task goal to isolated worktree..."
                value={orchestratorGoal}
                onChange={(e) => setOrchestratorGoal(e.target.value)}
                style={{
                  flex: 1,
                  background: '#1e293b',
                  color: '#e2e8f0',
                  border: '1px solid #334155',
                  borderRadius: '4px',
                  padding: '6px 8px',
                }}
              />
              <button
                type="button"
                data-testid="delegate-task-btn"
                disabled={!selectedSessionId || !orchestratorGoal.trim()}
                onClick={async () => {
                  const sess = sessions.find((s) => s.sessionId === selectedSessionId);
                  if (!sess || !orchestratorGoal.trim()) return;
                  const goal = orchestratorGoal.trim();
                  setOrchestratorGoal('');
                  const res = await window.governance.orchestratorRunTask({
                    projectId: sess.projectId,
                    parentSessionId: sess.sessionId,
                    goal,
                  });
                  if (!res.ok) setError(`${res.code}: ${res.message}`);
                }}
                style={{
                  background: '#2563eb',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '4px',
                  padding: '6px 12px',
                  cursor: 'pointer',
                }}
              >
                Delegate Task
              </button>
            </div>
            <div data-testid="orchestrator-runs" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {orchestratorRuns.map((run) => (
                <div
                  key={run.runId}
                  data-testid={`orchestrator-run-${run.runId}`}
                  style={{
                    padding: '8px',
                    background: '#0f172a',
                    border: '1px solid #1e293b',
                    borderRadius: '4px',
                    fontSize: '12px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>
                      <strong>{run.status}</strong> — {run.goal}
                    </span>
                    {run.status === 'RUNNING' ? (
                      <button
                        type="button"
                        data-testid="stop-task-btn"
                        onClick={async () => {
                          await window.governance.orchestratorStop({ runId: run.runId });
                        }}
                        style={{
                          background: '#dc2626',
                          color: '#fff',
                          border: 'none',
                          borderRadius: '4px',
                          padding: '4px 8px',
                          cursor: 'pointer',
                        }}
                      >
                        Stop Task
                      </button>
                    ) : null}
                  </div>
                  {run.pendingMerges.map((m) => (
                    <div
                      key={m.mergeId}
                      style={{
                        marginTop: '6px',
                        padding: '6px',
                        background: '#020617',
                        border: '1px solid #334155',
                        borderRadius: '4px',
                      }}
                    >
                      <div>
                        Branch: <code>{m.branchName}</code> → <code>{m.targetBranch}</code> ({m.consumed ? 'MERGED' : 'PENDING OWNER MERGE'})
                      </div>
                      <pre
                        data-testid="merge-diff-preview"
                        style={{
                          margin: '6px 0',
                          padding: '6px',
                          background: '#0f172a',
                          maxHeight: '140px',
                          overflow: 'auto',
                          whiteSpace: 'pre-wrap',
                        }}
                      >
                        {m.diffText || '(no diff)'}
                      </pre>
                      {!m.consumed ? (
                        <button
                          type="button"
                          data-testid="approve-merge-btn"
                          onClick={async () => {
                            const res = await window.governance.worktreeApproveMerge({
                              mergeId: m.mergeId,
                              mergeHash: m.mergeHash,
                            });
                            if (!res.ok) setError(`${res.code}: ${res.message}`);
                          }}
                          style={{
                            background: '#16a34a',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '4px',
                            padding: '4px 10px',
                            cursor: 'pointer',
                          }}
                        >
                          Approve Merge
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {error ? (
            <div data-testid="boot-error" style={{ color: '#f87171', marginTop: '12px' }}>
              {error}
            </div>
          ) : null}
        </section>

        <footer
          data-testid="core-sqlite-status"
          style={{
            borderTop: '1px solid #1e293b',
            paddingTop: '12px',
            fontSize: '12px',
            color: '#94a3b8',
          }}
        >
          Core UtilityProcess: {pingResult?.inUtilityProcess ? 'ONLINE' : 'STARTING'} | SQLite v
          {pingResult?.sqliteSchemaVersion ?? appState?.sqliteSchemaVersion ?? '?'}
        </footer>
      </main>
    </div>
  );
}

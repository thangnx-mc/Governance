import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AppStateResponse,
  ChatMessageRecord,
  ConnectionStatusSnapshot,
  EventBusEnvelope,
  EvidenceSummaryItem,
  ExternalMcpServerRecord,
  InstalledSkillRecord,
  OrchestratorRunSummary,
  PendingApprovalSummary,
  PermissionMode,
  PingCoreResponse,
  ProjectFileEntry,
  ProjectPolicyRecord,
  ProjectRecord,
  SessionContextStatus,
  SessionRecord,
  SettingsSnapshot,
  TerminalSessionSummary,
  UsageSummarySnapshot,
} from '../shared/ipc-schema.ts';
import {
  DEFAULT_MODELS_BY_PROVIDER,
  GEMINI_OPENAI_COMPATIBLE_BASE_URL,
  validateProviderBaseUrl,
  validateProviderModelPair,
  validateRoleBindings,
} from '../shared/provider-validation.ts';
import { ChatWorkspace, type DelegationCardItem } from './components/ChatWorkspace.tsx';
import { CommandPalette, type CommandPaletteItem } from './components/CommandPalette.tsx';
import {
  IconPanelRight,
  IconSidebar,
} from './components/Icons.tsx';
import { RightInspectorPanel } from './components/RightInspectorPanel.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { ConnectionsScreen } from './screens/ConnectionsScreen.tsx';
import { ExtensionsScreen } from './screens/ExtensionsScreen.tsx';
import { ProjectsScreen } from './screens/ProjectsScreen.tsx';
import { SettingsHubScreen } from './screens/SettingsHubScreen.tsx';
import { SettingsScreen } from './screens/SettingsScreen.tsx';
import { UsageScreen } from './screens/UsageScreen.tsx';
import { WorkScreen } from './screens/WorkScreen.tsx';
import {
  NAV_TITLES,
  SETTINGS_SECTION_TITLES,
  getProviderModelValue,
  type NavTab,
  type RightPanelTab,
  type SettingsSection,
  type ThemeMode,
} from './utils/formatters.ts';

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('governance-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return 'dark';
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightPanelTab, setRightPanelTab] = useState<RightPanelTab>('agent');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const [isBooting, setIsBooting] = useState(true);
  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [pingResult, setPingResult] = useState<PingCoreResponse | null>(null);
  const [projects, setProjects] = useState<readonly ProjectRecord[]>([]);
  const [sessions, setSessions] = useState<readonly SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('workspace');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('models');

  const [executorProviderInput, setExecutorProviderInput] = useState('');
  const [openaiBaseUrlInput, setOpenaiBaseUrlInput] = useState('http://127.0.0.1:11434');
  const [openaiModelInput, setOpenaiModelInput] = useState('');
  const [geminiBaseUrlInput, setGeminiBaseUrlInput] = useState(GEMINI_OPENAI_COMPATIBLE_BASE_URL);
  const [geminiModelInput, setGeminiModelInput] = useState('gemini-2.5-flash');
  const [anthropicBaseUrlInput, setAnthropicBaseUrlInput] = useState('https://api.anthropic.com');
  const [anthropicModelInput, setAnthropicModelInput] = useState('');
  const [mcpBaseUrlInput, setMcpBaseUrlInput] = useState('');
  const [mcpToolInput, setMcpToolInput] = useState('ask');
  const [providerConfigMsg, setProviderConfigMsg] = useState<string | null>(null);
  const [providerConfigError, setProviderConfigError] = useState<string | null>(null);
  const [secretProviderId, setSecretProviderId] = useState('openai-compatible');
  const [secretInput, setSecretInput] = useState('');
  const [secretStatusMsg, setSecretStatusMsg] = useState<string | null>(null);
  const [policyProjectId, setPolicyProjectId] = useState<string>('');
  const [projectPolicy, setProjectPolicy] = useState<ProjectPolicyRecord | null>(null);
  const [allowRulesInput, setAllowRulesInput] = useState('');
  const [askRulesInput, setAskRulesInput] = useState('');
  const [denyRulesInput, setDenyRulesInput] = useState('');

  const [messages, setMessages] = useState<readonly ChatMessageRecord[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);

  const [inspectorEntries, setInspectorEntries] = useState<readonly ProjectFileEntry[]>([]);
  const [inspectorActiveFile, setInspectorActiveFile] = useState<{ readonly path: string; readonly line?: number } | null>(null);
  const [inspectorFileText, setInspectorFileText] = useState<string>('');
  const [inspectorDiffText, setInspectorDiffText] = useState<string>('');
  const [killSwitchActive, setKillSwitchActive] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<readonly PendingApprovalSummary[]>([]);

  const [activeTerminal, setActiveTerminal] = useState<TerminalSessionSummary | null>(null);
  const [terminalOutput, setTerminalOutput] = useState('');
  const [terminalInput, setTerminalInput] = useState('');
  const [orchestratorGoal, setOrchestratorGoal] = useState('');
  const [orchestratorRuns, setOrchestratorRuns] = useState<readonly OrchestratorRunSummary[]>([]);
  const [eventLogs, setEventLogs] = useState<readonly EventBusEnvelope[]>([]);
  const [logSearchQuery, setLogSearchQuery] = useState('');

  const [splitSessionId, setSplitSessionId] = useState<string | null>(null);
  const [primaryDelegationEvents, setPrimaryDelegationEvents] = useState<readonly EventBusEnvelope[]>([]);
  const [splitSessionEvents, setSplitSessionEvents] = useState<readonly EventBusEnvelope[]>([]);
  const [splitSessionMessages, setSplitSessionMessages] = useState<readonly ChatMessageRecord[]>([]);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatusSnapshot | null>(null);
  const [customPublicUrlInput, setCustomPublicUrlInput] = useState('');
  const [hideUnderscoreFolders, setHideUnderscoreFolders] = useState(true);
  const [evidenceItems, setEvidenceItems] = useState<readonly EvidenceSummaryItem[]>([]);
  const [sessionContextStatus, setSessionContextStatus] = useState<SessionContextStatus | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummarySnapshot | null>(null);
  const [installedSkills, setInstalledSkills] = useState<readonly InstalledSkillRecord[]>([]);
  const [externalMcpServers, setExternalMcpServers] = useState<readonly ExternalMcpServerRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('governance-theme', theme);
    } catch {
      // Ignore storage write errors.
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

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
    setGeminiBaseUrlInput(s.providerConfigs.gemini?.baseUrl ?? GEMINI_OPENAI_COMPATIBLE_BASE_URL);
    setGeminiModelInput(s.providerConfigs.gemini?.model ?? 'gemini-2.5-flash');
    setAnthropicBaseUrlInput(s.providerConfigs.anthropic?.baseUrl ?? 'https://api.anthropic.com');
    setAnthropicModelInput(s.providerConfigs.anthropic?.model ?? '');
    setMcpBaseUrlInput(s.providerConfigs['mcp-client']?.baseUrl ?? '');
    setMcpToolInput(s.providerConfigs['mcp-client']?.model ?? 'ask');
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

  const refreshConnection = useCallback(async () => {
    const res = await window.governance.connectionGetStatus();
    if (res.ok) {
      setConnectionStatus(res);
      if (res.customPublicBaseUrl && !customPublicUrlInput) {
        setCustomPublicUrlInput(res.customPublicBaseUrl);
      }
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }, [customPublicUrlInput]);

  useEffect(() => {
    if (activeTab !== 'connections' || connectionStatus?.tunnelDnsState !== 'WAITING_DNS') {
      return;
    }
    const timer = setInterval(() => {
      void refreshConnection();
    }, 1_500);
    return () => clearInterval(timer);
  }, [activeTab, connectionStatus?.tunnelDnsState, refreshConnection]);

  const refreshEvidence = useCallback(async () => {
    const res = await window.governance.evidenceList({ limit: 50 });
    if (res.ok) {
      setEvidenceItems(res.evidence);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }, []);

  const refreshUsageSummary = useCallback(async () => {
    const res = await window.governance.usageGetSummary();
    if (res.ok) {
      setUsageSummary(res);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }, []);

  const refreshExtensions = useCallback(async () => {
    const [sk, mcp] = await Promise.all([
      window.governance.extensionsListSkills(),
      window.governance.extensionsListMcpServers(),
    ]);
    if (sk.ok) setInstalledSkills(sk.skills);
    if (mcp.ok) setExternalMcpServers(mcp.servers);
  }, []);

  const refreshSessionContext = useCallback(async (sessionId: string | null) => {
    if (!sessionId) {
      setSessionContextStatus(null);
      return;
    }
    const res = await window.governance.sessionGetContextStatus({ sessionId });
    if (res.ok) {
      setSessionContextStatus(res);
    }
  }, []);

  const handlePickProjectsRoot = useCallback(async () => {
    const res = await window.governance.pickProjectsRoot();
    if (res.ok) {
      setAppState((prev) => (prev ? { ...prev, projectsRootDir: res.projectsRootDir } : prev));
      await refreshTree();
    } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
      setError(`${res.code}: ${res.message}`);
    }
  }, [refreshTree]);

  const handleCreateSession = useCallback(
    async (projectId: string, projectName: string) => {
      const existingCount = sessions.filter((s) => s.projectId === projectId).length;
      const res = await window.governance.createRootSession({
        projectId,
        title: `${projectName} #${existingCount + 1}`,
        role: 'ORCHESTRATOR',
      });
      if (res.ok) {
        await refreshTree();
        setSelectedSessionId(res.session.sessionId);
        setActiveTab('workspace');
      } else {
        setError(`${res.code}: ${res.message}`);
      }
    },
    [refreshTree, sessions],
  );

  const selectedSession = sessions.find((s) => s.sessionId === selectedSessionId) ?? null;
  const splitSession = sessions.find((s) => s.sessionId === splitSessionId) ?? null;

  const handleNewChatShortcut = useCallback(() => {
    const visibleProjects = projects.filter((proj) => !hideUnderscoreFolders || !proj.name.startsWith('_'));
    const targetProject =
      projects.find((p) => p.projectId === selectedSession?.projectId) ??
      visibleProjects[0] ??
      projects[0];
    if (targetProject) {
      void handleCreateSession(targetProject.projectId, targetProject.name);
    }
  }, [handleCreateSession, hideUnderscoreFolders, projects, selectedSession?.projectId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isMod = e.ctrlKey || e.metaKey;
      if (isMod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (isMod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
        return;
      }
      if (isMod && e.key === '\\') {
        e.preventDefault();
        setRightPanelOpen((prev) => !prev);
        return;
      }
      if (isMod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handleNewChatShortcut();
        return;
      }
      if (e.key === 'Escape' && commandPaletteOpen) {
        e.preventDefault();
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, handleNewChatShortcut]);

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
      } finally {
        if (active) {
          setIsBooting(false);
        }
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [applySettingsSnapshot]);

  useEffect(() => {
    if (!policyProjectId) return;
    let active = true;
    void window.governance.getProjectPolicy({ projectId: policyProjectId }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setProjectPolicy(res.policy);
        setAllowRulesInput(res.policy.allowRules.join('\n'));
        setAskRulesInput(res.policy.askRules.join('\n'));
        setDenyRulesInput(res.policy.denyRules.join('\n'));
      }
    });
    return () => {
      active = false;
    };
  }, [policyProjectId]);

  useEffect(() => {
    if (!selectedSessionId) {
      setMessages([]);
      setPrimaryDelegationEvents([]);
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
    void refreshSessionContext(selectedSessionId);
    void window.governance.eventBusQuery({ parentSessionId: selectedSessionId, limit: 200 }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setPrimaryDelegationEvents(res.events);
      }
    });
    return () => {
      active = false;
    };
  }, [selectedSessionId]);

  useEffect(() => {
    if (!splitSessionId) {
      setSplitSessionEvents([]);
      setSplitSessionMessages([]);
      return;
    }
    let active = true;
    void window.governance.eventBusQuery({ sessionId: splitSessionId, limit: 200 }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setSplitSessionEvents(res.events);
      }
    });
    void window.governance.getSessionMessages({ sessionId: splitSessionId }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setSplitSessionMessages(res.messages);
      }
    });
    return () => {
      active = false;
    };
  }, [splitSessionId]);

  useEffect(() => {
    void window.governance.orchestratorListRuns().then((res) => {
      if (res.ok) setOrchestratorRuns(res.runs);
    });
    const unsub = window.governance.onOrchestratorEvent((ev) => {
      setOrchestratorRuns((prev) => {
        const rest = prev.filter((r) => r.runId !== ev.runId);
        return [ev.summary, ...rest];
      });
      if (ev.summary.status === 'RUNNING' || ev.summary.pendingMerges.some((m) => !m.consumed)) {
        setRightPanelOpen(true);
        setRightPanelTab('agent');
      }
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
        void refreshSessionContext(ev.sessionId);
      }
    });
    return unsubscribe;
  }, [refreshSessionContext, selectedSessionId]);

  const refreshEventLogs = useCallback(
    async (queryText?: string) => {
      const res = await window.governance.eventBusQuery({
        query: queryText !== undefined ? queryText : logSearchQuery || undefined,
        limit: 200,
      });
      if (res.ok) {
        setEventLogs(res.events);
      } else {
        setError(`${res.code}: ${res.message}`);
      }
    },
    [logSearchQuery],
  );

  useEffect(() => {
    const unsub = window.governance.onEventBusBatch((batch) => {
      if (batch.some((e) => e.eventType === 'DELEGATION_SENT')) {
        void refreshTree();
      }
      if (selectedSessionId) {
        const parentMatches = batch.filter((e) => e.parentSessionId === selectedSessionId);
        if (parentMatches.length > 0) {
          setPrimaryDelegationEvents((prev) => {
            const seen = new Set(prev.map((p) => p.eventId));
            const next = [...prev];
            for (const ev of parentMatches) {
              if (!seen.has(ev.eventId)) {
                seen.add(ev.eventId);
                next.push(ev);
              }
            }
            return next;
          });
        }
      }
      if (splitSessionId) {
        const splitMatches = batch.filter((e) => e.sessionId === splitSessionId);
        if (splitMatches.length > 0) {
          setSplitSessionEvents((prev) => {
            const seen = new Set(prev.map((p) => p.eventId));
            const next = [...prev];
            for (const ev of splitMatches) {
              if (!seen.has(ev.eventId)) {
                seen.add(ev.eventId);
                next.push(ev);
              }
            }
            return next;
          });
        }
      }
      if (logSearchQuery.trim()) return;
      setEventLogs((prev) => {
        const merged = [...prev, ...batch];
        return merged.length > 300 ? merged.slice(merged.length - 300) : merged;
      });
    });
    return unsub;
  }, [logSearchQuery, refreshTree, selectedSessionId, splitSessionId]);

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

  const pendingMerges = orchestratorRuns.flatMap((run) =>
    run.pendingMerges.filter((m) => !m.consumed).map((m) => ({ run, merge: m })),
  );
  const totalPendingCount = pendingApprovals.length + pendingMerges.length;

  const delegationCards: readonly DelegationCardItem[] = useMemo(() => {
    const map = new Map<string, DelegationCardItem>();
    for (const ev of primaryDelegationEvents) {
      const taskId = typeof ev.payload.taskId === 'string' ? ev.payload.taskId : '';
      if (!taskId) continue;
      if (ev.eventType === 'DELEGATION_SENT') {
        map.set(taskId, {
          taskId,
          childSessionId: String(ev.payload.childSessionId ?? ev.sessionId ?? ''),
          childSessionTitle: String(ev.payload.childSessionTitle ?? `Thực thi ${taskId}`),
          goal: String(ev.payload.goal ?? ''),
          worktreeBranch: String(ev.payload.worktreeBranch ?? ''),
          status: 'ĐÃ GIAO VIỆC',
          summary: '',
          evidenceId: null,
        });
      } else if (ev.eventType === 'EXECUTOR_REPORT') {
        const prev = map.get(taskId);
        map.set(taskId, {
          taskId,
          childSessionId: String(ev.payload.childSessionId ?? prev?.childSessionId ?? ev.sessionId ?? ''),
          childSessionTitle: prev?.childSessionTitle ?? `Thực thi ${taskId}`,
          goal: prev?.goal ?? '',
          worktreeBranch: prev?.worktreeBranch ?? '',
          status: String(ev.payload.status ?? 'HOÀN THÀNH'),
          summary: String(ev.payload.summary ?? ''),
          evidenceId: typeof ev.payload.evidenceId === 'string' ? ev.payload.evidenceId : null,
        });
      }
    }
    return Array.from(map.values());
  }, [primaryDelegationEvents]);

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

  const handleOpenInspector = useCallback(async (projectId: string) => {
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
      if (diffRes.diffText.trim()) {
        setRightPanelOpen(true);
      }
    }
  }, []);

  const handleReadInspectorFile = useCallback(
    async (projectId: string, relativePath: string, line?: number) => {
      const res = await window.governance.readProjectFile({ projectId, relativePath });
      if (res.ok) {
        setInspectorActiveFile({ path: relativePath, line });
        setInspectorFileText(res.fileText);
      } else {
        setError(`${res.code}: ${res.message}`);
      }
    },
    [],
  );

  const handleOpenFileFromOutput = useCallback(
    (relativePath: string, line?: number) => {
      const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
      if (!targetProjId) return;
      setRightPanelOpen(true);
      setRightPanelTab('files');
      void handleOpenInspector(targetProjId);
      void handleReadInspectorFile(targetProjId, relativePath, line);
    },
    [handleOpenInspector, handleReadInspectorFile, policyProjectId, projects, selectedSession?.projectId],
  );

  async function handleSaveSecret() {
    if (!secretInput.trim()) return;
    const res = await window.governance.saveProviderSecret({
      providerId: secretProviderId,
      apiKey: secretInput,
    });
    setSecretInput('');
    if (res.ok) {
      setSecretStatusMsg(`Đã lưu khóa cho ${res.providerId} (${res.maskedPreview})`);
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
    const splitLines = (raw: string) =>
      raw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    const allowRules = splitLines(allowRulesInput);
    const askRules = splitLines(askRulesInput);
    const denyRules = splitLines(denyRulesInput);
    const res = await window.governance.updateProjectPolicy({
      projectId: policyProjectId,
      permissionMode: mode,
      allowRules,
      askRules,
      denyRules,
    });
    if (res.ok) {
      setProjectPolicy(res.policy);
    } else {
      setError(`${res.code}: ${res.message}`);
    }
  }

  async function handleSaveProviderSettings() {
    if (!settings) return;
    setProviderConfigMsg(null);
    setProviderConfigError(null);

    const roleCheck = validateRoleBindings({
      ORCHESTRATOR: settings.roleBindings.ORCHESTRATOR,
      EXECUTOR: executorProviderInput,
    });
    if (!roleCheck.ok) {
      setProviderConfigError(roleCheck.message);
      return;
    }

    const openaiCheck = validateProviderModelPair('openai-compatible', openaiModelInput);
    if (!openaiCheck.ok) {
      setProviderConfigError(openaiCheck.message);
      return;
    }

    const geminiCheck = validateProviderModelPair('gemini', geminiModelInput);
    if (!geminiCheck.ok) {
      setProviderConfigError(geminiCheck.message);
      return;
    }

    const anthropicCheck = validateProviderModelPair('anthropic', anthropicModelInput);
    if (!anthropicCheck.ok) {
      setProviderConfigError(anthropicCheck.message);
      return;
    }

    for (const rawUrl of [openaiBaseUrlInput, geminiBaseUrlInput, anthropicBaseUrlInput, mcpBaseUrlInput]) {
      if (rawUrl.trim()) {
        const urlCheck = validateProviderBaseUrl(rawUrl.trim());
        if (!urlCheck.ok) {
          setProviderConfigError(urlCheck.message);
          return;
        }
      }
    }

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
        gemini: {
          baseUrl: geminiBaseUrlInput.trim() || undefined,
          model: geminiModelInput.trim(),
        },
        anthropic: {
          baseUrl: anthropicBaseUrlInput.trim() || undefined,
          model: anthropicModelInput.trim(),
        },
        'mcp-client': {
          baseUrl: mcpBaseUrlInput.trim() || undefined,
          model: mcpToolInput.trim() || 'ask',
        },
      },
    });
    if (res.ok) {
      applySettingsSnapshot(res);
      setProviderConfigMsg('Đã lưu cấu hình provider và model.');
    } else {
      setProviderConfigError(`${res.code}: ${res.message}`);
      if (res.code !== 'OWNER_DIALOG_CANCELLED') {
        setError(`${res.code}: ${res.message}`);
      }
    }
  }

  const handleSelectSettingsSection = useCallback(
    (section: SettingsSection) => {
      setActiveTab('settings');
      setSettingsSection(section);
      if (section === 'projects') void refreshTree();
      if (section === 'work') {
        void refreshGateway();
        void refreshEvidence();
      }
      if (section === 'connections') void refreshConnection();
      if (section === 'usage') void refreshUsageSummary();
      if (section === 'extensions') void refreshExtensions();
    },
    [refreshConnection, refreshEvidence, refreshExtensions, refreshGateway, refreshTree, refreshUsageSummary],
  );

  const handleSelectTab = useCallback(
    (tab: NavTab) => {
      if (tab === 'workspace') {
        setActiveTab('workspace');
        return;
      }
      if (tab === 'settings') {
        handleSelectSettingsSection(settingsSection);
        return;
      }
      handleSelectSettingsSection(tab);
    },
    [handleSelectSettingsSection, settingsSection],
  );

  const handleRenameSession = useCallback(
    async (sessionId: string, newTitle: string) => {
      const res = await window.governance.renameSession({ sessionId, title: newTitle });
      if (res.ok) await refreshTree();
      else setError(`${res.code}: ${res.message}`);
    },
    [refreshTree],
  );

  const handlePinSession = useCallback(
    async (sessionId: string, pinned: boolean) => {
      const res = await window.governance.pinSession({ sessionId, pinned });
      if (res.ok) await refreshTree();
      else setError(`${res.code}: ${res.message}`);
    },
    [refreshTree],
  );

  const handleArchiveSession = useCallback(
    async (sessionId: string, archived: boolean) => {
      const res = await window.governance.archiveSession({ sessionId, archived });
      if (res.ok) await refreshTree();
      else setError(`${res.code}: ${res.message}`);
    },
    [refreshTree],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      const res = await window.governance.deleteSession({ sessionId });
      if (res.ok) {
        if (selectedSessionId === sessionId) setSelectedSessionId(null);
        if (splitSessionId === sessionId) setSplitSessionId(null);
        await refreshTree();
      } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
        setError(`${res.code}: ${res.message}`);
      }
    },
    [refreshTree, selectedSessionId, splitSessionId],
  );

  const handleSelectChatProvider = useCallback(
    async (nextProvider: string) => {
      const nextModel =
        getProviderModelValue(
          nextProvider,
          openaiModelInput,
          anthropicModelInput,
          mcpToolInput,
          geminiModelInput,
        ) ||
        DEFAULT_MODELS_BY_PROVIDER[nextProvider] ||
        '';
      const res = await window.governance.updateGlobalSettings({
        activeProviderId: nextProvider,
        activeModelId: nextModel,
      });
      if (res.ok) {
        applySettingsSnapshot(res);
        void refreshSessionContext(selectedSessionId);
      } else {
        setError(`${res.code}: ${res.message}`);
      }
    },
    [
      anthropicModelInput,
      applySettingsSnapshot,
      geminiModelInput,
      mcpToolInput,
      openaiModelInput,
      refreshSessionContext,
      selectedSessionId,
    ],
  );

  const handleSelectRightTab = useCallback(
    (tab: RightPanelTab) => {
      setRightPanelOpen(true);
      setRightPanelTab(tab);
      const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
      if (tab === 'files' && targetProjId) {
        void handleOpenInspector(targetProjId);
      }
      if (tab === 'logs') {
        void refreshEventLogs();
      }
    },
    [handleOpenInspector, policyProjectId, projects, refreshEventLogs, selectedSession?.projectId],
  );

  const paletteItems: readonly CommandPaletteItem[] = useMemo(() => {
    const items: CommandPaletteItem[] = [
      {
        id: 'action-new-chat',
        label: 'Chat mới',
        subtitle: 'Ctrl+N',
        onExecute: handleNewChatShortcut,
      },
      {
        id: 'action-toggle-theme',
        label: theme === 'dark' ? 'Chuyển sang giao diện Sáng' : 'Chuyển sang giao diện Tối',
        subtitle: 'Giao diện',
        onExecute: toggleTheme,
      },
      {
        id: 'action-toggle-sidebar',
        label: sidebarCollapsed ? 'Mở thanh bên trái' : 'Thu gọn thanh bên trái',
        subtitle: 'Ctrl+B',
        onExecute: () => setSidebarCollapsed((prev) => !prev),
      },
      {
        id: 'action-toggle-right',
        label: rightPanelOpen ? 'Đóng bảng kiểm tra bên phải' : 'Mở bảng kiểm tra bên phải',
        subtitle: 'Ctrl+\\',
        onExecute: () => setRightPanelOpen((prev) => !prev),
      },
      {
        id: 'nav-projects',
        label: 'Mở màn Dự án',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('projects'),
      },
      {
        id: 'nav-work',
        label: 'Mở màn Công việc',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('work'),
      },
      {
        id: 'nav-connections',
        label: 'Mở màn Kết nối',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('connections'),
      },
      {
        id: 'nav-usage',
        label: 'Mở màn Sử dụng',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('usage'),
      },
      {
        id: 'nav-extensions',
        label: 'Mở màn Mở rộng',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('extensions'),
      },
      {
        id: 'nav-settings',
        label: 'Mở màn Cài đặt',
        subtitle: 'Điều hướng',
        onExecute: () => handleSelectTab('settings'),
      },
    ];

    for (const proj of projects) {
      items.push({
        id: `proj-${proj.projectId}`,
        label: `Dự án: ${proj.name}`,
        subtitle: proj.mcpApproved ? 'Đã duyệt MCP' : 'Chưa duyệt MCP',
        onExecute: () => {
          const existing = sessions.find((s) => s.projectId === proj.projectId && !s.archived);
          if (existing) {
            setSelectedSessionId(existing.sessionId);
            setActiveTab('workspace');
          } else {
            void handleCreateSession(proj.projectId, proj.name);
          }
        },
      });
    }

    for (const sess of sessions) {
      items.push({
        id: `sess-${sess.sessionId}`,
        label: sess.title,
        subtitle: 'Phiên chat',
        onExecute: () => {
          setSelectedSessionId(sess.sessionId);
          setActiveTab('workspace');
        },
      });
    }

    return items;
  }, [
    handleCreateSession,
    handleNewChatShortcut,
    handleSelectTab,
    projects,
    rightPanelOpen,
    sessions,
    sidebarCollapsed,
    theme,
    toggleTheme,
  ]);

  const activeProject = projects.find((p) => p.projectId === selectedSession?.projectId) ?? null;
  const inspectorProjectId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
  const connectionStatusLabel = connectionStatus?.tunnelReady
    ? 'MCP: Sẵn sàng'
    : connectionStatus?.mcpRunning
      ? 'MCP: Đang chạy'
      : 'MCP: Tắt';

  return (
    <div data-testid="workspace-shell" className="app-shell">
      <Sidebar
        collapsed={sidebarCollapsed}
        activeTab={activeTab}
        projects={projects}
        sessions={sessions}
        selectedSessionId={selectedSessionId}
        splitSessionId={splitSessionId}
        hideUnderscoreFolders={hideUnderscoreFolders}
        totalPendingCount={totalPendingCount}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        onRefreshTree={() => void refreshTree()}
        onNewChat={handleNewChatShortcut}
        onOpenSearchPalette={() => setCommandPaletteOpen(true)}
        onToggleHideUnderscore={() => setHideUnderscoreFolders((prev) => !prev)}
        onCreateSession={(projectId, projectName) => void handleCreateSession(projectId, projectName)}
        onSelectSession={(sessionId) => {
          setSelectedSessionId(sessionId);
          setActiveTab('workspace');
        }}
        onSplitSession={(sessionId) => {
          setSplitSessionId(sessionId);
          setActiveTab('workspace');
        }}
        onRenameSession={handleRenameSession}
        onPinSession={handlePinSession}
        onArchiveSession={handleArchiveSession}
        onDeleteSession={handleDeleteSession}
        onOpenPendingApprovals={() => handleSelectSettingsSection('work')}
        onOpenSettings={() => handleSelectSettingsSection(activeTab === 'settings' ? settingsSection : 'models')}
      />

      <main className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            {sidebarCollapsed ? (
              <button
                type="button"
                data-testid="expand-sidebar-btn"
                className="icon-only-btn"
                aria-label="Mở thanh bên"
                title="Mở thanh bên (Ctrl+B)"
                onClick={() => setSidebarCollapsed(false)}
              >
                <IconSidebar />
              </button>
            ) : null}
            <h1 data-testid="topbar-chat-title" className="topbar-title">
              {activeTab === 'workspace'
                ? selectedSession?.title ?? 'Hội thoại mới'
                : `${NAV_TITLES.settings} — ${SETTINGS_SECTION_TITLES[settingsSection]}`}
            </h1>
            {activeTab === 'workspace' && activeProject ? (
              <span className="topbar-subtitle">/ {activeProject.name}</span>
            ) : null}
          </div>

          <div className="topbar-right">
            <button
              type="button"
              data-testid="topbar-connection-status"
              className="topbar-conn-pill"
              title="Trạng thái kết nối MCP & Tunnel"
              onClick={() => handleSelectSettingsSection('connections')}
            >
              <span
                className={`status-dot ${connectionStatus?.tunnelReady ? 'approved' : 'unapproved'}`}
                aria-hidden="true"
              />
              <span>{connectionStatusLabel}</span>
            </button>

            {activeTab === 'workspace' ? (
              <button
                type="button"
                data-testid="toggle-right-panel-btn"
                className={`icon-only-btn${rightPanelOpen ? ' active' : ''}`}
                aria-label="Đóng/mở bảng bên phải"
                title="Đóng/mở bảng bên phải (Ctrl+\)"
                onClick={() => setRightPanelOpen((prev) => !prev)}
              >
                <IconPanelRight />
              </button>
            ) : null}

            <button
              type="button"
              data-testid="kill-switch-btn"
              className={`kill-btn${killSwitchActive ? ' active' : ''}`}
              onClick={async () => {
                const res = killSwitchActive
                  ? await window.governance.gatewayResetKillSwitch()
                  : await window.governance.gatewayActivateKillSwitch({ reason: 'UI_OWNER_CLICK' });
                if (res.ok) {
                  setKillSwitchActive(res.killSwitchActive);
                  void refreshConnection();
                }
              }}
            >
              {killSwitchActive ? 'ĐANG BẬT DỪNG KHẨN CẤP (Mở lại)' : 'Dừng khẩn cấp'}
            </button>
          </div>
        </header>

        {!isBooting && connectionStatus?.tunnelStoppedByKillSwitch && !connectionStatus.tunnelRunning ? (
          <div data-testid="tunnel-killswitch-notice" className="notice-banner warn">
            <span>Tunnel đã tắt do Dừng khẩn cấp và không tự bật lại. Vào Kết nối để bật lại.</span>
            {activeTab !== 'settings' || settingsSection !== 'connections' ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => handleSelectSettingsSection('connections')}
              >
                Mở Kết nối
              </button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div data-testid="boot-error" className="notice-banner danger">
            <span>{error}</span>
            <button type="button" className="icon-btn" onClick={() => setError(null)}>
              Đóng
            </button>
          </div>
        ) : null}

        <div className="main-body">
          {isBooting ? (
            <div className="empty-stage">
              <div data-testid="boot-loading-state" className="empty-card">
                Đang khởi động hệ thống...
              </div>
            </div>
          ) : null}

          {!isBooting && activeTab === 'workspace' ? (
            <>
              <ChatWorkspace
                projects={projects}
                selectedSession={selectedSession}
                splitSession={splitSession}
                messages={messages}
                splitSessionMessages={splitSessionMessages}
                splitSessionEvents={splitSessionEvents}
                delegationCards={delegationCards}
                chatInput={chatInput}
                isStreaming={isStreaming}
                contextStatus={sessionContextStatus}
                settings={settings}
                onPickProjectsRoot={() => void handlePickProjectsRoot()}
                onNewChat={handleNewChatShortcut}
                onOpenFilesTab={() => handleSelectRightTab('files')}
                onSelectChatProvider={handleSelectChatProvider}
                onCompactHistory={async (mode) => {
                  if (!selectedSession) return;
                  const res = await window.governance.sessionCompactHistory({
                    sessionId: selectedSession.sessionId,
                    mode,
                    keepRecent: 4,
                  });
                  if (res.ok) {
                    setMessages(res.messages);
                    setSessionContextStatus(res.contextStatus);
                  } else {
                    setError(`${res.code}: ${res.message}`);
                  }
                }}
                onChangePermissionMode={async (mode) => {
                  if (!selectedSession) return;
                  const res = await window.governance.setSessionPermissionMode({
                    sessionId: selectedSession.sessionId,
                    permissionMode: mode,
                  });
                  if (res.ok) await refreshTree();
                }}
                onResetPermissionMode={async () => {
                  if (!selectedSession) return;
                  const res = await window.governance.resetSessionPermissionMode({
                    sessionId: selectedSession.sessionId,
                  });
                  if (res.ok) await refreshTree();
                }}
                onChangeChatInput={setChatInput}
                onSendChat={() => void handleSendChat()}
                onStopChat={() => void handleStopChat()}
                onOpenSplitSession={(sessionId) => setSplitSessionId(sessionId)}
                onCloseSplitSession={() => setSplitSessionId(null)}
                onOpenFile={handleOpenFileFromOutput}
              />

              <RightInspectorPanel
                open={rightPanelOpen}
                activeTab={rightPanelTab}
                projects={projects}
                selectedSession={selectedSession}
                selectedProjectId={inspectorProjectId}
                inspectorEntries={inspectorEntries}
                inspectorActiveFile={inspectorActiveFile}
                inspectorFileText={inspectorFileText}
                inspectorDiffText={inspectorDiffText}
                activeTerminal={activeTerminal}
                terminalOutput={terminalOutput}
                terminalInput={terminalInput}
                orchestratorGoal={orchestratorGoal}
                orchestratorRuns={orchestratorRuns}
                eventLogs={eventLogs}
                logSearchQuery={logSearchQuery}
                onSelectTab={handleSelectRightTab}
                onReadFile={(projectId, relativePath) => void handleReadInspectorFile(projectId, relativePath)}
                onStartTerminal={async (projectId) => {
                  setTerminalOutput('');
                  const res = await window.governance.terminalCreate({
                    projectId,
                    cols: 100,
                    rows: 30,
                  });
                  if (res.ok) {
                    setActiveTerminal(res.terminal);
                  } else {
                    setError(`${res.code}: ${res.message}`);
                  }
                }}
                onChangeTerminalInput={setTerminalInput}
                onSendTerminalInput={async () => {
                  if (!activeTerminal || !terminalInput) return;
                  const cmd = `${terminalInput}\r\n`;
                  setTerminalInput('');
                  await window.governance.terminalWrite({
                    terminalId: activeTerminal.terminalId,
                    data: cmd,
                  });
                }}
                onChangeOrchestratorGoal={setOrchestratorGoal}
                onDelegateTask={async () => {
                  if (!selectedSession || !orchestratorGoal.trim()) return;
                  const goal = orchestratorGoal.trim();
                  setOrchestratorGoal('');
                  const res = await window.governance.orchestratorRunTask({
                    projectId: selectedSession.projectId,
                    parentSessionId: selectedSession.sessionId,
                    goal,
                  });
                  if (!res.ok) setError(`${res.code}: ${res.message}`);
                }}
                onDelegateParallelTasks={async (goals) => {
                  if (!selectedSession || goals.length === 0) return;
                  const res = await window.governance.orchestratorRunTask({
                    projectId: selectedSession.projectId,
                    parentSessionId: selectedSession.sessionId,
                    goals: [...goals],
                  });
                  if (!res.ok) setError(`${res.code}: ${res.message}`);
                }}
                onStopTask={async (runId) => {
                  await window.governance.orchestratorStop({ runId });
                }}
                onApproveMerge={async (mergeId, mergeHash) => {
                  const res = await window.governance.worktreeApproveMerge({
                    mergeId,
                    mergeHash,
                  });
                  if (!res.ok) setError(`${res.code}: ${res.message}`);
                }}
                onChangeLogSearchQuery={setLogSearchQuery}
                onSearchLogs={(q) => void refreshEventLogs(q)}
              />
            </>
          ) : null}

          {!isBooting && activeTab === 'settings' ? (
            <SettingsHubScreen
              activeSection={settingsSection}
              theme={theme}
              projectsCount={projects.length}
              totalPendingCount={totalPendingCount}
              onSelectSection={handleSelectSettingsSection}
              onToggleTheme={toggleTheme}
              onBackToChat={() => setActiveTab('workspace')}
            >
              {settingsSection === 'models' && settings ? (
                <SettingsScreen
                  settings={settings}
                  projects={projects}
                  executorProviderInput={executorProviderInput}
                  openaiBaseUrlInput={openaiBaseUrlInput}
                  openaiModelInput={openaiModelInput}
                  geminiBaseUrlInput={geminiBaseUrlInput}
                  geminiModelInput={geminiModelInput}
                  anthropicBaseUrlInput={anthropicBaseUrlInput}
                  anthropicModelInput={anthropicModelInput}
                  mcpBaseUrlInput={mcpBaseUrlInput}
                  mcpToolInput={mcpToolInput}
                  providerConfigMsg={providerConfigMsg}
                  providerConfigError={providerConfigError}
                  secretProviderId={secretProviderId}
                  secretInput={secretInput}
                  secretStatusMsg={secretStatusMsg}
                  policyProjectId={policyProjectId}
                  projectPolicy={projectPolicy}
                  allowRulesInput={allowRulesInput}
                  askRulesInput={askRulesInput}
                  denyRulesInput={denyRulesInput}
                  onSetSettings={setSettings}
                  onSetExecutorProviderInput={setExecutorProviderInput}
                  onSetOpenaiBaseUrlInput={setOpenaiBaseUrlInput}
                  onSetOpenaiModelInput={setOpenaiModelInput}
                  onSetGeminiBaseUrlInput={setGeminiBaseUrlInput}
                  onSetGeminiModelInput={setGeminiModelInput}
                  onSetAnthropicBaseUrlInput={setAnthropicBaseUrlInput}
                  onSetAnthropicModelInput={setAnthropicModelInput}
                  onSetMcpBaseUrlInput={setMcpBaseUrlInput}
                  onSetMcpToolInput={setMcpToolInput}
                  onSetProviderConfigError={setProviderConfigError}
                  onSaveProviderSettings={handleSaveProviderSettings}
                  onSetSecretProviderId={setSecretProviderId}
                  onSetSecretInput={setSecretInput}
                  onSaveSecret={handleSaveSecret}
                  onUpdateGlobalMode={handleUpdateGlobalMode}
                  onSetPolicyProjectId={setPolicyProjectId}
                  onSetAllowRulesInput={setAllowRulesInput}
                  onSetAskRulesInput={setAskRulesInput}
                  onSetDenyRulesInput={setDenyRulesInput}
                  onSaveProjectPolicy={handleSaveProjectPolicy}
                  onError={setError}
                />
              ) : null}

              {settingsSection === 'projects' ? (
                <ProjectsScreen
                  appState={appState}
                  projects={projects}
                  onPickProjectsRoot={() => void handlePickProjectsRoot()}
                  onCreateSession={(projectId, projectName) => void handleCreateSession(projectId, projectName)}
                  onRefreshTree={refreshTree}
                  onError={setError}
                />
              ) : null}

              {settingsSection === 'connections' ? (
                <ConnectionsScreen
                  connectionStatus={connectionStatus}
                  customPublicUrlInput={customPublicUrlInput}
                  onChangeCustomPublicUrlInput={setCustomPublicUrlInput}
                  onSetConnectionStatus={setConnectionStatus}
                  onRefreshConnection={refreshConnection}
                  onError={setError}
                />
              ) : null}

              {settingsSection === 'extensions' ? (
                <ExtensionsScreen
                  projects={projects}
                  skills={installedSkills}
                  mcpServers={externalMcpServers}
                  onRefresh={refreshExtensions}
                  onError={setError}
                />
              ) : null}

              {settingsSection === 'usage' ? (
                <UsageScreen
                  summary={usageSummary}
                  onRefresh={() => void refreshUsageSummary()}
                />
              ) : null}

              {settingsSection === 'work' ? (
                <WorkScreen
                  totalPendingCount={totalPendingCount}
                  pendingApprovals={pendingApprovals}
                  pendingMerges={pendingMerges}
                  evidenceItems={evidenceItems}
                  onRefresh={() => {
                    void refreshGateway();
                    void refreshEvidence();
                  }}
                  onDecideApproval={async (approvalId, actionHash, approved) => {
                    await window.governance.gatewayDecideApproval({
                      approvalId,
                      actionHash,
                      approved,
                    });
                    await refreshGateway();
                  }}
                  onApproveMerge={async (mergeId, mergeHash) => {
                    const res = await window.governance.worktreeApproveMerge({
                      mergeId,
                      mergeHash,
                    });
                    if (!res.ok) setError(`${res.code}: ${res.message}`);
                  }}
                />
              ) : null}
            </SettingsHubScreen>
          ) : null}
        </div>
      </main>

      <CommandPalette
        open={commandPaletteOpen}
        items={paletteItems}
        onClose={() => setCommandPaletteOpen(false)}
      />
    </div>
  );
}

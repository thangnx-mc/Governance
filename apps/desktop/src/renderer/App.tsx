import { useCallback, useEffect, useState } from 'react';
import type {
  AppStateResponse,
  ChatMessageRecord,
  ConnectionStatusSnapshot,
  EventBusEnvelope,
  EvidenceSummaryItem,
  OrchestratorRunSummary,
  PairingCodeSnapshot,
  PendingApprovalSummary,
  PermissionMode,
  PingCoreResponse,
  ProjectFileEntry,
  ProjectPolicyRecord,
  ProjectRecord,
  ProviderHealthCheckResult,
  SessionRecord,
  SettingsSnapshot,
  TerminalSessionSummary,
} from '../shared/ipc-schema.ts';
import {
  DEFAULT_MODELS_BY_PROVIDER,
  validateProviderModelPair,
  validateRoleBindings,
} from '../shared/provider-validation.ts';

type NavTab = 'workspace' | 'projects' | 'work' | 'connections' | 'settings';

const NAV_TITLES: Record<NavTab, string> = {
  workspace: 'Làm việc',
  projects: 'Dự án',
  work: 'Công việc',
  connections: 'Kết nối',
  settings: 'Cài đặt',
};

const COMMON_READ_ROOTS = ['README.md', 'docs', 'reports', 'src'] as const;
const COMMON_DOC_ROOTS = ['docs', 'reports'] as const;

function formatLocalTime(isoUtc: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return isoUtc;
  return date.toLocaleString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatPermissionSourceVi(source: SessionRecord['permissionModeSource']): string {
  if (source === 'EXPLICIT_OVERRIDE') return 'Riêng phiên';
  return 'Mặc định';
}

function formatMessageStatusVi(status: ChatMessageRecord['status']): string | null {
  if (status === 'STREAMING') return 'Đang trả lời...';
  if (status === 'CANCELLED') return 'Đã dừng';
  if (status === 'ERROR') return 'Lỗi';
  return null;
}

function formatRunStatusVi(status: OrchestratorRunSummary['status']): string {
  switch (status) {
    case 'RUNNING':
      return 'Đang chạy';
    case 'COMPLETED_PENDING_OWNER_MERGE':
      return 'Hoàn thành — chờ duyệt gộp nhánh';
    case 'WAITING_OWNER_APPROVAL':
      return 'Đang chờ bạn duyệt';
    case 'BLOCKED':
      return 'Bị chặn';
    case 'PARTIAL':
      return 'Hoàn thành một phần';
    case 'CANCELLED':
      return 'Đã huỷ';
    case 'FAILED':
      return 'Thất bại';
  }
}

function formatEvidenceSentenceVi(ev: EvidenceSummaryItem): string {
  const roleVi =
    ev.producedByRole === 'OWNER'
      ? 'Chủ sở hữu'
      : ev.producedByRole === 'ORCHESTRATOR'
        ? 'Trình điều phối'
        : ev.producedByRole === 'EXECUTOR'
          ? 'Trình thực thi'
          : ev.producedByRole;
  const pathVi = ev.executionPath === 'CORE_LOCAL' ? 'trên máy cục bộ' : 'qua kênh kết nối ngoài';
  return `${roleVi} đã thực hiện một tác vụ ${pathVi} và ghi nhận bằng chứng.`;
}

function formatProviderDisplay(providerId: string): string {
  if (providerId === 'antigravity-cli') return 'Antigravity CLI (chỉ lập kế hoạch)';
  if (providerId === 'openai-compatible') return 'OpenAI-compatible / Ollama';
  if (providerId === 'anthropic') return 'Anthropic Claude';
  return providerId || 'Chưa cấu hình';
}

function getProviderModelValue(
  providerId: string,
  openaiModel: string,
  anthropicModel: string,
): string {
  if (providerId === 'antigravity-cli') return 'agy-plan-only';
  if (providerId === 'openai-compatible') return openaiModel.trim();
  if (providerId === 'anthropic') return anthropicModel.trim();
  return '';
}

export function App() {
  const [isBooting, setIsBooting] = useState(true);
  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [pingResult, setPingResult] = useState<PingCoreResponse | null>(null);
  const [projects, setProjects] = useState<readonly ProjectRecord[]>([]);
  const [sessions, setSessions] = useState<readonly SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('workspace');
  const [executorProviderInput, setExecutorProviderInput] = useState('');
  const [openaiBaseUrlInput, setOpenaiBaseUrlInput] = useState('http://127.0.0.1:11434');
  const [openaiModelInput, setOpenaiModelInput] = useState('');
  const [anthropicBaseUrlInput, setAnthropicBaseUrlInput] = useState('https://api.anthropic.com');
  const [anthropicModelInput, setAnthropicModelInput] = useState('');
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
  const [splitSessionId, setSplitSessionId] = useState<string | null>(null);
  const [primaryDelegationEvents, setPrimaryDelegationEvents] = useState<readonly EventBusEnvelope[]>([]);
  const [splitSessionEvents, setSplitSessionEvents] = useState<readonly EventBusEnvelope[]>([]);
  const [splitSessionMessages, setSplitSessionMessages] = useState<readonly ChatMessageRecord[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatusSnapshot | null>(null);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [copiedUrlMsg, setCopiedUrlMsg] = useState<string | null>(null);
  const [pairingCodeInfo, setPairingCodeInfo] = useState<PairingCodeSnapshot | null>(null);
  const [customPublicUrlInput, setCustomPublicUrlInput] = useState('');
  const [customPublicUrlError, setCustomPublicUrlError] = useState<string | null>(null);
  const [hideUnderscoreFolders, setHideUnderscoreFolders] = useState(true);
  const [healthTestProviderId, setHealthTestProviderId] = useState('openai-compatible');
  const [healthTestResult, setHealthTestResult] = useState<ProviderHealthCheckResult | null>(null);
  const [evidenceItems, setEvidenceItems] = useState<readonly EvidenceSummaryItem[]>([]);
  const [scopePickerProjectId, setScopePickerProjectId] = useState<string | null>(null);
  const [selectedReadRoots, setSelectedReadRoots] = useState<string[]>(['README.md', 'docs', 'reports']);
  const [selectedDocRoots, setSelectedDocRoots] = useState<string[]>(['docs']);
  const [customReadRootsInput, setCustomReadRootsInput] = useState('');
  const [customDocRootsInput, setCustomDocRootsInput] = useState('');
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

  const selectedSession = sessions.find((s) => s.sessionId === selectedSessionId) ?? null;
  const splitSession = sessions.find((s) => s.sessionId === splitSessionId) ?? null;
  const pendingMerges = orchestratorRuns.flatMap((run) =>
    run.pendingMerges.filter((m) => !m.consumed).map((m) => ({ run, merge: m })),
  );
  const totalPendingCount = pendingApprovals.length + pendingMerges.length;
  const pendingClients = connectionStatus?.clients.filter((c) => !c.approvedByOwner) ?? [];
  const connectedClients = connectionStatus?.clients.filter((c) => c.approvedByOwner) ?? [];

  const delegationCards = (() => {
    const map = new Map<
      string,
      {
        taskId: string;
        childSessionId: string;
        childSessionTitle: string;
        goal: string;
        worktreeBranch: string;
        status: string;
        summary: string;
        evidenceId: string | null;
      }
    >();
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
  })();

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

    const anthropicCheck = validateProviderModelPair('anthropic', anthropicModelInput);
    if (!anthropicCheck.ok) {
      setProviderConfigError(anthropicCheck.message);
      return;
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
        anthropic: {
          baseUrl: anthropicBaseUrlInput.trim() || undefined,
          model: anthropicModelInput.trim(),
        },
      },
    });
    if (res.ok) {
      applySettingsSnapshot(res);
      setProviderConfigMsg('Đã lưu cấu hình provider và model.');
    } else {
      setProviderConfigError(`${res.code}: ${res.message}`);
      setError(`${res.code}: ${res.message}`);
    }
  }

  const navBtnStyle = (active: boolean) => ({
    width: '100%',
    textAlign: 'left' as const,
    fontSize: '13px',
    fontWeight: active ? 600 : 500,
    padding: '7px 10px',
    borderRadius: '6px',
    border: active ? '1px solid #3b82f6' : '1px solid transparent',
    background: active ? '#1d4ed8' : '#111827',
    color: '#f8fafc',
    cursor: 'pointer',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  });

  const activeChatModel = settings
    ? getProviderModelValue(settings.activeProviderId, openaiModelInput, anthropicModelInput) ||
      settings.activeModelId ||
      DEFAULT_MODELS_BY_PROVIDER[settings.activeProviderId] ||
      '(Chưa nhập model)'
    : '';

  const activeExecutorModel = executorProviderInput
    ? getProviderModelValue(executorProviderInput, openaiModelInput, anthropicModelInput) || '(Chưa nhập model)'
    : '(Chưa cấu hình)';

  return (
    <div
      data-testid="workspace-shell"
      style={{
        display: 'grid',
        gridTemplateColumns: '280px 1fr',
        height: '100vh',
        width: '100vw',
        overflow: 'hidden',
        fontFamily: 'system-ui, sans-serif',
        backgroundColor: '#0f172a',
        color: '#e2e8f0',
      }}
    >
      <aside
        style={{
          borderRight: '1px solid #1e293b',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          height: '100vh',
          overflowY: 'auto',
          backgroundColor: '#0b1220',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontWeight: 700, fontSize: '18px' }}>Governance</span>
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
              padding: '3px 8px',
              cursor: 'pointer',
            }}
          >
            Làm mới
          </button>
        </div>

        <nav data-testid="sidebar-nav" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <button
            type="button"
            data-testid="nav-workspace"
            onClick={() => setActiveTab('workspace')}
            style={navBtnStyle(activeTab === 'workspace')}
          >
            <span>Làm việc</span>
          </button>
          <button
            type="button"
            data-testid="nav-projects"
            onClick={() => {
              setActiveTab('projects');
              void refreshTree();
            }}
            style={navBtnStyle(activeTab === 'projects')}
          >
            <span>Dự án</span>
            <span style={{ fontSize: '11px', color: '#cbd5e1' }}>{projects.length}</span>
          </button>
          <button
            type="button"
            data-testid="nav-work"
            onClick={() => {
              setActiveTab('work');
              void refreshGateway();
              void refreshEvidence();
            }}
            style={navBtnStyle(activeTab === 'work')}
          >
            <span>Công việc</span>
            {totalPendingCount > 0 ? (
              <span
                style={{
                  fontSize: '11px',
                  background: '#dc2626',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '1px 6px',
                }}
              >
                {totalPendingCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            data-testid="nav-connections"
            onClick={() => {
              setActiveTab('connections');
              void refreshConnection();
            }}
            style={navBtnStyle(activeTab === 'connections')}
          >
            <span>Kết nối</span>
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            onClick={() => setActiveTab((prev) => (prev === 'settings' ? 'workspace' : 'settings'))}
            style={navBtnStyle(activeTab === 'settings')}
          >
            <span>Cài đặt</span>
          </button>
        </nav>

        <div
          style={{
            borderTop: '1px solid #1e293b',
            paddingTop: '10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            flex: 1,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
            <span style={{ fontSize: '11px', fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase' }}>
              Dự án &amp; Phiên chat
            </span>
            {projects.some((p) => p.name.startsWith('_')) ? (
              <button
                type="button"
                data-testid="toggle-hidden-projects-btn"
                onClick={() => setHideUnderscoreFolders((prev) => !prev)}
                style={{
                  fontSize: '10px',
                  background: 'transparent',
                  color: '#94a3b8',
                  border: '1px solid #1e293b',
                  borderRadius: '4px',
                  padding: '2px 5px',
                  cursor: 'pointer',
                }}
              >
                {hideUnderscoreFolders
                  ? `Hiện thư mục _ (${projects.filter((p) => p.name.startsWith('_')).length})`
                  : 'Ẩn thư mục _'}
              </button>
            ) : null}
          </div>
          {projects
            .filter((proj) => !hideUnderscoreFolders || !proj.name.startsWith('_'))
            .map((proj) => {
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
                    gap: '4px',
                  }}
                >
                  <span>{proj.name}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <span style={{ fontSize: '10px', color: proj.mcpApproved ? '#4ade80' : '#fbbf24' }}>
                      {proj.mcpApproved ? 'Đã duyệt' : 'Chưa duyệt'}
                    </span>
                    <button
                      type="button"
                      data-testid={`new-session-btn-${proj.name}`}
                      onClick={() => void handleCreateSession(proj.projectId, proj.name)}
                      style={{
                        fontSize: '10px',
                        padding: '2px 6px',
                        background: '#2563eb',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      + Phiên mới
                    </button>
                  </div>
                </div>
                <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {projSessions.map((sess) => (
                    <div
                      key={sess.sessionId}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        marginLeft: sess.parentSessionId ? '12px' : '0px',
                      }}
                    >
                      <button
                        type="button"
                        data-testid={`session-item-${sess.sessionId}`}
                        onClick={() => {
                          setSelectedSessionId(sess.sessionId);
                          setActiveTab('workspace');
                        }}
                        style={{
                          flex: 1,
                          textAlign: 'left',
                          fontSize: '12px',
                          padding: '4px 6px',
                          background: selectedSessionId === sess.sessionId ? '#1e293b' : 'transparent',
                          color: sess.archived ? '#64748b' : '#e2e8f0',
                          border: 'none',
                          borderRadius: '4px',
                          cursor: 'pointer',
                        }}
                      >
                        {sess.forkedFromSessionId ? '[Nhánh] ' : ''}
                        {sess.title}
                        {sess.archived ? ' (Lưu trữ)' : ''}
                      </button>
                      <button
                        type="button"
                        data-testid={`split-session-btn-${sess.sessionId}`}
                        onClick={() => {
                          setSplitSessionId(sess.sessionId);
                          setActiveTab('workspace');
                        }}
                        style={{
                          fontSize: '10px',
                          padding: '2px 5px',
                          background: splitSessionId === sess.sessionId ? '#2563eb' : '#1e293b',
                          color: '#cbd5e1',
                          border: '1px solid #334155',
                          borderRadius: '4px',
                          cursor: 'pointer',
                        }}
                      >
                        Tách
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <details
          data-testid="technical-details"
          style={{
            borderTop: '1px solid #1e293b',
            paddingTop: '8px',
            fontSize: '11px',
            color: '#94a3b8',
          }}
        >
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Chi tiết kỹ thuật</summary>
          <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px', wordBreak: 'break-all' }}>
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
      </aside>

      <main
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: '100vh',
          overflow: 'hidden',
          padding: '16px 20px',
          gap: '12px',
        }}
      >
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexShrink: 0,
            borderBottom: '1px solid #1e293b',
            paddingBottom: '10px',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '20px' }}>{NAV_TITLES[activeTab]}</h1>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              data-testid="kill-switch-btn"
              onClick={async () => {
                const res = killSwitchActive
                  ? await window.governance.gatewayResetKillSwitch()
                  : await window.governance.gatewayActivateKillSwitch({ reason: 'UI_OWNER_CLICK' });
                if (res.ok) {
                  setKillSwitchActive(res.killSwitchActive);
                  void refreshConnection();
                }
              }}
              style={{
                fontSize: '12px',
                fontWeight: 700,
                background: killSwitchActive ? '#dc2626' : '#7f1d1d',
                color: '#fff',
                border: '1px solid #ef4444',
                borderRadius: '4px',
                padding: '6px 12px',
                cursor: 'pointer',
              }}
            >
              {killSwitchActive ? 'ĐANG BẬT DỪNG KHẨN CẤP (Mở lại)' : 'Dừng khẩn cấp'}
            </button>
            <button
              type="button"
              data-testid="refresh-gateway-btn"
              onClick={() => {
                void refreshGateway();
                void refreshEvidence();
                setActiveTab('work');
              }}
              style={{
                fontSize: '12px',
                background: totalPendingCount > 0 ? '#312e81' : '#1e293b',
                color: '#e2e8f0',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '6px 10px',
                cursor: 'pointer',
              }}
            >
              Chờ duyệt ({totalPendingCount})
            </button>
          </div>
        </header>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {isBooting ? (
            <div
              data-testid="boot-loading-state"
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: '#111827',
                border: '1px solid #1e293b',
                borderRadius: '8px',
                fontSize: '15px',
                color: '#cbd5e1',
              }}
            >
              Đang khởi động hệ thống...
            </div>
          ) : null}

          {!isBooting && connectionStatus?.tunnelStoppedByKillSwitch && !connectionStatus.tunnelRunning ? (
            <div
              data-testid="tunnel-killswitch-notice"
              style={{
                padding: '8px 12px',
                background: '#451a03',
                border: '1px solid #f59e0b',
                borderRadius: '6px',
                color: '#fde68a',
                fontSize: '12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexShrink: 0,
              }}
            >
              <span>Tunnel đã tắt do Dừng khẩn cấp và không tự bật lại. Vào Kết nối để bật lại.</span>
              {activeTab !== 'connections' ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('connections')}
                  style={{
                    fontSize: '12px',
                    background: '#92400e',
                    color: '#fff',
                    border: '1px solid #f59e0b',
                    borderRadius: '4px',
                    padding: '4px 8px',
                    cursor: 'pointer',
                  }}
                >
                  Mở Kết nối
                </button>
              ) : null}
            </div>
          ) : null}

          {!isBooting && activeTab === 'workspace' ? (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="open-inspector-btn"
                    disabled={projects.length === 0}
                    onClick={() => {
                      const targetProjId = selectedSession?.projectId ?? policyProjectId ?? projects[0]?.projectId;
                      if (showInspector) {
                        setShowInspector(false);
                      } else if (targetProjId) {
                        void handleOpenInspector(targetProjId);
                      }
                    }}
                    style={{
                      fontSize: '12px',
                      background: showInspector ? '#2563eb' : '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid #334155',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      cursor: projects.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Tệp
                  </button>
                  <button
                    type="button"
                    data-testid="open-terminal-btn"
                    disabled={projects.length === 0}
                    onClick={() => setShowTerminal((prev) => !prev)}
                    style={{
                      fontSize: '12px',
                      background: showTerminal ? '#2563eb' : '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid #334155',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      cursor: projects.length === 0 ? 'not-allowed' : 'pointer',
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
                      fontSize: '12px',
                      background: showLogs ? '#2563eb' : '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid #334155',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      cursor: 'pointer',
                    }}
                  >
                    Nhật ký
                  </button>
                </div>

                {selectedSession ? (
                  <div data-testid="session-permission-bar" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Chế độ quyền ({formatPermissionSourceVi(selectedSession.permissionModeSource)}):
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
                      style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
                    >
                      <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                      <option value="AUTO">Tự động (AUTO)</option>
                      <option value="TURBO">Nhanh (TURBO)</option>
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
                      Về mặc định
                    </button>
                  </div>
                ) : null}
              </div>

              {!selectedSession ? (
                <div
                  data-testid="workspace-empty-state"
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    alignItems: 'flex-start',
                    gap: '12px',
                    padding: '20px',
                    background: '#111827',
                    border: '1px solid #1e293b',
                    borderRadius: '8px',
                    fontSize: '14px',
                    color: '#cbd5e1',
                  }}
                >
                  {projects.length === 0 ? (
                    <>
                      <div>Chưa chọn thư mục tổng. Hãy chọn thư mục chứa các dự án của bạn để bắt đầu.</div>
                      <button
                        type="button"
                        data-testid="empty-pick-projects-root-btn"
                        onClick={() => void handlePickProjectsRoot()}
                        style={{
                          background: '#2563eb',
                          color: '#fff',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '8px 14px',
                          cursor: 'pointer',
                          fontSize: '13px',
                        }}
                      >
                        Chọn thư mục tổng...
                      </button>
                    </>
                  ) : (
                    <div>Chọn một phiên ở cột bên trái hoặc bấm "+ Phiên mới" trên một dự án để bắt đầu.</div>
                  )}
                </div>
              ) : (
                <div
                  data-testid="split-view-container"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: 'grid',
                    gridTemplateColumns: splitSession ? '1fr 1fr' : '1fr',
                    gap: '12px',
                  }}
                >
                  <div
                    data-testid="primary-session-pane"
                    style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}
                  >
                    <div
                      data-testid="chat-panel"
                      style={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: '10px',
                        background: '#111827',
                        border: '1px solid #1e293b',
                        borderRadius: '8px',
                        padding: '12px',
                      }}
                    >
                      <div
                        data-testid="chat-transcript"
                        style={{
                          flex: 1,
                          minHeight: 0,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          overflowY: 'auto',
                        }}
                      >
                        {messages.length === 0 ? (
                          <div style={{ fontSize: '13px', color: '#64748b' }}>
                            Nhập câu hỏi bên dưới để trò chuyện hoặc dùng khung Giao việc để thực thi trên nhánh tách riêng.
                          </div>
                        ) : (
                          messages.map((m) => {
                            const statusLabel = formatMessageStatusVi(m.status);
                            return (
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
                                  {m.role === 'user' ? 'Bạn' : 'Trợ lý'}
                                  {statusLabel ? ` · ${statusLabel}` : ''}
                                </div>
                                <div>{m.content}</div>
                              </div>
                            );
                          })
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                        <textarea
                          data-testid="chat-input"
                          rows={2}
                          placeholder="Nhập tin nhắn..."
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          style={{
                            flex: 1,
                            background: '#1e293b',
                            color: '#e2e8f0',
                            border: '1px solid #334155',
                            borderRadius: '4px',
                            padding: '8px',
                            resize: 'none',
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
                          Gửi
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
                          Dừng
                        </button>
                      </div>
                    </div>

                    {delegationCards.length > 0 ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          background: '#111827',
                          border: '1px solid #334155',
                          borderRadius: '8px',
                          padding: '10px',
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ fontSize: '12px', fontWeight: 600 }}>Tác vụ đã giao cho trình thực thi</div>
                        {delegationCards.map((card) => (
                          <div
                            key={card.taskId}
                            data-testid="delegation-card"
                            style={{
                              padding: '8px 10px',
                              background: '#0b1220',
                              border: '1px solid #1e293b',
                              borderRadius: '6px',
                              fontSize: '12px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '4px',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span>
                                <strong>{card.goal || card.taskId}</strong> [{card.status}]
                              </span>
                              {card.childSessionId ? (
                                <button
                                  type="button"
                                  data-testid="open-split-child-btn"
                                  onClick={() => setSplitSessionId(card.childSessionId)}
                                  style={{
                                    fontSize: '11px',
                                    background: '#2563eb',
                                    color: '#fff',
                                    border: 'none',
                                    borderRadius: '4px',
                                    padding: '3px 8px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Mở song song
                                </button>
                              ) : null}
                            </div>
                            {card.summary ? <div style={{ color: '#4ade80' }}>Báo cáo: {card.summary}</div> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {splitSession ? (
                    <div
                      data-testid="secondary-session-pane"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                        background: '#111827',
                        border: '1px solid #334155',
                        borderRadius: '8px',
                        padding: '12px',
                        overflowY: 'auto',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ fontSize: '14px', fontWeight: 600 }}>
                          {splitSession.title} ({splitSession.role === 'EXECUTOR' ? 'Thực thi' : 'Điều phối'})
                        </div>
                        <button
                          type="button"
                          data-testid="close-split-btn"
                          onClick={() => setSplitSessionId(null)}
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
                          Đóng chia đôi
                        </button>
                      </div>

                      <div style={{ fontSize: '12px', fontWeight: 600, color: '#94a3b8' }}>
                        Diễn biến phiên tách riêng
                      </div>
                      <div style={{ maxHeight: '260px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {splitSessionEvents.length === 0 ? (
                          <div style={{ fontSize: '12px', color: '#64748b' }}>Chưa có sự kiện nào cho phiên này.</div>
                        ) : (
                          splitSessionEvents.map((ev) => (
                            <div
                              key={ev.eventId}
                              data-testid="split-pane-event"
                              style={{
                                fontSize: '11px',
                                fontFamily: 'monospace',
                                background: '#0b1220',
                                border: '1px solid #1e293b',
                                borderRadius: '4px',
                                padding: '5px 7px',
                                whiteSpace: 'pre-wrap',
                              }}
                            >
                              #{ev.seq} [{formatLocalTime(ev.timestampUtc)}] {ev.eventType} — {JSON.stringify(ev.payload)}
                            </div>
                          ))
                        )}
                      </div>

                      {splitSessionMessages.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <div style={{ fontSize: '12px', fontWeight: 600, color: '#94a3b8' }}>Tin nhắn</div>
                          {splitSessionMessages.map((m) => (
                            <div
                              key={m.messageId}
                              style={{
                                fontSize: '12px',
                                background: '#0b1220',
                                border: '1px solid #1e293b',
                                borderRadius: '4px',
                                padding: '6px 8px',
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
              )}

              {showInspector ? (
                <div
                  data-testid="file-inspector-panel"
                  style={{
                    padding: '12px',
                    background: '#111827',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    display: 'grid',
                    gridTemplateColumns: '220px 1fr',
                    gap: '12px',
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '220px', overflowY: 'auto' }}>
                    <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>Tệp trong dự án</div>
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
                        {entry.kind === 'dir' ? '[Thư mục] ' : ''}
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
                        maxHeight: '140px',
                        overflow: 'auto',
                      }}
                    >
                      {inspectorFileText || 'Chọn một tệp để xem nội dung.'}
                    </pre>
                    <pre
                      data-testid="diff-preview"
                      style={{
                        margin: 0,
                        padding: '8px',
                        background: '#0b1220',
                        borderRadius: '4px',
                        fontSize: '12px',
                        maxHeight: '140px',
                        overflow: 'auto',
                      }}
                    >
                      {inspectorDiffText || 'Không có thay đổi chưa commit.'}
                    </pre>
                  </div>
                </div>
              ) : null}

              {showTerminal ? (
                <div
                  data-testid="terminal-panel"
                  style={{
                    padding: '12px',
                    background: '#0b1220',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '13px', fontWeight: 600 }}>
                      Terminal cục bộ
                      {activeTerminal ? ` (PID ${activeTerminal.pid} | ${activeTerminal.status === 'RUNNING' ? 'Đang chạy' : 'Đã thoát'})` : ''}
                    </span>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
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
                        Mở Shell
                      </button>
                      {activeTerminal ? (
                        <span data-testid="terminal-exit-code" style={{ fontSize: '12px', color: '#94a3b8' }}>
                          Mã thoát: {activeTerminal.exitCode ?? 'đang chạy'}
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
                      minHeight: '120px',
                      maxHeight: '180px',
                      overflow: 'auto',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {terminalOutput || 'Chưa mở terminal.'}
                  </pre>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      data-testid="terminal-input"
                      placeholder="Nhập lệnh..."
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
                      Chạy
                    </button>
                  </div>
                </div>
              ) : null}

              {showLogs ? (
                <div
                  data-testid="event-log-panel"
                  style={{
                    padding: '12px',
                    background: '#0b1220',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span style={{ fontSize: '13px', fontWeight: 600 }}>Nhật ký hệ thống</span>
                    <input
                      data-testid="event-log-search-input"
                      placeholder="Tìm theo từ khoá..."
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
                      Tìm
                    </button>
                  </div>
                  <div style={{ maxHeight: '180px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {eventLogs.length === 0 ? (
                      <div style={{ fontSize: '12px', color: '#64748b' }}>Không có nhật ký phù hợp.</div>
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
                          #{ev.seq} [{formatLocalTime(ev.timestampUtc)}] [{ev.sourceRole}] {ev.eventType} — {JSON.stringify(ev.payload)}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}

              {projects.length > 0 ? (
                <div
                  data-testid="orchestrator-panel"
                  style={{
                    padding: '12px',
                    background: '#0b1220',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    flexShrink: 0,
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: '13px' }}>Giao việc cho nhánh làm việc riêng</div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      data-testid="orchestrator-goal-input"
                      disabled={!selectedSessionId}
                      placeholder={
                        selectedSessionId
                          ? 'Nhập việc cần làm trên nhánh tách riêng...'
                          : 'Hãy chọn một phiên chat để giao việc'
                      }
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
                        cursor: !selectedSessionId || !orchestratorGoal.trim() ? 'not-allowed' : 'pointer',
                      }}
                    >
                      Giao việc
                    </button>
                  </div>
                  {orchestratorRuns.length > 0 ? (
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
                              <strong>{formatRunStatusVi(run.status)}</strong> — {run.goal}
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
                                Dừng việc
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
                                Nhánh: <code>{m.branchName}</code> → <code>{m.targetBranch}</code> (
                                {m.consumed ? 'Đã gộp' : 'Chờ bạn duyệt gộp'})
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
                                {m.diffText || '(không có thay đổi)'}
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
                                  Duyệt gộp nhánh
                                </button>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {!isBooting && activeTab === 'projects' ? (
            <div
              data-testid="projects-panel"
              style={{
                padding: '16px',
                background: '#111827',
                border: '1px solid #334155',
                borderRadius: '8px',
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
                  onClick={() => void handlePickProjectsRoot()}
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
                              onClick={() => void handleCreateSession(p.projectId, p.name)}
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
                                  if (res.ok) await refreshTree();
                                  else if (res.code !== 'OWNER_DIALOG_CANCELLED') setError(`${res.code}: ${res.message}`);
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
                                    await refreshTree();
                                  } else if (res.code !== 'OWNER_DIALOG_CANCELLED') {
                                    setError(`${res.code}: ${res.message}`);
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
          ) : null}

          {!isBooting && activeTab === 'connections' ? (
            <div
              data-testid="connections-panel"
              style={{
                padding: '16px',
                background: '#111827',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Kết nối AI ngoài (4 bước tuần tự)</h2>
                <button
                  type="button"
                  data-testid="refresh-connection-btn"
                  onClick={() => void refreshConnection()}
                  style={{ fontSize: '11px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
                >
                  Làm mới
                </button>
              </div>

              <div
                data-testid="connections-doc-tools-note"
                style={{
                  padding: '8px 10px',
                  background: '#0f172a',
                  border: '1px solid #334155',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: '#cbd5e1',
                }}
              >
                <strong>Quyền ghi của AI ngoài:</strong> Nhóm tool tài liệu (<code>create_doc_file</code>, <code>update_doc_file</code>, <code>patch_doc_file</code>) ghi thẳng trong thư mục được phép, không hỏi (tự động sao lưu và ghi evidence). Yêu cầu sửa mã nguồn / công việc luôn chờ bạn duyệt qua hộp thoại của ứng dụng.
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>Loại tunnel / địa chỉ:</span>
                <button
                  type="button"
                  data-testid="connection-mode-tailscale"
                  disabled={connectionBusy}
                  onClick={async () => {
                    setCustomPublicUrlError(null);
                    setConnectionBusy(true);
                    try {
                      const res = await window.governance.connectionSetPublicUrl({ mode: 'TAILSCALE_FUNNEL' });
                      if (res.ok) setConnectionStatus(res);
                      else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                    } finally {
                      setConnectionBusy(false);
                    }
                  }}
                  style={{
                    fontSize: '12px',
                    padding: '5px 10px',
                    borderRadius: '4px',
                    border: '1px solid #334155',
                    background: (connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL' ? '#2563eb' : '#1e293b',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  Tailscale Funnel (Chính)
                </button>
                <button
                  type="button"
                  data-testid="connection-mode-quick"
                  disabled={connectionBusy}
                  onClick={async () => {
                    setCustomPublicUrlError(null);
                    setConnectionBusy(true);
                    try {
                      const res = await window.governance.connectionSetPublicUrl({ mode: 'QUICK_TUNNEL' });
                      if (res.ok) setConnectionStatus(res);
                      else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                    } finally {
                      setConnectionBusy(false);
                    }
                  }}
                  style={{
                    fontSize: '12px',
                    padding: '5px 10px',
                    borderRadius: '4px',
                    border: '1px solid #334155',
                    background: connectionStatus?.publicUrlMode === 'QUICK_TUNNEL' ? '#2563eb' : '#1e293b',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  Cloudflare Quick Tunnel (Dự phòng)
                </button>
                <button
                  type="button"
                  data-testid="connection-mode-custom"
                  disabled={connectionBusy}
                  onClick={async () => {
                    setCustomPublicUrlError(null);
                    if (connectionStatus?.customPublicBaseUrl) {
                      setConnectionBusy(true);
                      try {
                        const res = await window.governance.connectionSetPublicUrl({
                          mode: 'CUSTOM_PUBLIC_URL',
                          customPublicBaseUrl: connectionStatus.customPublicBaseUrl,
                        });
                        if (res.ok) setConnectionStatus(res);
                        else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                      } finally {
                        setConnectionBusy(false);
                      }
                    } else {
                      setConnectionStatus((prev) =>
                        prev ? { ...prev, publicUrlMode: 'CUSTOM_PUBLIC_URL' } : prev,
                      );
                    }
                  }}
                  style={{
                    fontSize: '12px',
                    padding: '5px 10px',
                    borderRadius: '4px',
                    border: '1px solid #334155',
                    background: connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? '#2563eb' : '#1e293b',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  Địa chỉ công khai riêng
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div style={{ fontSize: '12px' }}>
                    <strong>Bước 1. Bật máy chủ MCP cục bộ:</strong>{' '}
                    <span>{connectionStatus?.mcpRunning ? `Đang chạy (${connectionStatus.bindUrl})` : 'Đang tắt'}</span>
                  </div>
                  <button
                    type="button"
                    data-testid="toggle-mcp-btn"
                    disabled={connectionBusy}
                    onClick={async () => {
                      setConnectionBusy(true);
                      try {
                        const res = connectionStatus?.mcpRunning
                          ? await window.governance.connectionStopMcp()
                          : await window.governance.connectionStartMcp({ port: 3871 });
                        if (res.ok) setConnectionStatus(res);
                        else setError(`${res.code}: ${res.message}`);
                      } finally {
                        setConnectionBusy(false);
                      }
                    }}
                    style={{
                      background: connectionStatus?.mcpRunning ? '#dc2626' : '#2563eb',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '4px',
                      padding: '6px 12px',
                      cursor: 'pointer',
                      fontSize: '12px',
                    }}
                  >
                    {connectionStatus?.mcpRunning ? 'Tắt MCP Server' : 'Bật MCP Server'}
                  </button>
                </div>

                {connectionStatus?.publicUrlMode === 'CUSTOM_PUBLIC_URL' ? (
                  <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px', opacity: connectionStatus?.mcpRunning ? 1 : 0.55 }}>
                    <div style={{ fontSize: '12px' }}>
                      <strong>Bước 2. Nhập địa chỉ công khai riêng (tự chạy Tailscale Funnel / tunnel riêng):</strong>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        data-testid="custom-public-url-input"
                        placeholder="https://ten-may.tailnet.ts.net"
                        value={customPublicUrlInput}
                        onChange={(e) => setCustomPublicUrlInput(e.target.value)}
                        style={{ flex: 1, minWidth: '240px', background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '4px', padding: '5px 8px', fontSize: '12px' }}
                      />
                      <button
                        type="button"
                        data-testid="save-custom-public-url-btn"
                        disabled={connectionBusy}
                        onClick={async () => {
                          setCustomPublicUrlError(null);
                          setConnectionBusy(true);
                          try {
                            const res = await window.governance.connectionSetPublicUrl({
                              mode: 'CUSTOM_PUBLIC_URL',
                              customPublicBaseUrl: customPublicUrlInput,
                            });
                            if (res.ok) setConnectionStatus(res);
                            else setCustomPublicUrlError(`${res.code}: ${res.message}`);
                          } finally {
                            setConnectionBusy(false);
                          }
                        }}
                        style={{ background: '#0f766e', color: '#fff', border: 'none', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontSize: '12px' }}
                      >
                        Lưu địa chỉ
                      </button>
                    </div>
                    {customPublicUrlError ? (
                      <div data-testid="custom-public-url-error" style={{ fontSize: '12px', color: '#f87171' }}>
                        {customPublicUrlError}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', opacity: connectionStatus?.mcpRunning ? 1 : 0.55 }}>
                    <div style={{ fontSize: '12px' }}>
                      <strong>
                        {(connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL'
                          ? 'Bước 2. Bật Tailscale Funnel:'
                          : 'Bước 2. Bật Cloudflare Tunnel:'}
                      </strong>{' '}
                      <span>{connectionStatus?.tunnelRunning ? `Đang chạy (${connectionStatus.tunnelUrl})` : 'Cần bật Bước 1 trước'}</span>
                      {connectionStatus?.tunnelRunning ? (
                        <div
                          data-testid="tunnel-dns-status"
                          style={{
                            marginTop: '3px',
                            color:
                              connectionStatus.tunnelDnsState === 'READY'
                                ? '#4ade80'
                                : connectionStatus.tunnelDnsState === 'FAILED'
                                  ? '#f87171'
                                  : '#fbbf24',
                          }}
                        >
                          {connectionStatus.tunnelDnsState === 'READY'
                            ? 'Sẵn sàng (đã kiểm tra metadata OAuth qua URL công khai)'
                            : connectionStatus.tunnelDnsState === 'FAILED'
                              ? 'DNS chưa sẵn sàng — hãy kiểm tra lại cấu hình hoặc đổi loại tunnel'
                              : connectionStatus.activeTunnelKind === 'QUICK_TUNNEL'
                                ? 'Đang chờ DNS (tránh hỏi dồn trong 30 giây đầu)...'
                                : 'Đang chờ DNS / kiểm tra URL công khai...'}
                        </div>
                      ) : null}
                      {connectionStatus?.tunnelError ? (
                        <div style={{ color: '#f87171', marginTop: '2px' }}>Lỗi Tunnel: {connectionStatus.tunnelError}</div>
                      ) : null}
                      {connectionStatus?.tunnelGuidance ? (
                        <div
                          data-testid="tunnel-guidance"
                          style={{
                            marginTop: '6px',
                            padding: '8px',
                            background: '#1e1b4b',
                            border: '1px solid #6366f1',
                            borderRadius: '4px',
                            color: '#e2e8f0',
                          }}
                        >
                          {connectionStatus.tunnelGuidance}
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      data-testid="toggle-tunnel-btn"
                      disabled={connectionBusy || !connectionStatus?.mcpRunning}
                      onClick={async () => {
                        setConnectionBusy(true);
                        try {
                          const res = connectionStatus?.tunnelRunning
                            ? await window.governance.connectionStopTunnel()
                            : await window.governance.connectionStartTunnel();
                          if (res.ok) {
                            setConnectionStatus(res);
                          } else {
                            await refreshConnection();
                            setError(`${res.code}: ${res.message}`);
                          }
                        } finally {
                          setConnectionBusy(false);
                        }
                      }}
                      style={{
                        background: connectionStatus?.tunnelRunning ? '#dc2626' : '#0f766e',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '4px',
                        padding: '6px 12px',
                        cursor: connectionBusy || !connectionStatus?.mcpRunning ? 'not-allowed' : 'pointer',
                        fontSize: '12px',
                      }}
                    >
                      {connectionStatus?.tunnelRunning
                        ? (connectionStatus.activeTunnelKind === 'TAILSCALE_FUNNEL'
                            ? 'Tắt Tailscale Funnel'
                            : 'Tắt Cloudflare Tunnel')
                        : ((connectionStatus?.publicUrlMode ?? 'TAILSCALE_FUNNEL') === 'TAILSCALE_FUNNEL'
                            ? 'Bật Tailscale Funnel'
                            : 'Bật Cloudflare Tunnel')}
                    </button>
                  </div>
                )}

                <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', opacity: connectionStatus?.tunnelReady ? 1 : 0.55 }}>
                  <div style={{ fontSize: '12px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>Bước 3. Sao chép URL gắn vào ChatGPT Web:</strong>
                    <code data-testid="mcp-url-display" style={{ background: '#1e293b', padding: '3px 6px', borderRadius: '4px' }}>
                      {connectionStatus?.mcpEndpointUrl ?? '(Chưa bật Bước 1 & 2)'}
                    </code>
                    {copiedUrlMsg ? <span style={{ color: '#4ade80' }}>{copiedUrlMsg}</span> : null}
                  </div>
                  <button
                    type="button"
                    data-testid="copy-mcp-url-btn"
                    disabled={!connectionStatus?.tunnelReady || !connectionStatus?.mcpEndpointUrl}
                    onClick={() => {
                      if (!connectionStatus?.mcpEndpointUrl) return;
                      void navigator.clipboard?.writeText(connectionStatus.mcpEndpointUrl);
                      setCopiedUrlMsg('Đã sao chép URL');
                    }}
                    style={{
                      fontSize: '12px',
                      background: '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid #334155',
                      borderRadius: '4px',
                      padding: '6px 12px',
                      cursor: !connectionStatus?.tunnelReady || !connectionStatus?.mcpEndpointUrl ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Sao chép URL
                  </button>
                </div>

                <div style={{ padding: '10px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', opacity: connectionStatus?.tunnelReady ? 1 : 0.55 }}>
                  <div style={{ fontSize: '12px' }}>
                    <strong>Bước 4. Tạo mã ghép nối (dùng 1 lần):</strong>{' '}
                    <span>Hết hạn sau 5 phút, chỉ cấp cho client bạn tin cậy.</span>
                  </div>
                  <button
                    type="button"
                    data-testid="create-pairing-code-btn"
                    disabled={!connectionStatus?.tunnelReady}
                    onClick={async () => {
                      const res = await window.governance.connectionCreatePairingCode();
                      if (res.ok) setPairingCodeInfo(res);
                      else if (res.code !== 'OWNER_DIALOG_CANCELLED') setError(`${res.code}: ${res.message}`);
                    }}
                    style={{
                      background: '#4f46e5',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '4px',
                      padding: '6px 12px',
                      cursor: !connectionStatus?.tunnelReady ? 'not-allowed' : 'pointer',
                      fontSize: '12px',
                    }}
                  >
                    Tạo mã ghép nối
                  </button>
                </div>
              </div>

              {pairingCodeInfo ? (
                <div data-testid="pairing-code-display" style={{ padding: '10px', background: '#1e1b4b', border: '1px solid #6366f1', borderRadius: '6px', fontSize: '12px' }}>
                  <div>
                    <strong>Mã ghép nối (dùng 1 lần):</strong> <code>{pairingCodeInfo.pairingCode}</code>
                  </div>
                  <div style={{ color: '#cbd5e1', marginTop: '4px' }}>
                    Hết hạn lúc: {formatLocalTime(pairingCodeInfo.expiresAtUtc)} | Số lần thử tối đa: {pairingCodeInfo.maxAttempts}
                  </div>
                </div>
              ) : null}

              <div data-testid="clients-pending-section" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600 }}>Đang chờ ghép nối ({pendingClients.length})</div>
                {pendingClients.length === 0 ? (
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>Không có client nào đang chờ ghép nối.</div>
                ) : (
                  pendingClients.map((c) => (
                    <div
                      key={c.clientId}
                      data-testid="oauth-client-row"
                      style={{
                        padding: '8px 10px',
                        background: '#0b1220',
                        border: '1px solid #1e293b',
                        borderRadius: '6px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <div>
                          <strong>{c.clientName}</strong> — Đang chờ xác nhận ghép nối
                        </div>
                        <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                          Đăng ký lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`revoke-client-btn-${c.clientId}`}
                        onClick={async () => {
                          const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                          if (res.ok) setConnectionStatus(res);
                          else if (res.code !== 'OWNER_DIALOG_CANCELLED') setError(`${res.code}: ${res.message}`);
                        }}
                        style={{ fontSize: '11px', background: '#991b1b', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
                      >
                        Thu hồi
                      </button>
                    </div>
                  ))
                )}
              </div>

              <div data-testid="clients-connected-section" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600 }}>Đã kết nối ({connectedClients.length})</div>
                {connectedClients.length === 0 ? (
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>Chưa có client nào hoàn tất ghép nối.</div>
                ) : (
                  connectedClients.map((c) => (
                    <div
                      key={c.clientId}
                      data-testid="oauth-client-row"
                      style={{
                        padding: '8px 10px',
                        background: '#0b1220',
                        border: '1px solid #166534',
                        borderRadius: '6px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <div>
                          <strong>{c.clientName}</strong> — Đã kết nối
                        </div>
                        <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                          Kết nối lúc: {formatLocalTime(new Date(c.createdAtMs).toISOString())}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`revoke-client-btn-${c.clientId}`}
                        onClick={async () => {
                          const res = await window.governance.connectionRevokeClient({ clientId: c.clientId });
                          if (res.ok) setConnectionStatus(res);
                          else if (res.code !== 'OWNER_DIALOG_CANCELLED') setError(`${res.code}: ${res.message}`);
                        }}
                        style={{ fontSize: '11px', background: '#991b1b', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
                      >
                        Thu hồi
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {!isBooting && activeTab === 'settings' && settings ? (
            <div
              data-testid="settings-panel"
              style={{
                padding: '16px',
                background: '#111827',
                border: '1px solid #334155',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div style={{ padding: '12px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600 }}>Model để chat</div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <label style={{ fontSize: '12px', minWidth: '70px' }}>Provider:</label>
                    <select
                      data-testid="settings-provider-select"
                      value={settings.activeProviderId}
                      onChange={async (e) => {
                        const nextProvider = e.target.value;
                        setProviderConfigError(null);
                        const nextModel =
                          getProviderModelValue(nextProvider, openaiModelInput, anthropicModelInput) ||
                          DEFAULT_MODELS_BY_PROVIDER[nextProvider] ||
                          '';
                        const res = await window.governance.updateGlobalSettings({
                          activeProviderId: nextProvider,
                          activeModelId: nextModel,
                        });
                        if (res.ok) setSettings(res);
                        else setProviderConfigError(`${res.code}: ${res.message}`);
                      }}
                      style={{ flex: 1, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '5px', borderRadius: '4px' }}
                    >
                      <option value="antigravity-cli">Antigravity CLI (chỉ lập kế hoạch)</option>
                      <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                      <option value="anthropic">Anthropic Claude</option>
                    </select>
                  </div>
                  <div data-testid="settings-chat-active-model" style={{ fontSize: '12px', color: '#94a3b8' }}>
                    Model đang dùng: <strong style={{ color: '#e2e8f0' }}>{activeChatModel}</strong>
                  </div>
                </div>

                <div style={{ padding: '12px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600 }}>Model thực thi</div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <label style={{ fontSize: '12px', minWidth: '70px' }}>Provider:</label>
                    <select
                      data-testid="settings-executor-select"
                      value={executorProviderInput}
                      onChange={(e) => {
                        setProviderConfigError(null);
                        setExecutorProviderInput(e.target.value);
                      }}
                      style={{ flex: 1, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '5px', borderRadius: '4px' }}
                    >
                      <option value="">(Chưa cấu hình — chặn thực thi)</option>
                      <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                      <option value="anthropic">Anthropic Claude</option>
                    </select>
                  </div>
                  <div data-testid="settings-executor-active-model" style={{ fontSize: '12px', color: '#94a3b8' }}>
                    Model đang dùng: <strong style={{ color: '#e2e8f0' }}>{activeExecutorModel}</strong>
                  </div>
                </div>
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '14px', fontWeight: 600 }}>Cấu hình từng Provider (mỗi provider nhập model 1 nơi)</div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '12px', minWidth: '175px' }}>OpenAI-compatible Base URL:</label>
                  <input
                    data-testid="settings-openai-baseurl-input"
                    value={openaiBaseUrlInput}
                    onChange={(e) => setOpenaiBaseUrlInput(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
                  />
                  <label style={{ fontSize: '12px' }}>Model:</label>
                  <input
                    data-testid="settings-openai-model-input"
                    value={openaiModelInput}
                    onChange={(e) => setOpenaiModelInput(e.target.value)}
                    placeholder="ví dụ: qwen2.5-coder:7b"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '190px', borderRadius: '4px' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '12px', minWidth: '175px' }}>Anthropic Base URL:</label>
                  <input
                    data-testid="settings-anthropic-baseurl-input"
                    value={anthropicBaseUrlInput}
                    onChange={(e) => setAnthropicBaseUrlInput(e.target.value)}
                    placeholder="https://api.anthropic.com"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
                  />
                  <label style={{ fontSize: '12px' }}>Model:</label>
                  <input
                    data-testid="settings-anthropic-model-input"
                    value={anthropicModelInput}
                    onChange={(e) => setAnthropicModelInput(e.target.value)}
                    placeholder="ví dụ: claude-sonnet-4-20250514"
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '190px', borderRadius: '4px' }}
                  />
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  {formatProviderDisplay('antigravity-cli')}: cố định model <code>agy-plan-only</code>.
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="save-provider-config-btn"
                    onClick={() => void handleSaveProviderSettings()}
                    style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontSize: '12px' }}
                  >
                    Lưu cấu hình Model
                  </button>
                  {providerConfigMsg ? (
                    <span data-testid="provider-config-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
                      {providerConfigMsg}
                    </span>
                  ) : null}
                  {providerConfigError ? (
                    <span data-testid="provider-config-error" style={{ fontSize: '12px', color: '#f87171' }}>
                      {providerConfigError}
                    </span>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
                  <label style={{ fontSize: '12px' }}>Kiểm tra kết nối:</label>
                  <select
                    data-testid="test-provider-select"
                    value={healthTestProviderId}
                    onChange={(e) => setHealthTestProviderId(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
                  >
                    <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                    <option value="anthropic">Anthropic Claude</option>
                    <option value="antigravity-cli">Antigravity CLI</option>
                  </select>
                  <button
                    type="button"
                    data-testid="test-provider-health-btn"
                    onClick={async () => {
                      const res = await window.governance.providerCheckHealth({ providerId: healthTestProviderId });
                      if (res.ok) {
                        setHealthTestResult(res);
                      } else {
                        setError(`${res.code}: ${res.message}`);
                      }
                    }}
                    style={{ background: '#0f766e', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                  >
                    Kiểm tra kết nối
                  </button>
                  {healthTestResult ? (
                    <span
                      data-testid="provider-health-result"
                      style={{
                        fontSize: '12px',
                        color: healthTestResult.status === 'READY' ? '#4ade80' : '#fbbf24',
                      }}
                    >
                      [{healthTestResult.status}] {healthTestResult.message}
                    </span>
                  ) : null}
                </div>
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px' }}>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                  API Key bảo mật (chỉ ghi một chiều qua DPAPI)
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    data-testid="secret-provider-select"
                    value={secretProviderId}
                    onChange={(e) => setSecretProviderId(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
                  >
                    <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                    <option value="anthropic">Anthropic Claude</option>
                  </select>
                  <input
                    type="password"
                    data-testid="secret-apikey-input"
                    placeholder="Nhập API key (không đọc lại được)"
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
                  />
                  <button
                    type="button"
                    data-testid="save-secret-btn"
                    onClick={() => void handleSaveSecret()}
                    style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                  >
                    Lưu API Key
                  </button>
                  {secretStatusMsg ? (
                    <span data-testid="secret-status-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
                      {secretStatusMsg}
                    </span>
                  ) : null}
                </div>
              </div>

              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '13px', fontWeight: 600 }}>Chế độ quyền mặc định toàn cục:</label>
                  <select
                    data-testid="global-permission-select"
                    value={settings.globalDefaultPermissionMode}
                    onChange={(e) => void handleUpdateGlobalMode(e.target.value as PermissionMode)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
                  >
                    <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                    <option value="AUTO">Tự động (AUTO)</option>
                    <option value="TURBO">Nhanh (TURBO)</option>
                  </select>
                </div>

                <div style={{ fontSize: '13px', fontWeight: 600 }}>Luật quyền riêng theo dự án (mỗi luật một dòng)</div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    data-testid="policy-project-select"
                    value={policyProjectId}
                    onChange={(e) => setPolicyProjectId(e.target.value)}
                    style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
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
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
                      >
                        <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                        <option value="AUTO">Tự động (AUTO)</option>
                        <option value="TURBO">Nhanh (TURBO)</option>
                      </select>
                      <button
                        type="button"
                        data-testid="save-project-policy-btn"
                        onClick={() => void handleSaveProjectPolicy(projectPolicy.permissionMode)}
                        style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 12px', cursor: 'pointer', fontSize: '12px' }}
                      >
                        Lưu luật dự án
                      </button>
                    </>
                  ) : null}
                </div>
                {projectPolicy ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <label style={{ fontSize: '12px', color: '#4ade80' }}>Cho phép (Allow)</label>
                      <textarea
                        data-testid="project-allow-rules-input"
                        rows={3}
                        placeholder="Mỗi luật một dòng"
                        value={allowRulesInput}
                        onChange={(e) => setAllowRulesInput(e.target.value)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <label style={{ fontSize: '12px', color: '#fbbf24' }}>Hỏi (Ask)</label>
                      <textarea
                        data-testid="project-ask-rules-input"
                        rows={3}
                        placeholder="Mỗi luật một dòng"
                        value={askRulesInput}
                        onChange={(e) => setAskRulesInput(e.target.value)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <label style={{ fontSize: '12px', color: '#f87171' }}>Cấm (Deny)</label>
                      <textarea
                        data-testid="project-deny-rules-input"
                        rows={3}
                        placeholder="Mỗi luật một dòng"
                        value={denyRulesInput}
                        onChange={(e) => setDenyRulesInput(e.target.value)}
                        style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {!isBooting && activeTab === 'work' ? (
            <div data-testid="work-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div
                data-testid="pending-approvals-section"
                style={{
                  padding: '14px',
                  background: '#111827',
                  border: '1px solid #334155',
                  borderRadius: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h2 style={{ margin: 0, fontSize: '16px' }}>Chờ bạn duyệt ({totalPendingCount})</h2>
                  <button
                    type="button"
                    data-testid="refresh-evidence-btn"
                    onClick={() => {
                      void refreshGateway();
                      void refreshEvidence();
                    }}
                    style={{ fontSize: '11px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '4px', padding: '4px 8px', cursor: 'pointer' }}
                  >
                    Làm mới
                  </button>
                </div>

                {totalPendingCount === 0 ? (
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                    Hiện không có lệnh hoặc thay đổi nhánh nào đang chờ bạn duyệt.
                  </div>
                ) : null}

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
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                      <div style={{ fontSize: '13px' }}>
                        <div style={{ fontWeight: 600 }}>Yêu cầu duyệt thực thi</div>
                        <div>{apr.summary}</div>
                        <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '2px' }}>
                          Hết hạn lúc: {formatLocalTime(apr.expiresAtUtc)}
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
                          style={{ background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                        >
                          Duyệt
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
                          style={{ background: '#dc2626', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                        >
                          Từ chối
                        </button>
                      </div>
                    </div>
                    <details style={{ fontSize: '11px', color: '#cbd5e1' }}>
                      <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
                      <div style={{ marginTop: '4px' }}>
                        Mã duyệt: {apr.approvalId} | Nguồn: {apr.actor} | Hash: {apr.actionHash}
                      </div>
                    </details>
                  </div>
                ))}

                {pendingMerges.map(({ run, merge }) => (
                  <div
                    key={merge.mergeId}
                    style={{
                      padding: '10px 12px',
                      background: '#0b1220',
                      border: '1px solid #334155',
                      borderRadius: '6px',
                      fontSize: '12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <div>
                        <strong>Chờ duyệt gộp nhánh:</strong> {run.goal} ({merge.branchName} → {merge.targetBranch})
                      </div>
                      <button
                        type="button"
                        data-testid="approve-merge-btn"
                        onClick={async () => {
                          const res = await window.governance.worktreeApproveMerge({
                            mergeId: merge.mergeId,
                            mergeHash: merge.mergeHash,
                          });
                          if (!res.ok) setError(`${res.code}: ${res.message}`);
                        }}
                        style={{ background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
                      >
                        Duyệt gộp nhánh
                      </button>
                    </div>
                    <pre
                      data-testid="merge-diff-preview"
                      style={{
                        margin: 0,
                        padding: '8px',
                        background: '#020617',
                        borderRadius: '4px',
                        maxHeight: '140px',
                        overflow: 'auto',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {merge.diffText || '(không có thay đổi)'}
                    </pre>
                  </div>
                ))}
              </div>

              <div
                style={{
                  padding: '14px',
                  background: '#111827',
                  border: '1px solid #334155',
                  borderRadius: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <h2 style={{ margin: 0, fontSize: '16px' }}>Lịch sử hoạt động &amp; Bằng chứng</h2>
                <div data-testid="evidence-list" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {evidenceItems.length === 0 ? (
                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Chưa có lịch sử hoạt động nào. Khi hoàn thành tác vụ hoặc gộp nhánh, lịch sử sẽ hiển thị tại đây.
                    </div>
                  ) : (
                    evidenceItems.map((ev) => (
                      <div
                        key={ev.evidenceId}
                        data-testid="evidence-row"
                        style={{
                          padding: '10px',
                          background: '#0b1220',
                          border: '1px solid #1e293b',
                          borderRadius: '6px',
                          fontSize: '12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <span>{formatEvidenceSentenceVi(ev)}</span>
                          <span style={{ color: ev.integrityStatus === 'VERIFIED' ? '#4ade80' : '#fbbf24', fontWeight: 600 }}>
                            {ev.integrityStatus === 'VERIFIED' ? 'Đã xác minh' : 'Chờ xác minh'}
                          </span>
                        </div>
                        <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                          Thời gian: {formatLocalTime(ev.timestampUtc)}
                        </div>
                        <details style={{ fontSize: '11px', color: '#94a3b8' }}>
                          <summary style={{ cursor: 'pointer' }}>Chi tiết kỹ thuật</summary>
                          <div style={{ marginTop: '4px' }}>
                            Mã bằng chứng: {ev.evidenceId} | Vai trò: {ev.producedByRole} | Đường dẫn: {ev.executionPath} | Liên kết: {ev.correlationId}
                          </div>
                        </details>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {error ? (
            <div data-testid="boot-error" style={{ color: '#f87171', fontSize: '12px' }}>
              {error}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

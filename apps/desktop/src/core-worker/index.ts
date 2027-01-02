import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuditAndEvidenceStore, GovernanceStorage } from '@governance/core';
import {
  approveWorkspaceRoots,
  loadAllVerifiedWorkspaceApprovals,
  revokeWorkspaceApproval,
} from '@governance/owner-cli';
import type { OrchestratorRunSummary } from '../shared/ipc-schema.ts';
import { DesktopBrokerBridge } from './broker-bridge.ts';
import { ChatRuntime } from './chat-runtime.ts';
import { ConnectionManager } from './connection-manager.ts';
import { TerminalManager } from './conpty-terminal.ts';
import { DesktopStore } from './desktop-store.ts';
import { EventBus } from './event-bus.ts';
import { ExecutionGateway } from './execution-gateway.ts';
import { ExecutorLoop } from './executor-loop.ts';
import { ExtensionsManager } from './extensions-manager.ts';
import { getProjectDiff, listProjectFiles, readProjectFile } from './file-inspector.ts';
import { Orchestrator } from './orchestrator.ts';
import { WorktreeIsolationManager } from './worktree-isolation.ts';

interface WorkerRequest {
  readonly id: string;
  readonly type:
    | 'ping'
    | 'shutdown'
    | 'set-projects-root'
    | 'get-workspace-tree'
    | 'create-root-session'
    | 'create-nested-session'
    | 'fork-session'
    | 'archive-session'
    | 'rename-session'
    | 'pin-session'
    | 'delete-session'
    | 'get-settings'
    | 'update-global-settings'
    | 'save-provider-secret'
    | 'get-project-policy'
    | 'update-project-policy'
    | 'set-session-permission-mode'
    | 'reset-session-permission-mode'
    | 'get-session-messages'
    | 'send-chat-message'
    | 'stop-chat-turn'
    | 'list-registered-providers'
    | 'list-project-files'
    | 'read-project-file'
    | 'get-project-diff'
    | 'gateway-request-action'
    | 'gateway-list-pending-approvals'
    | 'gateway-get-pending-approval'
    | 'gateway-decide-approval'
    | 'gateway-activate-kill-switch'
    | 'gateway-reset-kill-switch'
    | 'gateway-get-status'
    | 'get-session-by-id'
    | 'terminal-create'
    | 'terminal-write'
    | 'terminal-resize'
    | 'terminal-close'
    | 'terminal-list'
    | 'terminal-record-denied'
    | 'cli-audit-event'
    | 'broker-approval-decision'
    | 'orchestrator-run-task'
    | 'orchestrator-list-runs'
    | 'orchestrator-stop'
    | 'worktree-get-pending-merge'
    | 'worktree-approve-merge'
    | 'event-bus-query'
    | 'project-set-mcp-approval'
    | 'connection-get-status'
    | 'connection-start-mcp'
    | 'connection-stop-mcp'
    | 'connection-start-tunnel'
    | 'connection-stop-tunnel'
    | 'connection-set-public-url'
    | 'connection-create-pairing-code'
    | 'connection-revoke-client'
    | 'provider-check-health'
    | 'provider-list-models'
    | 'usage-get-summary'
    | 'session-get-context-status'
    | 'session-compact-history'
    | 'extensions-preview-skill'
    | 'extensions-install-skill'
    | 'extensions-list-skills'
    | 'extensions-toggle-skill'
    | 'extensions-remove-skill'
    | 'extensions-list-mcp-servers'
    | 'extensions-add-mcp-server'
    | 'extensions-remove-mcp-server'
    | 'extensions-discover-mcp-tools'
    | 'extensions-set-tool-permission'
    | 'extensions-call-mcp-tool'
    | 'evidence-list';
  readonly payload?: Record<string, unknown>;
  readonly nonce?: string;
}

const dataDir = process.env.GOVERNANCE_DATA_DIR;
if (!dataDir) {
  throw new Error('GOVERNANCE_DATA_DIR is required in core-worker');
}

const dbPath = path.join(path.resolve(dataDir), 'governance.db');
const storage = new GovernanceStorage(dbPath);
const desktopStore = new DesktopStore(dataDir);
const workerAudit = new AuditAndEvidenceStore(dataDir);
const connectionManager = new ConnectionManager({
  getConfig: () => desktopStore.getConnectionConfig(),
  setConfig: (cfg) => desktopStore.setConnectionConfig(cfg),
});
const eventBus = new EventBus({
  store: desktopStore,
  onBatch: (events) => {
    parentPort?.postMessage({ type: 'event-bus-batch', events });
  },
});
const chatRuntime = new ChatRuntime(desktopStore);
let executionGateway!: ExecutionGateway;
const terminalManager = new TerminalManager(desktopStore, {
  isKillSwitchActive: () => executionGateway?.getStatus().killSwitchActive ?? false,
});
const extensionsManager = new ExtensionsManager({
  store: desktopStore,
  audit: workerAudit,
  isKillSwitchActive: () => executionGateway?.getStatus().killSwitchActive ?? false,
});
executionGateway = new ExecutionGateway(desktopStore, {
  onKillSwitchActivated: () => {
    terminalManager.closeAll();
    extensionsManager.terminateAllStdio();
    void connectionManager.stopTunnel({ byKillSwitch: true });
    return chatRuntime.stopAllTurns();
  },
});
const worktreeManager = new WorktreeIsolationManager({
  dataDir,
  storage,
  audit: workerAudit,
});
const executorLoop = new ExecutorLoop({
  store: desktopStore,
  gateway: executionGateway,
  audit: workerAudit,
  eventBus,
});
const orchestrator = new Orchestrator({
  store: desktopStore,
  gateway: executionGateway,
  worktrees: worktreeManager,
  audit: workerAudit,
  eventBus,
});
const orchestratorRuns = new Map<string, OrchestratorRunSummary>();
const orchestratorControllers = new Map<string, AbortController>();
const pendingBrokerApprovals = new Map<string, (approved: boolean) => void>();

let brokerBridge: DesktopBrokerBridge | null = null;
function getOrCreateBrokerBridge(): DesktopBrokerBridge {
  if (brokerBridge) return brokerBridge;
  brokerBridge = new DesktopBrokerBridge({
    store: desktopStore,
    gateway: executionGateway,
    audit: workerAudit,
    onOwnerApproval: (prompt) => {
      if (!parentPort) return Promise.resolve(false);
      const filePaths =
        prompt.request.type === 'APP_CODE_CHANGE' && Array.isArray(prompt.request.payload.files)
          ? (prompt.request.payload.files as Array<{ path?: unknown }>)
              .map((f) => (typeof f?.path === 'string' ? f.path : ''))
              .filter(Boolean)
          : [];
      return new Promise<boolean>((resolve) => {
        pendingBrokerApprovals.set(prompt.request.requestId, resolve);
        parentPort.postMessage({
          type: 'broker-approval-request',
          requestId: prompt.request.requestId,
          requestType: prompt.request.type,
          projectId: prompt.matchedProjectId,
          projectName: prompt.matchedProjectName,
          filePaths,
          summary: `External MCP ${prompt.request.type} for project ${prompt.matchedProjectName} (${prompt.matchedProjectId})`,
          detail: prompt.diffPreview,
          expiresAtMs: prompt.expiresAtMs,
        });
      });
    },
    onWorkRequestRun: async ({ projectId, sessionId, request }) => {
      const title = typeof request.payload.title === 'string' ? request.payload.title : request.requestId;
      const desc = typeof request.payload.description === 'string' ? request.payload.description : '';
      const resolved = chatRuntime.resolveExecutorAdapter();
      if (!resolved) {
        return {
          ok: false,
          status: 'NO_EXECUTOR_ADAPTER',
          summary: 'NO_EXECUTOR_ADAPTER: No usable Executor model adapter is configured.',
          taskId: '',
        };
      }
      const taskId = `mcp_task_${request.requestId.slice(0, 12)}`;
      const report = await executorLoop.runTask(
        {
          taskId,
          projectId,
          sessionId,
          goal: `${title}\n${desc}`.trim(),
          modelId: resolved.modelId,
        },
        resolved.adapter,
      );
      return {
        ok: report.status === 'COMPLETED',
        status: report.status,
        summary: report.summary,
        evidenceId: report.evidenceId,
        taskId,
      };
    },
  });
  return brokerBridge;
}

if (
  process.env.GOVERNANCE_PROJECTS_ROOT &&
  process.env.GOVERNANCE_PROJECTS_ROOT.trim().length > 0 &&
  !desktopStore.getProjectsRootDir()
) {
  desktopStore.setProjectsRootDir(process.env.GOVERNANCE_PROJECTS_ROOT);
}

function readSqliteUserVersion(): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
    return Number(row?.user_version ?? 0);
  } finally {
    db.close();
  }
}

const initialSchemaVersion = readSqliteUserVersion();

const parentPort = (process as unknown as {
  parentPort?: {
    on(event: 'message', listener: (ev: { data: unknown }) => void): void;
    postMessage(msg: unknown): void;
  };
}).parentPort;

if (!parentPort) {
  throw new Error('core-worker must run inside Electron utilityProcess');
}

parentPort.on('message', (event) => {
  const msg = event.data as Partial<WorkerRequest> | null;
  if (!msg || typeof msg !== 'object') {
    return;
  }
  if (msg.type === 'shutdown') {
    const stopBridge = brokerBridge ? brokerBridge.stop() : Promise.resolve();
    const stopConn = connectionManager.dispose();
    void Promise.allSettled([stopBridge, stopConn]).finally(() => {
      eventBus.dispose();
      terminalManager.closeAll();
      extensionsManager.terminateAllStdio();
      executionGateway.closeAll();
      desktopStore.close();
      storage.close();
      process.exit(0);
    });
    return;
  }

  try {
    if (msg.type === 'ping') {
      const version = readSqliteUserVersion();
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        nonce: msg.nonce ?? '',
        inUtilityProcess: true,
        sqliteSchemaVersion: version,
        dataDir: path.resolve(dataDir),
      });
      return;
    }

    if (msg.type === 'set-projects-root') {
      const rootDir = desktopStore.setProjectsRootDir(String(msg.payload?.projectsRootDir ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, projectsRootDir: rootDir });
      return;
    }

    if (msg.type === 'get-workspace-tree') {
      const tree = desktopStore.getWorkspaceTree();
      try {
        const verified = loadAllVerifiedWorkspaceApprovals(connectionManager.mcpDataDir);
        const approvedSet = new Set<string>(
          verified.map((v) => {
            const p = path.resolve(v.canonicalRootPath);
            return process.platform === 'win32' ? p.toLowerCase() : p;
          }),
        );
        desktopStore.syncMcpApprovedFromCanonicalPaths(approvedSet);
      } catch {
        // Ignore if mcpDataDir has no HMAC key yet
      }
      parentPort.postMessage({ id: msg.id, ...desktopStore.getWorkspaceTree() });
      void tree;
      return;
    }

    if (msg.type === 'create-root-session') {
      const session = desktopStore.createRootSession({
        projectId: String(msg.payload?.projectId ?? ''),
        title: String(msg.payload?.title ?? ''),
        role: (msg.payload?.role as 'ORCHESTRATOR' | 'EXECUTOR') ?? 'ORCHESTRATOR',
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'create-nested-session') {
      const session = desktopStore.createNestedSession({
        parentSessionId: String(msg.payload?.parentSessionId ?? ''),
        title: String(msg.payload?.title ?? ''),
        role: (msg.payload?.role as 'ORCHESTRATOR' | 'EXECUTOR') ?? 'EXECUTOR',
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'fork-session') {
      const session = desktopStore.forkSession({
        sourceSessionId: String(msg.payload?.sourceSessionId ?? ''),
        fromTurnId: typeof msg.payload?.fromTurnId === 'string' ? msg.payload.fromTurnId : undefined,
        title: String(msg.payload?.title ?? ''),
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'archive-session') {
      const session = desktopStore.archiveSession({
        sessionId: String(msg.payload?.sessionId ?? ''),
        archived: Boolean(msg.payload?.archived),
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'rename-session') {
      const session = desktopStore.renameSession({
        sessionId: String(msg.payload?.sessionId ?? ''),
        title: String(msg.payload?.title ?? ''),
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'pin-session') {
      const session = desktopStore.pinSession({
        sessionId: String(msg.payload?.sessionId ?? ''),
        pinned: Boolean(msg.payload?.pinned),
      });
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'delete-session') {
      const res = desktopStore.deleteSession({
        sessionId: String(msg.payload?.sessionId ?? ''),
        ownerApproved: Boolean(msg.payload?.ownerApproved),
      });
      parentPort.postMessage({ id: msg.id, ok: true, ...res });
      return;
    }

    if (msg.type === 'get-settings') {
      parentPort.postMessage({ id: msg.id, ...desktopStore.getSettings() });
      return;
    }

    if (msg.type === 'update-global-settings') {
      const snapshot = desktopStore.updateGlobalSettings({
        globalDefaultPermissionMode: msg.payload?.globalDefaultPermissionMode as
          | 'REVIEW'
          | 'AUTO'
          | 'TURBO'
          | undefined,
        activeProviderId:
          typeof msg.payload?.activeProviderId === 'string' ? msg.payload.activeProviderId : undefined,
        activeModelId:
          typeof msg.payload?.activeModelId === 'string' ? msg.payload.activeModelId : undefined,
        roleBindings: msg.payload?.roleBindings as
          | { ORCHESTRATOR: string; EXECUTOR: string }
          | undefined,
        providerConfigs: msg.payload?.providerConfigs as
          | Record<string, { baseUrl?: string; model?: string }>
          | undefined,
      });
      chatRuntime.refreshApiAdapters();
      parentPort.postMessage({ id: msg.id, ...snapshot });
      return;
    }

    if (msg.type === 'save-provider-secret') {
      const res = desktopStore.saveProviderSecret(
        String(msg.payload?.providerId ?? ''),
        String(msg.payload?.apiKey ?? ''),
      );
      chatRuntime.refreshApiAdapters();
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'get-project-policy') {
      const policy = desktopStore.getProjectPolicy(String(msg.payload?.projectId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, policy });
      return;
    }

    if (msg.type === 'update-project-policy') {
      const policy = desktopStore.updateProjectPolicy({
        projectId: String(msg.payload?.projectId ?? ''),
        permissionMode: (msg.payload?.permissionMode as 'REVIEW' | 'AUTO' | 'TURBO') ?? 'AUTO',
        allowRules: Array.isArray(msg.payload?.allowRules)
          ? (msg.payload.allowRules as string[])
          : [],
        askRules: Array.isArray(msg.payload?.askRules) ? (msg.payload.askRules as string[]) : [],
        denyRules: Array.isArray(msg.payload?.denyRules) ? (msg.payload.denyRules as string[]) : [],
      });
      parentPort.postMessage({ id: msg.id, ok: true, policy });
      return;
    }

    if (msg.type === 'set-session-permission-mode') {
      const session = desktopStore.setSessionPermissionMode(
        String(msg.payload?.sessionId ?? ''),
        (msg.payload?.permissionMode as 'REVIEW' | 'AUTO' | 'TURBO') ?? 'AUTO',
      );
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'reset-session-permission-mode') {
      const session = desktopStore.resetSessionPermissionMode(String(msg.payload?.sessionId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'get-session-messages') {
      const messages = desktopStore.listSessionMessages(String(msg.payload?.sessionId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, messages });
      return;
    }

    if (msg.type === 'list-registered-providers') {
      const providers = chatRuntime.listRegisteredProviders();
      parentPort.postMessage({ id: msg.id, ok: true, providers });
      return;
    }

    if (msg.type === 'send-chat-message') {
      const res = chatRuntime.sendMessage(
        {
          sessionId: String(msg.payload?.sessionId ?? ''),
          prompt: String(msg.payload?.prompt ?? ''),
          providerId:
            typeof msg.payload?.providerId === 'string' ? msg.payload.providerId : undefined,
        },
        (ev) => {
          parentPort.postMessage({ type: 'chat-stream-event', event: ev });
          if (ev.eventType === 'TEXT_DELTA' && ev.delta) {
            eventBus.publish({
              sessionId: ev.sessionId,
              correlationId: ev.messageId,
              sourceRole: 'ORCHESTRATOR',
              eventType: 'CHAT_CHUNK',
              payload: { messageId: ev.messageId, delta: ev.delta },
            });
          } else if (ev.eventType === 'TURN_COMPLETE' || ev.eventType === 'ERROR') {
            eventBus.publish({
              sessionId: ev.sessionId,
              correlationId: ev.messageId,
              sourceRole: 'ORCHESTRATOR',
              eventType: ev.eventType === 'ERROR' ? 'CHAT_ERROR' : 'CHAT_COMPLETE',
              payload: { messageId: ev.messageId, status: ev.status, errorMessage: ev.errorMessage },
            });
          }
        },
      );
      parentPort.postMessage({ id: msg.id, ok: true, ...res });
      return;
    }

    if (msg.type === 'stop-chat-turn') {
      const res = chatRuntime.stopTurn(String(msg.payload?.sessionId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, ...res });
      return;
    }

    if (msg.type === 'list-project-files') {
      const proj = desktopStore.getProjectById(String(msg.payload?.projectId ?? ''));
      if (!proj) {
        throw new Error(`PROJECT_NOT_FOUND: ${String(msg.payload?.projectId ?? '')}`);
      }
      const res = listProjectFiles(
        proj.canonicalPath,
        typeof msg.payload?.relativeDir === 'string' ? msg.payload.relativeDir : undefined,
      );
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'read-project-file') {
      const proj = desktopStore.getProjectById(String(msg.payload?.projectId ?? ''));
      if (!proj) {
        throw new Error(`PROJECT_NOT_FOUND: ${String(msg.payload?.projectId ?? '')}`);
      }
      const res = readProjectFile(proj.canonicalPath, String(msg.payload?.relativePath ?? ''));
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'get-project-diff') {
      const proj = desktopStore.getProjectById(String(msg.payload?.projectId ?? ''));
      if (!proj) {
        throw new Error(`PROJECT_NOT_FOUND: ${String(msg.payload?.projectId ?? '')}`);
      }
      const res = getProjectDiff(
        proj.canonicalPath,
        typeof msg.payload?.relativePath === 'string' ? msg.payload.relativePath : undefined,
      );
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'gateway-request-action') {
      const payload = (msg.payload ?? {}) as Record<string, unknown>;
      void executionGateway
        .requestAction({
          ...(payload as unknown as Parameters<ExecutionGateway['requestAction']>[0]),
          actor: 'RENDERER_IPC',
        })
        .then((res) => parentPort.postMessage({ id: msg.id, ...res }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          parentPort.postMessage({ id: msg.id, ok: false, decision: 'DENY', code: 'GATEWAY_ERROR', message });
        });
      return;
    }

    if (msg.type === 'gateway-list-pending-approvals') {
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        approvals: executionGateway.listPendingApprovals(),
      });
      return;
    }

    if (msg.type === 'gateway-get-pending-approval') {
      const approval = executionGateway.getPendingApproval(String(msg.payload?.approvalId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, approval });
      return;
    }

    if (msg.type === 'get-session-by-id') {
      const session = desktopStore.getSessionById(String(msg.payload?.sessionId ?? ''));
      parentPort.postMessage({ id: msg.id, ok: true, session });
      return;
    }

    if (msg.type === 'terminal-create') {
      void terminalManager
        .createTerminal(
          {
            projectId: String(msg.payload?.projectId ?? ''),
            cwdRelative:
              typeof msg.payload?.cwdRelative === 'string' ? msg.payload.cwdRelative : undefined,
            cols: Number(msg.payload?.cols ?? 100),
            rows: Number(msg.payload?.rows ?? 30),
          },
          (ev) => {
            parentPort.postMessage({ type: 'terminal-event', event: ev });
            if (ev.eventType === 'OUTPUT' && ev.data) {
              eventBus.publish({
                correlationId: ev.terminalId,
                sourceRole: 'TERMINAL',
                eventType: 'TERMINAL_OUTPUT',
                payload: { terminalId: ev.terminalId, text: ev.data },
              });
            } else if (ev.eventType === 'EXITED') {
              eventBus.publish({
                correlationId: ev.terminalId,
                sourceRole: 'TERMINAL',
                eventType: 'TERMINAL_EXITED',
                payload: { terminalId: ev.terminalId, exitCode: ev.exitCode ?? null },
              });
            }
          },
        )
        .then((terminal) => parentPort.postMessage({ id: msg.id, ok: true, terminal }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          parentPort.postMessage({ id: msg.id, ok: false, code: 'TERMINAL_CREATE_ERROR', message });
        });
      return;
    }

    if (msg.type === 'terminal-write') {
      parentPort.postMessage({
        id: msg.id,
        ...terminalManager.write(
          String(msg.payload?.terminalId ?? ''),
          String(msg.payload?.data ?? ''),
        ),
      });
      return;
    }

    if (msg.type === 'terminal-resize') {
      parentPort.postMessage({
        id: msg.id,
        ...terminalManager.resize(
          String(msg.payload?.terminalId ?? ''),
          Number(msg.payload?.cols ?? 100),
          Number(msg.payload?.rows ?? 30),
        ),
      });
      return;
    }

    if (msg.type === 'terminal-close') {
      parentPort.postMessage({
        id: msg.id,
        ...terminalManager.close(String(msg.payload?.terminalId ?? '')),
      });
      return;
    }

    if (msg.type === 'terminal-list') {
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        terminals: terminalManager.listTerminals(),
      });
      return;
    }

    if (msg.type === 'terminal-record-denied') {
      terminalManager.recordDenied({
        operation: String(msg.payload?.operation ?? 'create'),
        projectId: typeof msg.payload?.projectId === 'string' ? msg.payload.projectId : undefined,
        terminalId: typeof msg.payload?.terminalId === 'string' ? msg.payload.terminalId : undefined,
        reason: String(msg.payload?.reason ?? 'DENIED'),
      });
      parentPort.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'broker-approval-decision') {
      const reqId = String(msg.payload?.requestId ?? '');
      const approved = Boolean(msg.payload?.approved);
      const resolver = pendingBrokerApprovals.get(reqId);
      if (resolver) {
        pendingBrokerApprovals.delete(reqId);
        resolver(approved);
      }
      return;
    }

    if (msg.type === 'orchestrator-list-runs') {
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        runs: Array.from(orchestratorRuns.values()).reverse(),
      });
      return;
    }

    if (msg.type === 'orchestrator-stop') {
      const runId = String(msg.payload?.runId ?? '');
      const ctrl = orchestratorControllers.get(runId);
      if (ctrl) {
        ctrl.abort();
        parentPort.postMessage({ id: msg.id, ok: true, stopped: true });
      } else {
        parentPort.postMessage({ id: msg.id, ok: true, stopped: false });
      }
      return;
    }

    if (msg.type === 'orchestrator-run-task') {
      const projectId = String(msg.payload?.projectId ?? '');
      const parentSessionId = String(msg.payload?.parentSessionId ?? '');
      const rawGoals = Array.isArray(msg.payload?.goals)
        ? msg.payload.goals.filter((g): g is string => typeof g === 'string' && g.trim().length > 0).map((g) => g.trim())
        : [];
      const singleGoal = String(msg.payload?.goal ?? '').trim();
      const goalList = rawGoals.length > 0 ? rawGoals : singleGoal ? [singleGoal] : [];
      const goal =
        goalList.length > 1
          ? `[${goalList.length} tác vụ song song] ${goalList.join(' | ')}`
          : goalList[0] ?? '';
      const requestedProviderId =
        typeof msg.payload?.providerId === 'string' ? msg.payload.providerId : undefined;
      const project = desktopStore.getProjectById(projectId);
      if (!project) {
        throw new Error(`PROJECT_NOT_FOUND: ${projectId}`);
      }
      const resolved = chatRuntime.resolveExecutorAdapter(requestedProviderId);
      if (!resolved) {
        parentPort.postMessage({
          id: msg.id,
          ok: false,
          code: 'NO_EXECUTOR_ADAPTER',
          message: 'NO_EXECUTOR_ADAPTER: No usable Executor model adapter is configured.',
        });
        return;
      }
      const runId = `run_${crypto.randomUUID()}`;
      const controller = new AbortController();
      orchestratorControllers.set(runId, controller);

      const initialSummary: OrchestratorRunSummary = {
        runId,
        projectId,
        parentSessionId,
        goal,
        status: 'RUNNING',
        pendingMerges: [],
        evidenceIds: [],
      };
      orchestratorRuns.set(runId, initialSummary);
      parentPort.postMessage({ type: 'orchestrator-event', event: { runId, summary: initialSummary } });
      parentPort.postMessage({ id: msg.id, ok: true, run: initialSummary });

      void orchestrator
        .runDelegatedPlan({
          projectId,
          projectRoot: project.canonicalPath,
          parentSessionId,
          assignments: goalList.map((itemGoal, idx) => ({
            taskId: `task_${runId.slice(4, 10)}_${idx + 1}`,
            goal: itemGoal,
            adapter: resolved.adapter,
            modelId: resolved.modelId,
          })),
          signal: controller.signal,
        })
        .then((res) => {
          const finalSummary: OrchestratorRunSummary = {
            runId,
            projectId,
            parentSessionId,
            goal,
            status: controller.signal.aborted ? 'CANCELLED' : res.status,
            pendingMerges: res.pendingMerges.map((m) => ({
              mergeId: m.mergeId,
              worktreeId: m.worktreeId,
              projectId: m.projectId,
              branchName: m.branchName,
              targetBranch: m.targetBranch,
              diffText: m.diffText,
              filesChanged: m.filesChanged,
              mergeHash: m.mergeHash,
              requiresOwnerApproval: true,
              consumed: m.consumed,
            })),
            evidenceIds: res.evidenceIds,
            orchestratorEvidenceId: res.orchestratorEvidenceId,
          };
          orchestratorRuns.set(runId, finalSummary);
          orchestratorControllers.delete(runId);
          parentPort.postMessage({ type: 'orchestrator-event', event: { runId, summary: finalSummary } });
        })
        .catch((err) => {
          const failedSummary: OrchestratorRunSummary = {
            runId,
            projectId,
            parentSessionId,
            goal,
            status: controller.signal.aborted ? 'CANCELLED' : 'FAILED',
            pendingMerges: [],
            evidenceIds: [],
            error: err instanceof Error ? err.message : String(err),
          };
          orchestratorRuns.set(runId, failedSummary);
          orchestratorControllers.delete(runId);
          parentPort.postMessage({ type: 'orchestrator-event', event: { runId, summary: failedSummary } });
        });
      return;
    }

    if (msg.type === 'worktree-get-pending-merge') {
      const mergeId = String(msg.payload?.mergeId ?? '');
      const review = worktreeManager.getPendingMerge(mergeId);
      parentPort.postMessage({ id: msg.id, ok: true, review });
      return;
    }

    if (msg.type === 'worktree-approve-merge') {
      const mergeId = String(msg.payload?.mergeId ?? '');
      const mergeHash = String(msg.payload?.mergeHash ?? '');
      const ownerApproved = Boolean(msg.payload?.ownerApproved);
      const res = worktreeManager.executeMerge({ mergeId, mergeHash, ownerApproved });
      if (res.ok) {
        for (const [rId, r] of orchestratorRuns.entries()) {
          if (r.pendingMerges.some((m) => m.mergeId === mergeId)) {
            const updated: OrchestratorRunSummary = {
              ...r,
              pendingMerges: r.pendingMerges.map((m) =>
                m.mergeId === mergeId ? { ...m, consumed: true } : m,
              ),
            };
            orchestratorRuns.set(rId, updated);
            parentPort.postMessage({ type: 'orchestrator-event', event: { runId: rId, summary: updated } });
          }
        }
      }
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'cli-audit-event') {
      const approved = Boolean(msg.payload?.approved);
      workerAudit.appendAudit({
        correlationId: `cli_turn_${crypto.randomUUID()}`,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: approved ? 'CLI_AGENT_TURN_APPROVED' : 'CLI_AGENT_TURN_DENIED',
        decision: approved ? 'ALLOW' : 'DENY',
        outcome: approved ? 'OWNER_APPROVED' : 'OWNER_DIALOG_CANCELLED',
        details: {
          sessionId: String(msg.payload?.sessionId ?? ''),
          providerId: String(msg.payload?.providerId ?? ''),
        },
      });
      parentPort.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'gateway-decide-approval') {
      void executionGateway
        .decideApproval({
          approvalId: String(msg.payload?.approvalId ?? ''),
          actionHash: String(msg.payload?.actionHash ?? ''),
          approved: Boolean(msg.payload?.approved),
        })
        .then((res) => parentPort.postMessage({ id: msg.id, ...res }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          parentPort.postMessage({ id: msg.id, ok: false, decision: 'DENY', code: 'GATEWAY_ERROR', message });
        });
      return;
    }

    if (msg.type === 'gateway-activate-kill-switch') {
      parentPort.postMessage({
        id: msg.id,
        ...executionGateway.activateKillSwitch(String(msg.payload?.reason ?? 'OWNER_TRIGGERED')),
      });
      return;
    }

    if (msg.type === 'gateway-reset-kill-switch') {
      parentPort.postMessage({ id: msg.id, ...executionGateway.resetKillSwitch() });
      return;
    }

    if (msg.type === 'project-set-mcp-approval') {
      if (!Boolean(msg.payload?.ownerApproved)) {
        throw new Error('OWNER_APPROVAL_REQUIRED');
      }
      const projectId = String(msg.payload?.projectId ?? '');
      const approved = Boolean(msg.payload?.approved);
      const proj = desktopStore.getProjectById(projectId);
      if (!proj) {
        throw new Error(`PROJECT_NOT_FOUND: ${projectId}`);
      }
      const normProjPath =
        process.platform === 'win32' ? path.resolve(proj.canonicalPath).toLowerCase() : path.resolve(proj.canonicalPath);
      if (approved) {
        const existing = loadAllVerifiedWorkspaceApprovals(connectionManager.mcpDataDir).find((v) => {
          const normV =
            process.platform === 'win32' ? path.resolve(v.canonicalRootPath).toLowerCase() : path.resolve(v.canonicalRootPath);
          return normV === normProjPath;
        });
        const workspaceId = existing?.workspaceId ?? projectId;
        approveWorkspaceRoots(
          {
            dataDir: connectionManager.mcpDataDir,
            workspaceId,
            name: proj.name,
            rootPath: proj.canonicalPath,
            allowedReadRoots: Array.isArray(msg.payload?.allowedReadRoots)
              ? (msg.payload.allowedReadRoots as string[])
              : ['README.md', 'docs', 'reports'],
            allowedDocRoots: Array.isArray(msg.payload?.allowedDocRoots)
              ? (msg.payload.allowedDocRoots as string[])
              : ['docs'],
          },
          { stdinIsTty: true, stdoutIsTty: true },
        );
      } else {
        const verified = loadAllVerifiedWorkspaceApprovals(connectionManager.mcpDataDir);
        for (const v of verified) {
          const normV =
            process.platform === 'win32' ? path.resolve(v.canonicalRootPath).toLowerCase() : path.resolve(v.canonicalRootPath);
          if (normV === normProjPath || v.workspaceId === projectId) {
            revokeWorkspaceApproval(
              { dataDir: connectionManager.mcpDataDir, workspaceId: v.workspaceId },
              { stdinIsTty: true, stdoutIsTty: true },
            );
          }
        }
      }
      const updated = desktopStore.setProjectMcpApproved(projectId, approved);
      parentPort.postMessage({ id: msg.id, ok: true, project: updated });
      return;
    }

    if (msg.type === 'connection-get-status') {
      parentPort.postMessage({ id: msg.id, ...connectionManager.getStatus() });
      return;
    }

    if (msg.type === 'connection-start-mcp') {
      const port = typeof msg.payload?.port === 'number' ? msg.payload.port : 3871;
      void connectionManager
        .startMcp(port)
        .then((status) => parentPort.postMessage({ id: msg.id, ...status }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'MCP_START_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'connection-stop-mcp') {
      void connectionManager
        .stopMcp()
        .then((status) => parentPort.postMessage({ id: msg.id, ...status }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'MCP_STOP_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'connection-start-tunnel') {
      void connectionManager
        .startTunnel()
        .then((status) => parentPort.postMessage({ id: msg.id, ...status }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'TUNNEL_START_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'connection-stop-tunnel') {
      void connectionManager
        .stopTunnel()
        .then((status) => parentPort.postMessage({ id: msg.id, ...status }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'TUNNEL_STOP_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'connection-set-public-url') {
      const rawMode = msg.payload?.mode;
      const mode =
        rawMode === 'CUSTOM_PUBLIC_URL'
          ? 'CUSTOM_PUBLIC_URL'
          : rawMode === 'QUICK_TUNNEL'
            ? 'QUICK_TUNNEL'
            : 'TAILSCALE_FUNNEL';
      const customPublicBaseUrl =
        typeof msg.payload?.customPublicBaseUrl === 'string' ? msg.payload.customPublicBaseUrl : undefined;
      void connectionManager
        .setPublicUrlConfig({ mode, customPublicBaseUrl })
        .then((status) => parentPort.postMessage({ id: msg.id, ...status }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          const code = message.startsWith('INVALID_PUBLIC_BASE_URL:')
            ? 'INVALID_PUBLIC_BASE_URL'
            : 'CONNECTION_CONFIG_ERROR';
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code,
            message: message.replace(/^INVALID_PUBLIC_BASE_URL:\s*/, ''),
          });
        });
      return;
    }

    if (msg.type === 'connection-create-pairing-code') {
      if (!Boolean(msg.payload?.ownerApproved)) {
        throw new Error('OWNER_APPROVAL_REQUIRED');
      }
      parentPort.postMessage({ id: msg.id, ...connectionManager.createOwnerPairingCode() });
      return;
    }

    if (msg.type === 'connection-revoke-client') {
      if (!Boolean(msg.payload?.ownerApproved)) {
        throw new Error('OWNER_APPROVAL_REQUIRED');
      }
      const clientId = String(msg.payload?.clientId ?? '');
      parentPort.postMessage({ id: msg.id, ...connectionManager.revokeClient(clientId) });
      return;
    }

    if (msg.type === 'provider-check-health') {
      const providerId = String(msg.payload?.providerId ?? '');
      void chatRuntime
        .checkProviderHealth(providerId)
        .then((res) => parentPort.postMessage({ id: msg.id, ok: true, ...res }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'PROVIDER_HEALTH_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'provider-list-models') {
      const providerId = String(msg.payload?.providerId ?? '');
      void chatRuntime
        .listProviderModels(providerId)
        .then((res) => parentPort.postMessage({ id: msg.id, ...res }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'PROVIDER_LIST_MODELS_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'usage-get-summary') {
      parentPort.postMessage({ id: msg.id, ...desktopStore.getUsageSummary() });
      return;
    }

    if (msg.type === 'session-get-context-status') {
      const sessionId = String(msg.payload?.sessionId ?? '');
      parentPort.postMessage({ id: msg.id, ...desktopStore.getSessionContextStatus(sessionId) });
      return;
    }

    if (msg.type === 'session-compact-history') {
      const sessionId = String(msg.payload?.sessionId ?? '');
      const mode = msg.payload?.mode === 'SUMMARIZE' ? 'SUMMARIZE' : 'TRIM';
      const keepRecent = Number(msg.payload?.keepRecent ?? 4);
      const res = desktopStore.compactSessionHistory(sessionId, mode, keepRecent);
      parentPort.postMessage({ id: msg.id, ok: true, ...res });
      return;
    }

    if (msg.type === 'extensions-preview-skill') {
      const sourcePath = String(msg.payload?.sourcePath ?? '');
      parentPort.postMessage({ id: msg.id, ...extensionsManager.previewLocalSkill(sourcePath) });
      return;
    }

    if (msg.type === 'extensions-install-skill') {
      const sourcePath = String(msg.payload?.sourcePath ?? '');
      const ownerApproved = Boolean(msg.payload?.ownerApproved);
      const skill = extensionsManager.installLocalSkill({ sourcePath, ownerApproved });
      parentPort.postMessage({ id: msg.id, ok: true, skill });
      return;
    }

    if (msg.type === 'extensions-list-skills') {
      parentPort.postMessage({ id: msg.id, ok: true, skills: extensionsManager.listSkills() });
      return;
    }

    if (msg.type === 'extensions-toggle-skill') {
      const skillId = String(msg.payload?.skillId ?? '');
      const enabled = Boolean(msg.payload?.enabled);
      const skill = extensionsManager.toggleSkill(skillId, enabled);
      parentPort.postMessage({ id: msg.id, ok: true, skill });
      return;
    }

    if (msg.type === 'extensions-remove-skill') {
      const skillId = String(msg.payload?.skillId ?? '');
      parentPort.postMessage({ id: msg.id, ok: true, ...extensionsManager.removeSkill(skillId) });
      return;
    }

    if (msg.type === 'extensions-list-mcp-servers') {
      parentPort.postMessage({ id: msg.id, ok: true, servers: extensionsManager.listMcpServers() });
      return;
    }

    if (msg.type === 'extensions-add-mcp-server') {
      const server = extensionsManager.addMcpServer({
        name: String(msg.payload?.name ?? ''),
        transport: msg.payload?.transport === 'STDIO' ? 'STDIO' : 'HTTP',
        endpointUrl: typeof msg.payload?.endpointUrl === 'string' ? msg.payload.endpointUrl : undefined,
        commandPath: typeof msg.payload?.commandPath === 'string' ? msg.payload.commandPath : undefined,
        args: Array.isArray(msg.payload?.args) ? msg.payload.args.map(String) : [],
        ownerApproved: Boolean(msg.payload?.ownerApproved),
      });
      parentPort.postMessage({ id: msg.id, ok: true, server });
      return;
    }

    if (msg.type === 'extensions-remove-mcp-server') {
      const serverId = String(msg.payload?.serverId ?? '');
      parentPort.postMessage({ id: msg.id, ok: true, ...extensionsManager.removeMcpServer(serverId) });
      return;
    }

    if (msg.type === 'extensions-discover-mcp-tools') {
      const serverId = String(msg.payload?.serverId ?? '');
      const projectId = typeof msg.payload?.projectId === 'string' ? msg.payload.projectId : undefined;
      void extensionsManager
        .discoverMcpTools(serverId, projectId)
        .then((tools) => parentPort.postMessage({ id: msg.id, ok: true, serverId, tools }))
        .catch((err) =>
          parentPort.postMessage({
            id: msg.id,
            ok: false,
            code: 'MCP_DISCOVER_ERROR',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }

    if (msg.type === 'extensions-set-tool-permission') {
      const res = extensionsManager.setExternalToolPermission({
        projectId: String(msg.payload?.projectId ?? ''),
        serverId: String(msg.payload?.serverId ?? ''),
        toolName: String(msg.payload?.toolName ?? ''),
        definitionHash: String(msg.payload?.definitionHash ?? ''),
        decision: msg.payload?.decision === 'ALLOW' ? 'ALLOW' : 'ASK',
        ownerApproved: Boolean(msg.payload?.ownerApproved),
      });
      parentPort.postMessage({ id: msg.id, ...res });
      return;
    }

    if (msg.type === 'extensions-call-mcp-tool') {
      void extensionsManager
        .callExternalMcpTool({
          projectId: String(msg.payload?.projectId ?? ''),
          serverId: String(msg.payload?.serverId ?? ''),
          toolName: String(msg.payload?.toolName ?? ''),
          arguments:
            msg.payload?.arguments && typeof msg.payload.arguments === 'object'
              ? (msg.payload.arguments as Record<string, unknown>)
              : {},
          ownerApproved: Boolean(msg.payload?.ownerApproved),
        })
        .then((res) => parentPort.postMessage({ id: msg.id, ...res }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          const code = message.split(':')[0] || 'EXTERNAL_MCP_CALL_ERROR';
          parentPort.postMessage({ id: msg.id, ok: false, code, message });
        });
      return;
    }

    if (msg.type === 'evidence-list') {
      const limit = Math.min(Math.max(Number(msg.payload?.limit ?? 50), 1), 200);
      const evDir = path.join(path.resolve(dataDir), 'evidence');
      const items: Array<Record<string, unknown>> = [];
      if (fs.existsSync(evDir)) {
        const files = fs
          .readdirSync(evDir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => path.join(evDir, f));
        files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        for (const f of files.slice(0, limit)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
            items.push(parsed);
          } catch {
            // Skip unreadable
          }
        }
      }
      parentPort.postMessage({ id: msg.id, ok: true, evidence: items });
      return;
    }

    if (msg.type === 'event-bus-query') {
      const events = eventBus.query({
        query: typeof msg.payload?.query === 'string' ? msg.payload.query : undefined,
        sessionId: typeof msg.payload?.sessionId === 'string' ? msg.payload.sessionId : undefined,
        parentSessionId:
          typeof msg.payload?.parentSessionId === 'string' ? msg.payload.parentSessionId : undefined,
        eventType: typeof msg.payload?.eventType === 'string' ? msg.payload.eventType : undefined,
        sinceSeq: typeof msg.payload?.sinceSeq === 'number' ? msg.payload.sinceSeq : undefined,
        limit: typeof msg.payload?.limit === 'number' ? msg.payload.limit : 200,
      });
      parentPort.postMessage({ id: msg.id, ok: true, events });
      return;
    }

    if (msg.type === 'gateway-get-status') {
      parentPort.postMessage({ id: msg.id, ...executionGateway.getStatus() });
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = message.split(':')[0] || 'CORE_WORKER_ERROR';
    parentPort.postMessage({ id: msg.id, ok: false, code, message });
  }
});

void (async () => {
  await chatRuntime.registerTestFakeAdapterIfEnabled();
  parentPort.postMessage({
    type: 'ready',
    ok: true,
    inUtilityProcess: true,
    sqliteSchemaVersion: initialSchemaVersion,
    dataDir: path.resolve(dataDir),
    projectsRootDir: desktopStore.getProjectsRootDir(),
  });
  void getOrCreateBrokerBridge().start(0);
})();

process.on('SIGTERM', () => {
  const stopBridge = brokerBridge ? brokerBridge.stop() : Promise.resolve();
  const stopConn = connectionManager.dispose();
  void Promise.allSettled([stopBridge, stopConn]).finally(() => {
    eventBus.dispose();
    terminalManager.closeAll();
    extensionsManager.terminateAllStdio();
    executionGateway.closeAll();
    desktopStore.close();
    storage.close();
    process.exit(0);
  });
});

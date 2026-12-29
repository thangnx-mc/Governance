import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuditAndEvidenceStore, GovernanceStorage } from '@governance/core';
import { ChatRuntime } from './chat-runtime.ts';
import { TerminalManager } from './conpty-terminal.ts';
import { DesktopStore } from './desktop-store.ts';
import { ExecutionGateway } from './execution-gateway.ts';
import { getProjectDiff, listProjectFiles, readProjectFile } from './file-inspector.ts';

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
    | 'cli-audit-event';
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
const chatRuntime = new ChatRuntime(desktopStore);
let executionGateway!: ExecutionGateway;
const terminalManager = new TerminalManager(desktopStore, {
  isKillSwitchActive: () => executionGateway?.getStatus().killSwitchActive ?? false,
});
executionGateway = new ExecutionGateway(desktopStore, {
  onKillSwitchActivated: () => {
    terminalManager.closeAll();
    return chatRuntime.stopAllTurns();
  },
});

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
    terminalManager.closeAll();
    executionGateway.closeAll();
    desktopStore.close();
    storage.close();
    process.exit(0);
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
      parentPort.postMessage({ id: msg.id, ...desktopStore.getWorkspaceTree() });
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
      });
      parentPort.postMessage({ id: msg.id, ...snapshot });
      return;
    }

    if (msg.type === 'save-provider-secret') {
      const res = desktopStore.saveProviderSecret(
        String(msg.payload?.providerId ?? ''),
        String(msg.payload?.apiKey ?? ''),
      );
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

parentPort.postMessage({
  type: 'ready',
  ok: true,
  inUtilityProcess: true,
  sqliteSchemaVersion: initialSchemaVersion,
  dataDir: path.resolve(dataDir),
  projectsRootDir: desktopStore.getProjectsRootDir(),
});

process.on('SIGTERM', () => {
  terminalManager.closeAll();
  executionGateway.closeAll();
  desktopStore.close();
  storage.close();
  process.exit(0);
});

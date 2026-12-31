import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, utilityProcess, type UtilityProcess } from 'electron';
import type { z } from 'zod';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import {
  ArchiveSessionRequestSchema,
  ConnectionRevokeClientRequestSchema,
  ConnectionSetPublicUrlRequestSchema,
  ConnectionStartMcpRequestSchema,
  CreateNestedSessionRequestSchema,
  CreateRootSessionRequestSchema,
  EventBusQueryRequestSchema,
  EvidenceListRequestSchema,
  ForkSessionRequestSchema,
  GatewayActivateKillSwitchRequestSchema,
  GatewayDecideApprovalRequestSchema,
  GatewayRequestActionSchema,
  GetProjectDiffRequestSchema,
  GetProjectPolicyRequestSchema,
  GetSessionMessagesRequestSchema,
  IPC_CHANNELS,
  ListProjectFilesRequestSchema,
  OrchestratorRunTaskRequestSchema,
  OrchestratorStopRequestSchema,
  PingCoreRequestSchema,
  ProjectSetMcpApprovalRequestSchema,
  ProviderCheckHealthRequestSchema,
  ReadProjectFileRequestSchema,
  ResetSessionPermissionModeRequestSchema,
  SaveProviderSecretRequestSchema,
  SendChatMessageRequestSchema,
  SetProjectsRootRequestSchema,
  SetSessionPermissionModeRequestSchema,
  StopChatTurnRequestSchema,
  TerminalCloseRequestSchema,
  TerminalCreateRequestSchema,
  TerminalResizeRequestSchema,
  TerminalWriteRequestSchema,
  UpdateGlobalSettingsRequestSchema,
  UpdateProjectPolicyRequestSchema,
  WorktreeApproveMergeRequestSchema,
  type AppStateResponse,
  type IpcErrorResponse,
  type PendingApprovalSummary,
  type PermissionMode,
  type PingCoreResponse,
  type ProjectPolicyRecord,
  type SessionRecord,
  type SettingsSnapshot,
} from '../shared/ipc-schema.ts';

const MODE_RANK: Record<PermissionMode, number> = {
  REVIEW: 0,
  AUTO: 1,
  TURBO: 2,
};

async function confirmNativeDialog(title: string, message: string, detail: string): Promise<boolean> {
  const opts = {
    type: 'warning' as const,
    buttons: ['Confirm', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title,
    message,
    detail,
  };
  const res = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, opts)
    : await dialog.showMessageBox(opts);
  return res.response === 0;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..', '..');

const resolvedDataDir = path.resolve(
  process.env.GOVERNANCE_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Governance', 'app-data'),
);
fs.mkdirSync(resolvedDataDir, { recursive: true });

let projectsRootDir: string | null = null;
if (process.env.GOVERNANCE_PROJECTS_ROOT && process.env.GOVERNANCE_PROJECTS_ROOT.trim().length > 0) {
  const candidate = path.resolve(process.env.GOVERNANCE_PROJECTS_ROOT);
  assertDataDirOutsideProjectsRoot(resolvedDataDir, candidate);
  projectsRootDir = candidate;
}

let worker: UtilityProcess | null = null;
let mainWindow: BrowserWindow | null = null;
let coreReady = false;
let sqliteSchemaVersion: number | null = null;

const pendingRequests = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: NodeJS.Timeout }
>();

let readyResolve: (() => void) | null = null;
let readyReject: ((err: Error) => void) | null = null;
const readyPromise = new Promise<void>((resolve, reject) => {
  readyResolve = resolve;
  readyReject = reject;
});

function startCoreWorker(): void {
  const workerEntry = path.join(APP_ROOT, 'dist', 'core-worker', 'index.js');
  const child = utilityProcess.fork(workerEntry, [], {
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: resolvedDataDir,
      GOVERNANCE_IS_PACKAGED: app.isPackaged ? '1' : '0',
    },
    serviceName: 'governance-core-worker',
    stdio: 'pipe',
  });
  worker = child;

  child.stderr?.on('data', (chunk: Buffer) => {
    console.error('[core-worker stderr]', chunk.toString('utf8'));
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    console.log('[core-worker stdout]', chunk.toString('utf8'));
  });

  child.on('message', (raw: unknown) => {
    const msg = raw as Record<string, unknown> | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      coreReady = Boolean(msg.ok);
      sqliteSchemaVersion = typeof msg.sqliteSchemaVersion === 'number' ? msg.sqliteSchemaVersion : null;
      if (typeof msg.projectsRootDir === 'string') {
        projectsRootDir = msg.projectsRootDir;
      }
      readyResolve?.();
      readyResolve = null;
      readyReject = null;
      return;
    }
    if (msg.type === 'chat-stream-event') {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.CHAT_STREAM_EVENT, msg.event);
        }
      }
      return;
    }
    if (msg.type === 'terminal-event') {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.TERMINAL_EVENT, msg.event);
        }
      }
      return;
    }
    if (msg.type === 'orchestrator-event') {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.ORCHESTRATOR_EVENT, msg.event);
        }
      }
      return;
    }
    if (msg.type === 'event-bus-batch') {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.EVENT_BUS_BATCH, msg.events);
        }
      }
      return;
    }
    if (msg.type === 'broker-approval-request') {
      const requestId = String(msg.requestId ?? '');
      const summary = String(msg.summary ?? 'Approve external MCP request?');
      const expiresAtMs =
        typeof msg.expiresAtMs === 'number' && Number.isFinite(msg.expiresAtMs)
          ? msg.expiresAtMs
          : null;
      const baseDetail = String(msg.detail ?? '');
      const detail =
        expiresAtMs !== null
          ? `${baseDetail}\n\nHạn chờ duyệt: ${new Date(expiresAtMs).toLocaleTimeString('vi-VN')}`
          : baseDetail;
      void confirmNativeDialog('Confirm External MCP Request', summary, detail)
        .then(async (approved) => {
          if (approved && expiresAtMs !== null && Date.now() > expiresAtMs) {
            worker?.postMessage({
              type: 'broker-approval-decision',
              payload: { requestId, approved: false },
            });
            const expiredOpts = {
              type: 'warning' as const,
              buttons: ['OK'],
              defaultId: 0,
              noLink: true,
              title: 'Yêu cầu đã hết hạn',
              message: 'Yêu cầu đã hết hạn chờ duyệt và không được thực thi.',
              detail: `Mã yêu cầu: ${requestId}`,
            };
            if (mainWindow && !mainWindow.isDestroyed()) {
              await dialog.showMessageBox(mainWindow, expiredOpts);
            } else {
              await dialog.showMessageBox(expiredOpts);
            }
            return;
          }
          worker?.postMessage({
            type: 'broker-approval-decision',
            payload: { requestId, approved },
          });
        })
        .catch(() => {
          worker?.postMessage({
            type: 'broker-approval-decision',
            payload: { requestId, approved: false },
          });
        });
      return;
    }
    const id = typeof msg.id === 'string' ? msg.id : '';
    const pending = pendingRequests.get(id);
    if (pending) {
      pendingRequests.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(msg);
    }
  });

  child.on('exit', (code) => {
    coreReady = false;
    if (readyReject) {
      readyReject(new Error(`CORE_WORKER_EXITED_EARLY: code=${String(code)}`));
      readyReject = null;
      readyResolve = null;
    }
    for (const [id, pending] of pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CORE_WORKER_EXITED'));
      pendingRequests.delete(id);
    }
  });
}

async function callCoreWorker<T>(
  type: string,
  extra: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<T> {
  await readyPromise;
  if (!worker) {
    throw new Error('CORE_WORKER_NOT_RUNNING');
  }
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error('CORE_WORKER_TIMEOUT'));
    }, timeoutMs);
    pendingRequests.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    worker!.postMessage({ id, type, ...extra });
  });
}

function handleValidatedWorkerIpc<TInput>(
  channel: string,
  schema: z.ZodType<TInput>,
  workerType: string,
): void {
  ipcMain.handle(channel, async (_event, rawReq: unknown): Promise<unknown> => {
    const parsed = schema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      return await callCoreWorker(workerType, { payload: parsed.data as Record<string, unknown> });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_APP_STATE, async (): Promise<AppStateResponse> => {
    await readyPromise;
    return {
      ok: true,
      dataDir: resolvedDataDir,
      projectsRootDir,
      coreReady,
      sqliteSchemaVersion,
      security: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    };
  });

  ipcMain.handle(
    IPC_CHANNELS.PING_CORE,
    async (_event, rawReq: unknown): Promise<PingCoreResponse | IpcErrorResponse> => {
      const parsed = PingCoreRequestSchema.safeParse(rawReq);
      if (!parsed.success) {
        return {
          ok: false,
          code: 'INVALID_IPC_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        };
      }
      try {
        return await callCoreWorker<PingCoreResponse>('ping', { nonce: parsed.data.nonce });
      } catch (err) {
        return {
          ok: false,
          code: 'CORE_WORKER_ERROR',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SET_PROJECTS_ROOT,
    async (_event, rawReq: unknown): Promise<{ ok: true; projectsRootDir: string } | IpcErrorResponse> => {
      const parsed = SetProjectsRootRequestSchema.safeParse(rawReq);
      if (!parsed.success) {
        return {
          ok: false,
          code: 'INVALID_IPC_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        };
      }
      const candidate = path.resolve(parsed.data.projectsRootDir);
      try {
        assertDataDirOutsideProjectsRoot(resolvedDataDir, candidate);
        const res = await callCoreWorker<{ ok: true; projectsRootDir: string } | IpcErrorResponse>(
          'set-projects-root',
          { payload: { projectsRootDir: candidate } },
        );
        if (res.ok) {
          projectsRootDir = res.projectsRootDir;
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = msg.split(':')[0] || 'INVALID_PROJECTS_ROOT';
        return { ok: false, code, message: msg };
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.GET_WORKSPACE_TREE, async () => {
    try {
      return await callCoreWorker('get-workspace-tree');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(IPC_CHANNELS.CREATE_ROOT_SESSION, CreateRootSessionRequestSchema, 'create-root-session');
  handleValidatedWorkerIpc(
    IPC_CHANNELS.CREATE_NESTED_SESSION,
    CreateNestedSessionRequestSchema,
    'create-nested-session',
  );
  handleValidatedWorkerIpc(IPC_CHANNELS.FORK_SESSION, ForkSessionRequestSchema, 'fork-session');
  handleValidatedWorkerIpc(IPC_CHANNELS.ARCHIVE_SESSION, ArchiveSessionRequestSchema, 'archive-session');
  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, async () => {
    try {
      return await callCoreWorker('get-settings');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.UPDATE_GLOBAL_SETTINGS, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Settings updates must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = UpdateGlobalSettingsRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      if (parsed.data.globalDefaultPermissionMode) {
        const current = await callCoreWorker<SettingsSnapshot>('get-settings');
        if (
          MODE_RANK[parsed.data.globalDefaultPermissionMode] >
          MODE_RANK[current.globalDefaultPermissionMode]
        ) {
          const confirmed = await confirmNativeDialog(
            'Confirm Global Permission Loosening',
            `Loosen Global Default permission mode from ${current.globalDefaultPermissionMode} to ${parsed.data.globalDefaultPermissionMode}?`,
            `Current: ${current.globalDefaultPermissionMode}\nRequested: ${parsed.data.globalDefaultPermissionMode}`,
          );
          if (!confirmed) {
            return {
              ok: false,
              code: 'OWNER_DIALOG_CANCELLED',
              message: 'Owner cancelled native confirmation dialog',
            } satisfies IpcErrorResponse;
          }
        }
      }
      return await callCoreWorker('update-global-settings', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.SAVE_PROVIDER_SECRET,
    SaveProviderSecretRequestSchema,
    'save-provider-secret',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GET_PROJECT_POLICY,
    GetProjectPolicyRequestSchema,
    'get-project-policy',
  );
  ipcMain.handle(IPC_CHANNELS.UPDATE_PROJECT_POLICY, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Policy updates must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = UpdateProjectPolicyRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const currentRes = await callCoreWorker<{ ok: true; policy: ProjectPolicyRecord } | IpcErrorResponse>(
        'get-project-policy',
        { payload: { projectId: parsed.data.projectId } },
      );
      if (!currentRes.ok) {
        return currentRes;
      }
      const prev = currentRes.policy;
      const next = parsed.data;
      const prevAllow = new Set(prev.allowRules);
      const nextDeny = new Set(next.denyRules);
      const nextAsk = new Set(next.askRules);
      const modeLoosened = MODE_RANK[next.permissionMode] > MODE_RANK[prev.permissionMode];
      const addedAllow = next.allowRules.some((r) => !prevAllow.has(r));
      const removedDeny = prev.denyRules.some((r) => !nextDeny.has(r));
      const removedAsk = prev.askRules.some((r) => !nextAsk.has(r));
      if (modeLoosened || addedAllow || removedDeny || removedAsk) {
        const confirmed = await confirmNativeDialog(
          'Confirm Project Policy Loosening',
          `Loosen security policy for project ${next.projectId}?`,
          [
            `Mode: ${prev.permissionMode} -> ${next.permissionMode}`,
            `Allow rules: ${JSON.stringify(prev.allowRules)} -> ${JSON.stringify(next.allowRules)}`,
            `Ask rules: ${JSON.stringify(prev.askRules)} -> ${JSON.stringify(next.askRules)}`,
            `Deny rules: ${JSON.stringify(prev.denyRules)} -> ${JSON.stringify(next.denyRules)}`,
          ].join('\n'),
        );
        if (!confirmed) {
          return {
            ok: false,
            code: 'OWNER_DIALOG_CANCELLED',
            message: 'Owner cancelled native confirmation dialog',
          } satisfies IpcErrorResponse;
        }
      }
      return await callCoreWorker('update-project-policy', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.SET_SESSION_PERMISSION_MODE, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Session mode updates must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = SetSessionPermissionModeRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const cur = await callCoreWorker<{ ok: true; session: SessionRecord | null }>('get-session-by-id', {
        payload: { sessionId: parsed.data.sessionId },
      });
      if (
        cur.session &&
        MODE_RANK[parsed.data.permissionMode] > MODE_RANK[cur.session.permissionMode]
      ) {
        const confirmed = await confirmNativeDialog(
          'Confirm Session Permission Loosening',
          `Loosen session ${parsed.data.sessionId} permission mode from ${cur.session.permissionMode} to ${parsed.data.permissionMode}?`,
          `Current: ${cur.session.permissionMode}\nRequested: ${parsed.data.permissionMode}`,
        );
        if (!confirmed) {
          return {
            ok: false,
            code: 'OWNER_DIALOG_CANCELLED',
            message: 'Owner cancelled native confirmation dialog',
          } satisfies IpcErrorResponse;
        }
      }
      return await callCoreWorker('set-session-permission-mode', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.RESET_SESSION_PERMISSION_MODE, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Session mode reset must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = ResetSessionPermissionModeRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const [cur, settings] = await Promise.all([
        callCoreWorker<{ ok: true; session: SessionRecord | null }>('get-session-by-id', {
          payload: { sessionId: parsed.data.sessionId },
        }),
        callCoreWorker<SettingsSnapshot>('get-settings'),
      ]);
      if (
        cur.session &&
        MODE_RANK[settings.globalDefaultPermissionMode] > MODE_RANK[cur.session.permissionMode]
      ) {
        const confirmed = await confirmNativeDialog(
          'Confirm Session Permission Reset',
          `Reset session ${parsed.data.sessionId} from ${cur.session.permissionMode} to Global Default (${settings.globalDefaultPermissionMode})?`,
          `Current: ${cur.session.permissionMode}\nGlobal Default: ${settings.globalDefaultPermissionMode}`,
        );
        if (!confirmed) {
          return {
            ok: false,
            code: 'OWNER_DIALOG_CANCELLED',
            message: 'Owner cancelled native confirmation dialog',
          } satisfies IpcErrorResponse;
        }
      }
      return await callCoreWorker('reset-session-permission-mode', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GET_SESSION_MESSAGES,
    GetSessionMessagesRequestSchema,
    'get-session-messages',
  );
  ipcMain.handle(IPC_CHANNELS.SEND_CHAT_MESSAGE, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Chat message must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = SendChatMessageRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const [settings, providersRes] = await Promise.all([
        callCoreWorker<SettingsSnapshot>('get-settings'),
        callCoreWorker<{
          ok: true;
          providers: Array<{ adapterId: string; displayName: string; kind: string }>;
        }>('list-registered-providers'),
      ]);
      const effectiveProviderId =
        parsed.data.providerId ??
        (process.env.GOVERNANCE_DEFAULT_PROVIDER === 'fake' ? 'fake' : settings.activeProviderId);
      const provider = providersRes.providers.find((p) => p.adapterId === effectiveProviderId);

      if (provider?.kind === 'CLI') {
        const confirmed = await confirmNativeDialog(
          'Confirm CLI Agent Turn (NOT a Sandbox)',
          `Allow CLI agent (${provider.displayName}) to run a plan/advisory turn?`,
          'WARNING: Git worktree and --sandbox are NOT a security sandbox. CLI agent runs with --mode plan --sandbox --disable-slash-commands in isolated app dataDir and is restricted to planning/advisory only (never Executor).',
        );
        await callCoreWorker('cli-audit-event', {
          payload: {
            sessionId: parsed.data.sessionId,
            providerId: effectiveProviderId,
            approved: confirmed,
          },
        }).catch(() => {});
        if (!confirmed) {
          return {
            ok: false,
            code: 'OWNER_DIALOG_CANCELLED',
            message: 'Owner cancelled CLI agent confirmation dialog',
          } satisfies IpcErrorResponse;
        }
      }

      return await callCoreWorker('send-chat-message', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.STOP_CHAT_TURN,
    StopChatTurnRequestSchema,
    'stop-chat-turn',
  );
  ipcMain.handle(IPC_CHANNELS.LIST_REGISTERED_PROVIDERS, async () => {
    try {
      return await callCoreWorker('list-registered-providers');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.LIST_PROJECT_FILES,
    ListProjectFilesRequestSchema,
    'list-project-files',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.READ_PROJECT_FILE,
    ReadProjectFileRequestSchema,
    'read-project-file',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GET_PROJECT_DIFF,
    GetProjectDiffRequestSchema,
    'get-project-diff',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GATEWAY_REQUEST_ACTION,
    GatewayRequestActionSchema,
    'gateway-request-action',
  );
  ipcMain.handle(IPC_CHANNELS.GATEWAY_LIST_PENDING_APPROVALS, async () => {
    try {
      return await callCoreWorker('gateway-list-pending-approvals');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.GATEWAY_DECIDE_APPROVAL, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_APPROVAL_SENDER',
        message: 'Approval decisions must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = GatewayDecideApprovalRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      if (parsed.data.approved) {
        const pendingRes = await callCoreWorker<{ ok: true; approval: PendingApprovalSummary | null }>(
          'gateway-get-pending-approval',
          { payload: { approvalId: parsed.data.approvalId } },
        );
        if (pendingRes.approval && pendingRes.approval.actionHash === parsed.data.actionHash) {
          const confirmed = await confirmNativeDialog(
            'Confirm Action Execution',
            `Approve ${pendingRes.approval.kind} (${pendingRes.approval.summary})?`,
            `Action Hash: ${pendingRes.approval.actionHash}\n${pendingRes.approval.detail}`,
          );
          if (!confirmed) {
            return {
              ok: false,
              code: 'OWNER_DIALOG_CANCELLED',
              message: 'Owner cancelled native confirmation dialog',
            } satisfies IpcErrorResponse;
          }
        }
      }
      return await callCoreWorker('gateway-decide-approval', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GATEWAY_ACTIVATE_KILL_SWITCH,
    GatewayActivateKillSwitchRequestSchema,
    'gateway-activate-kill-switch',
  );
  ipcMain.handle(IPC_CHANNELS.GATEWAY_RESET_KILL_SWITCH, async (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Kill Switch reset must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    try {
      const confirmed = await confirmNativeDialog(
        'Confirm Kill Switch Reset',
        'Reset Kill Switch and re-enable Execution Gateway?',
        'This will allow subsequent policy-evaluated actions to run again.',
      );
      if (!confirmed) {
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner cancelled native confirmation dialog',
        } satisfies IpcErrorResponse;
      }
      return await callCoreWorker('gateway-reset-kill-switch');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.GATEWAY_GET_STATUS, async () => {
    try {
      return await callCoreWorker('gateway-get-status');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.TERMINAL_CREATE, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Terminal creation must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = TerminalCreateRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const gwStatus = await callCoreWorker<{ ok: true; killSwitchActive: boolean }>('gateway-get-status');
      if (gwStatus.killSwitchActive) {
        await callCoreWorker('terminal-record-denied', {
          payload: {
            operation: 'create',
            projectId: parsed.data.projectId,
            reason: 'KILL_SWITCH_ACTIVE',
          },
        }).catch(() => {});
        return {
          ok: false,
          code: 'KILL_SWITCH_ACTIVE',
          message: 'Terminal creation blocked while Kill Switch is active',
        } satisfies IpcErrorResponse;
      }
      const confirmed = await confirmNativeDialog(
        'Confirm Interactive Terminal',
        `Start supervised ConPTY terminal (cmd.exe) for project ${parsed.data.projectId}?`,
        `Project: ${parsed.data.projectId}\nCwd: ${parsed.data.cwdRelative || '<project root>'}\nSize: ${parsed.data.cols}x${parsed.data.rows}`,
      );
      if (!confirmed) {
        await callCoreWorker('terminal-record-denied', {
          payload: {
            operation: 'create',
            projectId: parsed.data.projectId,
            reason: 'OWNER_DIALOG_CANCELLED',
          },
        }).catch(() => {});
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner cancelled native confirmation dialog',
        } satisfies IpcErrorResponse;
      }
      return await callCoreWorker('terminal-create', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(IPC_CHANNELS.TERMINAL_WRITE, TerminalWriteRequestSchema, 'terminal-write');
  handleValidatedWorkerIpc(IPC_CHANNELS.TERMINAL_RESIZE, TerminalResizeRequestSchema, 'terminal-resize');
  handleValidatedWorkerIpc(IPC_CHANNELS.TERMINAL_CLOSE, TerminalCloseRequestSchema, 'terminal-close');
  ipcMain.handle(IPC_CHANNELS.TERMINAL_LIST, async () => {
    try {
      return await callCoreWorker('terminal-list');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.ORCHESTRATOR_RUN_TASK,
    OrchestratorRunTaskRequestSchema,
    'orchestrator-run-task',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.ORCHESTRATOR_STOP,
    OrchestratorStopRequestSchema,
    'orchestrator-stop',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.EVENT_BUS_QUERY,
    EventBusQueryRequestSchema,
    'event-bus-query',
  );
  ipcMain.handle(IPC_CHANNELS.ORCHESTRATOR_LIST_RUNS, async () => {
    try {
      return await callCoreWorker('orchestrator-list-runs');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.WORKTREE_APPROVE_MERGE, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Worktree merge must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = WorktreeApproveMergeRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const pendingRes = await callCoreWorker<{
        ok: true;
        review: {
          mergeId: string;
          branchName: string;
          targetBranch: string;
          diffText: string;
          filesChanged: string[];
          mergeHash: string;
        } | null;
      }>('worktree-get-pending-merge', { payload: { mergeId: parsed.data.mergeId } });
      if (!pendingRes.review) {
        return {
          ok: false,
          code: 'MERGE_REVIEW_NOT_FOUND',
          message: `Pending merge review not found: ${parsed.data.mergeId}`,
        } satisfies IpcErrorResponse;
      }
      const r = pendingRes.review;
      const confirmed = await confirmNativeDialog(
        'Confirm Worktree Merge to Main Branch',
        `Merge ${r.branchName} into ${r.targetBranch}?`,
        `Files: ${r.filesChanged.join(', ') || '(none)'}\n\nDiff:\n${r.diffText}`,
      );
      if (!confirmed) {
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner cancelled worktree merge dialog',
        } satisfies IpcErrorResponse;
      }
      return await callCoreWorker('worktree-approve-merge', {
        payload: {
          mergeId: parsed.data.mergeId,
          mergeHash: parsed.data.mergeHash,
          ownerApproved: true,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.PICK_PROJECTS_ROOT, async (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Projects Root picker must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn thư mục tổng chứa các dự án',
      properties: ['openDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Đã hủy chọn thư mục tổng',
      } satisfies IpcErrorResponse;
    }
    const candidate = path.resolve(picked.filePaths[0]!);
    try {
      assertDataDirOutsideProjectsRoot(resolvedDataDir, candidate);
      const res = await callCoreWorker<{ ok: true; projectsRootDir: string } | IpcErrorResponse>(
        'set-projects-root',
        { payload: { projectsRootDir: candidate } },
      );
      if (res.ok) {
        projectsRootDir = res.projectsRootDir;
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        code: 'DATA_DIR_OVERLAP_REJECTED',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_SET_MCP_APPROVAL, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'MCP approval must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = ProjectSetMcpApprovalRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    const actionLabel = parsed.data.approved ? 'Duyệt quyền truy cập MCP' : 'Thu hồi quyền truy cập MCP';
    const confirmed = await confirmNativeDialog(
      actionLabel,
      `${actionLabel} cho project ${parsed.data.projectId}?`,
      parsed.data.approved
        ? `Project: ${parsed.data.projectId}\nRead roots: ${(parsed.data.allowedReadRoots ?? ['README.md', 'docs', 'reports']).join(', ')}\nDoc roots: ${(parsed.data.allowedDocRoots ?? ['docs']).join(', ')}`
        : `Project: ${parsed.data.projectId}\nMCP server sẽ không còn quyền truy cập project này.`,
    );
    if (!confirmed) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Owner đã hủy hộp thoại xác nhận',
      } satisfies IpcErrorResponse;
    }
    try {
      return await callCoreWorker('project-set-mcp-approval', {
        payload: { ...parsed.data, ownerApproved: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONNECTION_GET_STATUS, async () => {
    try {
      return await callCoreWorker('connection-get-status');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.CONNECTION_START_MCP,
    ConnectionStartMcpRequestSchema,
    'connection-start-mcp',
  );

  ipcMain.handle(IPC_CHANNELS.CONNECTION_STOP_MCP, async () => {
    try {
      return await callCoreWorker('connection-stop-mcp');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONNECTION_START_TUNNEL, async () => {
    try {
      return await callCoreWorker('connection-start-tunnel', {}, 30_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONNECTION_STOP_TUNNEL, async () => {
    try {
      return await callCoreWorker('connection-stop-tunnel');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.CONNECTION_SET_PUBLIC_URL,
    ConnectionSetPublicUrlRequestSchema,
    'connection-set-public-url',
  );

  ipcMain.handle(IPC_CHANNELS.CONNECTION_CREATE_PAIRING_CODE, async (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Pairing code generation must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const confirmed = await confirmNativeDialog(
      'Tạo mã ghép nối MCP',
      'Tạo mã ghép nối OAuth dùng một lần (hết hạn sau 5 phút)?',
      'Chỉ cấp mã này cho client AI bên ngoài mà bạn tin cậy (ví dụ ChatGPT Web).',
    );
    if (!confirmed) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Owner đã hủy tạo mã ghép nối',
      } satisfies IpcErrorResponse;
    }
    try {
      return await callCoreWorker('connection-create-pairing-code', {
        payload: { ownerApproved: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONNECTION_REVOKE_CLIENT, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        code: 'UNTRUSTED_SENDER',
        message: 'Client revocation must originate from the trusted primary window',
      } satisfies IpcErrorResponse;
    }
    const parsed = ConnectionRevokeClientRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    const confirmed = await confirmNativeDialog(
      'Thu hồi quyền Client MCP',
      `Thu hồi token và ngắt quyền của client ${parsed.data.clientId}?`,
      `Client ID: ${parsed.data.clientId}`,
    );
    if (!confirmed) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Owner đã hủy thu hồi client',
      } satisfies IpcErrorResponse;
    }
    try {
      return await callCoreWorker('connection-revoke-client', {
        payload: { ...parsed.data, ownerApproved: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('INVALID_PROVIDER_MODEL_PAIR:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_MODEL_PAIR',
          message: msg.replace(/^INVALID_PROVIDER_MODEL_PAIR:\s*/, ''),
        } satisfies IpcErrorResponse;
      }
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: msg,
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.PROVIDER_CHECK_HEALTH,
    ProviderCheckHealthRequestSchema,
    'provider-check-health',
  );

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EVIDENCE_LIST,
    EvidenceListRequestSchema,
    'evidence-list',
  );
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(APP_ROOT, 'preload', 'preload.cjs');
  const rendererHtml = path.join(APP_ROOT, 'dist', 'renderer', 'index.html');
  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    show: process.env.GOVERNANCE_HEADLESS !== '1',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  void win.loadFile(rendererHtml);
  mainWindow = win;
  return win;
}

app.whenReady().then(() => {
  startCoreWorker();
  registerIpcHandlers();
  createMainWindow();
});

app.on('before-quit', () => {
  if (worker) {
    try {
      worker.postMessage({ type: 'shutdown' });
    } catch {
      // Ignore if already closed.
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

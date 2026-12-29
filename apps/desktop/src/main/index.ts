import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, utilityProcess, type UtilityProcess } from 'electron';
import type { z } from 'zod';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import {
  ArchiveSessionRequestSchema,
  CreateNestedSessionRequestSchema,
  CreateRootSessionRequestSchema,
  ForkSessionRequestSchema,
  GatewayActivateKillSwitchRequestSchema,
  GatewayDecideApprovalRequestSchema,
  GatewayRequestActionSchema,
  GetProjectDiffRequestSchema,
  GetProjectPolicyRequestSchema,
  GetSessionMessagesRequestSchema,
  IPC_CHANNELS,
  ListProjectFilesRequestSchema,
  PingCoreRequestSchema,
  ReadProjectFileRequestSchema,
  ResetSessionPermissionModeRequestSchema,
  SaveProviderSecretRequestSchema,
  SendChatMessageRequestSchema,
  SetProjectsRootRequestSchema,
  SetSessionPermissionModeRequestSchema,
  StopChatTurnRequestSchema,
  UpdateGlobalSettingsRequestSchema,
  UpdateProjectPolicyRequestSchema,
  type AppStateResponse,
  type IpcErrorResponse,
  type PingCoreResponse,
} from '../shared/ipc-schema.ts';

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
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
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
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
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
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.UPDATE_GLOBAL_SETTINGS,
    UpdateGlobalSettingsRequestSchema,
    'update-global-settings',
  );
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
  handleValidatedWorkerIpc(
    IPC_CHANNELS.UPDATE_PROJECT_POLICY,
    UpdateProjectPolicyRequestSchema,
    'update-project-policy',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.SET_SESSION_PERMISSION_MODE,
    SetSessionPermissionModeRequestSchema,
    'set-session-permission-mode',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.RESET_SESSION_PERMISSION_MODE,
    ResetSessionPermissionModeRequestSchema,
    'reset-session-permission-mode',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GET_SESSION_MESSAGES,
    GetSessionMessagesRequestSchema,
    'get-session-messages',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.SEND_CHAT_MESSAGE,
    SendChatMessageRequestSchema,
    'send-chat-message',
  );
  handleValidatedWorkerIpc(
    IPC_CHANNELS.STOP_CHAT_TURN,
    StopChatTurnRequestSchema,
    'stop-chat-turn',
  );
  ipcMain.handle(IPC_CHANNELS.LIST_REGISTERED_PROVIDERS, async () => {
    try {
      return await callCoreWorker('list-registered-providers');
    } catch (err) {
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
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
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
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
      return await callCoreWorker('gateway-decide-approval', {
        payload: parsed.data as Record<string, unknown>,
      });
    } catch (err) {
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });
  handleValidatedWorkerIpc(
    IPC_CHANNELS.GATEWAY_ACTIVATE_KILL_SWITCH,
    GatewayActivateKillSwitchRequestSchema,
    'gateway-activate-kill-switch',
  );
  ipcMain.handle(IPC_CHANNELS.GATEWAY_RESET_KILL_SWITCH, async () => {
    try {
      return await callCoreWorker('gateway-reset-kill-switch');
    } catch (err) {
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });
  ipcMain.handle(IPC_CHANNELS.GATEWAY_GET_STATUS, async () => {
    try {
      return await callCoreWorker('gateway-get-status');
    } catch (err) {
      return {
        ok: false,
        code: 'CORE_WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });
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

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess, type UtilityProcess } from 'electron';
import type { z } from 'zod';
import {
  buildAddMcpServerDialogOptions,
  buildBrokerApprovalDialogOptions,
  buildCliAgentTurnDialogOptions,
  buildCreatePairingCodeDialogOptions,
  buildDeleteSessionDialogOptions,
  buildExternalMcpToolAllowDialogOptions,
  buildExternalMcpToolCallDialogOptions,
  buildGatewayActionDialogOptions,
  buildGlobalPermissionLoosenDialogOptions,
  buildInstallSkillDialogOptions,
  buildKillSwitchResetDialogOptions,
  buildOpenExternalUrlDialogOptions,
  buildProjectMcpApprovalDialogOptions,
  buildProjectPolicyLoosenDialogOptions,
  buildProviderBaseUrlChangeDialogOptions,
  buildRevokeClientDialogOptions,
  buildSessionPermissionLoosenDialogOptions,
  buildSessionPermissionResetDialogOptions,
  buildTerminalCreateDialogOptions,
  buildWorktreeMergeDialogOptions,
  type NativeApprovalDialogOptions,
} from '../shared/approval-dialogs.ts';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  extractBaseUrlHost,
  validateProviderBaseUrl,
} from '../shared/provider-validation.ts';
import {
  ArchiveSessionRequestSchema,
  ConnectionRevokeClientRequestSchema,
  ConnectionSetPublicUrlRequestSchema,
  ConnectionStartMcpRequestSchema,
  CreateNestedSessionRequestSchema,
  CreateRootSessionRequestSchema,
  DeleteSessionRequestSchema,
  EventBusQueryRequestSchema,
  EvidenceListRequestSchema,
  ExtensionAddMcpServerRequestSchema,
  ExtensionCallMcpToolRequestSchema,
  ExtensionDiscoverMcpToolsRequestSchema,
  ExtensionRemoveMcpServerRequestSchema,
  ExtensionRemoveSkillRequestSchema,
  ExtensionSetToolPermissionRequestSchema,
  ExtensionSkillPathRequestSchema,
  ExtensionToggleSkillRequestSchema,
  ForkSessionRequestSchema,
  GatewayActivateKillSwitchRequestSchema,
  GatewayDecideApprovalRequestSchema,
  GatewayRequestActionSchema,
  GetProjectDiffRequestSchema,
  GetProjectPolicyRequestSchema,
  GetSessionMessagesRequestSchema,
  IPC_CHANNELS,
  ListProjectFilesRequestSchema,
  OpenExternalUrlRequestSchema,
  OrchestratorRunTaskRequestSchema,
  OrchestratorStopRequestSchema,
  PingCoreRequestSchema,
  ProjectSetMcpApprovalRequestSchema,
  PinSessionRequestSchema,
  ProviderCheckHealthRequestSchema,
  ProviderListModelsRequestSchema,
  ReadProjectFileRequestSchema,
  RenameSessionRequestSchema,
  ResetSessionPermissionModeRequestSchema,
  SaveProviderSecretRequestSchema,
  SendChatMessageRequestSchema,
  SessionCompactHistoryRequestSchema,
  SessionGetContextStatusRequestSchema,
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

async function confirmNativeDialog(opts: NativeApprovalDialogOptions): Promise<boolean> {
  const safeOpts: NativeApprovalDialogOptions = {
    ...opts,
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const res = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, safeOpts as unknown as Electron.MessageBoxOptions)
    : await dialog.showMessageBox(safeOpts as unknown as Electron.MessageBoxOptions);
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
      const requestType = msg.requestType === 'WORK_REQUEST' ? 'WORK_REQUEST' : 'APP_CODE_CHANGE';
      const projectId = String(msg.projectId ?? '');
      const projectName = String(msg.projectName ?? projectId);
      const filePaths = Array.isArray(msg.filePaths)
        ? msg.filePaths.filter((p): p is string => typeof p === 'string')
        : [];
      const expiresAtMs =
        typeof msg.expiresAtMs === 'number' && Number.isFinite(msg.expiresAtMs)
          ? msg.expiresAtMs
          : null;
      const baseDetail = String(msg.detail ?? '');
      const dialogOpts = buildBrokerApprovalDialogOptions({
        requestType,
        projectId,
        projectName,
        filePaths,
        diffPreview: baseDetail,
        expiresAtMs,
      });
      void confirmNativeDialog(dialogOpts)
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
  handleValidatedWorkerIpc(IPC_CHANNELS.RENAME_SESSION, RenameSessionRequestSchema, 'rename-session');
  handleValidatedWorkerIpc(IPC_CHANNELS.PIN_SESSION, PinSessionRequestSchema, 'pin-session');

  ipcMain.handle(IPC_CHANNELS.DELETE_SESSION, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: 'UNTRUSTED_SENDER', message: 'Untrusted sender' } satisfies IpcErrorResponse;
    }
    const parsed = DeleteSessionRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const sessRes = await callCoreWorker<{ ok: true; session: { title?: string } | null }>(
        'get-session-by-id',
        { payload: { sessionId: parsed.data.sessionId } },
      );
      const title = sessRes.session?.title ?? parsed.data.sessionId;
      const confirmed = await confirmNativeDialog(
        buildDeleteSessionDialogOptions({ sessionId: parsed.data.sessionId, title }),
      );
      if (!confirmed) {
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner đã huỷ xoá hội thoại.',
        } satisfies IpcErrorResponse;
      }
      return await callCoreWorker('delete-session', {
        payload: { sessionId: parsed.data.sessionId, ownerApproved: true },
      });
    } catch (err) {
      return {
        ok: false,
        code: 'DELETE_SESSION_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });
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
      const current =
        parsed.data.globalDefaultPermissionMode || parsed.data.providerConfigs
          ? await callCoreWorker<SettingsSnapshot>('get-settings')
          : null;

      if (parsed.data.providerConfigs && current) {
        for (const pid of ['openai-compatible', 'gemini', 'anthropic', 'mcp-client'] as const) {
          const nextUrlRaw = parsed.data.providerConfigs[pid]?.baseUrl;
          if (nextUrlRaw === undefined) continue;
          const nextUrl = nextUrlRaw.trim();
          if (!nextUrl) continue;
          const urlCheck = validateProviderBaseUrl(nextUrl);
          if (!urlCheck.ok) {
            return {
              ok: false,
              code: urlCheck.code,
              message: urlCheck.message,
            } satisfies IpcErrorResponse;
          }
          const prevUrl =
            current.providerConfigs[pid]?.baseUrl?.trim() ||
            DEFAULT_BASE_URLS_BY_PROVIDER[pid] ||
            '';
          const prevHost = extractBaseUrlHost(prevUrl);
          const nextHost = urlCheck.host;
          if (nextHost && nextHost !== prevHost) {
            const confirmed = await confirmNativeDialog(
              buildProviderBaseUrlChangeDialogOptions({
                providerId: pid,
                previousBaseUrl: prevUrl,
                nextBaseUrl: nextUrl,
                nextHost,
              }),
            );
            if (!confirmed) {
              return {
                ok: false,
                code: 'OWNER_DIALOG_CANCELLED',
                message: 'Owner cancelled provider host change dialog',
              } satisfies IpcErrorResponse;
            }
          }
        }
      }

      if (parsed.data.globalDefaultPermissionMode && current) {
        if (
          MODE_RANK[parsed.data.globalDefaultPermissionMode] >
          MODE_RANK[current.globalDefaultPermissionMode]
        ) {
          const confirmed = await confirmNativeDialog(
            buildGlobalPermissionLoosenDialogOptions({
              currentMode: current.globalDefaultPermissionMode,
              requestedMode: parsed.data.globalDefaultPermissionMode,
            }),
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
      if (msg.startsWith('INVALID_PROVIDER_BASE_URL:')) {
        return {
          ok: false,
          code: 'INVALID_PROVIDER_BASE_URL',
          message: msg.replace(/^INVALID_PROVIDER_BASE_URL:\s*/, ''),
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
          buildProjectPolicyLoosenDialogOptions({
            projectId: next.projectId,
            prevMode: prev.permissionMode,
            nextMode: next.permissionMode,
            prevAllow: prev.allowRules,
            nextAllow: next.allowRules,
            prevAsk: prev.askRules,
            nextAsk: next.askRules,
            prevDeny: prev.denyRules,
            nextDeny: next.denyRules,
          }),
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
          buildSessionPermissionLoosenDialogOptions({
            sessionId: parsed.data.sessionId,
            currentMode: cur.session.permissionMode,
            requestedMode: parsed.data.permissionMode,
          }),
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
          buildSessionPermissionResetDialogOptions({
            sessionId: parsed.data.sessionId,
            currentMode: cur.session.permissionMode,
            globalDefaultMode: settings.globalDefaultPermissionMode,
          }),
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
          buildCliAgentTurnDialogOptions({ displayName: provider.displayName }),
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
            buildGatewayActionDialogOptions({
              kind: pendingRes.approval.kind === 'WRITE_FILE' ? 'WRITE_FILE' : 'RUN_COMMAND',
              projectId: pendingRes.approval.projectId,
              summary: pendingRes.approval.summary,
              actionHash: pendingRes.approval.actionHash,
              detail: pendingRes.approval.detail,
            }),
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
      const confirmed = await confirmNativeDialog(buildKillSwitchResetDialogOptions());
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
        buildTerminalCreateDialogOptions({
          projectId: parsed.data.projectId,
          cwdRelative: parsed.data.cwdRelative,
          cols: parsed.data.cols,
          rows: parsed.data.rows,
        }),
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
        buildWorktreeMergeDialogOptions({
          branchName: r.branchName,
          targetBranch: r.targetBranch,
          filesChanged: r.filesChanged,
          diffText: r.diffText,
        }),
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
    const confirmed = await confirmNativeDialog(
      buildProjectMcpApprovalDialogOptions({
        projectId: parsed.data.projectId,
        approved: parsed.data.approved,
        allowedReadRoots: parsed.data.allowedReadRoots,
        allowedDocRoots: parsed.data.allowedDocRoots,
      }),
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
    const confirmed = await confirmNativeDialog(buildCreatePairingCodeDialogOptions());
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
      buildRevokeClientDialogOptions({ clientId: parsed.data.clientId }),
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
    IPC_CHANNELS.PROVIDER_LIST_MODELS,
    ProviderListModelsRequestSchema,
    'provider-list-models',
  );

  ipcMain.handle(IPC_CHANNELS.USAGE_GET_SUMMARY, async () => {
    try {
      return await callCoreWorker('usage-get-summary');
    } catch (err) {
      return {
        ok: false,
        code: 'USAGE_SUMMARY_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.SESSION_GET_CONTEXT_STATUS,
    SessionGetContextStatusRequestSchema,
    'session-get-context-status',
  );

  handleValidatedWorkerIpc(
    IPC_CHANNELS.SESSION_COMPACT_HISTORY,
    SessionCompactHistoryRequestSchema,
    'session-compact-history',
  );

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_PICK_SKILL_DIR, async () => {
    if (!mainWindow) {
      return { ok: false, code: 'WINDOW_NOT_READY', message: 'Main window is not ready' } satisfies IpcErrorResponse;
    }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn thư mục chứa SKILL.md',
      properties: ['openDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: false, code: 'PICK_CANCELLED', message: 'Đã huỷ chọn thư mục skill' } satisfies IpcErrorResponse;
    }
    return { ok: true, sourcePath: picked.filePaths[0]! };
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EXTENSIONS_PREVIEW_SKILL,
    ExtensionSkillPathRequestSchema,
    'extensions-preview-skill',
  );

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_INSTALL_SKILL, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: 'UNTRUSTED_SENDER', message: 'Untrusted sender' } satisfies IpcErrorResponse;
    }
    const parsed = ExtensionSkillPathRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const preview = await callCoreWorker<{
        ok: true;
        name: string;
        sourcePath: string;
        hasScripts: boolean;
        scriptFiles: string[];
      }>('extensions-preview-skill', { payload: parsed.data });
      const confirmed = await confirmNativeDialog(
        buildInstallSkillDialogOptions({
          name: preview.name,
          sourcePath: preview.sourcePath,
          hasScripts: preview.hasScripts,
          scriptFiles: preview.scriptFiles,
        }),
      );
      if (!confirmed) {
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner đã từ chối cài đặt Skill.',
        } satisfies IpcErrorResponse;
      }
      return await callCoreWorker('extensions-install-skill', {
        payload: { sourcePath: parsed.data.sourcePath, ownerApproved: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: msg.split(':')[0] || 'INSTALL_SKILL_ERROR', message: msg } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_LIST_SKILLS, async () => {
    try {
      return await callCoreWorker('extensions-list-skills');
    } catch (err) {
      return {
        ok: false,
        code: 'LIST_SKILLS_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EXTENSIONS_TOGGLE_SKILL,
    ExtensionToggleSkillRequestSchema,
    'extensions-toggle-skill',
  );

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EXTENSIONS_REMOVE_SKILL,
    ExtensionRemoveSkillRequestSchema,
    'extensions-remove-skill',
  );

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_LIST_MCP_SERVERS, async () => {
    try {
      return await callCoreWorker('extensions-list-mcp-servers');
    } catch (err) {
      return {
        ok: false,
        code: 'LIST_MCP_SERVERS_ERROR',
        message: err instanceof Error ? err.message : String(err),
      } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_ADD_MCP_SERVER, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: 'UNTRUSTED_SENDER', message: 'Untrusted sender' } satisfies IpcErrorResponse;
    }
    const parsed = ExtensionAddMcpServerRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    const targetLabel =
      parsed.data.transport === 'HTTP'
        ? parsed.data.endpointUrl || ''
        : `${parsed.data.commandPath || ''} ${parsed.data.args.join(' ')}`.trim();
    const confirmed = await confirmNativeDialog(
      buildAddMcpServerDialogOptions({
        name: parsed.data.name,
        transport: parsed.data.transport,
        targetLabel,
      }),
    );
    if (!confirmed) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Owner đã từ chối thêm MCP Server.',
      } satisfies IpcErrorResponse;
    }
    try {
      return await callCoreWorker('extensions-add-mcp-server', {
        payload: { ...parsed.data, ownerApproved: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: msg.split(':')[0] || 'ADD_MCP_SERVER_ERROR', message: msg } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EXTENSIONS_REMOVE_MCP_SERVER,
    ExtensionRemoveMcpServerRequestSchema,
    'extensions-remove-mcp-server',
  );

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EXTENSIONS_DISCOVER_MCP_TOOLS,
    ExtensionDiscoverMcpToolsRequestSchema,
    'extensions-discover-mcp-tools',
  );

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_SET_TOOL_PERMISSION, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: 'UNTRUSTED_SENDER', message: 'Untrusted sender' } satisfies IpcErrorResponse;
    }
    const parsed = ExtensionSetToolPermissionRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    let ownerApproved = false;
    if (parsed.data.decision === 'ALLOW') {
      const confirmed = await confirmNativeDialog(
        buildExternalMcpToolAllowDialogOptions({
          projectId: parsed.data.projectId,
          serverName: parsed.data.serverId,
          toolName: parsed.data.toolName,
          untrustedDescription: parsed.data.untrustedDescription ?? '',
          definitionHash: parsed.data.definitionHash,
        }),
      );
      if (!confirmed) {
        return {
          ok: false,
          code: 'OWNER_DIALOG_CANCELLED',
          message: 'Owner đã từ chối cấp quyền cho tool MCP.',
        } satisfies IpcErrorResponse;
      }
      ownerApproved = true;
    }
    try {
      return await callCoreWorker('extensions-set-tool-permission', {
        payload: { ...parsed.data, ownerApproved },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: msg.split(':')[0] || 'SET_TOOL_PERM_ERROR', message: msg } satisfies IpcErrorResponse;
    }
  });

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_CALL_MCP_TOOL, async (event, rawReq: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: 'UNTRUSTED_SENDER', message: 'Untrusted sender' } satisfies IpcErrorResponse;
    }
    const parsed = ExtensionCallMcpToolRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    try {
      const first = await callCoreWorker<{
        ok: boolean;
        code?: string;
        serverName?: string;
        toolName?: string;
        untrustedDescription?: string;
      }>('extensions-call-mcp-tool', {
        payload: { ...parsed.data, ownerApproved: false },
      });
      if (!first.ok && first.code === 'APPROVAL_REQUIRED') {
        const confirmed = await confirmNativeDialog(
          buildExternalMcpToolCallDialogOptions({
            projectId: parsed.data.projectId,
            serverName: first.serverName ?? parsed.data.serverId,
            toolName: parsed.data.toolName,
            untrustedDescription: first.untrustedDescription ?? '',
            argsPreview: JSON.stringify(parsed.data.arguments, null, 2).slice(0, 800),
          }),
        );
        if (!confirmed) {
          return {
            ok: false,
            code: 'OWNER_DIALOG_CANCELLED',
            message: 'Owner đã từ chối chạy tool MCP.',
          } satisfies IpcErrorResponse;
        }
        return await callCoreWorker('extensions-call-mcp-tool', {
          payload: { ...parsed.data, ownerApproved: true },
        });
      }
      return first;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: msg.split(':')[0] || 'CALL_MCP_TOOL_ERROR', message: msg } satisfies IpcErrorResponse;
    }
  });

  handleValidatedWorkerIpc(
    IPC_CHANNELS.EVIDENCE_LIST,
    EvidenceListRequestSchema,
    'evidence-list',
  );

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL_URL, async (_event, rawReq: unknown) => {
    const parsed = OpenExternalUrlRequestSchema.safeParse(rawReq);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_IPC_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      } satisfies IpcErrorResponse;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(parsed.data.url);
    } catch {
      return {
        ok: false,
        code: 'UNSAFE_EXTERNAL_URL',
        message: 'Liên kết không hợp lệ.',
      } satisfies IpcErrorResponse;
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return {
        ok: false,
        code: 'UNSAFE_EXTERNAL_URL',
        message: 'Chỉ cho phép liên kết http/https.',
      } satisfies IpcErrorResponse;
    }
    const confirmed = await confirmNativeDialog(
      buildOpenExternalUrlDialogOptions({ url: parsedUrl.toString() }),
    );
    if (!confirmed) {
      return {
        ok: false,
        code: 'OWNER_DIALOG_CANCELLED',
        message: 'Đã huỷ mở liên kết ngoài.',
      } satisfies IpcErrorResponse;
    }
    await shell.openExternal(parsedUrl.toString());
    return { ok: true, opened: true };
  });
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(APP_ROOT, 'preload', 'preload.cjs');
  const rendererHtml = path.join(APP_ROOT, 'dist', 'renderer', 'index.html');
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    autoHideMenuBar: true,
    show: process.env.GOVERNANCE_HEADLESS !== '1',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
    }
  });
  void win.loadFile(rendererHtml);
  mainWindow = win;
  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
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

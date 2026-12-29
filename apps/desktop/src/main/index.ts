import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, utilityProcess, type UtilityProcess } from 'electron';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import {
  IPC_CHANNELS,
  PingCoreRequestSchema,
  SetProjectsRootRequestSchema,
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
let coreReady = false;
let sqliteSchemaVersion: number | null = null;

const pendingRequests = new Map<
  string,
  { resolve: (value: PingCoreResponse) => void; reject: (reason: Error) => void; timer: NodeJS.Timeout }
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
      readyResolve?.();
      readyResolve = null;
      return;
    }
    const id = typeof msg.id === 'string' ? msg.id : '';
    const pending = pendingRequests.get(id);
    if (pending) {
      pendingRequests.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(msg as unknown as PingCoreResponse);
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

async function pingCoreWorker(nonce: string): Promise<PingCoreResponse> {
  await readyPromise;
  if (!worker) {
    throw new Error('CORE_WORKER_NOT_RUNNING');
  }
  const id = crypto.randomUUID();
  return new Promise<PingCoreResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error('CORE_WORKER_TIMEOUT'));
    }, 5000);
    pendingRequests.set(id, { resolve, reject, timer });
    worker!.postMessage({ id, type: 'ping', nonce });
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
        return await pingCoreWorker(parsed.data.nonce);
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
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = msg.split(':')[0] || 'INVALID_PROJECTS_ROOT';
        return { ok: false, code, message: msg };
      }
      projectsRootDir = candidate;
      return { ok: true, projectsRootDir };
    },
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

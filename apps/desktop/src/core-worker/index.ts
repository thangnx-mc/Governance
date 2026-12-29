import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GovernanceStorage } from '@governance/core';
import { DesktopStore } from './desktop-store.ts';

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
    | 'archive-session';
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
  desktopStore.close();
  storage.close();
  process.exit(0);
});

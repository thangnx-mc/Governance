import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GovernanceStorage } from '@governance/core';

interface WorkerRequest {
  readonly id: string;
  readonly type: 'ping' | 'shutdown';
  readonly nonce?: string;
}

const dataDir = process.env.GOVERNANCE_DATA_DIR;
if (!dataDir) {
  throw new Error('GOVERNANCE_DATA_DIR is required in core-worker');
}

const dbPath = path.join(path.resolve(dataDir), 'governance.db');
const storage = new GovernanceStorage(dbPath);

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
    storage.close();
    process.exit(0);
  }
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
  }
});

parentPort.postMessage({
  type: 'ready',
  ok: true,
  inUtilityProcess: true,
  sqliteSchemaVersion: initialSchemaVersion,
  dataDir: path.resolve(dataDir),
});

process.on('SIGTERM', () => {
  storage.close();
  process.exit(0);
});

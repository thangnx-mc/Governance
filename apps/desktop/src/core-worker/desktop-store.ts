import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import type { ProjectRecord, SessionRecord, WorkspaceTreeResponse } from '../shared/ipc-schema.ts';

export const DESKTOP_SCHEMA_VERSION = 1;

function normalizeCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * SQLite WAL persistence for Desktop Projects Root, discovered projects,
 * and root/nested/forked/archived session trees.
 */
export class DesktopStore {
  readonly db: DatabaseSync;
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const dbPath = path.join(this.dataDir, 'desktop.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    try {
      this.#migrate();
    } catch (err) {
      try {
        this.db.close();
      } catch {
        // ignore close errors
      }
      throw err;
    }
  }

  #migrate(): void {
    const row = this.db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
    const currentVersion = Number(row?.user_version ?? 0);
    if (currentVersion > DESKTOP_SCHEMA_VERSION) {
      throw new Error(`UNSUPPORTED_DESKTOP_SCHEMA_VERSION: ${currentVersion}`);
    }
    if (currentVersion < 1) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS app_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS projects (
            project_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            canonical_path TEXT NOT NULL UNIQUE,
            mcp_approved INTEGER NOT NULL DEFAULT 0,
            created_at_utc TEXT NOT NULL,
            updated_at_utc TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS sessions (
            session_id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(project_id),
            parent_session_id TEXT,
            root_session_id TEXT NOT NULL,
            forked_from_session_id TEXT,
            forked_from_turn_id TEXT,
            title TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('ORCHESTRATOR', 'EXECUTOR')),
            archived INTEGER NOT NULL DEFAULT 0,
            created_at_utc TEXT NOT NULL,
            updated_at_utc TEXT NOT NULL
          );

          PRAGMA user_version = 1;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  }

  getProjectsRootDir(): string | null {
    const row = this.db
      .prepare('SELECT value FROM app_config WHERE key = ?')
      .get('projects_root_dir') as { value: string } | undefined;
    return row ? row.value : null;
  }

  setProjectsRootDir(rootDir: string): string {
    const resolved = path.resolve(rootDir);
    assertDataDirOutsideProjectsRoot(this.dataDir, resolved);
    this.db
      .prepare(
        `INSERT INTO app_config (key, value) VALUES ('projects_root_dir', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(resolved);
    return resolved;
  }

  scanProjectsRoot(): ProjectRecord[] {
    const rootDir = this.getProjectsRootDir();
    if (rootDir && fs.existsSync(rootDir)) {
      const rootStat = fs.lstatSync(rootDir);
      if (rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
        const canonicalRoot = fs.realpathSync(rootDir);
        const normRoot = normalizeCompare(canonicalRoot);
        const entries = fs.readdirSync(canonicalRoot, { withFileTypes: true });
        const now = new Date().toISOString();

        for (const entry of entries) {
          if (entry.name.startsWith('.')) {
            continue;
          }
          if (entry.isSymbolicLink()) {
            continue;
          }
          const fullPath = path.join(canonicalRoot, entry.name);
          let st: fs.Stats;
          try {
            st = fs.lstatSync(fullPath);
          } catch {
            continue;
          }
          if (!st.isDirectory() || st.isSymbolicLink()) {
            continue;
          }
          const realChild = fs.realpathSync(fullPath);
          if (normalizeCompare(realChild) === normRoot) {
            continue;
          }
          const projectId = `proj_${crypto
            .createHash('sha256')
            .update(normalizeCompare(realChild))
            .digest('hex')
            .slice(0, 12)}`;
          this.db
            .prepare(
              `INSERT INTO projects (project_id, name, canonical_path, mcp_approved, created_at_utc, updated_at_utc)
               VALUES (?, ?, ?, 0, ?, ?)
               ON CONFLICT(canonical_path) DO UPDATE SET
                 name = excluded.name,
                 updated_at_utc = excluded.updated_at_utc`,
            )
            .run(projectId, entry.name, realChild, now, now);
        }
      }
    }

    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY name ASC, created_at_utc ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      projectId: String(r.project_id),
      name: String(r.name),
      canonicalPath: String(r.canonical_path),
      mcpApproved: Number(r.mcp_approved) === 1,
      createdAtUtc: String(r.created_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    }));
  }

  #getSessionRow(sessionId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  #mapSessionRow(r: Record<string, unknown>): SessionRecord {
    return {
      sessionId: String(r.session_id),
      projectId: String(r.project_id),
      parentSessionId: r.parent_session_id ? String(r.parent_session_id) : null,
      rootSessionId: String(r.root_session_id),
      forkedFromSessionId: r.forked_from_session_id ? String(r.forked_from_session_id) : null,
      forkedFromTurnId: r.forked_from_turn_id ? String(r.forked_from_turn_id) : null,
      title: String(r.title),
      role: String(r.role) as 'ORCHESTRATOR' | 'EXECUTOR',
      archived: Number(r.archived) === 1,
      createdAtUtc: String(r.created_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    };
  }

  createRootSession(input: {
    projectId: string;
    title: string;
    role: 'ORCHESTRATOR' | 'EXECUTOR';
  }): SessionRecord {
    const proj = this.db
      .prepare('SELECT project_id FROM projects WHERE project_id = ?')
      .get(input.projectId) as { project_id: string } | undefined;
    if (!proj) {
      throw new Error(`PROJECT_NOT_FOUND: ${input.projectId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, NULL, ?, NULL, NULL, ?, ?, 0, ?, ?)`,
      )
      .run(sessionId, input.projectId, sessionId, input.title, input.role, now, now);
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  createNestedSession(input: {
    parentSessionId: string;
    title: string;
    role: 'ORCHESTRATOR' | 'EXECUTOR';
  }): SessionRecord {
    const parent = this.#getSessionRow(input.parentSessionId);
    if (!parent) {
      throw new Error(`PARENT_SESSION_NOT_FOUND: ${input.parentSessionId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, 0, ?, ?)`,
      )
      .run(
        sessionId,
        String(parent.project_id),
        input.parentSessionId,
        String(parent.root_session_id),
        input.title,
        input.role,
        now,
        now,
      );
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  forkSession(input: {
    sourceSessionId: string;
    fromTurnId?: string;
    title: string;
  }): SessionRecord {
    const source = this.#getSessionRow(input.sourceSessionId);
    if (!source) {
      throw new Error(`SOURCE_SESSION_NOT_FOUND: ${input.sourceSessionId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        sessionId,
        String(source.project_id),
        source.parent_session_id ? String(source.parent_session_id) : null,
        String(source.root_session_id),
        input.sourceSessionId,
        input.fromTurnId ?? null,
        input.title,
        String(source.role),
        now,
        now,
      );
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  archiveSession(input: { sessionId: string; archived: boolean }): SessionRecord {
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET archived = ?, updated_at_utc = ? WHERE session_id = ?')
      .run(input.archived ? 1 : 0, now, input.sessionId);
    return this.#mapSessionRow(this.#getSessionRow(input.sessionId)!);
  }

  getWorkspaceTree(): WorkspaceTreeResponse {
    const projects = this.scanProjectsRoot();
    const sessionRows = this.db
      .prepare('SELECT * FROM sessions ORDER BY created_at_utc ASC')
      .all() as Array<Record<string, unknown>>;
    return {
      ok: true,
      projectsRootDir: this.getProjectsRootDir(),
      projects,
      sessions: sessionRows.map((r) => this.#mapSessionRow(r)),
    };
  }

  close(): void {
    this.db.close();
  }
}

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CommandExecution,
  CommandStatus,
  PermissionMode,
  PermissionModeSource,
  Session,
  SessionState,
  Workspace,
} from './types.ts';

/**
 * SQLite WAL operational persistence & crash recovery (Component 19).
 */

export const CURRENT_SCHEMA_VERSION = 1;

export class GovernanceStorage {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    try {
      this.#migrate();
    } catch (err) {
      try { this.db.close(); } catch { /* ignore */ }
      throw err;
    }
    Object.freeze(this);
  }

  #migrate(): void {
    const row = this.db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
    const currentVersion = Number(row?.user_version ?? 0);
    if (currentVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(`UNSUPPORTED_SCHEMA_VERSION: ${currentVersion} > ${CURRENT_SCHEMA_VERSION}`);
    }
    if (currentVersion < 1) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        workspace_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        canonical_root_path TEXT NOT NULL,
        allowed_read_roots_json TEXT NOT NULL,
        allowed_doc_roots_json TEXT NOT NULL,
        default_worktree_root TEXT NOT NULL,
        active_policy_profile_id TEXT NOT NULL,
        created_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        parent_session_id TEXT,
        root_session_id TEXT NOT NULL,
        forked_from_session_id TEXT,
        forked_from_turn_id TEXT,
        worktree_id TEXT,
        role TEXT NOT NULL CHECK (role IN ('ORCHESTRATOR', 'EXECUTOR')),
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        permission_mode TEXT NOT NULL CHECK (permission_mode IN ('REVIEW', 'AUTO', 'TURBO')),
        permission_mode_source TEXT NOT NULL CHECK (permission_mode_source IN ('INHERITED_DEFAULT', 'EXPLICIT_OVERRIDE')),
        state TEXT NOT NULL,
        created_at_utc TEXT NOT NULL,
        updated_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS command_executions (
        execution_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(session_id),
        correlation_id TEXT NOT NULL,
        shell TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        pid INTEGER,
        status TEXT NOT NULL,
        exit_code INTEGER,
        duration_ms INTEGER,
        started_at_utc TEXT NOT NULL,
        ended_at_utc TEXT
      );

      CREATE TABLE IF NOT EXISTS file_ownership_locks (
        lock_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        canonical_path TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        owner_pid INTEGER,
        acquired_at_utc TEXT NOT NULL,
        heartbeat_at_utc TEXT NOT NULL,
        lease_ms INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RELEASED', 'RECOVERED_STALE')),
        uncommitted_changes_preserved INTEGER NOT NULL DEFAULT 1
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_active_file_lock
        ON file_ownership_locks(workspace_id, canonical_path)
        WHERE status = 'ACTIVE';

      PRAGMA user_version = 1;
    `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw err;
      }
    }
  }

  getSchemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
    return Number(row?.user_version ?? 0);
  }

  registerWorkspace(ws: Workspace): void {
    const canonicalRoot = fs.realpathSync(ws.canonicalRootPath);
    const stmt = this.db.prepare(`
      INSERT INTO workspaces (
        workspace_id, name, canonical_root_path, allowed_read_roots_json,
        allowed_doc_roots_json, default_worktree_root, active_policy_profile_id, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        name = excluded.name,
        canonical_root_path = excluded.canonical_root_path,
        allowed_read_roots_json = excluded.allowed_read_roots_json,
        allowed_doc_roots_json = excluded.allowed_doc_roots_json,
        default_worktree_root = excluded.default_worktree_root,
        active_policy_profile_id = excluded.active_policy_profile_id
    `);
    stmt.run(
      ws.workspaceId,
      ws.name,
      canonicalRoot,
      JSON.stringify(ws.allowedReadRoots),
      JSON.stringify(ws.allowedDocRoots),
      ws.defaultWorktreeRoot,
      ws.activePolicyProfileId,
      ws.createdAtUtc,
    );
  }

  getWorkspace(workspaceId: string): Workspace | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE workspace_id = ?').get(workspaceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      canonicalRootPath: String(row.canonical_root_path),
      allowedReadRoots: JSON.parse(String(row.allowed_read_roots_json)) as string[],
      allowedDocRoots: JSON.parse(String(row.allowed_doc_roots_json)) as string[],
      defaultWorktreeRoot: String(row.default_worktree_root),
      activePolicyProfileId: String(row.active_policy_profile_id),
      createdAtUtc: String(row.created_at_utc),
    };
  }

  createSession(session: Session): void {
    this.db.prepare(`
      INSERT INTO sessions (
        session_id, workspace_id, parent_session_id, root_session_id,
        forked_from_session_id, forked_from_turn_id, worktree_id, role,
        provider_id, model_id, permission_mode, permission_mode_source,
        state, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      session.sessionId,
      session.workspaceId,
      session.parentSessionId,
      session.rootSessionId,
      session.forkedFromSessionId,
      session.forkedFromTurnId,
      session.worktreeId,
      session.role,
      session.providerId,
      session.modelId,
      session.permissionMode,
      session.permissionModeSource,
      session.state,
      session.createdAtUtc,
      session.updatedAtUtc,
    );
  }

  getSession(sessionId: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sessionId: String(row.session_id),
      workspaceId: String(row.workspace_id),
      parentSessionId: row.parent_session_id ? String(row.parent_session_id) : null,
      rootSessionId: String(row.root_session_id),
      forkedFromSessionId: row.forked_from_session_id ? String(row.forked_from_session_id) : null,
      forkedFromTurnId: row.forked_from_turn_id ? String(row.forked_from_turn_id) : null,
      worktreeId: row.worktree_id ? String(row.worktree_id) : null,
      role: row.role as 'ORCHESTRATOR' | 'EXECUTOR',
      providerId: String(row.provider_id),
      modelId: String(row.model_id),
      permissionMode: row.permission_mode as PermissionMode,
      permissionModeSource: row.permission_mode_source as PermissionModeSource,
      state: row.state as SessionState,
      createdAtUtc: String(row.created_at_utc),
      updatedAtUtc: String(row.updated_at_utc),
    };
  }

  updateSessionPermissionMode(sessionId: string, mode: PermissionMode, source: PermissionModeSource): void {
    const now = new Date().toISOString();
    const res = this.db.prepare(`
      UPDATE sessions SET permission_mode = ?, permission_mode_source = ?, updated_at_utc = ?
      WHERE session_id = ?
    `).run(mode, source, now, sessionId);
    if (res.changes === 0) {
      throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    }
  }

  recordCommandStart(cmd: CommandExecution): void {
    this.db.prepare(`
      INSERT INTO command_executions (
        execution_id, session_id, correlation_id, shell, command, cwd,
        pid, status, exit_code, duration_ms, started_at_utc, ended_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cmd.executionId,
      cmd.sessionId,
      cmd.correlationId,
      cmd.shell,
      cmd.command,
      cmd.cwd,
      cmd.pid,
      cmd.status,
      cmd.exitCode,
      cmd.durationMs,
      cmd.startedAtUtc,
      cmd.endedAtUtc,
    );
  }

  recordCommandFinish(params: {
    executionId: string;
    status: Exclude<CommandStatus, 'QUEUED' | 'RUNNING'>;
    exitCode: number | null;
    durationMs: number;
    endedAtUtc?: string;
  }): void {
    const endedAt = params.endedAtUtc ?? new Date().toISOString();
    const res = this.db.prepare(`
      UPDATE command_executions
      SET status = ?, exit_code = ?, duration_ms = ?, ended_at_utc = ?
      WHERE execution_id = ? AND status IN ('QUEUED', 'RUNNING')
    `).run(params.status, params.exitCode, params.durationMs, endedAt, params.executionId);
    if (res.changes === 0) {
      const existing = this.getCommandExecution(params.executionId);
      if (!existing) {
        throw new Error(`COMMAND_EXECUTION_NOT_FOUND: ${params.executionId}`);
      }
      throw new Error(`INVALID_COMMAND_STATE_TRANSITION: ${params.executionId} already ${existing.status}`);
    }
  }

  getCommandExecution(executionId: string): CommandExecution | null {
    const row = this.db.prepare('SELECT * FROM command_executions WHERE execution_id = ?').get(executionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      executionId: String(row.execution_id),
      sessionId: String(row.session_id),
      correlationId: String(row.correlation_id),
      shell: row.shell as CommandExecution['shell'],
      command: String(row.command),
      cwd: String(row.cwd),
      pid: row.pid === null ? null : Number(row.pid),
      status: row.status as CommandStatus,
      exitCode: row.exit_code === null ? null : Number(row.exit_code),
      durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
      startedAtUtc: String(row.started_at_utc),
      endedAtUtc: row.ended_at_utc ? String(row.ended_at_utc) : null,
    };
  }

  reconcileInterruptedOnStartup(): {
    sessionsReconciled: number;
    commandsReconciled: number;
    liveCommandsSkipped: number;
    liveSessionsSkipped: number;
  } {
    const now = new Date().toISOString();
    const isPidAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    };

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const runningCmds = this.db.prepare(`
        SELECT execution_id, session_id, pid FROM command_executions WHERE status = 'RUNNING'
      `).all() as Array<{ execution_id: string; session_id: string; pid: number | null }>;

      const liveSessionIds = new Set<string>();
      let commandsReconciled = 0;
      let liveCommandsSkipped = 0;

      for (const row of runningCmds) {
        if (row.pid !== null && isPidAlive(Number(row.pid))) {
          liveCommandsSkipped++;
          liveSessionIds.add(String(row.session_id));
        } else {
          const res = this.db.prepare(`
            UPDATE command_executions SET status = 'INTERRUPTED_BY_CRASH', ended_at_utc = ?
            WHERE execution_id = ? AND status = 'RUNNING'
          `).run(now, row.execution_id);
          commandsReconciled += Number(res.changes);
        }
      }

      const runningSessions = this.db.prepare(`
        SELECT session_id FROM sessions WHERE state = 'RUNNING'
      `).all() as Array<{ session_id: string }>;

      let sessionsReconciled = 0;
      let liveSessionsSkipped = 0;
      for (const row of runningSessions) {
        const sid = String(row.session_id);
        if (liveSessionIds.has(sid)) {
          liveSessionsSkipped++;
        } else {
          const res = this.db.prepare(`
            UPDATE sessions SET state = 'INTERRUPTED_BY_CRASH', updated_at_utc = ?
            WHERE session_id = ? AND state = 'RUNNING'
          `).run(now, sid);
          sessionsReconciled += Number(res.changes);
        }
      }

      this.db.exec('COMMIT;');
      return {
        sessionsReconciled,
        commandsReconciled,
        liveCommandsSkipped,
        liveSessionsSkipped,
      };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

Object.freeze(GovernanceStorage.prototype);
Object.freeze(GovernanceStorage);

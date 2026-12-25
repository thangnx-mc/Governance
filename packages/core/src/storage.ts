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

export class GovernanceStorage {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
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
    `);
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
      WHERE execution_id = ?
    `).run(params.status, params.exitCode, params.durationMs, endedAt, params.executionId);
    if (res.changes === 0) {
      throw new Error(`COMMAND_EXECUTION_NOT_FOUND: ${params.executionId}`);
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

  reconcileInterruptedOnStartup(): { sessionsReconciled: number; commandsReconciled: number } {
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const sRes = this.db.prepare(`
        UPDATE sessions SET state = 'INTERRUPTED_BY_CRASH', updated_at_utc = ?
        WHERE state = 'RUNNING'
      `).run(now);
      const cRes = this.db.prepare(`
        UPDATE command_executions SET status = 'INTERRUPTED_BY_CRASH', ended_at_utc = ?
        WHERE status = 'RUNNING'
      `).run(now);
      this.db.exec('COMMIT;');
      return {
        sessionsReconciled: Number(sRes.changes),
        commandsReconciled: Number(cRes.changes),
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

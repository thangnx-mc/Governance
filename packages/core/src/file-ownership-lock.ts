import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel, type OwnerAuthorizationToken } from './owner-authority.ts';
import { resolveConfinedPath } from './path-confinement.ts';
import { GovernanceStorage } from './storage.ts';
import { trustedApply } from './trusted-invocation.internal.ts';
import type { FileOwnershipLock } from './types.ts';

const getWorkspaceTrusted = GovernanceStorage.prototype.getWorkspace;
const appendAuditTrusted = AuditAndEvidenceStore.prototype.appendAudit;
const verifyApprovalTrusted = DisabledOwnerApprovalChannel.prototype.verify;
const consumeApprovalTrusted = DisabledOwnerApprovalChannel.prototype.consume;

/**
 * Atomic File Ownership Lock manager (ODD-05).
 * - Prevents simultaneous conflicting writes via SQLite UNIQUE active-lock index.
 * - Protects active Agent locks against release by another Agent.
 * - Never uses timeout alone to declare a lock stale; requires corroborated liveness failure.
 * - Preserves uncommitted/unprotected changes on crash recovery.
 */

export interface AcquireLockResult {
  acquired: boolean;
  lock: FileOwnershipLock | null;
  isolationFallbackRequired: boolean;
  reason: string;
}

export type SessionLivenessState = 'ACTIVE' | 'TERMINAL' | 'UNKNOWN';
export type ProcessLivenessState = 'ALIVE' | 'DEAD' | 'UNKNOWN';

export interface LivenessProbe {
  getProcessLiveness(pid: number | null): ProcessLivenessState;
  getSessionLiveness(sessionId: string): SessionLivenessState;
}

export const defaultLivenessProbe = (storage: GovernanceStorage): LivenessProbe => ({
  getProcessLiveness(pid: number | null): ProcessLivenessState {
    if (pid === null) return 'UNKNOWN';
    try {
      process.kill(pid, 0);
      return 'ALIVE';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM') return 'ALIVE';
      if (code === 'ESRCH') return 'DEAD';
      return 'UNKNOWN';
    }
  },
  getSessionLiveness(sessionId: string): SessionLivenessState {
    const sess = storage.getSession(sessionId);
    // Missing session record MUST return UNKNOWN, never TERMINAL.
    if (!sess) return 'UNKNOWN';
    if (['COMPLETED', 'FAILED', 'CANCELLED', 'ARCHIVED', 'INTERRUPTED_BY_CRASH'].includes(sess.state)) {
      return 'TERMINAL';
    }
    return 'ACTIVE';
  },
});

export class FileOwnershipLockManager {
  readonly #storage: GovernanceStorage;
  readonly #liveness: LivenessProbe;
  readonly #auditStore: AuditAndEvidenceStore | null;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();

  constructor(
    storage: GovernanceStorage,
    liveness?: LivenessProbe,
    auditStore?: AuditAndEvidenceStore,
  ) {
    this.#storage = storage;
    this.#liveness = liveness ?? defaultLivenessProbe(storage);
    this.#auditStore = auditStore ?? null;
    Object.freeze(this);
  }

  #normalizeWorkspaceLockPath(workspaceId: string, requestedPath: string): string {
    const ws = trustedApply(getWorkspaceTrusted, this.#storage, [workspaceId]);
    if (!ws) {
      throw new Error(`UNKNOWN_WORKSPACE: ${workspaceId}`);
    }
    const confined = resolveConfinedPath(requestedPath, {
      canonicalRootPath: ws.canonicalRootPath,
    });
    const resolved = fs.existsSync(confined) ? fs.realpathSync.native(confined) : path.resolve(confined);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  acquire(params: {
    workspaceId: string;
    canonicalPath: string;
    agentId: string;
    sessionId: string;
    ownerPid: number | null;
    leaseMs?: number;
    nowUtc?: string;
  }): AcquireLockResult {
    if (!params.agentId || !params.agentId.trim() || !params.sessionId || !params.sessionId.trim()) {
      throw new Error('INVALID_LOCK_OWNER: agentId and sessionId must be non-empty');
    }
    const leaseMs = params.leaseMs ?? 30_000;
    if (!Number.isFinite(leaseMs) || leaseMs <= 0) {
      throw new Error(`INVALID_LEASE_MS: ${String(params.leaseMs)}`);
    }
    const canonicalPath = this.#normalizeWorkspaceLockPath(params.workspaceId, params.canonicalPath);
    const now = params.nowUtc ?? new Date().toISOString();
    const lockId = `lock_${crypto.randomUUID()}`;

    this.#storage.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.#getActiveLockRow(params.workspaceId, canonicalPath);
      if (existing) {
        if (existing.agentId === params.agentId && existing.sessionId === params.sessionId) {
          this.#storage.db.prepare(`
            UPDATE file_ownership_locks SET heartbeat_at_utc = ?, lease_ms = ?
            WHERE lock_id = ?
          `).run(now, leaseMs, existing.lockId);
          this.#storage.db.exec('COMMIT;');
          return {
            acquired: true,
            lock: { ...existing, heartbeatAtUtc: now, leaseMs },
            isolationFallbackRequired: false,
            reason: 'REENTRANT_SAME_OWNER_RENEWED',
          };
        }
        this.#storage.db.exec('ROLLBACK;');
        return {
          acquired: false,
          lock: existing,
          isolationFallbackRequired: true,
          reason: `LOCK_HELD_BY_OTHER_OWNER (${existing.agentId}/${existing.sessionId})`,
        };
      }

      this.#storage.db.prepare(`
        INSERT INTO file_ownership_locks (
          lock_id, workspace_id, canonical_path, agent_id, session_id,
          owner_pid, acquired_at_utc, heartbeat_at_utc, lease_ms, status, uncommitted_changes_preserved
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1)
      `).run(
        lockId,
        params.workspaceId,
        canonicalPath,
        params.agentId,
        params.sessionId,
        params.ownerPid,
        now,
        now,
        leaseMs,
      );
      this.#storage.db.exec('COMMIT;');

      return {
        acquired: true,
        lock: {
          lockId,
          workspaceId: params.workspaceId,
          canonicalPath,
          agentId: params.agentId,
          sessionId: params.sessionId,
          ownerPid: params.ownerPid,
          acquiredAtUtc: now,
          heartbeatAtUtc: now,
          leaseMs,
          status: 'ACTIVE',
          uncommittedChangesPreserved: true,
        },
        isolationFallbackRequired: false,
        reason: 'LOCK_ACQUIRED',
      };
    } catch (err) {
      try { this.#storage.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  release(params: {
    workspaceId: string;
    canonicalPath: string;
    agentId: string;
    sessionId: string;
    ownerAuthToken?: OwnerAuthorizationToken;
    nowMs?: number;
  }): boolean {
    const canonicalPath = this.#normalizeWorkspaceLockPath(params.workspaceId, params.canonicalPath);
    let adminReleaseToken: { tokenId: string; expiresAtMs: number } | null = null;
    this.#storage.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.#getActiveLockRow(params.workspaceId, canonicalPath);
      if (!existing) {
        this.#storage.db.exec('COMMIT;');
        return false;
      }
      const sameOwner = existing.agentId === params.agentId && existing.sessionId === params.sessionId;
      if (!sameOwner) {
        if (!params.ownerAuthToken) {
          this.#storage.db.exec('ROLLBACK;');
          throw new Error(`LOCK_RELEASE_FORBIDDEN: active lock owned by ${existing.agentId}/${existing.sessionId}`);
        }
        const approvalChannel = this.#approvalChannel;
        const targetId = `${params.workspaceId}:${canonicalPath}`;
        let expiresAtMs: number;
        try {
          expiresAtMs = trustedApply(verifyApprovalTrusted, approvalChannel, [
            params.ownerAuthToken,
            {
              scope: 'LOCK_ADMIN_RELEASE',
              targetId,
              nowMs: params.nowMs,
            },
          ]);
        } catch (err) {
          if (this.#auditStore) {
            trustedApply(appendAuditTrusted, this.#auditStore, [
              {
                correlationId: `lock_${existing.lockId}`,
                actor: params.agentId,
                role: 'EXECUTOR',
                eventType: 'OWNER_APPROVAL_DENIED',
                decision: 'DENY',
                outcome: err instanceof Error ? err.message : String(err),
                details: { scope: 'LOCK_ADMIN_RELEASE', targetId },
              },
            ]);
          }
          throw err;
        }
        adminReleaseToken = { tokenId: params.ownerAuthToken.tokenId, expiresAtMs };
      }
      this.#storage.db.prepare(`UPDATE file_ownership_locks SET status = 'RELEASED' WHERE lock_id = ?`).run(existing.lockId);
      this.#storage.db.exec('COMMIT;');
      if (adminReleaseToken) {
        const approvalChannel = this.#approvalChannel;
        trustedApply(consumeApprovalTrusted, approvalChannel, [
          adminReleaseToken.tokenId,
          adminReleaseToken.expiresAtMs,
          params.nowMs,
        ]);
        if (this.#auditStore) {
          trustedApply(appendAuditTrusted, this.#auditStore, [
            {
              correlationId: `lock_${existing.lockId}`,
              actor: 'owner-channel',
              role: 'OWNER',
              eventType: 'OWNER_APPROVAL_GRANTED',
              decision: 'ALLOW',
              outcome: `LOCK_ADMIN_RELEASE:${existing.lockId}`,
              details: { tokenId: adminReleaseToken.tokenId, channelId: approvalChannel.channelId },
            },
          ]);
        }
      }
      return true;
    } catch (err) {
      try { this.#storage.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  recoverStaleLock(params: {
    workspaceId: string;
    canonicalPath: string;
    nowMs?: number;
  }): { recovered: boolean; reason: string; uncommittedChangesPreserved: boolean } {
    const canonicalPath = this.#normalizeWorkspaceLockPath(params.workspaceId, params.canonicalPath);
    const nowMs = params.nowMs ?? Date.now();
    this.#storage.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.#getActiveLockRow(params.workspaceId, canonicalPath);
      if (!existing) {
        this.#storage.db.exec('COMMIT;');
        return { recovered: false, reason: 'NO_ACTIVE_LOCK', uncommittedChangesPreserved: true };
      }

      const heartbeatMs = Date.parse(existing.heartbeatAtUtc);
      const leaseExpired = nowMs - heartbeatMs > existing.leaseMs;
      if (!leaseExpired) {
        this.#storage.db.exec('ROLLBACK;');
        return {
          recovered: false,
          reason: 'LEASE_NOT_EXPIRED',
          uncommittedChangesPreserved: true,
        };
      }

      const procState = this.#liveness.getProcessLiveness(existing.ownerPid);
      const sessState = this.#liveness.getSessionLiveness(existing.sessionId);

      // Never use timeout alone; never recover while owner process is ALIVE (even if session is TERMINAL).
      let recoverReason: string | null = null;
      if (procState === 'ALIVE') {
        this.#storage.db.exec('ROLLBACK;');
        const reason =
          sessState === 'TERMINAL'
            ? 'OWNER_PROCESS_STILL_ALIVE_DESPITE_TERMINAL_SESSION'
            : 'TIMEOUT_ALONE_INSUFFICIENT_OWNER_STILL_LIVE';
        return {
          recovered: false,
          reason,
          uncommittedChangesPreserved: true,
        };
      } else if (procState === 'DEAD') {
        recoverReason = 'OWNER_PROCESS_DEAD_CORROBORATED';
      } else if (existing.ownerPid === null && sessState === 'TERMINAL') {
        recoverReason = 'SESSION_TERMINAL_NO_PID_CORROBORATED';
      } else {
        this.#storage.db.exec('ROLLBACK;');
        return {
          recovered: false,
          reason: 'UNKNOWN_LIVENESS_FAIL_CLOSED',
          uncommittedChangesPreserved: true,
        };
      }

      this.#storage.db.prepare(`
        UPDATE file_ownership_locks
        SET status = 'RECOVERED_STALE', uncommitted_changes_preserved = 1
        WHERE lock_id = ?
      `).run(existing.lockId);
      this.#storage.db.exec('COMMIT;');

      return {
        recovered: true,
        reason: `${recoverReason}_CHANGES_PRESERVED`,
        uncommittedChangesPreserved: true,
      };
    } catch (err) {
      try { this.#storage.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  #getActiveLockRow(workspaceId: string, canonicalPath: string): FileOwnershipLock | null {
    const row = this.#storage.db.prepare(`
      SELECT * FROM file_ownership_locks
      WHERE workspace_id = ? AND canonical_path = ? AND status = 'ACTIVE'
    `).get(workspaceId, canonicalPath) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      lockId: String(row.lock_id),
      workspaceId: String(row.workspace_id),
      canonicalPath: String(row.canonical_path),
      agentId: String(row.agent_id),
      sessionId: String(row.session_id),
      ownerPid: row.owner_pid === null ? null : Number(row.owner_pid),
      acquiredAtUtc: String(row.acquired_at_utc),
      heartbeatAtUtc: String(row.heartbeat_at_utc),
      leaseMs: Number(row.lease_ms),
      status: row.status as FileOwnershipLock['status'],
      uncommittedChangesPreserved: Number(row.uncommitted_changes_preserved) === 1,
    };
  }
}

Object.freeze(FileOwnershipLockManager.prototype);
Object.freeze(FileOwnershipLockManager);

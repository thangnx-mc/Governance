import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuditAndEvidenceStore,
  FileOwnershipLockManager,
  GovernanceStorage,
  SecretRedactor,
  type AcquireLockResult,
} from '@governance/core';
import { runSafeGitSync } from './safe-git.ts';

export interface WorktreeRecord {
  readonly worktreeId: string;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly targetBranch: string;
  readonly executorId: string;
  readonly sessionId: string;
  status: 'ACTIVE' | 'REVIEW_PENDING' | 'MERGED' | 'CRASH_PRESERVED';
}

export interface PendingMergeReview {
  readonly mergeId: string;
  readonly worktreeId: string;
  readonly projectId: string;
  readonly branchName: string;
  readonly targetBranch: string;
  readonly headCommit: string;
  readonly diffText: string;
  readonly filesChanged: readonly string[];
  readonly mergeHash: string;
  readonly requiresOwnerApproval: true;
  consumed: boolean;
}

export interface MergeResult {
  readonly ok: boolean;
  readonly code: string;
  readonly mergeCommitSha?: string;
  readonly evidenceId?: string;
  readonly message: string;
}

export interface CrashPreservationResult {
  readonly worktreeId: string;
  readonly status: 'CRASH_PRESERVED';
  readonly preservedPath: string;
  readonly uncommittedFiles: readonly string[];
}

/**
 * Isolated Git worktree + FileOwnershipLock manager + Owner-approved merge gate (T43).
 */
export class WorktreeIsolationManager {
  readonly #dataDir: string;
  readonly #storage: GovernanceStorage;
  readonly #locks: FileOwnershipLockManager;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor: SecretRedactor;
  readonly #worktrees = new Map<string, WorktreeRecord>();
  readonly #pendingMerges = new Map<string, PendingMergeReview>();

  constructor(deps: {
    dataDir: string;
    storage: GovernanceStorage;
    audit?: AuditAndEvidenceStore;
    redactor?: SecretRedactor;
  }) {
    this.#dataDir = path.resolve(deps.dataDir);
    this.#storage = deps.storage;
    this.#redactor = deps.redactor ?? new SecretRedactor();
    this.#audit = deps.audit ?? new AuditAndEvidenceStore(this.#dataDir, this.#redactor);
    this.#locks = new FileOwnershipLockManager(this.#storage, undefined, this.#audit);
  }

  #ensureWorkspaceRegistered(projectId: string, projectRoot: string): string {
    const canonicalRoot = fs.realpathSync(projectRoot);
    if (!this.#storage.getWorkspace(projectId)) {
      this.#storage.registerWorkspace({
        workspaceId: projectId,
        name: path.basename(canonicalRoot),
        canonicalRootPath: canonicalRoot,
        defaultWorktreeRoot: path.join(this.#dataDir, 'worktrees', projectId),
        activePolicyProfileId: 'default',
        allowedReadRoots: ['.'],
        allowedDocRoots: ['docs'],
        createdAtUtc: new Date().toISOString(),
      });
    }
    return canonicalRoot;
  }

  createWorktree(input: {
    projectId: string;
    projectRoot: string;
    executorId: string;
    sessionId: string;
    baseRef?: string;
  }): WorktreeRecord {
    const canonicalRoot = this.#ensureWorkspaceRegistered(input.projectId, input.projectRoot);
    const safeExecId = input.executorId.replace(/[^A-Za-z0-9_-]/g, '_');
    const worktreeId = `wt_${safeExecId}_${crypto.randomUUID().slice(0, 8)}`;
    const branchName = `gov/exec/${safeExecId}-${worktreeId.slice(-6)}`;
    const worktreePath = path.join(this.#dataDir, 'worktrees', input.projectId, worktreeId);
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

    const targetBranch = runSafeGitSync(canonicalRoot, ['branch', '--show-current']).trim() || 'HEAD';
    const baseRef = input.baseRef ?? 'HEAD';
    runSafeGitSync(canonicalRoot, ['worktree', 'add', '-b', branchName, worktreePath, baseRef]);

    const record: WorktreeRecord = {
      worktreeId,
      projectId: input.projectId,
      projectRoot: canonicalRoot,
      worktreePath: fs.realpathSync(worktreePath),
      branchName,
      targetBranch,
      executorId: input.executorId,
      sessionId: input.sessionId,
      status: 'ACTIVE',
    };
    this.#worktrees.set(worktreeId, record);

    this.#audit.appendAudit({
      correlationId: worktreeId,
      actor: 'EXECUTOR',
      role: 'EXECUTOR',
      eventType: 'LOCK_ACQUIRED',
      decision: 'ALLOW',
      outcome: 'WORKTREE_CREATED',
      details: { worktreeId, projectId: input.projectId, branchName, worktreePath: record.worktreePath },
    });

    return record;
  }

  getWorktree(worktreeId: string): WorktreeRecord | null {
    return this.#worktrees.get(worktreeId) ?? null;
  }

  acquireFileLock(input: {
    projectId: string;
    projectRoot: string;
    relativePath: string;
    agentId: string;
    sessionId: string;
    ownerPid?: number | null;
    leaseMs?: number;
  }): AcquireLockResult {
    this.#ensureWorkspaceRegistered(input.projectId, input.projectRoot);
    return this.#locks.acquire({
      workspaceId: input.projectId,
      canonicalPath: input.relativePath,
      agentId: input.agentId,
      sessionId: input.sessionId,
      ownerPid: input.ownerPid ?? process.pid,
      leaseMs: input.leaseMs,
    });
  }

  releaseFileLock(projectId: string, relativePath: string, agentId: string, sessionId: string): boolean {
    return this.#locks.release({
      workspaceId: projectId,
      canonicalPath: relativePath,
      agentId,
      sessionId,
    });
  }

  prepareMergeReview(worktreeId: string): PendingMergeReview {
    const wt = this.#worktrees.get(worktreeId);
    if (!wt) {
      throw new Error(`WORKTREE_NOT_FOUND: ${worktreeId}`);
    }

    // Commit any staged/untracked changes inside the isolated worktree branch before diffing against target
    const statusOut = runSafeGitSync(wt.worktreePath, ['status', '--porcelain']).trim();
    if (statusOut.length > 0) {
      runSafeGitSync(wt.worktreePath, ['add', '-A']);
      runSafeGitSync(wt.worktreePath, [
        '-c',
        'user.name=Governance Executor',
        '-c',
        'user.email=executor@governance.local',
        'commit',
        '-m',
        `Executor worktree ${wt.executorId}`,
      ]);
    }

    const headCommit = runSafeGitSync(wt.worktreePath, ['rev-parse', 'HEAD']).trim();
    const diffText = this.#redactor.redactString(
      runSafeGitSync(wt.projectRoot, ['diff', `${wt.targetBranch}..${wt.branchName}`]),
    );
    const filesRaw = runSafeGitSync(wt.projectRoot, ['diff', '--name-only', `${wt.targetBranch}..${wt.branchName}`]).trim();
    const filesChanged = filesRaw ? filesRaw.split(/\r?\n/).filter(Boolean) : [];

    const mergeId = `merge_${crypto.randomUUID()}`;
    const mergeHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ worktreeId, branchName: wt.branchName, targetBranch: wt.targetBranch, headCommit, diffText }), 'utf8')
      .digest('hex');

    const review: PendingMergeReview = {
      mergeId,
      worktreeId,
      projectId: wt.projectId,
      branchName: wt.branchName,
      targetBranch: wt.targetBranch,
      headCommit,
      diffText,
      filesChanged,
      mergeHash,
      requiresOwnerApproval: true,
      consumed: false,
    };
    wt.status = 'REVIEW_PENDING';
    this.#pendingMerges.set(mergeId, review);
    return review;
  }

  getPendingMerge(mergeId: string): PendingMergeReview | null {
    return this.#pendingMerges.get(mergeId) ?? null;
  }

  executeMerge(input: { mergeId: string; mergeHash: string; ownerApproved: boolean }): MergeResult {
    const review = this.#pendingMerges.get(input.mergeId);
    if (!review || review.consumed) {
      return {
        ok: false,
        code: 'MERGE_REVIEW_NOT_FOUND',
        message: `Pending merge review not found or already consumed: ${input.mergeId}`,
      };
    }

    if (input.ownerApproved !== true) {
      this.#audit.appendAudit({
        correlationId: input.mergeId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: 'MERGE_OWNER_APPROVAL_REQUIRED',
        details: { mergeId: input.mergeId, worktreeId: review.worktreeId, branchName: review.branchName },
      });
      return {
        ok: false,
        code: 'MERGE_OWNER_APPROVAL_REQUIRED',
        message: 'Merging worktree to main branch requires explicit Owner approval',
      };
    }

    const expectedBuf = Buffer.from(review.mergeHash, 'utf8');
    const actualBuf = Buffer.from(input.mergeHash, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return {
        ok: false,
        code: 'MERGE_HASH_MISMATCH',
        message: 'Merge hash does not match reviewed diff/commit',
      };
    }

    const wt = this.#worktrees.get(review.worktreeId);
    if (!wt) {
      return { ok: false, code: 'WORKTREE_NOT_FOUND', message: `Worktree not found: ${review.worktreeId}` };
    }

    review.consumed = true;
    runSafeGitSync(wt.projectRoot, [
      '-c',
      'user.name=Governance Owner',
      '-c',
      'user.email=owner@governance.local',
      'merge',
      '--no-ff',
      '-m',
      `Owner-approved merge ${wt.branchName}`,
      wt.branchName,
    ]);
    const mergeCommitSha = runSafeGitSync(wt.projectRoot, ['rev-parse', 'HEAD']).trim();
    wt.status = 'MERGED';

    this.#audit.appendAudit({
      correlationId: input.mergeId,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'OWNER_APPROVAL_GRANTED',
      decision: 'ALLOW',
      outcome: 'WORKTREE_MERGED',
      details: {
        mergeId: input.mergeId,
        worktreeId: wt.worktreeId,
        branchName: wt.branchName,
        mergeCommitSha,
      },
    });

    const evidence = this.#audit.writeEvidence({
      producedByRole: 'OWNER',
      executionPath: 'CORE_LOCAL',
      sessionId: wt.sessionId,
      correlationId: input.mergeId,
      integrityStatus: 'VERIFIED',
      payload: {
        mergeId: input.mergeId,
        worktreeId: wt.worktreeId,
        branchName: wt.branchName,
        targetBranch: wt.targetBranch,
        mergeCommitSha,
        filesChanged: review.filesChanged,
      },
    });

    return {
      ok: true,
      code: 'MERGE_SUCCESS',
      mergeCommitSha,
      evidenceId: evidence.evidenceId,
      message: `Merged ${wt.branchName} into ${wt.targetBranch}`,
    };
  }

  preserveOnCrash(worktreeId: string): CrashPreservationResult {
    const wt = this.#worktrees.get(worktreeId);
    if (!wt) {
      throw new Error(`WORKTREE_NOT_FOUND: ${worktreeId}`);
    }
    wt.status = 'CRASH_PRESERVED';
    const statusRaw = runSafeGitSync(wt.worktreePath, ['status', '--short']).trim();
    const uncommittedFiles = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [];
    this.#audit.appendAudit({
      correlationId: worktreeId,
      actor: 'EXECUTOR',
      role: 'EXECUTOR',
      eventType: 'LOCK_RECOVERED_STALE',
      decision: 'ALLOW',
      outcome: 'CRASH_PRESERVED',
      details: { worktreeId, worktreePath: wt.worktreePath, uncommittedFiles },
    });
    return {
      worktreeId,
      status: 'CRASH_PRESERVED',
      preservedPath: wt.worktreePath,
      uncommittedFiles,
    };
  }
}

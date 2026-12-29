import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditAndEvidenceStore, GovernanceStorage } from '@governance/core';
import { WorktreeIsolationManager } from '../src/core-worker/worktree-isolation.ts';

function initRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'shared.txt'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'shared.txt'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

test('T43-1: Parallel worktrees isolate edits to same file, lock manager prevents concurrent write, and merge requires Owner approval', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t43-'));
  const dataDir = path.join(tempRoot, 'data');
  const repoDir = path.join(tempRoot, 'repo');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  initRepo(repoDir);

  const storage = new GovernanceStorage(path.join(dataDir, 'governance.db'));
  const audit = new AuditAndEvidenceStore(dataDir);
  const manager = new WorktreeIsolationManager({ dataDir, storage, audit });

  t.after(() => {
    storage.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // 1. Create 2 isolated worktrees
  const wt1 = manager.createWorktree({ projectId: 'proj-1', projectRoot: repoDir, executorId: 'exec-1', sessionId: 'sess-1' });
  const wt2 = manager.createWorktree({ projectId: 'proj-1', projectRoot: repoDir, executorId: 'exec-2', sessionId: 'sess-2' });

  // Both edit shared.txt in their own worktrees without colliding or touching main
  fs.writeFileSync(path.join(wt1.worktreePath, 'shared.txt'), 'from-exec-1\n', 'utf8');
  fs.writeFileSync(path.join(wt2.worktreePath, 'shared.txt'), 'from-exec-2\n', 'utf8');
  assert.equal(fs.readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'base\n');

  // 2. FileOwnershipLock prevents simultaneous lock on same file by two Executors
  const lock1 = manager.acquireFileLock({
    projectId: 'proj-1',
    projectRoot: repoDir,
    relativePath: 'shared.txt',
    agentId: 'exec-1',
    sessionId: 'sess-1',
  });
  assert.equal(lock1.acquired, true);
  const lock2 = manager.acquireFileLock({
    projectId: 'proj-1',
    projectRoot: repoDir,
    relativePath: 'shared.txt',
    agentId: 'exec-2',
    sessionId: 'sess-2',
  });
  assert.equal(lock2.acquired, false);
  assert.equal(lock2.isolationFallbackRequired, true);

  // 3. Merge gate: without Owner approval -> MERGE_OWNER_APPROVAL_REQUIRED
  const review1 = manager.prepareMergeReview(wt1.worktreeId);
  assert.equal(review1.requiresOwnerApproval, true);
  assert.match(review1.diffText, /from-exec-1/);

  const deniedMerge = manager.executeMerge({
    mergeId: review1.mergeId,
    mergeHash: review1.mergeHash,
    ownerApproved: false,
  });
  assert.equal(deniedMerge.ok, false);
  assert.equal(deniedMerge.code, 'MERGE_OWNER_APPROVAL_REQUIRED');
  assert.equal(fs.readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'base\n');

  // With Owner approval + valid mergeHash -> succeeds with evidenceId
  const okMerge = manager.executeMerge({
    mergeId: review1.mergeId,
    mergeHash: review1.mergeHash,
    ownerApproved: true,
  });
  assert.equal(okMerge.ok, true);
  assert.ok(okMerge.evidenceId);
  assert.equal(fs.readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'from-exec-1\n');

  // 4. Crash preservation keeps uncommitted changes on disk
  fs.writeFileSync(path.join(wt2.worktreePath, 'crash-wip.txt'), 'uncommitted-work\n', 'utf8');
  const preserved = manager.preserveOnCrash(wt2.worktreeId);
  assert.equal(preserved.status, 'CRASH_PRESERVED');
  assert.equal(fs.existsSync(path.join(preserved.preservedPath, 'crash-wip.txt')), true);
  assert.ok(preserved.uncommittedFiles.some((f) => f.includes('crash-wip.txt')));
});

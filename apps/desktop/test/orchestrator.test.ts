import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditAndEvidenceStore, GovernanceStorage } from '@governance/core';
import { FakeProviderAdapter } from '@governance/providers/testing';
import { DesktopStore } from '../src/core-worker/desktop-store.ts';
import { ExecutionGateway } from '../src/core-worker/execution-gateway.ts';
import { Orchestrator } from '../src/core-worker/orchestrator.ts';
import { WorktreeIsolationManager } from '../src/core-worker/worktree-isolation.ts';

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), 'init\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

test('T44-1: Orchestrator delegates 2 parallel tasks to 2 FakeProviderAdapters in isolated worktrees and never auto-merges', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t44-parallel-'));
  const dataDir = path.join(tempRoot, 'data');
  const projectsRoot = path.join(tempRoot, 'projects');
  const repoDir = path.join(projectsRoot, 'orch-proj');
  fs.mkdirSync(repoDir, { recursive: true });
  initGitRepo(repoDir);

  const store = new DesktopStore(dataDir);
  store.setProjectsRootDir(projectsRoot);
  const project = store.getWorkspaceTree().projects[0]!;
  const parentSession = store.createRootSession({
    projectId: project.projectId,
    title: 'Orchestrator Root',
    role: 'ORCHESTRATOR',
  });
  store.updateProjectPolicy({
    projectId: project.projectId,
    permissionMode: 'AUTO',
    allowRules: [],
    askRules: [],
    denyRules: [],
  });

  const storage = new GovernanceStorage(path.join(dataDir, 'governance.db'));
  const audit = new AuditAndEvidenceStore(dataDir);
  const gateway = new ExecutionGateway(store);
  const worktrees = new WorktreeIsolationManager({ dataDir, storage, audit });
  const orchestrator = new Orchestrator({ store, gateway, worktrees, audit });

  t.after(() => {
    gateway.closeAll();
    storage.close();
    store.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const makeWritingAdapter = (id: string, file: string, content: string) => {
    let step = 0;
    return new FakeProviderAdapter({
      adapterId: id,
      displayName: id,
      onTurn: async function* () {
        step++;
        if (step === 1) {
          yield {
            type: 'TOOL_INTENT',
            toolCallId: `tc_${id}`,
            toolName: 'write_file',
            arguments: { relativePath: file, content },
            timestampUtc: new Date().toISOString(),
          };
          yield { type: 'TURN_COMPLETE', finishReason: 'TOOL_CALLS', timestampUtc: new Date().toISOString() };
        } else {
          yield { type: 'TEXT_DELTA', delta: `Wrote ${file}`, timestampUtc: new Date().toISOString() };
          yield { type: 'TURN_COMPLETE', finishReason: 'STOP', timestampUtc: new Date().toISOString() };
        }
      },
    });
  };

  const summary = await orchestrator.runDelegatedPlan({
    projectId: project.projectId,
    projectRoot: repoDir,
    parentSessionId: parentSession.sessionId,
    assignments: [
      { taskId: 'task-a', goal: 'Write a.txt', adapter: makeWritingAdapter('fake-a', 'a.txt', 'alpha\n') },
      { taskId: 'task-b', goal: 'Write b.txt', adapter: makeWritingAdapter('fake-b', 'b.txt', 'beta\n') },
    ],
  });

  assert.equal(summary.status, 'COMPLETED_PENDING_OWNER_MERGE');
  assert.equal(summary.reports.length, 2);
  assert.equal(summary.pendingMerges.length, 2);
  assert.equal(summary.pendingMerges.every((m) => m.requiresOwnerApproval === true), true);
  // Main branch MUST NOT be modified until Owner approves merge
  assert.equal(fs.existsSync(path.join(repoDir, 'a.txt')), false);
  assert.equal(fs.existsSync(path.join(repoDir, 'b.txt')), false);
  assert.ok(audit.getEvidence(summary.orchestratorEvidenceId));
});

test('T44-2: Orchestrator never self-approves ASK actions and surfaces WAITING_OWNER_APPROVAL', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t44-noself-'));
  const dataDir = path.join(tempRoot, 'data');
  const projectsRoot = path.join(tempRoot, 'projects');
  const repoDir = path.join(projectsRoot, 'ask-proj');
  fs.mkdirSync(repoDir, { recursive: true });
  initGitRepo(repoDir);

  const store = new DesktopStore(dataDir);
  store.setProjectsRootDir(projectsRoot);
  const project = store.getWorkspaceTree().projects[0]!;
  const parentSession = store.createRootSession({
    projectId: project.projectId,
    title: 'Orch Ask',
    role: 'ORCHESTRATOR',
  });
  store.updateProjectPolicy({
    projectId: project.projectId,
    permissionMode: 'REVIEW',
    allowRules: [],
    askRules: ['secret.txt'],
    denyRules: [],
  });
  store.setSessionPermissionMode(parentSession.sessionId, 'REVIEW');

  const storage = new GovernanceStorage(path.join(dataDir, 'governance.db'));
  const audit = new AuditAndEvidenceStore(dataDir);
  const gateway = new ExecutionGateway(store);
  const worktrees = new WorktreeIsolationManager({ dataDir, storage, audit });
  const orchestrator = new Orchestrator({ store, gateway, worktrees, audit });

  t.after(() => {
    gateway.closeAll();
    storage.close();
    store.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const adapter = new FakeProviderAdapter({
    adapterId: 'fake-ask',
    displayName: 'fake-ask',
    onTurn: async function* () {
      yield {
        type: 'TOOL_INTENT',
        toolCallId: 'tc_ask',
        toolName: 'write_file',
        arguments: { relativePath: 'secret.txt', content: 'needs-owner\n' },
        timestampUtc: new Date().toISOString(),
      };
      yield { type: 'TURN_COMPLETE', finishReason: 'TOOL_CALLS', timestampUtc: new Date().toISOString() };
    },
  });

  const summary = await orchestrator.runDelegatedPlan({
    projectId: project.projectId,
    projectRoot: repoDir,
    parentSessionId: parentSession.sessionId,
    assignments: [{ taskId: 'task-ask', goal: 'Write secret.txt', adapter }],
  });

  assert.equal(summary.status, 'WAITING_OWNER_APPROVAL');
  assert.equal(summary.pendingApprovals.length, 1);
  assert.equal(summary.pendingApprovals[0]!.requiresOwnerApproval, true);
  assert.equal(summary.pendingMerges.length, 0);
  assert.equal(gateway.listPendingApprovals().length, 1);
});

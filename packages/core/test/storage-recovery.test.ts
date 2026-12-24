import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  FileOwnershipLockManager,
  GovernanceCoreHost,
  resetSessionToGlobalDefault,
} from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('SQLite WAL startup crash recovery reconciles RUNNING sessions & commands', (t) => {
  const dir = createIsolatedTestDir(t, 'sqlite-crash');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });

  const host = new GovernanceCoreHost(path.join(dir, 'data'));
  host.storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  host.storage.createSession({
    sessionId: 'sess-running',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'sess-running',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'EXECUTOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: 'AUTO',
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'RUNNING',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
    updatedAtUtc: '2026-12-25T00:00:00.000Z',
  });

  host.storage.recordCommandStart({
    executionId: 'cmd-1',
    sessionId: 'sess-running',
    correlationId: 'corr-1',
    shell: 'direct_process',
    command: 'node',
    cwd: wsRoot,
    pid: 999999,
    status: 'RUNNING',
    exitCode: null,
    durationMs: null,
    startedAtUtc: '2026-12-25T00:00:00.000Z',
    endedAtUtc: null,
  });

  const rec = host.reconcileOnStartup();
  assert.equal(rec.sessionsReconciled, 1);
  assert.equal(rec.commandsReconciled, 1);
  assert.equal(host.storage.getSession('sess-running')?.state, 'INTERRUPTED_BY_CRASH');
  host.shutdown();
});

test('Two-level permission persistence: Global Default AUTO + independent Per-Chat Override + reset', (t) => {
  const dir = createIsolatedTestDir(t, 'perm-persist');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });
  const dataDir = path.join(dir, 'data');

  const host = new GovernanceCoreHost(dataDir);
  assert.equal(host.settings.read().globalDefaultPermissionMode, 'AUTO');

  host.storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  const globalAtCreate = host.settings.read().globalDefaultPermissionMode;
  host.storage.createSession({
    sessionId: 'chat-A',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'chat-A',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'ORCHESTRATOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: globalAtCreate,
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'IDLE',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
    updatedAtUtc: '2026-12-25T00:00:00.000Z',
  });
  host.storage.createSession({
    sessionId: 'chat-B',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'chat-B',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'ORCHESTRATOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: globalAtCreate,
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'IDLE',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
    updatedAtUtc: '2026-12-25T00:00:00.000Z',
  });

  // Override Chat A to TURBO; Chat B stays AUTO
  host.storage.updateSessionPermissionMode('chat-A', 'TURBO', 'EXPLICIT_OVERRIDE');
  assert.equal(host.storage.getSession('chat-A')?.permissionMode, 'TURBO');
  assert.equal(host.storage.getSession('chat-B')?.permissionMode, 'AUTO');

  // Change Global Default to REVIEW; existing Chat A & Chat B must NOT change
  host.settings.setGlobalDefaultPermissionMode('REVIEW');
  assert.equal(host.storage.getSession('chat-A')?.permissionMode, 'TURBO');
  assert.equal(host.storage.getSession('chat-B')?.permissionMode, 'AUTO');

  // New Chat C inherits REVIEW; persists across restart
  const newGlobal = host.settings.read().globalDefaultPermissionMode;
  host.storage.createSession({
    sessionId: 'chat-C',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'chat-C',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'ORCHESTRATOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: newGlobal,
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'IDLE',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
    updatedAtUtc: '2026-12-25T00:00:00.000Z',
  });
  host.shutdown();

  const restarted = new GovernanceCoreHost(dataDir);
  assert.equal(restarted.storage.getSession('chat-A')?.permissionMode, 'TURBO');
  assert.equal(restarted.storage.getSession('chat-B')?.permissionMode, 'AUTO');
  assert.equal(restarted.storage.getSession('chat-C')?.permissionMode, 'REVIEW');

  // Reset Chat A back to Global Default (REVIEW)
  const reset = resetSessionToGlobalDefault(restarted.storage, restarted.settings, 'chat-A');
  assert.equal(reset.permissionMode, 'REVIEW');
  assert.equal(reset.permissionModeSource, 'INHERITED_DEFAULT');
  restarted.shutdown();
});

test('ODD-05 File Ownership Lock: atomic, active-owner protected, non-timeout-alone stale recovery, fallback', (t) => {
  const dir = createIsolatedTestDir(t, 'file-lock');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });
  const host = new GovernanceCoreHost(path.join(dir, 'data'));

  host.storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  let pidAlive = true;
  let sessionTerminal = false;
  const lockMgr = new FileOwnershipLockManager(host.storage, {
    isProcessAlive: () => pidAlive,
    isSessionTerminal: () => sessionTerminal,
  });

  const target = path.join(wsRoot, 'src', 'index.ts');
  const acq1 = lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: target,
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: 1234,
    leaseMs: 1000,
    nowUtc: '2026-12-25T00:00:00.000Z',
  });
  assert.equal(acq1.acquired, true);

  // Second writer blocked -> isolation fallback required
  const acq2 = lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: target,
    agentId: 'agent-2',
    sessionId: 'sess-2',
    ownerPid: 5678,
  });
  assert.equal(acq2.acquired, false);
  assert.equal(acq2.isolationFallbackRequired, true);

  // Another agent cannot release Agent 1's active lock
  assert.throws(() => {
    lockMgr.release({ workspaceId: 'ws-1', canonicalPath: target, agentId: 'agent-2', sessionId: 'sess-2' });
  }, /LOCK_RELEASE_FORBIDDEN/);

  // Timeout alone MUST NOT recover lock while owner is still alive
  const timeoutOnly = lockMgr.recoverStaleLock({
    workspaceId: 'ws-1',
    canonicalPath: target,
    nowMs: Date.parse('2026-12-25T01:00:00.000Z'),
  });
  assert.equal(timeoutOnly.recovered, false);
  assert.match(timeoutOnly.reason, /TIMEOUT_ALONE_INSUFFICIENT/);

  // Corroborated crash (dead PID / terminal session) recovers lock while preserving uncommitted changes
  pidAlive = false;
  sessionTerminal = true;
  const crashed = lockMgr.recoverStaleLock({
    workspaceId: 'ws-1',
    canonicalPath: target,
    nowMs: Date.parse('2026-12-25T01:00:00.000Z'),
  });
  assert.equal(crashed.recovered, true);
  assert.equal(crashed.uncommittedChangesPreserved, true);

  host.shutdown();
});

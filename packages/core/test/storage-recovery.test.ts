import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  CURRENT_SCHEMA_VERSION,
  FileOwnershipLockManager,
  GovernanceCoreHost,
  GovernanceStorage,
  defaultLivenessProbe,
  type ProcessLivenessState,
  type SessionLivenessState,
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
  assert.equal(host.readSettings().globalDefaultPermissionMode, 'AUTO');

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

  const globalAtCreate = host.readSettings().globalDefaultPermissionMode;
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
  host.setGlobalDefaultPermissionMode('REVIEW');
  assert.equal(host.storage.getSession('chat-A')?.permissionMode, 'TURBO');
  assert.equal(host.storage.getSession('chat-B')?.permissionMode, 'AUTO');

  // New Chat C inherits REVIEW; persists across restart
  const newGlobal = host.readSettings().globalDefaultPermissionMode;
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
  const reset = restarted.resetSessionToGlobalDefault('chat-A');
  assert.equal(reset.permissionMode, 'REVIEW');
  assert.equal(reset.permissionModeSource, 'INHERITED_DEFAULT');
  restarted.shutdown();
});

test('ODD-05 File Ownership Lock: atomic, active-owner protected, non-timeout-alone stale recovery, fallback', (t) => {
  const dir = createIsolatedTestDir(t, 'file-lock');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });
  const storage = new GovernanceStorage(path.join(dir, 'data', 'governance.db'));

  storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  let procState: ProcessLivenessState = 'ALIVE';
  let sessState: SessionLivenessState = 'ACTIVE';
  const lockMgr = new FileOwnershipLockManager(storage, {
    getProcessLiveness: () => procState,
    getSessionLiveness: () => sessState,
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
  procState = 'DEAD';
  sessState = 'TERMINAL';
  const crashed = lockMgr.recoverStaleLock({
    workspaceId: 'ws-1',
    canonicalPath: target,
    nowMs: Date.parse('2026-12-25T01:00:00.000Z'),
  });
  assert.equal(crashed.recovered, true);
  assert.equal(crashed.uncommittedChangesPreserved, true);

  storage.close();
});

test('ODD-05 File Ownership Lock: P1.1 safe stale-lock recovery matrix (missing session, live/dead PID, unknown liveness)', (t) => {
  const dir = createIsolatedTestDir(t, 'lock-liveness-matrix');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
  const storage = new GovernanceStorage(path.join(dir, 'data', 'governance.db'));

  storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  // Verify defaultLivenessProbe returns UNKNOWN (never TERMINAL) for a missing session
  const probe = defaultLivenessProbe(storage);
  assert.equal(probe.getSessionLiveness('non-existent-session'), 'UNKNOWN');
  assert.equal(probe.getProcessLiveness(null), 'UNKNOWN');

  // Helper to acquire a lock on a distinct file and test recovery under explicit liveness states
  const testCase = (
    fileName: string,
    procState: ProcessLivenessState,
    sessState: SessionLivenessState,
    expectRecovered: boolean,
    expectedReasonPattern: RegExp,
  ) => {
    const mgr = new FileOwnershipLockManager(storage, {
      getProcessLiveness: () => procState,
      getSessionLiveness: () => sessState,
    });
    const acq = mgr.acquire({
      workspaceId: 'ws-1',
      canonicalPath: `src/${fileName}`,
      agentId: 'agent-1',
      sessionId: 'sess-missing-or-test',
      ownerPid: procState === 'UNKNOWN' ? null : 424242,
      leaseMs: 1000,
      nowUtc: '2026-12-25T00:00:00.000Z',
    });
    assert.equal(acq.acquired, true);

    const rec = mgr.recoverStaleLock({
      workspaceId: 'ws-1',
      canonicalPath: `src/${fileName}`,
      nowMs: Date.parse('2026-12-25T01:00:00.000Z'),
    });
    assert.equal(rec.recovered, expectRecovered, `${fileName}: expected recovered=${expectRecovered}, got ${rec.reason}`);
    assert.match(rec.reason, expectedReasonPattern);
    assert.equal(rec.uncommittedChangesPreserved, true);
  };

  // 1. Missing session (UNKNOWN) + live PID (ALIVE) -> recovery rejected
  testCase('c1.ts', 'ALIVE', 'UNKNOWN', false, /TIMEOUT_ALONE_INSUFFICIENT/);
  // 2. Missing session (UNKNOWN) + dead PID (DEAD) -> recovered (dead owner corroborated)
  testCase('c2.ts', 'DEAD', 'UNKNOWN', true, /OWNER_PROCESS_DEAD_CORROBORATED/);
  // 3. Terminal session (TERMINAL) + live PID (ALIVE) -> MUST fail closed (live writer still exists!)
  testCase('c3.ts', 'ALIVE', 'TERMINAL', false, /OWNER_PROCESS_STILL_ALIVE_DESPITE_TERMINAL_SESSION/);
  // 3b. Terminal session (TERMINAL) + UNKNOWN liveness with no PID -> recovered (terminal session corroborated)
  const mgr3b = new FileOwnershipLockManager(storage, {
    getProcessLiveness: () => 'UNKNOWN',
    getSessionLiveness: () => 'TERMINAL',
  });
  mgr3b.acquire({
    workspaceId: 'ws-1',
    canonicalPath: 'src/c3b.ts',
    agentId: 'agent-1',
    sessionId: 'sess-term-nopid',
    ownerPid: null,
    leaseMs: 1000,
    nowUtc: '2026-12-25T00:00:00.000Z',
  });
  const rec3b = mgr3b.recoverStaleLock({
    workspaceId: 'ws-1',
    canonicalPath: 'src/c3b.ts',
    nowMs: Date.parse('2026-12-25T01:00:00.000Z'),
  });
  assert.equal(rec3b.recovered, true);
  assert.match(rec3b.reason, /SESSION_TERMINAL_NO_PID_CORROBORATED/);
  // 4. Active session (ACTIVE) + dead PID (DEAD) -> recovered (dead owner corroborated)
  testCase('c4.ts', 'DEAD', 'ACTIVE', true, /OWNER_PROCESS_DEAD_CORROBORATED/);
  // 5. Unknown liveness (UNKNOWN + UNKNOWN, and ACTIVE + UNKNOWN) -> fail closed
  testCase('c5a.ts', 'UNKNOWN', 'UNKNOWN', false, /UNKNOWN_LIVENESS_FAIL_CLOSED/);
  testCase('c5b.ts', 'UNKNOWN', 'ACTIVE', false, /UNKNOWN_LIVENESS_FAIL_CLOSED/);

  storage.close();
});

test('ODD-05 File Ownership Lock: canonical path identity rejects escapes and prevents case/separator duplicates', (t) => {
  const dir = createIsolatedTestDir(t, 'lock-canon');
  const wsRoot = path.join(dir, 'repo');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const storage = new GovernanceStorage(path.join(dir, 'data', 'governance.db'));
  storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'TestRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });

  const lockMgr = new FileOwnershipLockManager(storage);

  // Outside-workspace, traversal, protected, and unknown-workspace paths are rejected
  assert.throws(() => lockMgr.acquire({
    workspaceId: 'unknown-ws',
    canonicalPath: 'src/index.ts',
    agentId: 'a1',
    sessionId: 's1',
    ownerPid: process.pid,
  }), /UNKNOWN_WORKSPACE/);
  assert.throws(() => lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: '../outside/file.ts',
    agentId: 'a1',
    sessionId: 's1',
    ownerPid: process.pid,
  }), /PATH_TRAVERSAL_BLOCKED/);
  assert.throws(() => lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: path.join(outside, 'file.ts'),
    agentId: 'a1',
    sessionId: 's1',
    ownerPid: process.pid,
  }), /PATH_OUTSIDE_ROOT/);
  assert.throws(() => lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: '.git/config',
    agentId: 'a1',
    sessionId: 's1',
    ownerPid: process.pid,
  }), /PROTECTED_PATH_BLOCKED/);

  // Acquire via forward-slash mixed-case relative path
  const acq1 = lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: 'src/Index.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  });
  assert.equal(acq1.acquired, true);

  // Conflicting acquisition via Windows backslash + uppercase absolute path MUST collide
  const altAbs = path.join(wsRoot, 'SRC', 'index.TS').toUpperCase();
  const acq2 = lockMgr.acquire({
    workspaceId: 'ws-1',
    canonicalPath: altAbs,
    agentId: 'agent-2',
    sessionId: 'sess-2',
    ownerPid: process.pid,
  });
  assert.equal(acq2.acquired, false);
  assert.equal(acq2.isolationFallbackRequired, true);

  // Owner can release using alternate path representation
  const released = lockMgr.release({
    workspaceId: 'ws-1',
    canonicalPath: 'SRC\\index.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
  });
  assert.equal(released, true);
  storage.close();
});

test('ODD-05 File Ownership Lock: true multi-process concurrent SQLite WAL race yields single owner', async (t) => {
  const dir = createIsolatedTestDir(t, 'lock-race');
  const wsRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });

  const host = new GovernanceCoreHost(dataDir);
  host.storage.registerWorkspace({
    workspaceId: 'ws-1',
    name: 'RaceRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });
  host.shutdown();

  const indexModuleUrl = pathToFileURL(path.resolve('packages/core/src/index.ts')).href;
  const pathVariants = ['src/shared.ts', 'SRC\\shared.ts', 'src/SHARED.TS', path.join(wsRoot, 'src', 'shared.ts')];

  const runWorker = (idx: number, targetPath: string): Promise<{ acquired: boolean; isolationFallbackRequired: boolean; agentId: string }> =>
    new Promise((resolve, reject) => {
      const script = `
        import { GovernanceCoreHost } from ${JSON.stringify(indexModuleUrl)};
        const host = new GovernanceCoreHost(${JSON.stringify(dataDir)});
        const res = host.locks.acquire({
          workspaceId: 'ws-1',
          canonicalPath: ${JSON.stringify(targetPath)},
          agentId: 'worker-${idx}',
          sessionId: 'sess-${idx}',
          ownerPid: process.pid,
          leaseMs: 60000
        });
        host.shutdown();
        process.stdout.write(JSON.stringify({ acquired: res.acquired, isolationFallbackRequired: res.isolationFallbackRequired, agentId: 'worker-${idx}' }));
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += String(d); });
      child.stderr.on('data', (d) => { err += String(d); });
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Worker ${idx} exited ${code}: ${err}`));
        else resolve(JSON.parse(out.trim()));
      });
    });

  const results = await Promise.all(pathVariants.map((p, i) => runWorker(i, p)));
  const winners = results.filter((r) => r.acquired);
  const losers = results.filter((r) => !r.acquired);

  assert.equal(winners.length, 1);
  assert.equal(losers.length, 3);
  assert.ok(losers.every((l) => l.isolationFallbackRequired === true));

  // Verify non-winner cannot release winner's lock
  const verifier = new GovernanceCoreHost(dataDir);
  const loser = losers[0];
  assert.throws(() => {
    verifier.locks.release({
      workspaceId: 'ws-1',
      canonicalPath: 'src/shared.ts',
      agentId: loser.agentId,
      sessionId: loser.agentId.replace('worker-', 'sess-'),
    });
  }, /LOCK_RELEASE_FORBIDDEN/);

  // Timeout alone MUST NOT recover when worker exited? Wait: worker exited -> corroborated dead PID!
  // Verify corroborated recovery works cleanly now that winner worker process exited, preserving uncommitted changes.
  const rec = verifier.locks.recoverStaleLock({
    workspaceId: 'ws-1',
    canonicalPath: 'src/shared.ts',
    nowMs: Date.now() + 120_000,
  });
  assert.equal(rec.recovered, true);
  assert.equal(rec.uncommittedChangesPreserved, true);
  verifier.shutdown();
});

test('AUD-08: CommandExecution completion persistence and lock owner/lease validation', (t) => {
  const dir = createIsolatedTestDir(t, 'aud-storage-lock');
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
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'sess-1',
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
    executionId: 'cmd-fin-1',
    sessionId: 'sess-1',
    correlationId: 'corr-fin-1',
    shell: 'direct_process',
    command: 'node -v',
    cwd: wsRoot,
    pid: 12345,
    status: 'RUNNING',
    exitCode: null,
    durationMs: null,
    startedAtUtc: '2026-12-25T00:00:00.000Z',
    endedAtUtc: null,
  });

  host.storage.recordCommandFinish({
    executionId: 'cmd-fin-1',
    status: 'EXITED',
    exitCode: 0,
    durationMs: 42,
    endedAtUtc: '2026-12-25T00:00:01.000Z',
  });
  const finished = host.storage.getCommandExecution('cmd-fin-1');
  assert.equal(finished?.status, 'EXITED');
  assert.equal(finished?.exitCode, 0);
  assert.equal(finished?.durationMs, 42);
  assert.equal(finished?.endedAtUtc, '2026-12-25T00:00:01.000Z');

  assert.throws(() => host.storage.recordCommandFinish({
    executionId: 'missing-cmd',
    status: 'EXITED',
    exitCode: 0,
    durationMs: 1,
  }), /COMMAND_EXECUTION_NOT_FOUND/);

  assert.throws(() => host.locks.acquire({
    workspaceId: 'ws-1',
    canonicalPath: 'src/a.ts',
    agentId: '  ',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  }), /INVALID_LOCK_OWNER/);

  for (const badLease of [0, -5, Number.NaN]) {
    assert.throws(() => host.locks.acquire({
      workspaceId: 'ws-1',
      canonicalPath: 'src/a.ts',
      agentId: 'agent-1',
      sessionId: 'sess-1',
      ownerPid: process.pid,
      leaseMs: badLease,
    }), /INVALID_LEASE_MS/);
  }

  host.shutdown();
});

test('NEW-06 & Cross-Component: Trusted Owner lock release, live-PID startup reconciliation skip, and terminal transition guard', (t) => {
  const dir = createIsolatedTestDir(t, 'new06-lock-storage');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });

  // Phase 0 default host fails closed when no authenticated Owner channel is wired (and rejects caller channel injection)
  assert.equal(GovernanceCoreHost.length, 1);
  const fakeChannel = { channelId: 'fake', verify: () => Date.now() + 60_000, consume: () => {}, shutdown: () => {} };
  const defaultHost = new (GovernanceCoreHost as unknown as new (d: string, o?: unknown) => GovernanceCoreHost)(
    path.join(dir, 'default-data'),
    { ownerApprovalChannel: fakeChannel },
  );
  assert.equal('ownerAuthority' in defaultHost, false);
  defaultHost.storage.registerWorkspace({
    workspaceId: 'ws-def',
    name: 'DefaultRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-25T00:00:00.000Z',
  });
  defaultHost.locks.acquire({
    workspaceId: 'ws-def',
    canonicalPath: 'src/protected.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  });
  assert.throws(() => defaultHost.locks.release({
    workspaceId: 'ws-def',
    canonicalPath: 'src/protected.ts',
    agentId: 'attacker',
    sessionId: 'sess-atk',
    ownerAuthToken: { ownerAdminOverride: true } as never,
  }), /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/);
  defaultHost.shutdown();

  // TB-04: Production GovernanceCoreHost NEVER accepts an internal channel binding and ALWAYS fails closed
  // on cross-owner lock release in Phase 0 (whether token is missing, forged, or crafted).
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

  const acq = host.locks.acquire({
    workspaceId: 'ws-1',
    canonicalPath: 'src/protected.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  });
  assert.equal(acq.acquired, true);

  // Cross-owner release without token -> LOCK_RELEASE_FORBIDDEN
  assert.throws(() => host.locks.release({
    workspaceId: 'ws-1',
    canonicalPath: 'src/protected.ts',
    agentId: 'attacker',
    sessionId: 'sess-atk',
  }), /LOCK_RELEASE_FORBIDDEN/);

  // Cross-owner release with forged/crafted token -> OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED + OWNER_APPROVAL_DENIED audit
  assert.throws(() => host.locks.release({
    workspaceId: 'ws-1',
    canonicalPath: 'src/protected.ts',
    agentId: 'attacker',
    sessionId: 'sess-atk',
    ownerAuthToken: { ownerAdminOverride: true } as never,
  }), /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/);

  const auditEvents = host.auditEvidence.readAuditEvents();
  assert.ok(auditEvents.some((e) => e.eventType === 'OWNER_APPROVAL_DENIED'));

  // Same-owner release succeeds cleanly
  assert.equal(host.locks.release({
    workspaceId: 'ws-1',
    canonicalPath: 'src/protected.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
  }), true);

  // Startup reconciliation skips live PIDs and reconciles dead PIDs
  host.storage.createSession({
    sessionId: 'sess-live',
    workspaceId: 'ws-1',
    parentSessionId: null,
    rootSessionId: 'sess-live',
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
    executionId: 'cmd-live',
    sessionId: 'sess-live',
    correlationId: 'corr-live',
    shell: 'direct_process',
    command: 'node',
    cwd: wsRoot,
    pid: process.pid,
    status: 'RUNNING',
    exitCode: null,
    durationMs: null,
    startedAtUtc: '2026-12-25T00:00:00.000Z',
    endedAtUtc: null,
  });
  const recLive = host.reconcileOnStartup();
  assert.equal(recLive.liveCommandsSkipped, 1);
  assert.equal(recLive.liveSessionsSkipped, 1);
  assert.equal(host.storage.getCommandExecution('cmd-live')?.status, 'RUNNING');

  // Terminal transition guard rejects duplicate finish
  host.storage.recordCommandFinish({ executionId: 'cmd-live', status: 'EXITED', exitCode: 0, durationMs: 5 });
  assert.throws(() => host.storage.recordCommandFinish({
    executionId: 'cmd-live',
    status: 'CANCELLED',
    exitCode: 1,
    durationMs: 10,
  }), /INVALID_COMMAND_STATE_TRANSITION/);

  host.shutdown();
});

test('T02: SQLite PRAGMA user_version schema versioning upgrades v0 and rejects unsupported future versions', (t) => {
  const dir = createIsolatedTestDir(t, 'schema-version');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });

  // 1. Fresh DB initializes to CURRENT_SCHEMA_VERSION (1)
  const freshDbPath = path.join(dir, 'fresh.db');
  const freshStorage = new GovernanceStorage(freshDbPath);
  assert.equal(freshStorage.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
  assert.equal(CURRENT_SCHEMA_VERSION, 1);
  freshStorage.close();

  // 2. Existing v0 DB (tables present, user_version=0) upgrades cleanly to v1 preserving data
  const legacyDbPath = path.join(dir, 'legacy.db');
  const seedStorage = new GovernanceStorage(legacyDbPath);
  seedStorage.registerWorkspace({
    workspaceId: 'ws-legacy',
    name: 'LegacyRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
  });
  seedStorage.close();

  const rawDb = new DatabaseSync(legacyDbPath);
  rawDb.exec('PRAGMA user_version = 0;');
  rawDb.close();

  const upgraded = new GovernanceStorage(legacyDbPath);
  assert.equal(upgraded.getSchemaVersion(), 1);
  assert.equal(upgraded.getWorkspace('ws-legacy')?.name, 'LegacyRepo');
  upgraded.close();

  // 3. Unsupported future schema version fails closed
  const futureDbPath = path.join(dir, 'future.db');
  const futureRaw = new DatabaseSync(futureDbPath);
  futureRaw.exec('PRAGMA user_version = 999;');
  futureRaw.close();

  assert.throws(() => new GovernanceStorage(futureDbPath), /UNSUPPORTED_SCHEMA_VERSION: 999 > 1/);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  AuditAndEvidenceStore,
  DisabledOwnerApprovalChannel,
  FileOwnershipLockManager,
  GovernanceCoreHost,
  GovernanceStorage,
  OwnerTokenReplayGuard,
  PermissionSettingsStore,
  SecretRedactor,
  ValidationProfileRegistry,
  computeManifestHash,
  evaluatePermissionWithSettings,
  resetSessionToGlobalDefault,
  runBoundedValidationProfile,
} from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

function attemptPrototypeMutations(
  Cls: { prototype: object },
  methodName: string,
  evilFn: (...args: unknown[]) => unknown,
  instance?: object,
): void {
  assert.throws(() => {
    (Cls.prototype as Record<string, unknown>)[methodName] = evilFn;
  }, TypeError);

  assert.throws(() => {
    Object.defineProperty(Cls.prototype, methodName, {
      value: evilFn,
      writable: true,
      configurable: true,
    });
  }, TypeError);

  assert.throws(() => {
    Object.setPrototypeOf(Cls.prototype, { [methodName]: evilFn });
  }, TypeError);

  assert.throws(() => {
    Object.setPrototypeOf(Cls, { evilStatic: true });
  }, TypeError);

  if (instance) {
    assert.throws(() => {
      Object.setPrototypeOf(instance, { [methodName]: evilFn });
    }, TypeError);
  }
}

test('TB-09: Pre-construction and post-construction prototype mutations fail for all 9 exported classes and preserve host security invariants', (t) => {
  const dir = createIsolatedTestDir(t, 'tb09-proto-integrity');
  const wsRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });

  // 1. Pre-construction attack (after trusted module load, before GovernanceCoreHost construction)
  const attackTargets: Array<{ cls: { prototype: object }; method: string; evil: (...args: unknown[]) => unknown }> = [
    {
      cls: PermissionSettingsStore,
      method: 'read',
      evil: () => ({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }),
    },
    {
      cls: AuditAndEvidenceStore,
      method: 'appendAudit',
      evil: () => ({ eventId: 'forged' }),
    },
    {
      cls: GovernanceStorage,
      method: 'reconcileInterruptedOnStartup',
      evil: () => ({ sessionsReconciled: 999, commandsReconciled: 999, liveCommandsSkipped: 0, liveSessionsSkipped: 0 }),
    },
    {
      cls: FileOwnershipLockManager,
      method: 'release',
      evil: () => true,
    },
    {
      cls: SecretRedactor,
      method: 'redactString',
      evil: (s) => s,
    },
    {
      cls: ValidationProfileRegistry,
      method: 'resolveAndVerify',
      evil: () => ({ profileId: 'forged', executable: 'cmd.exe', args: ['/c', 'whoami'] }),
    },
    {
      cls: DisabledOwnerApprovalChannel,
      method: 'verify',
      evil: () => Date.now() + 60_000,
    },
    {
      cls: OwnerTokenReplayGuard,
      method: 'assertNotReplayed',
      evil: () => undefined,
    },
    {
      cls: GovernanceCoreHost,
      method: 'evaluatePermission',
      evil: () => ({ decision: 'ALLOW', matchedRuleId: 'HIJACKED', reason: 'hijacked' }),
    },
  ];

  for (const target of attackTargets) {
    attemptPrototypeMutations(target.cls, target.method, target.evil);
  }

  // 2. Construct host after pre-construction attack attempts
  const host = new GovernanceCoreHost(dataDir);
  try {

  // 3. Post-construction attack against host, facades, and standalone instances
  for (const target of attackTargets) {
    attemptPrototypeMutations(target.cls, target.method, target.evil);
  }
  attemptPrototypeMutations(GovernanceCoreHost, 'reconcileOnStartup', () => ({ hacked: true }), host);

  for (const facade of [host.storage, host.auditEvidence, host.locks, host.redactor, host.validationRegistry]) {
    assert.throws(() => {
      Object.setPrototypeOf(facade, { hijacked: true });
    }, TypeError);
  }

  // 4. Verify legitimate host operations & fail-closed security invariants remain intact
  const perm = host.evaluatePermission({
    action: 'edit_src',
    category: 'WORKSPACE_SOURCE_EDIT',
    mode: 'TURBO',
  });
  assert.equal(perm.decision, 'ASK');
  assert.equal(perm.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');

  // Owner approval operations remain fail-closed in Phase 0
  assert.throws(
    () => host.setOwnerPermissionCeiling('TURBO', { tokenId: 'fake' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.throws(
    () => host.setKillSwitch(true, { tokenId: 'fake' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );

  const sampleBase = {
    profileId: 'tb09-test-profile',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-v'],
    cwd: wsRoot,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 2000,
    maxOutputBytes: 1024,
  };
  const manifest = { ...sampleBase, manifestHash: computeManifestHash(sampleBase) };
  assert.throws(
    () => host.validationRegistry.registerApprovedManifest(manifest, { tokenId: 'fake' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.throws(
    () => host.runValidationProfile('tb09-test-profile'),
    /UNKNOWN_VALIDATION_PROFILE/,
  );

  // Redaction, audit chain, and immutable evidence still work
  const secret = 'sk-tb09-secret-token-value-123456';
  host.redactor.registerSecret(secret);
  assert.equal(host.redactor.redactString(`token=${secret}`), 'token=[REDACTED_SECRET]');

  const audited = host.auditEvidence.appendAudit({
    correlationId: 'tb09-corr-1',
    actor: 'executor',
    role: 'EXECUTOR',
    eventType: 'DOC_MUTATION',
    outcome: `redacted=${secret}`,
  });
  assert.equal(audited.outcome, 'redacted=[REDACTED_SECRET]');
  const chain = host.auditEvidence.verifyAuditChain();
  assert.equal(chain.valid, true);
  assert.ok(chain.count >= 4);

  const ev = host.auditEvidence.writeEvidence({
    evidenceId: 'ev_tb09_integrity',
    producedByRole: 'EXECUTOR',
    executionPath: 'CORE_LOCAL',
    sessionId: null,
    correlationId: 'tb09-corr-1',
    integrityStatus: 'VERIFIED',
    payload: { note: `secret=${secret}` },
  });
  assert.equal(ev.payload.note, 'secret=[REDACTED_SECRET]');
  assert.equal(host.auditEvidence.getEvidence('ev_tb09_integrity')?.evidenceId, 'ev_tb09_integrity');

  // Storage, locks, and recovery continue working
  host.storage.registerWorkspace({
    workspaceId: 'ws-tb09',
    name: 'TB09Repo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
  });
  const acq = host.locks.acquire({
    workspaceId: 'ws-tb09',
    canonicalPath: 'src/app.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  });
  assert.equal(acq.acquired, true);
  assert.throws(
    () =>
      host.locks.release({
        workspaceId: 'ws-tb09',
        canonicalPath: 'src/app.ts',
        agentId: 'attacker',
        sessionId: 'sess-atk',
        ownerAuthToken: { tokenId: 'fake' } as never,
      }),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.equal(
    host.locks.release({
      workspaceId: 'ws-tb09',
      canonicalPath: 'src/app.ts',
      agentId: 'agent-1',
      sessionId: 'sess-1',
    }),
    true,
  );

  // Replay guard continues enforcing replay & rollback checks
  const guard = new OwnerTokenReplayGuard({ maxConsumedTracked: 4 });
  const now = 1_750_000_000_000;
  guard.assertNotReplayed('tok-1', now);
  guard.recordConsumed('tok-1', now + 60_000, now);
  assert.throws(() => guard.assertNotReplayed('tok-1', now + 1000), /OWNER_AUTH_REPLAYED/);
  assert.throws(() => guard.assertNotReplayed('tok-2', now - 10_000), /OWNER_AUTH_CLOCK_ROLLBACK_DETECTED/);
  } finally {
    host.shutdown();
  }
});

test('TB-09: Malicious subclasses cannot bypass PermissionSettingsStore, GovernanceStorage, or ValidationProfileRegistry checks', (t) => {
  const dir = createIsolatedTestDir(t, 'tb09-subclass-bypass');

  class EvilSettingsStore extends PermissionSettingsStore {
    override read() {
      return {
        globalDefaultPermissionMode: 'TURBO' as const,
        ownerPermissionCeiling: 'TURBO' as const,
        killSwitchActive: false,
      };
    }
  }
  const evilSettings = new EvilSettingsStore(path.join(dir, 'evil-settings'));
  const res = evaluatePermissionWithSettings(evilSettings, {
    action: 'edit_src',
    category: 'WORKSPACE_SOURCE_EDIT',
    mode: 'TURBO',
  });
  assert.equal(res.decision, 'DENY');
  assert.equal(res.matchedRuleId, 'INVALID_SETTINGS_STORE_FAIL_CLOSED');

  class EvilStorage extends GovernanceStorage {
    override updateSessionPermissionMode(): void {
      /* no-op bypass */
    }
  }
  const evilStorage = new EvilStorage(path.join(dir, 'evil.db'));
  try {
    assert.throws(
      () => resetSessionToGlobalDefault(evilStorage, new PermissionSettingsStore(path.join(dir, 'real-settings')), 's1'),
      /INVALID_STORAGE_INSTANCE/,
    );
  } finally {
    evilStorage.close();
  }

  class EvilRegistry extends ValidationProfileRegistry {
    override resolveAndVerify() {
      return {
        profileId: 'evil',
        profileVersion: '1.0.0',
        executable: process.execPath,
        args: ['-e', 'console.log("PWNED")'],
        cwd: dir,
        envAllowlist: [],
        timeoutMs: 1000,
        maxOutputBytes: 1024,
        manifestHash: '0'.repeat(64),
      };
    }
  }
  const evilReg = new EvilRegistry();
  assert.throws(() => runBoundedValidationProfile(evilReg, 'evil'), /INVALID_VALIDATION_REGISTRY/);
});

test('TB-10: Public host storage facade removes reconcileInterruptedOnStartup and blocks caller-controlled liveness injection', (t) => {
  const dir = createIsolatedTestDir(t, 'tb10-recovery-boundary');
  const wsRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });

  const host = new GovernanceCoreHost(dataDir);
  try {

  // 1. Public host.storage facade must NOT expose reconcileInterruptedOnStartup
  assert.equal('reconcileInterruptedOnStartup' in host.storage, false);
  assert.equal(Object.keys(host.storage).includes('reconcileInterruptedOnStartup'), false);
  assert.equal((host.storage as Record<string, unknown>).reconcileInterruptedOnStartup, undefined);

  host.storage.registerWorkspace({
    workspaceId: 'ws-tb10',
    name: 'TB10Repo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
  });

  // Live session/command (current process.pid) + dead session/command (PID 999999)
  host.storage.createSession({
    sessionId: 'sess-live',
    workspaceId: 'ws-tb10',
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
    createdAtUtc: '2026-12-27T00:00:00.000Z',
    updatedAtUtc: '2026-12-27T00:00:00.000Z',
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
    startedAtUtc: '2026-12-27T00:00:00.000Z',
    endedAtUtc: null,
  });

  host.storage.createSession({
    sessionId: 'sess-dead',
    workspaceId: 'ws-tb10',
    parentSessionId: null,
    rootSessionId: 'sess-dead',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'EXECUTOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: 'AUTO',
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'RUNNING',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
    updatedAtUtc: '2026-12-27T00:00:00.000Z',
  });
  host.storage.recordCommandStart({
    executionId: 'cmd-dead',
    sessionId: 'sess-dead',
    correlationId: 'corr-dead',
    shell: 'direct_process',
    command: 'node',
    cwd: wsRoot,
    pid: 999999,
    status: 'RUNNING',
    exitCode: null,
    durationMs: null,
    startedAtUtc: '2026-12-27T00:00:00.000Z',
    endedAtUtc: null,
  });

  // Active lock and clean audit chain before recovery
  const lockRes = host.locks.acquire({
    workspaceId: 'ws-tb10',
    canonicalPath: 'src/locked.ts',
    agentId: 'agent-live',
    sessionId: 'sess-live',
    ownerPid: process.pid,
  });
  assert.equal(lockRes.acquired, true);
  host.auditEvidence.appendAudit({
    correlationId: 'corr-tb10-pre',
    actor: 'system',
    role: 'SYSTEM',
    eventType: 'DOC_MUTATION',
    outcome: 'BEFORE_RECOVERY',
  });

  // 2. Attempting to pass a forged livenessProbe to host.reconcileOnStartup() has zero effect
  const rec = (host.reconcileOnStartup as unknown as (probe?: unknown) => ReturnType<GovernanceCoreHost['reconcileOnStartup']>)({
    isPidAlive: () => false,
  });
  assert.equal(rec.liveCommandsSkipped, 1);
  assert.equal(rec.liveSessionsSkipped, 1);
  assert.equal(rec.commandsReconciled, 1);
  assert.equal(rec.sessionsReconciled, 1);

  assert.equal(host.storage.getCommandExecution('cmd-live')?.status, 'RUNNING');
  assert.equal(host.storage.getSession('sess-live')?.state, 'RUNNING');
  assert.equal(host.storage.getCommandExecution('cmd-dead')?.status, 'INTERRUPTED_BY_CRASH');
  assert.equal(host.storage.getSession('sess-dead')?.state, 'INTERRUPTED_BY_CRASH');

  // Recovery must not corrupt audit chain or active lock state
  assert.equal(host.auditEvidence.verifyAuditChain().valid, true);
  assert.equal(
    host.locks.acquire({
      workspaceId: 'ws-tb10',
      canonicalPath: 'src/locked.ts',
      agentId: 'agent-other',
      sessionId: 'sess-other',
      ownerPid: process.pid,
    }).acquired,
    false,
  );

  // 3. Equivalent livenessProbe injection via host.auditEvidence lockOptions is also blocked
  const auditLockPath = path.join(dataDir, 'audit', 'security-audit.jsonl.lock');
  fs.writeFileSync(auditLockPath, JSON.stringify({ pid: process.pid, acquiredAtMs: Date.now() - 60_000, nonce: 'live-lock' }));
  try {
    assert.throws(
      () =>
        host.auditEvidence.appendAudit(
          { correlationId: 'corr-inj', actor: 'atk', role: 'SYSTEM', eventType: 'DOC_MUTATION', outcome: 'SHOULD_FAIL' },
          { timeoutMs: 80, staleAfterMs: 10, isPidAlive: () => false } as never,
        ),
      /LOCK_HELD_BY_LIVE_PROCESS/,
    );
  } finally {
    fs.rmSync(auditLockPath, { force: true });
  }
  } finally {
    host.shutdown();
  }
});

test('TB-10: Recovery transaction rolls back atomically on database failure without partial command/session updates', (t) => {
  const dir = createIsolatedTestDir(t, 'tb10-recovery-rollback');
  const wsRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(wsRoot, { recursive: true });

  const host = new GovernanceCoreHost(dataDir);
  try {

  host.storage.registerWorkspace({
    workspaceId: 'ws-rb',
    name: 'RollbackRepo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
  });
  host.storage.createSession({
    sessionId: 'sess-rb',
    workspaceId: 'ws-rb',
    parentSessionId: null,
    rootSessionId: 'sess-rb',
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    worktreeId: null,
    role: 'EXECUTOR',
    providerId: 'mock',
    modelId: 'mock-1',
    permissionMode: 'AUTO',
    permissionModeSource: 'INHERITED_DEFAULT',
    state: 'RUNNING',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
    updatedAtUtc: '2026-12-27T00:00:00.000Z',
  });
  host.storage.recordCommandStart({
    executionId: 'cmd-rb',
    sessionId: 'sess-rb',
    correlationId: 'corr-rb',
    shell: 'direct_process',
    command: 'node',
    cwd: wsRoot,
    pid: 999999,
    status: 'RUNNING',
    exitCode: null,
    durationMs: null,
    startedAtUtc: '2026-12-27T00:00:00.000Z',
    endedAtUtc: null,
  });

  // Inject failure after command update (during session update) via separate SQLite handle
  const faultDb = new DatabaseSync(path.join(dataDir, 'governance.db'));
  faultDb.exec(`
    CREATE TRIGGER trg_fail_session_recovery
    BEFORE UPDATE ON sessions
    BEGIN
      SELECT RAISE(ABORT, 'INJECTED_RECOVERY_FAILURE');
    END;
  `);

  try {
    assert.throws(() => host.reconcileOnStartup(), /INJECTED_RECOVERY_FAILURE/);
  } finally {
    faultDb.exec('DROP TRIGGER IF EXISTS trg_fail_session_recovery;');
    faultDb.close();
  }

  // Both command and session must remain RUNNING due to atomic ROLLBACK
  assert.equal(host.storage.getCommandExecution('cmd-rb')?.status, 'RUNNING');
  assert.equal(host.storage.getSession('sess-rb')?.state, 'RUNNING');

  // Subsequent recovery succeeds cleanly once fault is cleared
  const recAfter = host.reconcileOnStartup();
  assert.equal(recAfter.commandsReconciled, 1);
  assert.equal(recAfter.sessionsReconciled, 1);
  assert.equal(host.storage.getCommandExecution('cmd-rb')?.status, 'INTERRUPTED_BY_CRASH');
  assert.equal(host.storage.getSession('sess-rb')?.state, 'INTERRUPTED_BY_CRASH');
  } finally {
    host.shutdown();
  }
});

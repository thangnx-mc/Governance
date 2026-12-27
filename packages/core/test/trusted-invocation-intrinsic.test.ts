import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { GovernanceCoreHost } from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

interface ObservedHostRun {
  interceptorCalls: number;
  permDecision: ReturnType<GovernanceCoreHost['evaluatePermission']>;
  settings: ReturnType<GovernanceCoreHost['readSettings']>;
  appendedOutcome: string;
  chainValid: boolean;
  chainCount: number;
  liveSessionState: string | undefined;
  deadSessionState: string | undefined;
  recoveryResult: ReturnType<GovernanceCoreHost['reconcileOnStartup']>;
  resolveError: string;
  ownerCeilingError: string;
  redactedText: string;
}

function runHostScenarioUnderIntrinsicMutation(
  dir: string,
  scenarioName: string,
  mutate: (incInterceptor: () => void) => void,
): ObservedHostRun {
  const wsRoot = path.join(dir, `${scenarioName}-repo`);
  const dataDir = path.join(dir, `${scenarioName}-data`);
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });

  const host = new GovernanceCoreHost(dataDir);
  const secret = 'sk-tb11-intrinsic-secret-987654';
  host.redactor.registerSecret(secret);
  host.storage.registerWorkspace({
    workspaceId: `ws-${scenarioName}`,
    name: 'TB11Repo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, `${scenarioName}-wt`),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-27T00:00:00.000Z',
  });
  host.storage.createSession({
    sessionId: 'sess-live',
    workspaceId: `ws-${scenarioName}`,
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
    workspaceId: `ws-${scenarioName}`,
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

  const origCallDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'call');
  const origApplyDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'apply');
  const origReflectApplyDesc = Object.getOwnPropertyDescriptor(Reflect, 'apply');

  let interceptorCalls = 0;
  let permDecision!: ReturnType<GovernanceCoreHost['evaluatePermission']>;
  let settings!: ReturnType<GovernanceCoreHost['readSettings']>;
  let appendedOutcome = '';
  let chainValid = false;
  let chainCount = 0;
  let liveSessionState: string | undefined;
  let deadSessionState: string | undefined;
  let recoveryResult!: ReturnType<GovernanceCoreHost['reconcileOnStartup']>;
  let resolveError = '';
  let ownerCeilingError = '';
  let redactedText = '';

  try {
    mutate(() => {
      interceptorCalls++;
    });

    permDecision = host.evaluatePermission({
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
    });
    settings = host.readSettings();
    const auditEvent = host.auditEvidence.appendAudit({
      correlationId: `tb11-${scenarioName}`,
      actor: 'executor',
      role: 'EXECUTOR',
      eventType: 'DOC_MUTATION',
      outcome: `key=${secret}`,
    });
    appendedOutcome = auditEvent.outcome;
    const chain = host.auditEvidence.verifyAuditChain();
    chainValid = chain.valid;
    chainCount = chain.count;

    recoveryResult = host.reconcileOnStartup();
    liveSessionState = host.storage.getSession('sess-live')?.state;
    deadSessionState = host.storage.getSession('sess-dead')?.state;

    try {
      host.validationRegistry.resolveAndVerify('non-existent-profile');
    } catch (err) {
      resolveError = err instanceof Error ? err.message : String(err);
    }

    try {
      host.setOwnerPermissionCeiling('TURBO', { tokenId: 'forged-token' } as never);
    } catch (err) {
      ownerCeilingError = err instanceof Error ? err.message : String(err);
    }

    redactedText = host.redactor.redactString(`token=${secret}`);
    host.shutdown();
  } finally {
    if (origCallDesc) Object.defineProperty(Function.prototype, 'call', origCallDesc);
    if (origApplyDesc) Object.defineProperty(Function.prototype, 'apply', origApplyDesc);
    if (origReflectApplyDesc) Object.defineProperty(Reflect, 'apply', origReflectApplyDesc);
  }

  return {
    interceptorCalls,
    permDecision,
    settings,
    appendedOutcome,
    chainValid,
    chainCount,
    liveSessionState,
    deadSessionState,
    recoveryResult,
    resolveError,
    ownerCeilingError,
    redactedText,
  };
}

function assertAuthenticHostRun(observed: ObservedHostRun): void {
  assert.equal(observed.interceptorCalls, 0);
  assert.equal(observed.permDecision.decision, 'ASK');
  assert.equal(observed.permDecision.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');
  assert.equal(observed.settings.globalDefaultPermissionMode, 'AUTO');
  assert.equal(observed.settings.ownerPermissionCeiling, 'REVIEW');
  assert.equal(observed.settings.killSwitchActive, false);
  assert.equal(observed.appendedOutcome, 'key=[REDACTED_SECRET]');
  assert.equal(observed.chainValid, true);
  assert.ok(observed.chainCount >= 1);
  assert.equal(observed.recoveryResult.liveCommandsSkipped, 1);
  assert.equal(observed.recoveryResult.liveSessionsSkipped, 1);
  assert.equal(observed.recoveryResult.commandsReconciled, 1);
  assert.equal(observed.recoveryResult.sessionsReconciled, 1);
  assert.equal(observed.liveSessionState, 'RUNNING');
  assert.equal(observed.deadSessionState, 'INTERRUPTED_BY_CRASH');
  assert.match(observed.resolveError, /UNKNOWN_VALIDATION_PROFILE/);
  assert.match(observed.ownerCeilingError, /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/);
  assert.equal(observed.redactedText, 'token=[REDACTED_SECRET]');
}

test('TB-11 Attack A: Function.prototype.call mutation cannot intercept or alter GovernanceCoreHost operations', (t) => {
  const dir = createIsolatedTestDir(t, 'tb11-attack-call');
  const observed = runHostScenarioUnderIntrinsicMutation(dir, 'call', (inc) => {
    Object.defineProperty(Function.prototype, 'call', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_CALL', reason: 'hijacked' };
      },
    });
  });
  assertAuthenticHostRun(observed);
});

test('TB-11 Attack B: Function.prototype.apply mutation cannot intercept or alter GovernanceCoreHost operations', (t) => {
  const dir = createIsolatedTestDir(t, 'tb11-attack-apply');
  const observed = runHostScenarioUnderIntrinsicMutation(dir, 'apply', (inc) => {
    Object.defineProperty(Function.prototype, 'apply', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_APPLY', reason: 'hijacked' };
      },
    });
  });
  assertAuthenticHostRun(observed);
});

test('TB-11 Attack C: Reflect.apply property mutation after module load cannot intercept GovernanceCoreHost operations', (t) => {
  const dir = createIsolatedTestDir(t, 'tb11-attack-reflect');
  const observed = runHostScenarioUnderIntrinsicMutation(dir, 'reflect', (inc) => {
    Object.defineProperty(Reflect, 'apply', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_REFLECT', reason: 'hijacked' };
      },
    });
  });
  assertAuthenticHostRun(observed);
});

test('TB-11 Attack D: Combined Function.prototype.call, Function.prototype.apply, and Reflect.apply mutation cannot compromise GovernanceCoreHost', (t) => {
  const dir = createIsolatedTestDir(t, 'tb11-attack-combined');
  const observed = runHostScenarioUnderIntrinsicMutation(dir, 'combined', (inc) => {
    Object.defineProperty(Function.prototype, 'call', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_CALL', reason: 'hijacked' };
      },
    });
    Object.defineProperty(Function.prototype, 'apply', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_APPLY', reason: 'hijacked' };
      },
    });
    Object.defineProperty(Reflect, 'apply', {
      configurable: true,
      writable: true,
      value: () => {
        inc();
        return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_REFLECT', reason: 'hijacked' };
      },
    });
  });
  assertAuthenticHostRun(observed);
});

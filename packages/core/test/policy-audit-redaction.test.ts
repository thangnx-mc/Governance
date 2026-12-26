import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as coreExports from '../src/index.ts';
import {
  AuditAndEvidenceStore,
  PermissionSettingsStore,
  SecretRedactor,
  evaluatePermissionWithSettings,
} from '../src/index.ts';
import {
  InternalAuthenticatedOwnerChannel,
  bindTrustedOwnerChannelForInternalUse,
} from '../src/owner-authority.internal.ts';
import { evaluatePermission } from '../src/permission-engine.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('Permission Engine: fail-closed default DENY, Review/Auto/Turbo, Turbo non-bypass, immutable DENY, Kill Switch', () => {
  // Unknown category -> fail-closed DENY
  const unknown = evaluatePermission({
    action: 'unknown_op',
    category: 'UNKNOWN_CATEGORY' as never,
    mode: 'TURBO',
    ceiling: 'TURBO',
  });
  assert.equal(unknown.decision, 'DENY');

  // Workspace edit: REVIEW -> ASK, AUTO -> ALLOW, TURBO -> ALLOW (under TURBO ceiling)
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'REVIEW', ceiling: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'AUTO', ceiling: 'TURBO' }).decision,
    'ALLOW',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'ALLOW',
  );

  // Turbo CANNOT bypass deployment/publishing/production/arbitrary shell or security boundaries
  assert.equal(
    evaluatePermission({ action: 'deploy_prod', category: 'DEPLOYMENT_OR_PUBLISH', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'prod_db', category: 'PRODUCTION_CHANGE', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'raw_shell', category: 'ARBITRARY_SHELL', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'escalate', category: 'PRIVILEGE_ESCALATION', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_policy', category: 'SECURITY_POLICY_CHANGE', mode: 'TURBO', ceiling: 'TURBO' }).decision,
    'DENY',
  );

  // Immutable DENY wins even in TURBO
  assert.equal(
    evaluatePermission({
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
      ceiling: 'TURBO',
      rules: [{ ruleId: 'R1', actionPattern: 'edit_src', effect: 'DENY', immutable: true }],
    }).decision,
    'DENY',
  );

  // Owner Kill Switch blocks everything
  assert.equal(
    evaluatePermission({
      action: 'read_doc',
      category: 'READ_FILE',
      mode: 'TURBO',
      ceiling: 'TURBO',
      killSwitchActive: true,
    }).decision,
    'DENY',
  );
});

test('Audit & Evidence store redacts secrets deterministically and preserves provenance', (t) => {
  const dir = createIsolatedTestDir(t, 'audit-redact');
  const redactor = new SecretRedactor();
  const customToken = 'super-secret-oauth-value-987654';
  redactor.registerSecret(customToken);

  const store = new AuditAndEvidenceStore(path.join(dir, 'data'), redactor);
  store.appendAudit({
    correlationId: 'corr-1',
    actor: 'executor-1',
    role: 'EXECUTOR',
    eventType: 'PERMISSION_EVALUATED',
    decision: 'ALLOW',
    outcome: `Authorized with token ${customToken} and Bearer abcdefghijklmnop`,
    details: { apiKey: 'sk-1234567890abcdefghij' },
  });

  const events = store.readAuditEvents();
  assert.equal(events.length, 1);
  assert.ok(!events[0].outcome.includes(customToken));
  assert.ok(!events[0].outcome.includes('abcdefghijklmnop'));
  assert.equal((events[0].details as Record<string, unknown>).apiKey, '[REDACTED]');

  const ev = store.writeEvidence({
    evidenceId: 'ev_phase0_1',
    producedByRole: 'SYSTEM',
    executionPath: 'CORE_LOCAL',
    correlationId: 'corr-1',
    integrityStatus: 'VERIFIED',
    payload: { accessToken: 'secret-tok', note: 'ok' },
  });
  assert.equal(ev.payload.accessToken, '[REDACTED]');
  assert.equal(store.getEvidence('ev_phase0_1')?.integrityStatus, 'VERIFIED');
});

test('AUD-04/07/10: Permission ceiling/validation, snake_case/header redaction, and tamper-evident audit chain', (t) => {
  const dir = createIsolatedTestDir(t, 'aud-pol-aud');
  const dataDir = path.join(dir, 'data');

  // AUD-07: Ceiling clamping & fail-closed invalid inputs
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO', ceiling: 'REVIEW' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO', ceiling: 'AUTO' }).decision,
    'ALLOW',
  );
  assert.equal(
    evaluatePermission({ action: '   ', category: 'READ_FILE', mode: 'AUTO', ceiling: 'AUTO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'INVALID' as never, ceiling: 'AUTO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'AUTO', ceiling: undefined as never }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'AUTO', ceiling: 'BOGUS' as never }).decision,
    'DENY',
  );

  // Corrupted settings.json fails closed
  const settingsStore = new PermissionSettingsStore(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ globalDefaultPermissionMode: 'BOGUS', killSwitchActive: false }));
  assert.throws(() => settingsStore.read(), /INVALID_PERMISSION_SETTINGS/);

  // AUD-04: Longest-first registered secrets, Basic/x-api-key headers, snake_case keys
  const redactor = new SecretRedactor();
  redactor.registerSecret('short-tok');
  redactor.registerSecret('short-tok-extended-999');
  const redactedStr = redactor.redactString('short-tok-extended-999 Basic dXNlcjpwYXNzMTIz x-api-key: mysecret123');
  assert.ok(!redactedStr.includes('short-tok'));
  assert.ok(!redactedStr.includes('dXNlcjpwYXNzMTIz'));
  assert.ok(!redactedStr.includes('mysecret123'));

  const redactedObj = redactor.redactValue({
    api_key: 'a',
    access_token: 'b',
    refresh_token: 'c',
    client_secret: 'd',
    private_key: 'e',
    tunnel_token: 'f',
    authorization: 'g',
    safe: 'visible',
  });
  for (const k of ['api_key', 'access_token', 'refresh_token', 'client_secret', 'private_key', 'tunnel_token', 'authorization'] as const) {
    assert.equal(redactedObj[k], '[REDACTED]');
  }
  assert.equal(redactedObj.safe, 'visible');

  // AUD-10: Evidence ID validation, immutability, and audit hash chain verification
  const store = new AuditAndEvidenceStore(dataDir, redactor);
  assert.throws(() => store.writeEvidence({
    evidenceId: '../escape',
    producedByRole: 'SYSTEM',
    executionPath: 'CORE_LOCAL',
    correlationId: 'corr-1',
    integrityStatus: 'VERIFIED',
    payload: {},
  }), /INVALID_EVIDENCE_ID/);

  store.writeEvidence({
    evidenceId: 'ev_imm_1',
    producedByRole: 'SYSTEM',
    executionPath: 'CORE_LOCAL',
    correlationId: 'corr-1',
    integrityStatus: 'VERIFIED',
    payload: { ok: true },
  });
  assert.throws(() => store.writeEvidence({
    evidenceId: 'ev_imm_1',
    producedByRole: 'SYSTEM',
    executionPath: 'CORE_LOCAL',
    correlationId: 'corr-1',
    integrityStatus: 'VERIFIED',
    payload: { ok: false },
  }), /EVIDENCE_ALREADY_EXISTS_IMMUTABLE/);

  store.appendAudit({ correlationId: 'c1', actor: 'sys', role: 'SYSTEM', eventType: 'PERMISSION_EVALUATED', outcome: 'ALLOW' });
  store.appendAudit({ correlationId: 'c2', actor: 'sys', role: 'SYSTEM', eventType: 'DOC_MUTATION', outcome: 'OK' });
  assert.deepEqual(store.verifyAuditChain(), { valid: true, count: 2 });

  // Tamper with first audit line and verify chain detects it
  const auditPath = path.join(dataDir, 'audit', 'security-audit.jsonl');
  const lines = fs.readFileSync(auditPath, 'utf8').trim().split(/\r?\n/);
  const tampered = JSON.parse(lines[0]) as Record<string, unknown>;
  tampered.outcome = 'TAMPERED';
  lines[0] = JSON.stringify(tampered);
  fs.writeFileSync(auditPath, lines.join('\n') + '\n');
  const chainAfterTamper = store.verifyAuditChain();
  assert.equal(chainAfterTamper.valid, false);
  assert.match(chainAfterTamper.error ?? '', /ENTRY_HASH_MISMATCH_AT_INDEX_0/);

  // Appending to corrupted audit chain MUST fail closed
  assert.throws(
    () => store.appendAudit({ correlationId: 'c3', actor: 'sys', role: 'SYSTEM', eventType: 'DOC_MUTATION', outcome: 'OK' }),
    /AUDIT_CHAIN_CORRUPTED_BEFORE_APPEND/,
  );
});

test('NEW-05: Owner Permission Ceiling blocks explicit ALLOW rules & evaluatePermissionWithSettings fails closed', (t) => {
  const dir = createIsolatedTestDir(t, 'new05-policy-ceiling');
  const dataDir = path.join(dir, 'data');

  // Explicit ALLOW rule MUST NOT bypass Owner Permission Ceiling (REVIEW)
  assert.equal(
    evaluatePermission({
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
      ceiling: 'REVIEW',
      rules: [{ ruleId: 'ALLOW_EDIT', actionPattern: 'edit_src', effect: 'ALLOW' }],
    }).decision,
    'ASK',
  );

  // Explicit DENY wins before BOUNDARY_ASK on DEPLOYMENT_OR_PUBLISH
  assert.equal(
    evaluatePermission({
      action: 'deploy_prod',
      category: 'DEPLOYMENT_OR_PUBLISH',
      mode: 'TURBO',
      ceiling: 'TURBO',
      rules: [{ ruleId: 'DENY_DEPLOY', actionPattern: 'deploy_prod', effect: 'DENY' }],
    }).decision,
    'DENY',
  );

  // Non-boolean killSwitchActive fails closed
  assert.equal(
    evaluatePermission({
      action: 'read_doc',
      category: 'READ_FILE',
      mode: 'AUTO',
      ceiling: 'AUTO',
      killSwitchActive: 'false' as never,
    }).decision,
    'DENY',
  );

  // IR-02 & TB-02: First-install settings default conservatively to ownerPermissionCeiling: 'REVIEW',
  // caller-supplied ceiling cannot elevate, and unauthenticated ceiling/Kill Switch mutations fail closed.
  assert.equal('evaluatePermission' in coreExports, false);
  const settingsStore = new PermissionSettingsStore(dataDir);
  assert.equal(settingsStore.read().ownerPermissionCeiling, 'REVIEW');
  assert.throws(
    () => settingsStore.setOwnerPermissionCeiling('TURBO', { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.throws(
    () => settingsStore.setKillSwitch(true, { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.equal(settingsStore.read().ownerPermissionCeiling, 'REVIEW');

  // Bind internal authenticated channel for authorized ceiling & Kill Switch mutation verification
  const ownerChannel = new InternalAuthenticatedOwnerChannel();
  bindTrustedOwnerChannelForInternalUse(settingsStore, ownerChannel);

  assert.equal(
    (
      evaluatePermissionWithSettings as unknown as (
        s: PermissionSettingsStore,
        i: Record<string, unknown>,
      ) => ReturnType<typeof evaluatePermissionWithSettings>
    )(settingsStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
      ceiling: 'TURBO',
      rules: [{ ruleId: 'ALLOW_EDIT', actionPattern: 'edit_src', effect: 'ALLOW' }],
    }).decision,
    'ASK',
  );

  // Changing Global Default never alters ownerPermissionCeiling
  settingsStore.setGlobalDefaultPermissionMode('TURBO');
  assert.equal(settingsStore.read().ownerPermissionCeiling, 'REVIEW');

  // Valid Owner token updates ceiling; replay fails closed
  const autoCeilingTok = ownerChannel.issueApprovedAuthorization({
    scope: 'OWNER_CEILING_UPDATE',
    targetId: 'settings:owner_permission_ceiling:AUTO',
  });
  settingsStore.setOwnerPermissionCeiling('AUTO', autoCeilingTok);
  assert.throws(
    () => settingsStore.setOwnerPermissionCeiling('AUTO', autoCeilingTok),
    /OWNER_AUTH_REPLAYED/,
  );
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
    }).decision,
    'ALLOW',
  );

  // Kill Switch activate & revoke via trusted Owner tokens
  const ksOnTok = ownerChannel.issueApprovedAuthorization({
    scope: 'KILL_SWITCH_UPDATE',
    targetId: 'settings:kill_switch:ACTIVATE',
  });
  settingsStore.setKillSwitch(true, ksOnTok);
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'read_doc',
      category: 'READ_FILE',
      mode: 'TURBO',
    }).matchedRuleId,
    'KILL_SWITCH',
  );
  const ksOffTok = ownerChannel.issueApprovedAuthorization({
    scope: 'KILL_SWITCH_UPDATE',
    targetId: 'settings:kill_switch:REVOKE',
  });
  settingsStore.setKillSwitch(false, ksOffTok);

  const reviewCeilingTok = ownerChannel.issueApprovedAuthorization({
    scope: 'OWNER_CEILING_UPDATE',
    targetId: 'settings:owner_permission_ceiling:REVIEW',
  });
  settingsStore.setOwnerPermissionCeiling('REVIEW', reviewCeilingTok);
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
    }).decision,
    'ASK',
  );

  // Missing or corrupted ceiling fails closed via evaluatePermissionWithSettings
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ globalDefaultPermissionMode: 'AUTO', killSwitchActive: false }));
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'read_doc',
      category: 'READ_FILE',
      mode: 'AUTO',
    }).matchedRuleId,
    'SETTINGS_UNAVAILABLE_FAIL_CLOSED',
  );
  fs.rmSync(path.join(dataDir, 'settings.json'));
  const missingRes = evaluatePermissionWithSettings(settingsStore, {
    action: 'read_doc',
    category: 'READ_FILE',
    mode: 'AUTO',
  });
  assert.equal(missingRes.decision, 'DENY');
  assert.equal(missingRes.matchedRuleId, 'SETTINGS_UNAVAILABLE_FAIL_CLOSED');
});

test('NEW-08 & NEW-09: Multi-process concurrent audit append and evidence no-clobber race', async (t) => {
  const dir = createIsolatedTestDir(t, 'new08-new09-race');
  const dataDir = path.join(dir, 'data');
  const indexModuleUrl = pathToFileURL(path.resolve('packages/core/src/index.ts')).href;

  // Initialize directory
  const initStore = new AuditAndEvidenceStore(dataDir);
  assert.equal(initStore.verifyAuditChain().valid, true);

  // 4 concurrent Node child processes appending 5 audit events each + racing on the same evidenceId
  const runWorker = (workerId: number): Promise<{ evCreated: boolean; evCollision: boolean }> =>
    new Promise((resolve, reject) => {
      const script = `
        import { AuditAndEvidenceStore } from ${JSON.stringify(indexModuleUrl)};
        const store = new AuditAndEvidenceStore(${JSON.stringify(dataDir)});
        for (let i = 0; i < 5; i++) {
          store.appendAudit({
            correlationId: 'race-${workerId}-' + i,
            actor: 'worker-${workerId}',
            role: 'EXECUTOR',
            eventType: 'PERMISSION_EVALUATED',
            outcome: 'ALLOW',
          });
        }
        let evCreated = false;
        let evCollision = false;
        try {
          store.writeEvidence({
            evidenceId: 'ev_race_shared',
            producedByRole: 'EXECUTOR',
            executionPath: 'CORE_LOCAL',
            correlationId: 'corr-worker-${workerId}',
            integrityStatus: 'VERIFIED',
            payload: { winner: ${workerId} },
          });
          evCreated = true;
        } catch (err) {
          if (err && err.message && err.message.includes('EVIDENCE_ALREADY_EXISTS_IMMUTABLE')) {
            evCollision = true;
          } else {
            throw err;
          }
        }
        process.stdout.write(JSON.stringify({ evCreated, evCollision }));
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
        if (code !== 0) reject(new Error(`Worker ${workerId} exited ${code}: ${err}`));
        else resolve(JSON.parse(out.trim()));
      });
    });

  const results = await Promise.all([0, 1, 2, 3].map((i) => runWorker(i)));
  const creators = results.filter((r) => r.evCreated);
  const collisions = results.filter((r) => r.evCollision);
  assert.equal(creators.length, 1);
  assert.equal(collisions.length, 3);

  const verifier = new AuditAndEvidenceStore(dataDir);
  const chain = verifier.verifyAuditChain();
  assert.equal(chain.valid, true);
  assert.equal(chain.count, 20);
  const savedEv = verifier.getEvidence('ev_race_shared');
  assert.ok(savedEv !== null);
  assert.equal(typeof savedEv.payload.winner, 'number');
});

test('IR-03: Crash-safe audit lock recovery (real dead child PID, concurrent recovery, live-owner protection, safe readers)', async (t) => {
  const dir = createIsolatedTestDir(t, 'ir03-audit-lock');
  const dataDir = path.join(dir, 'data');
  const store = new AuditAndEvidenceStore(dataDir);
  const lockPath = path.join(dataDir, 'audit', 'security-audit.jsonl.lock');
  const indexUrl = pathToFileURL(path.resolve('packages/core/src/index.ts')).href;

  // 1. Live owner holding an old-timestamped lock MUST NOT be stolen
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, acquiredAtMs: Date.now() - 60_000, nonce: 'live-1' }));
  assert.throws(
    () =>
      store.appendAudit(
        { correlationId: 'c-live', actor: 'sys', role: 'SYSTEM', eventType: 'DOC_MUTATION', outcome: 'OK' },
        { timeoutMs: 80, staleAfterMs: 10 },
      ),
    /LOCK_HELD_BY_LIVE_PROCESS/,
  );
  fs.rmSync(lockPath, { force: true });

  // 2. Real child process crashes while holding lock -> two concurrent processes race to recover & append
  const crashedChildPid = await new Promise<number>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(lockPath)}, JSON.stringify({ pid: process.pid, acquiredAtMs: Date.now() - 10000, nonce: 'dead-child-1' })); process.exit(1);`,
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    const cpid = child.pid!;
    child.on('exit', (code) => {
      if (code === 1) resolve(cpid);
      else reject(new Error(`Expected crash exit 1, got ${code}`));
    });
  });
  assert.ok(crashedChildPid > 0);

  const runRecoverWorker = (idx: number) =>
    new Promise<void>((resolve, reject) => {
      const script = `
        import { AuditAndEvidenceStore } from ${JSON.stringify(indexUrl)};
        const s = new AuditAndEvidenceStore(${JSON.stringify(dataDir)});
        s.appendAudit({ correlationId: 'rec-${idx}', actor: 'w-${idx}', role: 'SYSTEM', eventType: 'DOC_MUTATION', outcome: 'RECOVERED' }, { timeoutMs: 2000, staleAfterMs: 100 });
        const check = s.verifyAuditChain({ timeoutMs: 2000, staleAfterMs: 100 });
        if (!check.valid) throw new Error('CHAIN_INVALID_AFTER_RECOVERY');
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let err = '';
      child.stderr.on('data', (d) => { err += String(d); });
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Recovery worker ${idx} exited ${code}: ${err}`));
        else resolve();
      });
    });

  await Promise.all([runRecoverWorker(1), runRecoverWorker(2)]);
  const finalChain = store.verifyAuditChain();
  assert.equal(finalChain.valid, true);
  assert.equal(finalChain.count, 2);
});

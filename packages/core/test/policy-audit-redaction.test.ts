import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as coreExports from '../src/index.ts';
import {
  AuditAndEvidenceStore,
  GovernanceCoreHost,
  PermissionSettingsStore,
  SecretRedactor,
  evaluatePermissionWithSettings,
} from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('Permission Engine: fail-closed default DENY, Review/Auto/Turbo, Turbo non-bypass, immutable DENY, Kill Switch', (t) => {
  const dir = createIsolatedTestDir(t, 'perm-engine');
  const turboStore = new PermissionSettingsStore(path.join(dir, 'turbo-data'));
  fs.writeFileSync(
    path.join(dir, 'turbo-data', 'settings.json'),
    JSON.stringify({ globalDefaultPermissionMode: 'AUTO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }),
  );

  // Unknown category -> fail-closed DENY
  const unknown = evaluatePermissionWithSettings(turboStore, {
    action: 'unknown_op',
    category: 'UNKNOWN_CATEGORY' as never,
    mode: 'TURBO',
  });
  assert.equal(unknown.decision, 'DENY');

  // Workspace edit: REVIEW -> ASK, AUTO -> ALLOW, TURBO -> ALLOW (under TURBO ceiling)
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'REVIEW' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'AUTO' }).decision,
    'ALLOW',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' }).decision,
    'ALLOW',
  );

  // Turbo CANNOT bypass deployment/publishing/production/arbitrary shell or security boundaries
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'deploy_prod', category: 'DEPLOYMENT_OR_PUBLISH', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'prod_db', category: 'PRODUCTION_CHANGE', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'raw_shell', category: 'ARBITRARY_SHELL', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'escalate', category: 'PRIVILEGE_ESCALATION', mode: 'TURBO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermissionWithSettings(turboStore, { action: 'edit_policy', category: 'SECURITY_POLICY_CHANGE', mode: 'TURBO' }).decision,
    'DENY',
  );

  // Immutable DENY wins even in TURBO
  assert.equal(
    evaluatePermissionWithSettings(turboStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
      rules: [{ ruleId: 'R1', actionPattern: 'edit_src', effect: 'DENY', immutable: true }],
    }).decision,
    'DENY',
  );

  // Owner Kill Switch blocks everything
  const ksStore = new PermissionSettingsStore(path.join(dir, 'ks-data'));
  fs.writeFileSync(
    path.join(dir, 'ks-data', 'settings.json'),
    JSON.stringify({ globalDefaultPermissionMode: 'AUTO', ownerPermissionCeiling: 'TURBO', killSwitchActive: true }),
  );
  assert.equal(
    evaluatePermissionWithSettings(ksStore, {
      action: 'read_doc',
      category: 'READ_FILE',
      mode: 'TURBO',
    }).decision,
    'DENY',
  );

  // Fake settingsStore stub fails closed (TB-05)
  const fakeStore = { read: () => ({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }) };
  assert.equal(
    evaluatePermissionWithSettings(fakeStore as never, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' }).matchedRuleId,
    'INVALID_SETTINGS_STORE_FAIL_CLOSED',
  );

  // TB-06 & TB-07: GovernanceCoreHost.evaluatePermission() binds strictly to private #settings in #dataDir,
  // and cannot be bypassed via runtime property assignment, Object.defineProperty, or reflection.
  const hostDir = path.join(dir, 'host-data');
  const host = new GovernanceCoreHost(hostDir);
  try {
    const attackerDir = path.join(dir, 'attacker-data');
    const attackerStore = new PermissionSettingsStore(attackerDir);
    fs.writeFileSync(
      path.join(attackerDir, 'settings.json'),
      JSON.stringify({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }),
    );

    // 1. Reflection: 'settings' and 'approvalChannel' are NOT exposed on host
    assert.equal('settings' in host, false);
    assert.equal('approvalChannel' in host, false);
    assert.equal(Object.keys(host).includes('settings'), false);
    assert.equal(Object.getOwnPropertyNames(host).includes('settings'), false);
    assert.equal(Reflect.ownKeys(host).includes('settings'), false);

    // 2. Direct property assignment throws TypeError and cannot substitute #settings
    assert.throws(() => {
      (host as unknown as Record<string, unknown>).settings = attackerStore;
    }, TypeError);
    assert.equal(host.evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' }).decision, 'ASK');

    // 3. Object.defineProperty throws TypeError and cannot substitute #settings
    assert.throws(() => {
      Object.defineProperty(host, 'settings', { value: attackerStore, configurable: true, writable: true });
    }, TypeError);
    const hostEval = host.evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' });
    assert.equal(hostEval.decision, 'ASK');
    assert.equal(hostEval.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');

    // 4. Legitimate settings updates work while Kill Switch persisted on disk cannot be bypassed
    host.setGlobalDefaultPermissionMode('REVIEW');
    assert.equal(host.readSettings().globalDefaultPermissionMode, 'REVIEW');
    fs.writeFileSync(
      path.join(hostDir, 'settings.json'),
      JSON.stringify({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: true }),
    );
    assert.throws(() => {
      (host as unknown as Record<string, unknown>).settings = attackerStore;
    }, TypeError);
    const ksEval = host.evaluatePermission({ action: 'read_doc', category: 'READ_FILE', mode: 'TURBO' });
    assert.equal(ksEval.decision, 'DENY');
    assert.equal(ksEval.matchedRuleId, 'KILL_SWITCH');

    // 5. Corrupted settings.json fails closed
    fs.writeFileSync(path.join(hostDir, 'settings.json'), '{bad-json');
    assert.equal(
      host.evaluatePermission({ action: 'read_doc', category: 'READ_FILE', mode: 'AUTO' }).matchedRuleId,
      'SETTINGS_UNAVAILABLE_FAIL_CLOSED',
    );

    // 6. Standalone PermissionSettingsStore and AuditAndEvidenceStore are frozen & #private-backed
    assert.throws(() => {
      (attackerStore as unknown as Record<string, unknown>).settingsPath = path.join(hostDir, 'settings.json');
    }, TypeError);
    assert.equal(attackerStore.read().ownerPermissionCeiling, 'TURBO');

    const secretAuditDir = path.join(dir, 'audit-imm');
    const customRedactor = new SecretRedactor();
    customRedactor.registerSecret('tb07-secret-value');
    const auditStore = new AuditAndEvidenceStore(secretAuditDir, customRedactor);
    assert.throws(() => {
      (auditStore as unknown as Record<string, unknown>).auditFilePath = path.join(dir, 'redirected.jsonl');
    }, TypeError);
    assert.throws(() => {
      (auditStore as unknown as Record<string, unknown>).redactor = { redactValue: (v: unknown) => v };
    }, TypeError);
    auditStore.appendAudit({
      correlationId: 'tb07-c1',
      actor: 'sys',
      role: 'SYSTEM',
      eventType: 'PERMISSION_EVALUATED',
      outcome: 'DENY',
      details: { secret: 'tb07-secret-value' },
    });
    assert.equal(fs.existsSync(path.join(dir, 'redirected.jsonl')), false);
    const recorded = auditStore.readAuditEvents();
    assert.equal(recorded.length, 1);
    assert.equal((recorded[0].details as Record<string, unknown>).secret, '[REDACTED]');

    // 7. TB-08: Public service facades on GovernanceCoreHost are frozen, separate from #private instances,
    // and mutating/redefining any facade method or nested object cannot affect internal host operations.
    assert.equal(host.auditEvidence instanceof AuditAndEvidenceStore, false);
    assert.equal(host.redactor instanceof SecretRedactor, false);
    assert.equal('db' in host.storage, false);
    assert.equal('close' in host.storage, false);
    assert.equal('redactor' in host.validationRegistry, false);

    for (const [facadeName, facadeObj, methodName] of [
      ['auditEvidence', host.auditEvidence, 'appendAudit'],
      ['auditEvidence', host.auditEvidence, 'writeEvidence'],
      ['storage', host.storage, 'registerWorkspace'],
      ['storage', host.storage, 'getWorkspace'],
      ['locks', host.locks, 'release'],
      ['locks', host.locks, 'acquire'],
      ['redactor', host.redactor, 'redactString'],
      ['redactor', host.redactor, 'redactValue'],
      ['validationRegistry', host.validationRegistry, 'registerApprovedManifest'],
      ['validationRegistry', host.validationRegistry, 'resolveAndVerify'],
    ] as const) {
      assert.throws(() => {
        (facadeObj as unknown as Record<string, unknown>)[methodName] = () => 'HIJACKED';
      }, TypeError, `Expected direct assignment on host.${facadeName}.${methodName} to throw`);
      assert.throws(() => {
        Object.defineProperty(facadeObj, methodName, { value: () => 'HIJACKED' });
      }, TypeError, `Expected Object.defineProperty on host.${facadeName}.${methodName} to throw`);
    }

    // Internal host audit + redaction still work using trusted #auditEvidence and #redactor after attacks
    const countBefore = host.auditEvidence.readAuditEvents().length;
    host.redactor.registerSecret('tb08-host-secret-xyz');
    assert.throws(
      () => host.setOwnerPermissionCeiling('TURBO', { tokenId: 'tb08-atk', targetId: 'tb08-host-secret-xyz' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    const eventsAfter = host.auditEvidence.readAuditEvents();
    assert.equal(eventsAfter.length, countBefore + 1);
    assert.equal(eventsAfter[eventsAfter.length - 1].eventType, 'OWNER_APPROVAL_DENIED');
    assert.equal(host.redactor.redactString('leak tb08-host-secret-xyz'), 'leak [REDACTED_SECRET]');

    // Standalone SecretRedactor #registeredSecrets is private & frozen
    assert.equal('registeredSecrets' in customRedactor, false);
    assert.throws(() => {
      (customRedactor as unknown as Record<string, unknown>).redactString = (s: string) => s;
    }, TypeError);

    // Legitimate host workspace + lock + audit operations still function cleanly
    const wsRoot = path.join(dir, 'tb08-repo');
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
    host.storage.registerWorkspace({
      workspaceId: 'ws-tb08',
      name: 'TB08Repo',
      canonicalRootPath: wsRoot,
      allowedReadRoots: ['.'],
      allowedDocRoots: ['docs'],
      defaultWorktreeRoot: path.join(dir, 'worktrees'),
      activePolicyProfileId: 'default',
      createdAtUtc: '2026-12-27T00:00:00.000Z',
    });
    const acq = host.locks.acquire({
      workspaceId: 'ws-tb08',
      canonicalPath: 'src/a.ts',
      agentId: 'agent-1',
      sessionId: 'sess-1',
      ownerPid: process.pid,
    });
    assert.equal(acq.acquired, true);
    assert.throws(
      () => host.locks.release({ workspaceId: 'ws-tb08', canonicalPath: 'src/a.ts', agentId: 'atk', sessionId: 's2', ownerAuthToken: { tokenId: 'x' } as never }),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    assert.equal(host.locks.release({ workspaceId: 'ws-tb08', canonicalPath: 'src/a.ts', agentId: 'agent-1', sessionId: 'sess-1' }), true);
    assert.equal(host.auditEvidence.verifyAuditChain().valid, true);
    assert.throws(() => host.runValidationProfile('missing'), /UNKNOWN_VALIDATION_PROFILE/);
  } finally {
    host.shutdown();
  }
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
  const settingsStore = new PermissionSettingsStore(dataDir);
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, { action: '   ', category: 'READ_FILE', mode: 'AUTO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'INVALID' as never }).decision,
    'DENY',
  );

  // Corrupted settings.json fails closed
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

  // IR-02, TB-02, TB-04 & TB-05: First-install settings default conservatively to ownerPermissionCeiling: 'REVIEW',
  // explicit ALLOW rules cannot bypass REVIEW ceiling, caller-supplied ceiling cannot elevate,
  // and ceiling/Kill Switch mutations ALWAYS fail closed in Phase 0.
  assert.equal('evaluatePermission' in coreExports, false);
  const auditStore = new AuditAndEvidenceStore(dataDir);
  const settingsStore = new PermissionSettingsStore(dataDir, auditStore);
  assert.equal(settingsStore.read().ownerPermissionCeiling, 'REVIEW');
  assert.equal(settingsStore.read().killSwitchActive, false);
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
      rules: [{ ruleId: 'ALLOW_EDIT', actionPattern: 'edit_src', effect: 'ALLOW' }],
    }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermissionWithSettings(settingsStore, {
      action: 'deploy_prod',
      category: 'DEPLOYMENT_OR_PUBLISH',
      mode: 'TURBO',
      rules: [{ ruleId: 'DENY_DEPLOY', actionPattern: 'deploy_prod', effect: 'DENY' }],
    }).decision,
    'DENY',
  );
  assert.throws(
    () => settingsStore.setOwnerPermissionCeiling('TURBO', { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.throws(
    () => settingsStore.setKillSwitch(true, { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.equal(settingsStore.read().ownerPermissionCeiling, 'REVIEW');
  assert.equal(settingsStore.read().killSwitchActive, false);
  const deniedEvents = auditStore.readAuditEvents().filter((e) => e.eventType === 'OWNER_APPROVAL_DENIED');
  assert.equal(deniedEvents.length, 2);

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

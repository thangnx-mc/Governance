import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  AuditAndEvidenceStore,
  PermissionSettingsStore,
  SecretRedactor,
  evaluatePermission,
} from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('Permission Engine: fail-closed default DENY, Review/Auto/Turbo, Turbo non-bypass, immutable DENY, Kill Switch', () => {
  // Unknown category -> fail-closed DENY
  const unknown = evaluatePermission({
    action: 'unknown_op',
    category: 'UNKNOWN_CATEGORY' as never,
    mode: 'TURBO',
  });
  assert.equal(unknown.decision, 'DENY');

  // Workspace edit: REVIEW -> ASK, AUTO -> ALLOW, TURBO -> ALLOW
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'REVIEW' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'AUTO' }).decision,
    'ALLOW',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' }).decision,
    'ALLOW',
  );

  // Turbo CANNOT bypass deployment/publishing/production/arbitrary shell or security boundaries
  assert.equal(
    evaluatePermission({ action: 'deploy_prod', category: 'DEPLOYMENT_OR_PUBLISH', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'prod_db', category: 'PRODUCTION_CHANGE', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'raw_shell', category: 'ARBITRARY_SHELL', mode: 'TURBO' }).decision,
    'ASK',
  );
  assert.equal(
    evaluatePermission({ action: 'escalate', category: 'PRIVILEGE_ESCALATION', mode: 'TURBO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_policy', category: 'SECURITY_POLICY_CHANGE', mode: 'TURBO' }).decision,
    'DENY',
  );

  // Immutable DENY wins even in TURBO
  assert.equal(
    evaluatePermission({
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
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
    evaluatePermission({ action: '   ', category: 'READ_FILE', mode: 'AUTO' }).decision,
    'DENY',
  );
  assert.equal(
    evaluatePermission({ action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'INVALID' as never }).decision,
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
});

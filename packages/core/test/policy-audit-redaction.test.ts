import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  AuditAndEvidenceStore,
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

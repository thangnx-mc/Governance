const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CURRENT_SCHEMA_VERSION,
  CoreStoreError,
  ProjectRegistryError,
  OwnerSidError,
  createCoreStore,
  createProjectRegistry,
  createOwnerSidManager,
  createTaskInbox,
  createGovernanceCore,
  getDefaultWindowsPrincipal,
  MAX_PAYLOAD_BYTES,
  MAX_SUBMISSIONS_PER_MINUTE,
  MAX_PENDING_INBOX_ITEMS,
} = require('../src');

function makeTmpDir(prefix = 'gov-v2-core-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeValidTaskPayload(overrides = {}) {
  return {
    taskId: 'GOV-P1-1',
    projectId: 'gov-core',
    phase: 'P1',
    title: 'Implement Core Foundation',
    scope: 'Implement core store, registry, owner SID bootstrap, and inbox validator.',
    nonGoals: ['Do not implement MCP Gateway yet'],
    dependencies: ['GOV-P1-R6'],
    deliverables: ['implementation/v2/core/src/core-store.js'],
    acceptanceCriteria: ['All unit tests pass'],
    ...overrides,
  };
}

describe('GOV-P1-1: Core Local Store', () => {
  test('initializes cleanly, persists collections, verifies integrity, and rejects corrupt/unsupported state', () => {
    const tmp = makeTmpDir();
    try {
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2') });
      assert.throws(() => store.checkIntegrity(), (e) => e instanceof CoreStoreError && e.code === 'STORE_NOT_INITIALIZED');

      const init1 = store.initialize();
      assert.equal(init1.ok, true);
      assert.equal(init1.initialized, true);
      assert.equal(init1.schemaVersion, CURRENT_SCHEMA_VERSION);
      assert.equal(fs.existsSync(store.paths.ownerPolicy), false, 'owner-policy.json must not be auto-created');

      const integrity = store.checkIntegrity();
      assert.equal(integrity.ok, true);
      assert.equal(integrity.counts.projects, 0);

      // Re-initialize is idempotent
      const init2 = store.initialize();
      assert.equal(init2.initialized, false);

      // Secret redaction in audit log
      store.appendAudit('test_secret_check', { token: 'own_secret123', note: 'Bearer abcdef1234567890' });
      const audits = store.readAuditEntries();
      const last = audits[audits.length - 1];
      assert.equal(last.details.token, '[REDACTED]');
      assert.match(last.details.note, /Bearer \[REDACTED\]/);

      // Unsupported schema version fails closed
      fs.writeFileSync(store.paths.meta, JSON.stringify({ schemaVersion: 99 }), 'utf8');
      assert.throws(() => store.checkIntegrity(), (e) => e.code === 'SCHEMA_VERSION_UNSUPPORTED');

      // Corrupt JSON fails closed
      fs.writeFileSync(store.paths.meta, '{bad-json', 'utf8');
      assert.throws(() => store.checkIntegrity(), (e) => e.code === 'STORE_CORRUPT');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1: Project Registry', () => {
  test('registers external project without copying files and blocks traversal/protected paths', () => {
    const tmp = makeTmpDir();
    try {
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2') });
      store.initialize();
      const registry = createProjectRegistry(store);

      const extRoot = path.join(tmp, 'external-proj');
      fs.mkdirSync(path.join(extRoot, 'docs'), { recursive: true });
      fs.mkdirSync(path.join(extRoot, 'reports'), { recursive: true });
      fs.mkdirSync(path.join(extRoot, '.git'), { recursive: true });
      fs.mkdirSync(path.join(extRoot, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(extRoot, 'README.md'), '# External\n', 'utf8');
      fs.writeFileSync(path.join(extRoot, 'docs', 'spec.md'), '# Spec\n', 'utf8');
      fs.writeFileSync(path.join(extRoot, '.env'), 'SECRET=1\n', 'utf8');
      fs.writeFileSync(path.join(extRoot, 'owner-token.dpapi.json'), '{}', 'utf8');

      const reg = registry.registerProject({
        projectId: 'ext-proj',
        name: 'External Project',
        canonicalRootPath: path.join(extRoot, 'docs', '..'),
        allowedReadRoots: ['docs', 'reports', 'README.md'],
      });
      assert.equal(reg.canonicalRootPath, fs.realpathSync(extRoot));
      assert.equal(fs.existsSync(path.join(store.paths.dataDir, 'external-proj')), false, 'Source must never be copied');

      const okRead = registry.validateReadablePath('ext-proj', 'docs/spec.md');
      assert.equal(okRead.ok, true);

      const access = registry.checkProjectAccessibility('ext-proj');
      assert.equal(access.status, 'OBSERVED');
      assert.equal(access.accessible, true);

      // Traversal & protected paths blocked
      assert.throws(() => registry.validateReadablePath('ext-proj', '../v2/projects.json'), (e) => e instanceof ProjectRegistryError && e.code === 'PATH_TRAVERSAL_BLOCKED');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'C:\\Windows\\win.ini'), (e) => e.code === 'PATH_TRAVERSAL_BLOCKED');
      assert.throws(() => registry.validateReadablePath('ext-proj', '.git/config'), (e) => e.code === 'PROHIBITED_PATH');
      assert.throws(() => registry.validateReadablePath('ext-proj', '.env'), (e) => e.code === 'PROHIBITED_PATH');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'owner-token.dpapi.json'), (e) => e.code === 'PROHIBITED_PATH');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'node_modules/pkg/index.js'), (e) => e.code === 'PROHIBITED_PATH');
      assert.throws(() => registry.registerProject({
        projectId: 'bad-roots',
        name: 'Bad Roots',
        canonicalRootPath: extRoot,
        allowedReadRoots: ['credentials'],
      }), (e) => e.code === 'PROHIBITED_PATH');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1: Owner SID Bootstrap & Fail-Closed Trust Model', () => {
  test('explicit enrollment writes real CurrentUser+SYSTEM ACL, rejects silent replacement, and fails closed on mismatch/corrupt/bad ACL', () => {
    const tmp = makeTmpDir();
    try {
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2') });
      store.initialize();
      const realPrincipal = getDefaultWindowsPrincipal();
      const ownerMgr = createOwnerSidManager(store);

      // Missing policy fails closed
      assert.throws(() => ownerMgr.verifyLocalApprovalPrincipal(), (e) => e instanceof OwnerSidError && e.code === 'OWNER_NOT_ENROLLED');

      // Preview displays account and SID
      const preview = ownerMgr.prepareEnrollmentPreview();
      assert.equal(preview.sid, realPrincipal.sid);
      assert.equal(preview.alreadyEnrolled, false);

      // Requires explicit confirm: true and matching expectedSid
      assert.throws(() => ownerMgr.enrollOwnerSid({ confirm: false, expectedSid: realPrincipal.sid }), (e) => e.code === 'CONFIRMATION_REQUIRED');
      assert.throws(() => ownerMgr.enrollOwnerSid({ confirm: true, expectedSid: 'S-1-5-21-1-2-3-999' }), (e) => e.code === 'OWNER_SID_MISMATCH');

      // Real enrollment + real Windows NTFS ACL verification
      const enrolled = ownerMgr.enrollOwnerSid({ confirm: true, expectedSid: realPrincipal.sid });
      assert.equal(enrolled.ok, true);
      assert.equal(enrolled.ownerWindowsSid, realPrincipal.sid);

      // No silent replacement
      assert.throws(() => ownerMgr.enrollOwnerSid({ confirm: true, expectedSid: realPrincipal.sid }), (e) => e.code === 'OWNER_ALREADY_ENROLLED');

      // Authorized local verification returns windows-sid:<SID> and UNKNOWN_ACTOR (not verified human identity)
      const verified = ownerMgr.verifyLocalApprovalPrincipal();
      assert.equal(verified.ok, true);
      assert.equal(verified.approvalSource, 'owner-desktop');
      assert.equal(verified.approvedPrincipal, `windows-sid:${realPrincipal.sid}`);
      assert.equal(verified.approvedBy, 'UNKNOWN_ACTOR');
      assert.equal(verified.humanIdentityVerified, false);

      // Mismatched runtime SID fails closed
      const mismatchedMgr = createOwnerSidManager(store, {
        getCurrentPrincipalFn: () => ({ account: 'OTHER\\User', sid: 'S-1-5-21-999-888-777-1001' }),
      });
      assert.throws(() => mismatchedMgr.verifyLocalApprovalPrincipal(), (e) => e.code === 'OWNER_SID_MISMATCH');

      // Unobtainable SID fails closed
      const unverifiedMgr = createOwnerSidManager(store, {
        getCurrentPrincipalFn: () => { throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'unavailable'); },
      });
      assert.throws(() => unverifiedMgr.verifyLocalApprovalPrincipal(), (e) => e.code === 'OWNER_SID_UNVERIFIED');

      // Tampered/permissive ACL fails closed (add Users:R via icacls on isolated test file)
      spawnSync('icacls.exe', [ownerMgr.policyPath, '/grant', '*S-1-5-32-545:(R)'], { windowsHide: true });
      assert.throws(() => ownerMgr.verifyLocalApprovalPrincipal(), (e) => e.code === 'OWNER_POLICY_ACL_INVALID');

      // Corrupt policy JSON fails closed
      fs.writeFileSync(ownerMgr.policyPath, '{corrupt', 'utf8');
      assert.throws(() => ownerMgr.verifyLocalApprovalPrincipal(), (e) => e.code === 'OWNER_POLICY_INVALID');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1: Task Inbox Validator, Limits, Idempotency & Approval', () => {
  test('enforces strict schema, spoofing rejection, 32KB/rate/50-item limits, idempotency, and fail-closed approval', () => {
    const tmp = makeTmpDir();
    try {
      let nowMs = 1797400000000;
      const fakePrincipal = { account: 'LEGION\\Owner', sid: 'S-1-5-21-100-200-300-1001' };
      const core = createGovernanceCore({
        dataDir: path.join(tmp, 'v2'),
        nowMsFn: () => nowMs,
        nowIsoFn: () => new Date(nowMs).toISOString(),
        nowFn: () => new Date(nowMs).toISOString(),
        getCurrentPrincipalFn: () => fakePrincipal,
        applyAclFn: () => ({ ok: true }),
        verifyAclFn: () => ({ ok: true }),
      });

      const projRoot = path.join(tmp, 'gov-proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
      core.registry.registerProject({
        projectId: 'gov-core',
        name: 'Governance',
        canonicalRootPath: projRoot,
      });

      // 1. Rejects unknown fields and caller-supplied server-owned fields
      for (const spoofKey of ['submittedBy', 'submittedAtUtc', 'submissionSource', 'approvalSource', 'approvedPrincipal', 'approvedBy', 'approvedAtUtc', 'status']) {
        const res = core.inbox.submitTask(makeValidTaskPayload({ [spoofKey]: 'spoofed' }), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
        assert.equal(res.ok, false);
        assert.equal(res.statusCode, 400);
        assert.equal(res.errors[0].code, 'FORBIDDEN_SERVER_OWNED_FIELD');
      }
      const unkRes = core.inbox.submitTask(makeValidTaskPayload({ extraField: 123 }), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(unkRes.ok, false);
      assert.equal(unkRes.errors[0].code, 'UNKNOWN_FIELD');

      // 2. Rejects > 32KB payload
      const bigRes = core.inbox.submitTask(makeValidTaskPayload({ scope: 'x'.repeat(MAX_PAYLOAD_BYTES + 100) }), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(bigRes.ok, false);
      assert.equal(bigRes.statusCode, 413);
      assert.equal(bigRes.code, 'PAYLOAD_TOO_LARGE');

      // 3. Valid submission sets server-owned fields & UNKNOWN_ACTOR
      const ok1 = core.inbox.submitTask(makeValidTaskPayload(), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(ok1.ok, true);
      assert.equal(ok1.statusCode, 201);
      assert.equal(ok1.submission.submissionSource, 'chatgpt-web-tunnel:tun-1');
      assert.equal(ok1.submission.submittedBy, 'UNKNOWN_ACTOR');
      assert.equal(ok1.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

      // 4. Idempotent replay (200) vs conflicting replay (409)
      const idem = core.inbox.submitTask(makeValidTaskPayload(), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(idem.ok, true);
      assert.equal(idem.statusCode, 200);
      assert.equal(idem.idempotent, true);

      const conflict = core.inbox.submitTask(makeValidTaskPayload({ title: 'Different Title Conflict' }), { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(conflict.ok, false);
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.code, 'DUPLICATE_TASK_ID_CONFLICT');

      // 5. Approval fails closed before Owner SID enrollment, and never allows non-owner-desktop channel
      const badChan = core.inbox.approveInboxTask('gov-core', 'GOV-P1-1', { confirm: true, approvalSource: 'mcp' });
      assert.equal(badChan.ok, false);
      assert.equal(badChan.code, 'APPROVAL_CHANNEL_FORBIDDEN');

      const notEnrolled = core.inbox.approveInboxTask('gov-core', 'GOV-P1-1', { confirm: true, approvalSource: 'owner-desktop' });
      assert.equal(notEnrolled.ok, false);
      assert.equal(notEnrolled.code, 'OWNER_NOT_ENROLLED');

      // Enroll Owner SID and approve
      core.owner.enrollOwnerSid({ confirm: true, expectedSid: fakePrincipal.sid });
      const approved = core.inbox.approveInboxTask('gov-core', 'GOV-P1-1', { confirm: true, approvalSource: 'owner-desktop' });
      assert.equal(approved.ok, true);
      assert.equal(approved.submission.status, 'APPROVED_FOR_EXECUTION');
      assert.equal(approved.submission.approvalSource, 'owner-desktop');
      assert.equal(approved.submission.approvedPrincipal, `windows-sid:${fakePrincipal.sid}`);
      assert.equal(approved.submission.approvedBy, 'UNKNOWN_ACTOR');

      // 6. Rate limit (10/min) and 50 pending-item cap
      // Note: 1 accepted submission already in current minute; submit 9 more -> 10th total succeeds, 11th rate-limited.
      for (let i = 2; i <= MAX_SUBMISSIONS_PER_MINUTE; i++) {
        const r = core.inbox.submitTask(makeValidTaskPayload({ taskId: `GOV-RATE-${i}` }), { submissionSource: 'owner-desktop' });
        assert.equal(r.ok, true, `Rate slot ${i} should succeed`);
      }
      const rateBlocked = core.inbox.submitTask(makeValidTaskPayload({ taskId: 'GOV-RATE-OVER' }), { submissionSource: 'owner-desktop' });
      assert.equal(rateBlocked.ok, false);
      assert.equal(rateBlocked.statusCode, 429);
      assert.equal(rateBlocked.code, 'RATE_LIMITED');

      // Advance clock by 61s and fill up to 50 pending items (9 currently pending because GOV-P1-1 is APPROVED_FOR_EXECUTION)
      for (let i = 11; i <= 51; i++) {
        nowMs += 61000;
        const r = core.inbox.submitTask(makeValidTaskPayload({ taskId: `GOV-CAP-${i}` }), { submissionSource: 'owner-desktop' });
        assert.equal(r.ok, true, `Cap item ${i} should succeed`);
      }
      nowMs += 61000;
      const capBlocked = core.inbox.submitTask(makeValidTaskPayload({ taskId: 'GOV-CAP-OVER' }), { submissionSource: 'owner-desktop' });
      assert.equal(capBlocked.ok, false);
      assert.equal(capBlocked.statusCode, 409);
      assert.equal(capBlocked.code, 'INBOX_FULL');
      assert.equal(core.inbox.listSubmissions({ status: 'INBOX_PENDING_OWNER_APPROVAL' }).length, MAX_PENDING_INBOX_ITEMS);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

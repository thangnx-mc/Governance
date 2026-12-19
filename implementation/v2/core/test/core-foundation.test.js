const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const CORE_SRC_INDEX = path.resolve(__dirname, '../src/index.js');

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
  verifyRestrictiveAcl,
  applyAndVerifyRestrictiveAcl,
  cleanupOrphanTempFiles,
  MAX_PAYLOAD_BYTES,
  MAX_SUBMISSIONS_PER_MINUTE,
  MAX_PENDING_INBOX_ITEMS,
} = require('../src');

const workspace = createWorkspaceTracker();
afterEach(() => workspace.cleanupAll());

function makeTmpDir(prefix = 'gov-v2-core-') {
  return workspace.makeTmpDir(prefix);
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

function runChildScript(script, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, ...envExtra },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

describe('GOV-P1-1-R1: Project Registry Symlink, Ancestor & Traversal Hardening', () => {
  test('blocks directory junctions, intermediate symlinks, symlinked allowedReadRoots, nonexistent descendants, file symlinks, traversal inside root, and protected root segments', () => {
    const tmp = makeTmpDir('gov-r1-paths-');
    try {
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2') });
      store.initialize();
      const registry = createProjectRegistry(store);

      const extRoot = path.join(tmp, 'ext-proj');
      const outsideDir = path.join(tmp, 'outside-secret');
      fs.mkdirSync(path.join(extRoot, 'docs', 'nested'), { recursive: true });
      fs.mkdirSync(path.join(extRoot, 'src'), { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(extRoot, 'docs', 'spec.md'), '# Spec\n', 'utf8');
      fs.writeFileSync(path.join(extRoot, 'src', 'secret.js'), 'secret\n', 'utf8');
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside\n', 'utf8');

      // 1. Protected path segments in canonicalRootPath are blocked
      for (const seg of ['.git', 'credentials', 'state', 'node_modules', 'bin', 'obj']) {
        const badRoot = path.join(tmp, 'bad-roots', seg, 'proj');
        fs.mkdirSync(badRoot, { recursive: true });
        assert.throws(
          () => registry.registerProject({ projectId: `bad-${seg.replace(/[^a-z0-9]/g, '')}`, name: 'Bad Root', canonicalRootPath: badRoot }),
          (e) => e instanceof ProjectRegistryError && e.code === 'PROHIBITED_ROOT_PATH'
        );
      }

      // 2. Symlinked allowedReadRoots pointing outside project root is blocked at registration
      const symlinkedAllowedRoot = path.join(extRoot, 'linked-root');
      fs.symlinkSync(outsideDir, symlinkedAllowedRoot, 'junction');
      assert.throws(
        () => registry.registerProject({
          projectId: 'sym-allowed',
          name: 'Symlink Allowed',
          canonicalRootPath: extRoot,
          allowedReadRoots: ['linked-root'],
        }),
        (e) => e instanceof ProjectRegistryError && e.code === 'SYMLINK_ESCAPE_BLOCKED'
      );

      // Register valid project
      registry.registerProject({
        projectId: 'ext-proj',
        name: 'External Project',
        canonicalRootPath: extRoot,
        allowedReadRoots: ['docs'],
      });

      // 3. '..' segments are blocked even when resolving inside project root or allowedReadRoots
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/../docs/spec.md'), (e) => e.code === 'PATH_TRAVERSAL_BLOCKED');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/nested/../spec.md'), (e) => e.code === 'PATH_TRAVERSAL_BLOCKED');
      assert.throws(() => registry.validateReadablePath('ext-proj', '../ext-proj/docs/spec.md'), (e) => e.code === 'PATH_TRAVERSAL_BLOCKED');
      assert.throws(
        () => registry.registerProject({
          projectId: 'dotdot-root',
          name: 'DotDot Root',
          canonicalRootPath: extRoot,
          allowedReadRoots: ['docs/../docs'],
        }),
        (e) => e.code === 'PATH_TRAVERSAL_BLOCKED'
      );

      // 4. Directory junction inside docs pointing outside project root (existing & nonexistent descendants)
      const directEscapeLink = path.join(extRoot, 'docs', 'escape-dir');
      fs.symlinkSync(outsideDir, directEscapeLink, 'junction');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/escape-dir/secret.txt'), (e) => e.code === 'SYMLINK_ESCAPE_BLOCKED');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/escape-dir/nonexistent/deep/file.md'), (e) => e.code === 'SYMLINK_ESCAPE_BLOCKED');

      // 5. Intermediate directory symlink pointing outside project root
      const intermediateLink = path.join(extRoot, 'docs', 'nested', 'hop');
      fs.symlinkSync(outsideDir, intermediateLink, 'junction');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/nested/hop/sub/missing.md'), (e) => e.code === 'SYMLINK_ESCAPE_BLOCKED');

      // 6. Directory junction inside docs pointing to internal non-allowed src/
      const internalEscapeLink = path.join(extRoot, 'docs', 'to-src');
      fs.symlinkSync(path.join(extRoot, 'src'), internalEscapeLink, 'junction');
      assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/to-src/secret.js'), (e) => e.code === 'PATH_OUTSIDE_ALLOWED_ROOTS');

      // 7. File symlink escape (deterministic fsOps check + native file symlink if OS permits)
      const outsideFile = path.join(outsideDir, 'secret.txt');
      const fakeFileLink = path.join(extRoot, 'docs', 'file-link.md');
      fs.writeFileSync(fakeFileLink, 'placeholder', 'utf8');
      const mockRegistry = createProjectRegistry(store, {
        fsOps: {
          existsSync: (p) => fs.existsSync(p),
          statSync: (p) => fs.statSync(p),
          realpathSync: (p) => (path.resolve(p).toLowerCase() === path.resolve(fakeFileLink).toLowerCase() ? outsideFile : fs.realpathSync(p)),
        },
      });
      assert.throws(() => mockRegistry.validateReadablePath('ext-proj', 'docs/file-link.md'), (e) => e.code === 'SYMLINK_ESCAPE_BLOCKED');

      // Optional native file symlink check if host allows unprivileged file symlinks
      const nativeFileLink = path.join(extRoot, 'docs', 'native-file-link.md');
      let createdNativeFileSymlink = false;
      try {
        fs.symlinkSync(outsideFile, nativeFileLink, 'file');
        createdNativeFileSymlink = true;
      } catch {
        // Non-elevated Windows without Developer Mode returns EPERM for file symlinks; deterministic fsOps test above covers the logic.
      }
      if (createdNativeFileSymlink) {
        assert.throws(() => registry.validateReadablePath('ext-proj', 'docs/native-file-link.md'), (e) => e.code === 'SYMLINK_ESCAPE_BLOCKED');
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1-R1: Cross-Process Locking, Persisted Rate Limit & Recovery', () => {
  test('enforces project uniqueness, inbox idempotency, pending cap, approval transition, and rate limit across child processes and restarts', async () => {
    const tmp = makeTmpDir('gov-r1-conc-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const projRoot = path.join(tmp, 'proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });

      const core = createGovernanceCore({ dataDir });

      // 1. Concurrent project registration across 4 child processes -> 1 succeeds, 3 fail PROJECT_ALREADY_EXISTS
      const regScript = `
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(dataDir)} });
        try {
          core.registry.registerProject({ projectId: 'conc-proj', name: 'Concurrent', canonicalRootPath: ${JSON.stringify(projRoot)} });
          console.log(JSON.stringify({ ok: true }));
        } catch (err) {
          console.log(JSON.stringify({ ok: false, code: err.code }));
        }
      `;
      const regResults = await Promise.all([1, 2, 3, 4].map(() => runChildScript(regScript)));
      const regParsed = regResults.map((r) => JSON.parse(r.stdout));
      assert.equal(regParsed.filter((r) => r.ok === true).length, 1);
      assert.equal(regParsed.filter((r) => r.code === 'PROJECT_ALREADY_EXISTS').length, 3);
      assert.equal(core.registry.listProjects().length, 1);

      // 2. Concurrent Task Inbox idempotency across 4 child processes -> 1x 201, 3x 200
      const payloadJson = JSON.stringify(makeValidTaskPayload({ projectId: 'conc-proj', taskId: 'GOV-CONC-1' }));
      const idemScript = `
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(dataDir)} });
        const res = core.inbox.submitTask(${payloadJson}, { submissionSource: 'chatgpt-web-tunnel:tun-1' });
        console.log(JSON.stringify({ ok: res.ok, statusCode: res.statusCode, idempotent: res.idempotent }));
      `;
      const idemResults = await Promise.all([1, 2, 3, 4].map(() => runChildScript(idemScript)));
      const idemParsed = idemResults.map((r) => JSON.parse(r.stdout));
      assert.equal(idemParsed.filter((r) => r.statusCode === 201 && r.idempotent === false).length, 1);
      assert.equal(idemParsed.filter((r) => r.statusCode === 200 && r.idempotent === true).length, 3);
      assert.equal(core.inbox.listSubmissions({ projectId: 'conc-proj' }).length, 1);

      // 3. Concurrent approval across 2 child processes -> 1x 200, 1x 409 INVALID_STATUS_TRANSITION
      const realPrincipal = getDefaultWindowsPrincipal();
      core.owner.enrollOwnerSid({ confirm: true, expectedSid: realPrincipal.sid });
      const approveScript = `
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(dataDir)} });
        const res = core.inbox.approveInboxTask('conc-proj', 'GOV-CONC-1', { confirm: true, approvalSource: 'owner-desktop' });
        console.log(JSON.stringify({ ok: res.ok, statusCode: res.statusCode, code: res.code || null }));
      `;
      const appResults = await Promise.all([1, 2].map(() => runChildScript(approveScript)));
      const appParsed = appResults.map((r) => JSON.parse(r.stdout));
      assert.equal(appParsed.filter((r) => r.statusCode === 200).length, 1);
      assert.equal(appParsed.filter((r) => r.statusCode === 409 && r.code === 'INVALID_STATUS_TRANSITION').length, 1);

      // 4. Rate limit persists across new Core instance (simulated restart) and concurrent child processes
      // 1 submission already consumed a slot in this minute (GOV-CONC-1). Spawn 2 children each submitting 7 distinct tasks (14 total).
      // Total accepted must be 9 (1 + 9 = 10), and 5 must return 429 RATE_LIMITED.
      const rateWorker = (workerIdx) => `
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(dataDir)} });
        const out = [];
        for (let i = 1; i <= 7; i++) {
          const res = core.inbox.submitTask({
            taskId: 'GOV-RATE-W' + ${workerIdx} + '-' + i,
            projectId: 'conc-proj',
            phase: 'P1',
            title: 'Rate Limit Concurrency Test',
            scope: 'Verify cross-process persisted rate limit.',
            nonGoals: ['None'],
            dependencies: [],
            deliverables: ['test'],
            acceptanceCriteria: ['Pass'],
          }, { submissionSource: 'owner-desktop' });
          out.push(res.statusCode);
        }
        console.log(JSON.stringify(out));
      `;
      const rateResults = await Promise.all([runChildScript(rateWorker(1)), runChildScript(rateWorker(2))]);
      const allCodes = rateResults.flatMap((r) => JSON.parse(r.stdout));
      assert.equal(allCodes.filter((c) => c === 201).length, 9);
      assert.equal(allCodes.filter((c) => c === 429).length, 5);

      // Brand-new Core instance on same dataDir must still enforce the persisted 10/min limit
      const restartedCore = createGovernanceCore({ dataDir });
      const postRestartRes = restartedCore.inbox.submitTask(makeValidTaskPayload({ projectId: 'conc-proj', taskId: 'GOV-POST-RESTART' }), {
        submissionSource: 'owner-desktop',
      });
      assert.equal(postRestartRes.statusCode, 429);
      assert.equal(postRestartRes.code, 'RATE_LIMITED');

      // 5. Concurrent pending-cap enforcement across child processes
      // Pre-fill 48 total pending items using a separate isolated dir with simulated advancing clock
      const capDir = path.join(tmp, 'v2-cap');
      let simMs = Date.now() - 100 * 60000;
      const capCore = createGovernanceCore({
        dataDir: capDir,
        nowMsFn: () => simMs,
        nowIsoFn: () => new Date(simMs).toISOString(),
        nowFn: () => new Date(simMs).toISOString(),
      });
      capCore.registry.registerProject({ projectId: 'cap-proj', name: 'Cap Project', canonicalRootPath: projRoot });
      for (let i = 1; i <= 48; i++) {
        simMs += 61000;
        const r = capCore.inbox.submitTask(makeValidTaskPayload({ projectId: 'cap-proj', taskId: `GOV-PRE-${i}` }), { submissionSource: 'owner-desktop' });
        assert.equal(r.statusCode, 201);
      }
      // Spawn 4 parallel children each submitting 1 task (at current wall-clock, well after simMs) -> 2x 201, 2x 409 INBOX_FULL
      const capResults = await Promise.all([1, 2, 3, 4].map((idx) => runChildScript(`
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(capDir)} });
        const r = core.inbox.submitTask({
          taskId: 'GOV-CAP-RACE-' + ${idx},
          projectId: 'cap-proj',
          phase: 'P1',
          title: 'Concurrent Pending Cap Test',
          scope: 'Verify 50 pending cap under concurrency.',
          nonGoals: ['None'],
          dependencies: [],
          deliverables: ['test'],
          acceptanceCriteria: ['Pass'],
        }, { submissionSource: 'owner-desktop' });
        console.log(JSON.stringify({ statusCode: r.statusCode, code: r.code || null }));
      `)));
      const capParsed = capResults.map((r) => JSON.parse(r.stdout));
      assert.equal(capParsed.filter((r) => r.statusCode === 201).length, 2);
      assert.equal(capParsed.filter((r) => r.statusCode === 409 && r.code === 'INBOX_FULL').length, 2);
      assert.equal(capCore.inbox.listSubmissions({ status: 'INBOX_PENDING_OWNER_APPROVAL' }).length, MAX_PENDING_INBOX_ITEMS);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('recovers stale lock from dead PID, times out on active lock, and cleans orphan temp files', () => {
    const tmp = makeTmpDir('gov-r1-lock-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir, lockTimeoutMs: 150 });
      store.initialize();

      // Obtain a guaranteed-dead PID by spawning a short-lived node process
      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      assert.ok(Number.isInteger(deadPid) && deadPid > 0);

      // Write stale lock owned by dead PID
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-token',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
        staleAfterMs: 30000,
      }), 'utf8');

      // Store must reclaim the stale lock and complete mutation cleanly
      let ran = false;
      store.withLock(() => {
        ran = true;
      });
      assert.equal(ran, true);
      assert.equal(fs.existsSync(store.paths.lock), false);

      // Active lock held by live PID must NOT be broken; second store times out deterministically
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: process.pid,
        token: 'live-token',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
        staleAfterMs: 30000,
      }), 'utf8');
      assert.throws(
        () => store.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      assert.equal(fs.existsSync(store.paths.lock), true, 'Active lock must remain intact on timeout');
      fs.unlinkSync(store.paths.lock);

      // Orphan temp file cleanup
      const orphanTmp = path.join(dataDir, 'projects.json.tmp.99999.deadbeef');
      fs.writeFileSync(orphanTmp, '{"partial":true', 'utf8');
      const oldDate = new Date(Date.now() - 120000);
      fs.utimesSync(orphanTmp, oldDate, oldDate);
      const removed = cleanupOrphanTempFiles(dataDir, { minAgeMs: 60000 });
      assert.equal(removed, 1);
      assert.equal(fs.existsSync(orphanTmp), false);
      assert.equal(store.checkIntegrity().ok, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1-R1: Strict Owner SID ACL Verification', () => {
  test('requires both Owner SID and SYSTEM with FullControl, and rejects missing entries, Deny rules, inherited rules, and insufficient rights', () => {
    const tmp = makeTmpDir('gov-r1-acl-');
    try {
      const realPrincipal = getDefaultWindowsPrincipal();
      const policyFile = path.join(tmp, 'owner-policy.json');
      fs.writeFileSync(policyFile, JSON.stringify({ schemaVersion: 1, ownerWindowsSid: realPrincipal.sid }), 'utf8');

      // 1. Valid baseline ACL
      const validRes = applyAndVerifyRestrictiveAcl(policyFile, realPrincipal.sid);
      assert.equal(validRes.ok, true);

      // Helper to apply custom DACL via .NET GetAccessControl(Access) / SetAccessControl (no SeSecurityPrivilege required)
      const setAcl = (psBody) => {
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
          $ErrorActionPreference = 'Stop'
          $p = '${policyFile.replace(/'/g, "''")}'
          $ownerSid = New-Object System.Security.Principal.SecurityIdentifier('${realPrincipal.sid}')
          $sysSid = New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
          $usersSid = New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::BuiltinUsersSid, $null)
          $item = Get-Item -LiteralPath $p
          $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)
          $acl.SetAccessRuleProtection($true, $false)
          foreach ($existing in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) {
            [void]$acl.RemoveAccessRule($existing)
          }
          ${psBody}
          $item.SetAccessControl($acl)
        `], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
        assert.equal(res.status, 0, res.stderr);
      };

      // 2. Missing Owner SID (SYSTEM FullControl only)
      setAcl(`
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, 'FullControl', 'Allow')))
      `);
      assert.equal(verifyRestrictiveAcl(policyFile, realPrincipal.sid).ok, false);

      // 3. Missing SYSTEM SID (Owner FullControl only)
      setAcl(`
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ownerSid, 'FullControl', 'Allow')))
      `);
      assert.equal(verifyRestrictiveAcl(policyFile, realPrincipal.sid).ok, false);

      // 4. Insufficient permissions (Owner Read only + SYSTEM FullControl)
      setAcl(`
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ownerSid, 'Read', 'Allow')))
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, 'FullControl', 'Allow')))
      `);
      const readOnlyRes = verifyRestrictiveAcl(policyFile, realPrincipal.sid);
      assert.equal(readOnlyRes.ok, false);
      assert.match(readOnlyRes.reason, /FullControl required/i);

      // 5. Deny rule present
      setAcl(`
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ownerSid, 'FullControl', 'Allow')))
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, 'FullControl', 'Allow')))
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($usersSid, 'Read', 'Deny')))
      `);
      const denyRes = verifyRestrictiveAcl(policyFile, realPrincipal.sid);
      assert.equal(denyRes.ok, false);
      assert.match(denyRes.reason, /Non-Allow/i);

      // 6. Inherited rules enabled (set $acl.SetAccessRuleProtection($false, $true))
      const inheritRes = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $p = '${policyFile.replace(/'/g, "''")}'
        $item = Get-Item -LiteralPath $p
        $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)
        $acl.SetAccessRuleProtection($false, $true)
        $item.SetAccessControl($acl)
      `], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(inheritRes.status, 0, inheritRes.stderr);
      assert.equal(verifyRestrictiveAcl(policyFile, realPrincipal.sid).ok, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1-R2: Lock Safety, Dangling Symlinks & Filesystem Owner Verification', () => {
  test('never evicts live PID on expired lease, reclaims dead PID even with valid lease, protects replacement locks, and serializes simultaneous stale-lock reclaimers', async () => {
    const tmp = makeTmpDir('gov-r2-lock-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir, lockTimeoutMs: 120, lockStaleAfterMs: 50 });
      store.initialize();

      // 1. Live PID + expired lease MUST remain protected
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: process.pid,
        token: 'live-expired-lease',
        acquiredAtUtc: new Date(Date.now() - 120000).toISOString(),
        acquiredAtMs: Date.now() - 120000,
        staleAfterMs: 50,
      }), 'utf8');
      assert.throws(
        () => store.withLock(() => {}, { timeoutMs: 120, staleAfterMs: 50 }),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      const stillThere = JSON.parse(fs.readFileSync(store.paths.lock, 'utf8'));
      assert.equal(stillThere.token, 'live-expired-lease', 'Live PID lock must never be evicted on lease expiry');
      fs.unlinkSync(store.paths.lock);

      // 2. Dead PID + valid long lease MUST be reclaimed
      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      assert.ok(Number.isInteger(deadPid) && deadPid > 0);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-valid-lease',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
        staleAfterMs: 300000,
      }), 'utf8');
      let reclaimedDead = false;
      store.withLock(() => {
        reclaimedDead = true;
      });
      assert.equal(reclaimedDead, true);
      assert.equal(fs.existsSync(store.paths.lock), false);

      // 3. Long-running operation exceeding default lease is NOT broken by contender
      const longHolder = runChildScript(`
        const fs = require('node:fs');
        const { createCoreStore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const s = createCoreStore({ dataDir: ${JSON.stringify(dataDir)}, lockTimeoutMs: 2000, lockStaleAfterMs: 40 });
        s.withLock(() => {
          const before = JSON.parse(fs.readFileSync(s.paths.lock, 'utf8'));
          const end = Date.now() + 350;
          while (Date.now() < end) {}
          const after = JSON.parse(fs.readFileSync(s.paths.lock, 'utf8'));
          if (before.token !== after.token) throw new Error('Lock token changed mid-operation');
          console.log(JSON.stringify({ ok: true, token: after.token }));
        });
      `);
      // Start contender 60ms after holder so holder has already acquired the lock
      await new Promise((r) => setTimeout(r, 60));
      const contender = runChildScript(`
        const { createCoreStore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const s = createCoreStore({ dataDir: ${JSON.stringify(dataDir)}, lockTimeoutMs: 2000, lockStaleAfterMs: 40 });
        const t0 = Date.now();
        s.withLock(() => {
          console.log(JSON.stringify({ ok: true, waitedMs: Date.now() - t0 }));
        });
      `);
      const [hRes, cRes] = await Promise.all([longHolder, contender]);
      assert.equal(JSON.parse(hRes.stdout).ok, true);
      assert.equal(JSON.parse(cRes.stdout).ok, true);

      // 4. Two or more simultaneous stale-lock reclaimers
      const deadProc2 = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid2 = Number.parseInt(deadProc2.stdout.trim(), 10);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid2,
        token: 'dead-race-token',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
        staleAfterMs: 30000,
      }), 'utf8');
      const projRoot = path.join(tmp, 'proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
      const raceReclaimResults = await Promise.all([1, 2, 3, 4].map(() => runChildScript(`
        const { createGovernanceCore } = require(${JSON.stringify(CORE_SRC_INDEX)});
        const core = createGovernanceCore({ dataDir: ${JSON.stringify(dataDir)} });
        try {
          core.registry.registerProject({ projectId: 'r2-race', name: 'R2 Race', canonicalRootPath: ${JSON.stringify(projRoot)} });
          console.log(JSON.stringify({ ok: true }));
        } catch (err) {
          console.log(JSON.stringify({ ok: false, code: err.code }));
        }
      `)));
      const parsedRace = raceReclaimResults.map((r) => JSON.parse(r.stdout));
      assert.equal(parsedRace.filter((r) => r.ok === true).length, 1);
      assert.equal(parsedRace.filter((r) => r.code === 'PROJECT_ALREADY_EXISTS').length, 3);
      assert.equal(fs.existsSync(store.paths.lock), false);
      assert.equal(fs.existsSync(store.paths.lockRecover), false);

      // 5. Replacement lock created between stale inspection and reclaim MUST NOT be renamed/deleted
      const deadProc3 = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid3 = Number.parseInt(deadProc3.stdout.trim(), 10);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid3,
        token: 'dead-before-replace',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
        staleAfterMs: 30000,
      }), 'utf8');
      let injected = false;
      const guardedStore = createCoreStore({
        dataDir,
        lockTimeoutMs: 150,
        beforeStaleReclaim: () => {
          if (!injected) {
            injected = true;
            fs.writeFileSync(store.paths.lock, JSON.stringify({
              pid: process.pid,
              token: 'replacement-live-token',
              acquiredAtUtc: new Date().toISOString(),
              acquiredAtMs: Date.now(),
              staleAfterMs: 30000,
            }), 'utf8');
          }
        },
      });
      assert.throws(
        () => guardedStore.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      const preserved = JSON.parse(fs.readFileSync(store.paths.lock, 'utf8'));
      assert.equal(preserved.token, 'replacement-live-token', 'Replacement lock must not be renamed or deleted');
      fs.unlinkSync(store.paths.lock);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('blocks dangling directory junctions and dangling file symlinks fail-closed', () => {
    const tmp = makeTmpDir('gov-r2-dangling-');
    try {
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2') });
      store.initialize();
      const registry = createProjectRegistry(store);

      const extRoot = path.join(tmp, 'ext-proj');
      const vanishDir = path.join(tmp, 'vanish-target');
      fs.mkdirSync(path.join(extRoot, 'docs'), { recursive: true });
      fs.mkdirSync(vanishDir, { recursive: true });
      fs.writeFileSync(path.join(extRoot, 'docs', 'ok.md'), '# OK\n', 'utf8');

      // Real Windows dangling directory junction
      const danglingJunc = path.join(extRoot, 'docs', 'dangling-junc');
      fs.symlinkSync(vanishDir, danglingJunc, 'junction');
      fs.rmdirSync(vanishDir);

      registry.registerProject({
        projectId: 'dang-proj',
        name: 'Dangling Test',
        canonicalRootPath: extRoot,
        allowedReadRoots: ['docs'],
      });

      assert.throws(
        () => registry.validateReadablePath('dang-proj', 'docs/dangling-junc'),
        (e) => e instanceof ProjectRegistryError && e.code === 'DANGLING_SYMLINK_BLOCKED'
      );
      assert.throws(
        () => registry.validateReadablePath('dang-proj', 'docs/dangling-junc/sub/missing.md'),
        (e) => e instanceof ProjectRegistryError && e.code === 'DANGLING_SYMLINK_BLOCKED'
      );

      // Dangling allowedReadRoots entry
      const rootDanglingJunc = path.join(extRoot, 'root-dangling');
      const vanishDir2 = path.join(tmp, 'vanish-target-2');
      fs.mkdirSync(vanishDir2, { recursive: true });
      fs.symlinkSync(vanishDir2, rootDanglingJunc, 'junction');
      fs.rmdirSync(vanishDir2);
      assert.throws(
        () => registry.registerProject({
          projectId: 'dang-allowed',
          name: 'Dangling Allowed',
          canonicalRootPath: extRoot,
          allowedReadRoots: ['root-dangling'],
        }),
        (e) => e instanceof ProjectRegistryError && e.code === 'DANGLING_SYMLINK_BLOCKED'
      );

      // Dangling file symlink (deterministic fsOps fixture + native file symlink if OS permits)
      const danglingFile = path.join(extRoot, 'docs', 'dangling-file.md');
      const mockReg = createProjectRegistry(store, {
        fsOps: {
          lstatSync: (p) => (path.resolve(p).toLowerCase() === path.resolve(danglingFile).toLowerCase()
            ? { isSymbolicLink: () => true }
            : fs.lstatSync(p)),
          realpathSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(danglingFile).toLowerCase()) {
              const err = new Error('ENOENT');
              err.code = 'ENOENT';
              throw err;
            }
            return fs.realpathSync(p);
          },
          statSync: (p) => fs.statSync(p),
          existsSync: (p) => fs.existsSync(p),
        },
      });
      assert.throws(
        () => mockReg.validateReadablePath('dang-proj', 'docs/dangling-file.md'),
        (e) => e instanceof ProjectRegistryError && e.code === 'DANGLING_SYMLINK_BLOCKED'
      );

      const missingTargetFile = path.join(tmp, 'missing-file.txt');
      const nativeDanglingFile = path.join(extRoot, 'docs', 'native-dangling.md');
      let createdNativeDanglingFile = false;
      try {
        fs.symlinkSync(missingTargetFile, nativeDanglingFile, 'file');
        createdNativeDanglingFile = true;
      } catch {
        // Non-elevated Windows without Developer Mode returns EPERM for file symlinks; deterministic fsOps test above verifies dangling file symlink handling.
      }
      if (createdNativeDanglingFile) {
        assert.throws(
          () => registry.validateReadablePath('dang-proj', 'docs/native-dangling.md'),
          (e) => e instanceof ProjectRegistryError && e.code === 'DANGLING_SYMLINK_BLOCKED'
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('verifies actual filesystem owner SID on owner-policy.json and fails closed on unexpected or unverified owner', () => {
    const tmp = makeTmpDir('gov-r2-owner-');
    try {
      const realPrincipal = getDefaultWindowsPrincipal();
      const policyFile = path.join(tmp, 'owner-policy.json');
      fs.writeFileSync(policyFile, JSON.stringify({ schemaVersion: 1, ownerWindowsSid: realPrincipal.sid }), 'utf8');

      // Positive: real file owned by enrolled Owner SID with Owner+SYSTEM FullControl
      const okRes = applyAndVerifyRestrictiveAcl(policyFile, realPrincipal.sid);
      assert.equal(okRes.ok, true);

      // Negative 1: real file owned by current user, expected different Owner SID
      const mismatchReal = verifyRestrictiveAcl(policyFile, 'S-1-5-21-999-888-777-1001');
      assert.equal(mismatchReal.ok, false);
      assert.equal(mismatchReal.code, 'OWNER_POLICY_ACL_INVALID');

      // Negative 2: valid DACL rules but unexpected file owner SID (e.g. Administrators S-1-5-32-544)
      const unexpectedOwnerRes = verifyRestrictiveAcl(policyFile, realPrincipal.sid, {
        inspectAclFn: () => ({
          ok: true,
          info: {
            fileOwnerSid: 'S-1-5-32-544',
            areAccessRulesProtected: true,
            rules: [
              { sid: realPrincipal.sid, type: 'Allow', rights: 'FullControl', hasFullControl: true, isInherited: false },
              { sid: 'S-1-5-18', type: 'Allow', rights: 'FullControl', hasFullControl: true, isInherited: false },
            ],
          },
        }),
      });
      assert.equal(unexpectedOwnerRes.ok, false);
      assert.equal(unexpectedOwnerRes.code, 'OWNER_POLICY_ACL_INVALID');
      assert.match(unexpectedOwnerRes.reason, /Unexpected file owner SID/i);

      // Negative 3: owner inspection failure (missing/null fileOwnerSid)
      const missingOwnerRes = verifyRestrictiveAcl(policyFile, realPrincipal.sid, {
        inspectAclFn: () => ({
          ok: true,
          info: {
            fileOwnerSid: null,
            areAccessRulesProtected: true,
            rules: [
              { sid: realPrincipal.sid, type: 'Allow', rights: 'FullControl', hasFullControl: true, isInherited: false },
              { sid: 'S-1-5-18', type: 'Allow', rights: 'FullControl', hasFullControl: true, isInherited: false },
            ],
          },
        }),
      });
      assert.equal(missingOwnerRes.ok, false);
      assert.equal(missingOwnerRes.code, 'OWNER_POLICY_ACL_INVALID');
      assert.match(missingOwnerRes.reason, /Unable to verify filesystem owner SID/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-1-R3: Recovery Lock Ownership & Fail-Closed Reclamation', () => {
  test('1. Process A observes dead recovery owner and B replaces it -> A fails closed without deleting B lock', () => {
    const tmp = makeTmpDir('gov-r3-replace-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const baseStore = createCoreStore({ dataDir });
      baseStore.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);

      fs.writeFileSync(baseStore.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-lock',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');
      fs.writeFileSync(baseStore.paths.lockRecover, JSON.stringify({
        pid: deadPid,
        token: 'dead-recovery-lock',
        acquiredAtMs: Date.now(),
      }), 'utf8');

      const storeA = createCoreStore({
        dataDir,
        lockTimeoutMs: 200,
        onRecoveryLockObserved: () => {
          // Process B replaces .store.lock.recover with a live recovery lock
          fs.writeFileSync(baseStore.paths.lockRecover, JSON.stringify({
            pid: process.pid,
            token: 'process-b-recovery',
            acquiredAtMs: Date.now(),
          }), 'utf8');
        },
      });

      assert.throws(
        () => storeA.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_RECOVERY_LOCK_STALE'
      );
      assert.equal(fs.existsSync(baseStore.paths.lockRecover), true);
      const currentRec = JSON.parse(fs.readFileSync(baseStore.paths.lockRecover, 'utf8'));
      assert.equal(currentRec.token, 'process-b-recovery', 'Process A must never delete or displace Process B recovery lock');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. Multiple simultaneous recovery-lock reclaimers -> at most one enters the critical section', async () => {
    const tmp = makeTmpDir('gov-r3-critsec-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const baseStore = createCoreStore({ dataDir });
      baseStore.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      fs.writeFileSync(baseStore.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-for-critsec',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');

      const csProbe = path.join(dataDir, '.cs-active');
      const workerScript = `
        const fs = require('node:fs');
        const { createCoreStore, sleepSync } = require(${JSON.stringify(CORE_SRC_INDEX)});
        let entered = 0;
        const s = createCoreStore({
          dataDir: ${JSON.stringify(dataDir)},
          lockTimeoutMs: 4000,
          onRecoveryCriticalSection: () => {
            entered += 1;
            const fd = fs.openSync(${JSON.stringify(csProbe)}, 'wx');
            fs.closeSync(fd);
            sleepSync(45);
            fs.unlinkSync(${JSON.stringify(csProbe)});
          },
        });
        s.withLock(() => {});
        console.log(JSON.stringify({ ok: true, entered }));
      `;

      const results = await Promise.all([1, 2, 3, 4].map(() => runChildScript(workerScript)));
      for (const r of results) {
        assert.equal(r.code, 0, r.stderr);
      }
      const parsed = results.map((r) => JSON.parse(r.stdout));
      const totalEntered = parsed.reduce((acc, r) => acc + r.entered, 0);
      assert.equal(totalEntered, 1, 'Exactly one reclaimer should enter the recovery critical section');
      assert.equal(fs.existsSync(baseStore.paths.lock), false);
      assert.equal(fs.existsSync(baseStore.paths.lockRecover), false);
      assert.equal(fs.existsSync(csProbe), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('3. Live recovery owner beyond configured threshold is never evicted', () => {
    const tmp = makeTmpDir('gov-r3-live-rec-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir, lockTimeoutMs: 120, lockStaleAfterMs: 50 });
      store.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-lock',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');
      fs.writeFileSync(store.paths.lockRecover, JSON.stringify({
        pid: process.pid,
        token: 'live-old-recovery',
        acquiredAtMs: Date.now() - 120000,
      }), 'utf8');

      assert.throws(
        () => store.withLock(() => {}, { timeoutMs: 120, staleAfterMs: 50 }),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      const recAfter = JSON.parse(fs.readFileSync(store.paths.lockRecover, 'utf8'));
      assert.equal(recAfter.token, 'live-old-recovery');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('4. Crashed recovery owner fails closed and recovers cleanly after documented manual removal', () => {
    const tmp = makeTmpDir('gov-r3-crash-rec-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir, lockTimeoutMs: 200 });
      store.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-lock',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');
      fs.writeFileSync(store.paths.lockRecover, JSON.stringify({
        pid: deadPid,
        token: 'crashed-recovery-owner',
        acquiredAtMs: Date.now(),
      }), 'utf8');

      // Fails closed without deleting .store.lock.recover
      assert.throws(
        () => store.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_RECOVERY_LOCK_STALE'
      );
      assert.equal(fs.existsSync(store.paths.lockRecover), true);

      // Documented offline recovery: remove .store.lock.recover after verifying no Governance process is running
      fs.unlinkSync(store.paths.lockRecover);
      let completed = false;
      store.withLock(() => {
        completed = true;
      });
      assert.equal(completed, true);
      assert.equal(fs.existsSync(store.paths.lock), false);
      assert.equal(fs.existsSync(store.paths.lockRecover), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('5. Main lock replaced between initial stale inspection and final reclamation remains intact', () => {
    const tmp = makeTmpDir('gov-r3-main-replace-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const baseStore = createCoreStore({ dataDir });
      baseStore.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      fs.writeFileSync(baseStore.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-initial',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');

      let swapped = false;
      const store = createCoreStore({
        dataDir,
        lockTimeoutMs: 150,
        beforeStaleReclaim: () => {
          if (!swapped) {
            swapped = true;
            fs.writeFileSync(baseStore.paths.lock, JSON.stringify({
              pid: process.pid,
              token: 'r3-main-replacement',
              acquiredAtUtc: new Date().toISOString(),
              acquiredAtMs: Date.now(),
            }), 'utf8');
          }
        },
      });

      assert.throws(
        () => store.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      const mainAfter = JSON.parse(fs.readFileSync(baseStore.paths.lock, 'utf8'));
      assert.equal(mainAfter.token, 'r3-main-replacement');
      assert.equal(fs.existsSync(baseStore.paths.lockRecover), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('6. Corrupt or partially written recovery lock fails closed without deleting', () => {
    const tmp = makeTmpDir('gov-r3-corrupt-rec-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir, lockTimeoutMs: 120, corruptRecoveryGraceMs: 500 });
      store.initialize();

      const deadProc = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true });
      const deadPid = Number.parseInt(deadProc.stdout.trim(), 10);
      fs.writeFileSync(store.paths.lock, JSON.stringify({
        pid: deadPid,
        token: 'dead-main-lock',
        acquiredAtUtc: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      }), 'utf8');

      // Subcase A: fresh partial write -> times out without deleting
      fs.writeFileSync(store.paths.lockRecover, '{"pid":', 'utf8');
      assert.throws(
        () => store.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_LOCK_TIMEOUT'
      );
      assert.equal(fs.existsSync(store.paths.lockRecover), true);

      // Subcase B: aged corrupt recovery lock -> STORE_RECOVERY_LOCK_CORRUPT without deleting
      const oldDate = new Date(Date.now() - 3000);
      fs.utimesSync(store.paths.lockRecover, oldDate, oldDate);
      assert.throws(
        () => store.withLock(() => {}),
        (e) => e instanceof CoreStoreError && e.code === 'STORE_RECOVERY_LOCK_CORRUPT'
      );
      assert.equal(fs.existsSync(store.paths.lockRecover), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

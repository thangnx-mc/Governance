const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const {
  COLLECTOR_NAME,
  COLLECTOR_VERSION,
  EVIDENCE_STATES,
  MAX_LOG_TAIL_BYTES,
  EvidenceCollectorError,
  createCoreStore,
  createEvidenceCollector,
  createGovernanceCore,
  buildEvidenceRecord,
  computeEvidenceHash,
  verifyEvidenceRecord,
  evaluateEvidenceFreshness,
  parseStrictIsoUtc,
} = require('../src');

const workspace = createWorkspaceTracker();
afterEach(() => workspace.cleanupAll());

function makeTmpDir(prefix = 'gov-p1-2-ev-') {
  return workspace.makeTmpDir(prefix);
}

describe('GOV-P1-2: Local Evidence Collector', () => {
  test('runtime_state covers ABSENT, PRESENT, ERROR, and STALE with full provenance and integrity', () => {
    const tmp = makeTmpDir();
    try {
      let nowMs = 1797500000000;
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2'), nowFn: () => new Date(nowMs).toISOString() });
      const collector = createEvidenceCollector(store, { nowMsFn: () => nowMs });

      // 1. Uninitialized store -> ABSENT (never auto-initializes)
      const absentRec = collector.collectRuntimeState({ ttlSeconds: 60 });
      assert.equal(absentRec.state, 'ABSENT');
      assert.equal(absentRec.evidenceType, 'runtime_state');
      assert.equal(absentRec.collector.name, COLLECTOR_NAME);
      assert.equal(absentRec.collector.version, COLLECTOR_VERSION);
      assert.equal(absentRec.collectedAtUtc, new Date(nowMs).toISOString());
      assert.equal(absentRec.integrity.complete, true);
      assert.equal(verifyEvidenceRecord(absentRec).ok, true);
      assert.equal(fs.existsSync(store.paths.meta), false, 'Collector must be read-only and not initialize store');

      // 2. Initialized store -> PRESENT
      store.initialize();
      const presentRec = collector.collectRuntimeState({ ttlSeconds: 60, persist: true });
      assert.equal(presentRec.state, 'PRESENT');
      assert.equal(presentRec.data.initialized, true);
      assert.equal(presentRec.data.ownerPolicyPresent, false);
      assert.equal(verifyEvidenceRecord(presentRec).ok, true);

      // 3. Freshness expiry -> STALE (and tamper detection -> ERROR)
      const freshList = collector.listEvidence({ nowMs: nowMs + 30000 });
      assert.equal(freshList.length, 1);
      assert.equal(freshList[0].state, 'PRESENT');

      const staleList = collector.listEvidence({ nowMs: nowMs + 61000 });
      assert.equal(staleList.length, 1);
      assert.equal(staleList[0].state, 'STALE');
      assert.equal(staleList[0].freshness.isStale, true);
      assert.equal(staleList[0].freshness.originalState, 'PRESENT');

      // Tamper with stored evidence -> fail-closed ERROR
      const col = store.readCollection('evidence');
      col.records[0].summary = 'tampered';
      store.writeCollection('evidence', col);
      const tamperedList = collector.listEvidence({ nowMs });
      assert.equal(tamperedList[0].state, 'ERROR');
      assert.equal(tamperedList[0].error.code, 'EVIDENCE_INTEGRITY_MISMATCH');
      assert.equal(tamperedList[0].integrity.complete, false);

      // 4. Corrupt store meta -> ERROR
      fs.writeFileSync(store.paths.meta, '{corrupt', 'utf8');
      const errRec = collector.collectRuntimeState();
      assert.equal(errRec.state, 'ERROR');
      assert.equal(errRec.error.code, 'STORE_CORRUPT');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('service_health enforces loopback-only scope and distinguishes PRESENT, UNKNOWN, and ERROR', async () => {
    const tmp = makeTmpDir();
    let server = null;
    try {
      const core = createGovernanceCore({ dataDir: path.join(tmp, 'v2') });
      const collector = core.evidence;

      // Rejects non-loopback or non-http URLs
      await assert.rejects(
        () => collector.collectServiceHealth({ url: 'https://example.com/health' }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'UNAUTHORIZED_SCOPE'
      );
      await assert.rejects(
        () => collector.collectServiceHealth({ url: 'http://192.168.1.10:8080/health' }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'UNAUTHORIZED_SCOPE'
      );

      // Real loopback HTTP server: 200 JSON -> PRESENT, 503 -> ERROR, malformed JSON -> ERROR
      let mode = 'ok';
      server = http.createServer((req, res) => {
        if (mode === 'ok') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, token: 'own_secret1234567890abcdef' }));
        } else if (mode === 'err503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
        } else {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('{not-json');
        }
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/health`;

      const okRec = await collector.collectServiceHealth({ target: 'test-svc', url });
      assert.equal(okRec.state, 'PRESENT');
      assert.equal(okRec.data.payload.token, '[REDACTED]');

      mode = 'err503';
      const err503 = await collector.collectServiceHealth({ target: 'test-svc', url });
      assert.equal(err503.state, 'ERROR');
      assert.equal(err503.error.statusCode, 503);

      mode = 'badjson';
      const badJson = await collector.collectServiceHealth({ target: 'test-svc', url });
      assert.equal(badJson.state, 'ERROR');
      assert.equal(badJson.error.code, 'MALFORMED_HEALTH_RESPONSE');

      // Closed port / unreachable -> UNKNOWN (never ABSENT)
      await new Promise((resolve) => server.close(resolve));
      server = null;
      const unreachable = await collector.collectServiceHealth({ target: 'test-svc', url, timeoutMs: 500 });
      assert.equal(unreachable.state, 'UNKNOWN');
      assert.notEqual(unreachable.state, 'ABSENT');
      // Expired UNKNOWN must stay UNKNOWN (never become ABSENT or STALE)
      const evaluated = evaluateEvidenceFreshness(unreachable, Date.parse(unreachable.collectedAtUtc) + 999999);
      assert.equal(evaluated.state, 'UNKNOWN');
    } finally {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('log_tail enforces 64 KB bound, secret redaction, ABSENT handling, traversal/symlink/dangling rejection', () => {
    const tmp = makeTmpDir();
    try {
      const dataDir = path.join(tmp, 'v2');
      const logDir = path.join(dataDir, 'logs');
      const outsideDir = path.join(tmp, 'outside');
      const vanishDir = path.join(tmp, 'vanish');
      fs.mkdirSync(logDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.mkdirSync(vanishDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, 'secret.log'), 'outside-secret\n', 'utf8');

      const core = createGovernanceCore({ dataDir });
      const collector = core.evidence;

      // 1. Missing log inside allowed root -> ABSENT
      const missingLog = collector.collectLogTail({ logPath: path.join(logDir, 'missing.log') });
      assert.equal(missingLog.state, 'ABSENT');

      // 2. Oversized log (> 100 KB) with secrets -> truncated to <= 64 KB and redacted
      const bigLog = path.join(logDir, 'app.log');
      const header = 'HEAD_OLD_CONTENT\n'.repeat(5000); // ~85 KB
      const secretTail = [
        'LINE Authorization: Bearer secretTokenValue1234567890',
        'LINE CONTROL_PLANE_API_KEY=cpk_live_supersecret999',
        'LINE token=own_abcdef1234567890abcdef',
        'LINE key=sk-ant-1234567890abcdef',
        '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----',
        'TAIL_MARKER_OK',
      ].join('\n');
      fs.writeFileSync(bigLog, header + secretTail, 'utf8');

      const tailRec = collector.collectLogTail({ logPath: bigLog, maxBytes: 999999, persist: true });
      assert.equal(tailRec.state, 'PRESENT');
      assert.equal(tailRec.data.truncated, true);
      assert.ok(tailRec.data.byteLength <= MAX_LOG_TAIL_BYTES);
      assert.match(tailRec.data.tail, /TAIL_MARKER_OK/);
      assert.match(tailRec.data.tail, /Bearer \[REDACTED\]/);
      assert.match(tailRec.data.tail, /CONTROL_PLANE_API_KEY=\[REDACTED\]/);
      assert.match(tailRec.data.tail, /\[REDACTED_TOKEN\]/);
      assert.match(tailRec.data.tail, /\[REDACTED_KEY\]/);
      assert.match(tailRec.data.tail, /\[REDACTED_PRIVATE_KEY\]/);
      assert.equal(tailRec.data.tail.includes('secretTokenValue1234567890'), false);
      assert.equal(tailRec.data.tail.includes('cpk_live_supersecret999'), false);

      // 3. Audit log does not leak raw log tail
      const audits = core.store.readAuditEntries();
      const lastAudit = audits[audits.length - 1];
      assert.equal(lastAudit.eventType, 'evidence_collected');
      assert.equal(lastAudit.details.tail, undefined);

      // 4. Traversal, unauthorized scope, protected file, symlink escape, and dangling symlink all rejected
      assert.throws(
        () => collector.collectLogTail({ logPath: `${logDir}${path.sep}..${path.sep}audit.jsonl` }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'PATH_TRAVERSAL_BLOCKED'
      );
      assert.throws(
        () => collector.collectLogTail({ logPath: path.join(outsideDir, 'secret.log') }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'UNAUTHORIZED_SCOPE'
      );
      assert.throws(
        () => collector.collectLogTail({ logPath: path.join(logDir, 'owner-token.dpapi.json') }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'PROHIBITED_PATH'
      );

      const juncLink = path.join(logDir, 'escape-junc');
      fs.symlinkSync(outsideDir, juncLink, 'junction');
      assert.throws(
        () => collector.collectLogTail({ logPath: path.join(juncLink, 'secret.log') }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'SYMLINK_ESCAPE_BLOCKED'
      );

      const danglingLink = path.join(logDir, 'dangling-junc');
      fs.symlinkSync(vanishDir, danglingLink, 'junction');
      fs.rmdirSync(vanishDir);
      assert.throws(
        () => collector.collectLogTail({ logPath: path.join(danglingLink, 'app.log') }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'DANGLING_SYMLINK_BLOCKED'
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('build_test_result handles valid, ABSENT, malformed, and incomplete artifacts', () => {
    const tmp = makeTmpDir();
    try {
      const dataDir = path.join(tmp, 'v2');
      const artDir = path.join(dataDir, 'artifacts');
      fs.mkdirSync(artDir, { recursive: true });
      const core = createGovernanceCore({ dataDir });
      const collector = core.evidence;

      // ABSENT
      const absentArt = collector.collectBuildTestResult({ artifactPath: path.join(artDir, 'missing.json') });
      assert.equal(absentArt.state, 'ABSENT');

      // Malformed JSON -> ERROR
      const badJsonPath = path.join(artDir, 'bad.json');
      fs.writeFileSync(badJsonPath, '{bad-json', 'utf8');
      const badRec = collector.collectBuildTestResult({ artifactPath: badJsonPath });
      assert.equal(badRec.state, 'ERROR');

      // Incomplete schema -> ERROR
      const incompletePath = path.join(artDir, 'incomplete.json');
      fs.writeFileSync(incompletePath, JSON.stringify({ command: 'node --test' }), 'utf8');
      const incRec = collector.collectBuildTestResult({ artifactPath: incompletePath });
      assert.equal(incRec.state, 'ERROR');
      assert.equal(incRec.error.code, 'ARTIFACT_INCOMPLETE');

      // Valid artifact -> PRESENT
      const validPath = path.join(artDir, 'test-run.json');
      fs.writeFileSync(validPath, JSON.stringify({
        command: 'node --test implementation/v2/core/test/core-foundation.test.js',
        source: 'local-test-runner',
        executedAtUtc: '2026-12-17T05:00:00.000Z',
        exitCode: 0,
        counts: { pass: 17, fail: 0, skipped: 0 },
        summary: 'All tests passed',
      }), 'utf8');
      const okRec = collector.collectBuildTestResult({ artifactPath: validPath });
      assert.equal(okRec.state, 'PRESENT');
      assert.equal(okRec.data.exitCode, 0);
      assert.equal(okRec.data.counts.pass, 17);
      assert.equal(okRec.data.executedAtUtc, '2026-12-17T05:00:00.000Z');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('process_status enforces strict allowlist, filters unrelated processes, and preserves UNKNOWN vs ABSENT vs ERROR', () => {
    const tmp = makeTmpDir();
    try {
      const dataDir = path.join(tmp, 'v2');
      let queryMode = 'matched';
      const core = createGovernanceCore({
        dataDir,
        queryProcessesFn: () => {
          if (queryMode === 'unavailable') {
            return { ok: false, unavailable: true, code: 'CIM_TIMEOUT', message: 'CIM timed out' };
          }
          if (queryMode === 'malformed') {
            return { ok: false, malformed: true, code: 'PROCESS_QUERY_MALFORMED', message: 'Bad JSON' };
          }
          if (queryMode === 'empty') {
            return {
              ok: true,
              processes: [
                { pid: 9999, processName: 'node.exe', executablePath: 'C:\\Program Files\\nodejs\\node.exe', commandLine: 'node C:\\other\\unrelated.js', startedAtUtc: '2026-12-17T00:00:00Z' },
              ],
            };
          }
          return {
            ok: true,
            processes: [
              { pid: 33704, processName: 'node.exe', executablePath: 'C:\\Program Files\\nodejs\\node.exe', commandLine: 'node C:\\PROJECT\\Governance\\implementation\\broker\\src\\broker.js --secret=sk-1234567890abcdef', startedAtUtc: '2026-12-17T00:00:00Z' },
              { pid: 8888, processName: 'node.exe', executablePath: 'C:\\Program Files\\nodejs\\node.exe', commandLine: 'node C:\\unrelated\\app.js', startedAtUtc: '2026-12-17T00:00:00Z' },
            ],
          };
        },
      });
      const collector = core.evidence;

      // Rejects non-allowlisted target or raw PID
      assert.throws(
        () => collector.collectProcessStatus({ targetId: 'notepad.exe' }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'PROCESS_TARGET_NOT_ALLOWLISTED'
      );
      assert.throws(
        () => collector.collectProcessStatus({ targetId: '33704' }),
        (e) => e instanceof EvidenceCollectorError && e.code === 'PROCESS_TARGET_NOT_ALLOWLISTED'
      );

      // PRESENT: only allowlisted broker process included, raw commandLine omitted
      const presentProc = collector.collectProcessStatus({ targetId: 'broker' });
      assert.equal(presentProc.state, 'PRESENT');
      assert.equal(presentProc.data.matchCount, 1);
      assert.equal(presentProc.data.processes[0].pid, 33704);
      assert.equal(presentProc.data.processes[0].commandLine, undefined);

      // ABSENT: unrelated node.js processes filtered out
      queryMode = 'empty';
      const absentProc = collector.collectProcessStatus({ targetId: 'broker' });
      assert.equal(absentProc.state, 'ABSENT');
      assert.equal(absentProc.data.matchCount, 0);

      // UNKNOWN: query failure never converted into ABSENT
      queryMode = 'unavailable';
      const unknownProc = collector.collectProcessStatus({ targetId: 'broker' });
      assert.equal(unknownProc.state, 'UNKNOWN');

      // ERROR: malformed query output
      queryMode = 'malformed';
      const errorProc = collector.collectProcessStatus({ targetId: 'broker' });
      assert.equal(errorProc.state, 'ERROR');

      // Verify all 5 contract states are supported
      assert.deepEqual(EVIDENCE_STATES, ['PRESENT', 'ABSENT', 'UNKNOWN', 'ERROR', 'STALE']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-2-R1: Integrity, Process Identity & Existence Inspection', () => {
  test('1. Integrity covers collector.version, freshness.ttlSeconds, freshness.expiresAtUtc, STALE evaluation, and consistency', () => {
    const tmp = makeTmpDir('gov-p1-2-r1-int-');
    try {
      const nowMs = 1797600000000;
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2'), nowFn: () => new Date(nowMs).toISOString() });
      store.initialize();
      const collector = createEvidenceCollector(store, { nowMsFn: () => nowMs });
      const base = collector.collectRuntimeState({ ttlSeconds: 60 });
      assert.equal(base.collectedState, 'PRESENT');
      assert.equal(verifyEvidenceRecord(base).ok, true);

      // 1. Tampered collector.version
      const badVer = structuredClone(base);
      badVer.collector.version = '9.9.9';
      assert.equal(verifyEvidenceRecord(badVer).ok, false);
      assert.equal(verifyEvidenceRecord(badVer).code, 'EVIDENCE_INTEGRITY_MISMATCH');

      // 2. Tampered freshness.ttlSeconds
      const badTtl = structuredClone(base);
      badTtl.freshness.ttlSeconds = 9999;
      assert.equal(verifyEvidenceRecord(badTtl).ok, false);

      // 3. Tampered freshness.expiresAtUtc
      const badExp = structuredClone(base);
      badExp.freshness.expiresAtUtc = new Date(nowMs + 9999000).toISOString();
      assert.equal(verifyEvidenceRecord(badExp).ok, false);

      // 4 & 5. Valid record evaluated into STALE remains verifiable across JSON round-trip
      const staleEval = evaluateEvidenceFreshness(base, nowMs + 61000);
      assert.equal(staleEval.state, 'STALE');
      assert.equal(staleEval.collectedState, 'PRESENT');
      assert.equal(staleEval.freshness.isStale, true);
      const reloadedStale = JSON.parse(JSON.stringify(staleEval));
      assert.equal(verifyEvidenceRecord(reloadedStale).ok, true);

      // Tampering state or data on evaluated STALE record fails closed
      const tamperedStaleState = structuredClone(reloadedStale);
      tamperedStaleState.state = 'PRESENT';
      assert.equal(verifyEvidenceRecord(tamperedStaleState).ok, false);
      assert.equal(verifyEvidenceRecord(tamperedStaleState).code, 'EVIDENCE_STATE_MISMATCH');

      // 6. Tampered data / error / state on fresh record
      const badData = structuredClone(base);
      badData.data.initialized = false;
      assert.equal(verifyEvidenceRecord(badData).code, 'EVIDENCE_INTEGRITY_MISMATCH');

      const badState = structuredClone(base);
      badState.state = 'ABSENT';
      assert.equal(verifyEvidenceRecord(badState).code, 'EVIDENCE_STATE_MISMATCH');

      // 7. Inconsistent freshness metadata (isStale=true before expiresAtUtc)
      const forgedStale = structuredClone(base);
      forgedStale.state = 'STALE';
      forgedStale.freshness.isStale = true;
      forgedStale.freshness.evaluatedAtUtc = new Date(nowMs + 1000).toISOString();
      assert.equal(verifyEvidenceRecord(forgedStale).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. Process identity handles >50 unrelated node.exe, rejects substring/untrusted paths, and returns UNKNOWN on incomplete identity/query', () => {
    const tmp = makeTmpDir('gov-p1-2-r1-proc-');
    try {
      const authRoot = path.join(tmp, 'GovRepo');
      const validBrokerScript = path.join(authRoot, 'implementation', 'broker', 'src', 'broker.js');
      const validExe = 'C:\\Program Files\\nodejs\\node.exe';

      let mockResponse = null;
      const core = createGovernanceCore({
        dataDir: path.join(tmp, 'v2'),
        authorizedProcessRoots: [authRoot],
        queryProcessesFn: () => mockResponse,
      });

      // 1. >50 unrelated node.exe preceding valid Governance broker.js -> PRESENT
      const manyUnrelated = Array.from({ length: 60 }, (_, idx) => ({
        pid: 1000 + idx,
        processName: 'node.exe',
        executablePath: validExe,
        commandLine: `node C:\\OtherApp\\worker-${idx}.js`,
        startedAtUtc: '2026-12-17T00:00:00Z',
      }));
      manyUnrelated.push({
        pid: 33704,
        processName: 'node.exe',
        executablePath: validExe,
        commandLine: `"${validExe}" "${validBrokerScript}"`,
        startedAtUtc: '2026-12-17T00:00:00Z',
      });
      mockResponse = { ok: true, complete: true, incompleteIdentityCount: 0, processes: manyUnrelated };
      const presentAfter60 = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(presentAfter60.state, 'PRESENT');
      assert.equal(presentAfter60.data.matchCount, 1);
      assert.equal(presentAfter60.data.processes[0].pid, 33704);

      // 2 & 3. Substring spoofing (fake-broker.js, --note=broker.js) and untrusted root -> ABSENT (no match)
      mockResponse = {
        ok: true,
        complete: true,
        incompleteIdentityCount: 0,
        processes: [
          { pid: 2001, processName: 'node.exe', executablePath: validExe, commandLine: `node ${path.join(authRoot, 'fake-broker.js')}` },
          { pid: 2002, processName: 'node.exe', executablePath: validExe, commandLine: `node ${path.join(authRoot, 'other.js')} --note=broker.js` },
          { pid: 2003, processName: 'node.exe', executablePath: validExe, commandLine: `node C:\\Untrusted\\implementation\\broker\\src\\broker.js` },
        ],
      };
      const rejectedFake = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(rejectedFake.state, 'ABSENT');
      assert.equal(rejectedFake.data.matchCount, 0);

      // 4. Missing ExecutablePath or CommandLine -> UNKNOWN (never ABSENT)
      mockResponse = {
        ok: true,
        complete: true,
        incompleteIdentityCount: 0,
        processes: [
          { pid: 3001, processName: 'node.exe', executablePath: null, commandLine: `"${validExe}" "${validBrokerScript}"` },
        ],
      };
      const missingExe = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(missingExe.state, 'UNKNOWN');
      assert.equal(missingExe.error.code, 'PROCESS_IDENTITY_INCOMPLETE');

      mockResponse = {
        ok: true,
        complete: true,
        incompleteIdentityCount: 1,
        processes: [],
      };
      const missingCmd = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(missingCmd.state, 'UNKNOWN');
      assert.equal(missingCmd.error.code, 'PROCESS_IDENTITY_INCOMPLETE');

      // 5. Genuinely absent after complete successful query -> ABSENT
      mockResponse = { ok: true, complete: true, incompleteIdentityCount: 0, processes: [] };
      const genuineAbsent = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(genuineAbsent.state, 'ABSENT');

      // 6. Incomplete query -> UNKNOWN
      mockResponse = { ok: true, complete: false, incompleteIdentityCount: 0, processes: [] };
      const incompleteQuery = core.evidence.collectProcessStatus({ targetId: 'broker' });
      assert.equal(incompleteQuery.state, 'UNKNOWN');
      assert.equal(incompleteQuery.error.code, 'PROCESS_QUERY_INCOMPLETE');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('3. Runtime state and file existence distinguish confirmed ENOENT (ABSENT) from EACCES/dangling symlinks (ERROR)', () => {
    const tmp = makeTmpDir('gov-p1-2-r1-exist-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const store = createCoreStore({ dataDir });

      // 1. Confirmed ENOENT -> ABSENT
      const collector = createEvidenceCollector(store);
      assert.equal(collector.collectRuntimeState().state, 'ABSENT');

      // 2. Access denied (EACCES) on store-meta.json -> ERROR (never ABSENT)
      const eaccesCollector = createEvidenceCollector(store, {
        fsOps: {
          ...fs,
          lstatSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(store.paths.meta).toLowerCase()) {
              const err = new Error('Permission denied');
              err.code = 'EACCES';
              throw err;
            }
            return fs.lstatSync(p);
          },
        },
      });
      const eaccesRes = eaccesCollector.collectRuntimeState();
      assert.equal(eaccesRes.state, 'ERROR');
      assert.equal(eaccesRes.error.code, 'PATH_INACCESSIBLE');

      // 3. Dangling symlink on store-meta.json -> fail closed ERROR (DANGLING_SYMLINK_BLOCKED)
      const danglingCollector = createEvidenceCollector(store, {
        fsOps: {
          ...fs,
          lstatSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(store.paths.meta).toLowerCase()) {
              return { isSymbolicLink: () => true };
            }
            return fs.lstatSync(p);
          },
          realpathSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(store.paths.meta).toLowerCase()) {
              const err = new Error('ENOENT');
              err.code = 'ENOENT';
              throw err;
            }
            return fs.realpathSync(p);
          },
        },
      });
      const danglingRes = danglingCollector.collectRuntimeState();
      assert.equal(danglingRes.state, 'ERROR');
      assert.equal(danglingRes.error.code, 'DANGLING_SYMLINK_BLOCKED');

      // 4. Existing valid store -> PRESENT
      store.initialize();
      const presentRes = collector.collectRuntimeState();
      assert.equal(presentRes.state, 'PRESENT');
      assert.equal(presentRes.data.initialized, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-2-R2: Freshness Consistency & Dangling Parent Symlink Inspection', () => {
  test('1. Enforces strict freshness consistency across STALE, boundary, round-trip, and tampering cases', () => {
    const tmp = makeTmpDir('gov-p1-2-r2-fresh-');
    try {
      const nowMs = 1797700000000;
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2'), nowFn: () => new Date(nowMs).toISOString() });
      store.initialize();
      const collector = createEvidenceCollector(store, { nowMsFn: () => nowMs });

      const fresh = collector.collectRuntimeState({ ttlSeconds: 60, persist: true });
      const expiresMs = nowMs + 60000;

      // 5. Valid fresh record round-trip
      const freshReloaded = JSON.parse(JSON.stringify(fresh));
      assert.equal(verifyEvidenceRecord(freshReloaded).ok, true);

      // 6. Valid stale record round-trip
      const stale = evaluateEvidenceFreshness(fresh, expiresMs + 1000);
      const staleReloaded = JSON.parse(JSON.stringify(stale));
      assert.equal(staleReloaded.state, 'STALE');
      assert.equal(staleReloaded.freshness.isStale, true);
      assert.equal(staleReloaded.freshness.originalState, 'PRESENT');
      assert.equal(verifyEvidenceRecord(staleReloaded).ok, true);

      // 1. Tamper isStale from true to false on expired record
      const tamperIsStale = structuredClone(staleReloaded);
      tamperIsStale.freshness.isStale = false;
      assert.equal(verifyEvidenceRecord(tamperIsStale).ok, false);
      assert.equal(verifyEvidenceRecord(tamperIsStale).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');

      // 2. Tamper evaluatedAtUtc to make an expired STALE record appear fresh
      const tamperEvalTs = structuredClone(staleReloaded);
      tamperEvalTs.freshness.evaluatedAtUtc = new Date(nowMs + 1000).toISOString();
      assert.equal(verifyEvidenceRecord(tamperEvalTs).ok, false);
      assert.equal(verifyEvidenceRecord(tamperEvalTs).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');

      // Also verify evaluatedAtUtc < collectedAtUtc fails closed
      const tamperBeforeCollected = structuredClone(freshReloaded);
      tamperBeforeCollected.freshness.evaluatedAtUtc = new Date(nowMs - 1000).toISOString();
      assert.equal(verifyEvidenceRecord(tamperBeforeCollected).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');

      // 3. Tamper originalState
      const tamperOrigState = structuredClone(staleReloaded);
      tamperOrigState.freshness.originalState = 'ABSENT';
      assert.equal(verifyEvidenceRecord(tamperOrigState).ok, false);
      assert.equal(verifyEvidenceRecord(tamperOrigState).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');

      // 4. Tamper evaluated state independently (on both fresh and stale)
      const tamperFreshState = structuredClone(freshReloaded);
      tamperFreshState.state = 'STALE';
      assert.equal(verifyEvidenceRecord(tamperFreshState).code, 'EVIDENCE_STATE_MISMATCH');

      const tamperStaleState = structuredClone(staleReloaded);
      tamperStaleState.state = 'PRESENT';
      assert.equal(verifyEvidenceRecord(tamperStaleState).code, 'EVIDENCE_STATE_MISMATCH');

      // 7. Boundary condition: evaluation time === expiration time -> still fresh (PRESENT, isStale=false)
      const atBoundary = evaluateEvidenceFreshness(fresh, expiresMs);
      assert.equal(atBoundary.state, 'PRESENT');
      assert.equal(atBoundary.freshness.isStale, false);
      assert.equal(verifyEvidenceRecord(atBoundary).ok, true);

      // 8. Invalid or missing evaluatedAtUtc
      for (const badEval of [undefined, null, 'not-a-timestamp']) {
        const badEvalRec = structuredClone(freshReloaded);
        if (badEval === undefined) {
          delete badEvalRec.freshness.evaluatedAtUtc;
        } else {
          badEvalRec.freshness.evaluatedAtUtc = badEval;
        }
        assert.equal(verifyEvidenceRecord(badEvalRec).ok, false);
        assert.equal(verifyEvidenceRecord(badEvalRec).code, 'EVIDENCE_FRESHNESS_INCONSISTENT');
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. Detects dangling symlinks/junctions in store dataDir and ancestor directories during runtime inspection', () => {
    const tmp = makeTmpDir('gov-p1-2-r2-anc-');
    try {
      // 1. Missing store metadata under a genuinely absent directory -> ABSENT
      const absentDirStore = createCoreStore({ dataDir: path.join(tmp, 'nonexistent-parent', 'v2') });
      assert.equal(createEvidenceCollector(absentDirStore).collectRuntimeState().state, 'ABSENT');

      // 2 & 5. Existing ancestor with ordinary missing child -> ABSENT; existing store -> PRESENT
      const realV2 = path.join(tmp, 'real-v2');
      fs.mkdirSync(realV2, { recursive: true });
      const realStore = createCoreStore({ dataDir: realV2 });
      const realCollector = createEvidenceCollector(realStore);
      assert.equal(realCollector.collectRuntimeState().state, 'ABSENT');
      realStore.initialize();
      assert.equal(realCollector.collectRuntimeState().state, 'PRESENT');

      // 3. Real Windows dangling directory junction used as store dataDir -> ERROR (DANGLING_SYMLINK_BLOCKED)
      const vanishTarget1 = path.join(tmp, 'vanish-1');
      fs.mkdirSync(vanishTarget1, { recursive: true });
      const danglingDataDir = path.join(tmp, 'dangling-v2');
      fs.symlinkSync(vanishTarget1, danglingDataDir, 'junction');
      fs.rmdirSync(vanishTarget1);
      const danglingDataStore = createCoreStore({ dataDir: danglingDataDir });
      const res3 = createEvidenceCollector(danglingDataStore).collectRuntimeState();
      assert.equal(res3.state, 'ERROR');
      assert.equal(res3.error.code, 'DANGLING_SYMLINK_BLOCKED');

      // 4. Real Windows dangling ancestor directory with missing metadata beneath it -> ERROR (DANGLING_SYMLINK_BLOCKED)
      const vanishTarget2 = path.join(tmp, 'vanish-2');
      fs.mkdirSync(vanishTarget2, { recursive: true });
      const danglingAncestor = path.join(tmp, 'dangling-parent');
      fs.symlinkSync(vanishTarget2, danglingAncestor, 'junction');
      fs.rmdirSync(vanishTarget2);
      const nestedUnderDangling = createCoreStore({ dataDir: path.join(danglingAncestor, 'sub', 'v2') });
      const res4 = createEvidenceCollector(nestedUnderDangling).collectRuntimeState();
      assert.equal(res4.state, 'ERROR');
      assert.equal(res4.error.code, 'DANGLING_SYMLINK_BLOCKED');

      // 6. EACCES while inspecting an ancestor directory -> ERROR (PATH_INACCESSIBLE)
      const blockedAncestor = path.join(tmp, 'blocked-parent');
      fs.mkdirSync(blockedAncestor, { recursive: true });
      const nestedBlockedStore = createCoreStore({ dataDir: path.join(blockedAncestor, 'sub', 'v2') });
      const eaccesAncCollector = createEvidenceCollector(nestedBlockedStore, {
        fsOps: {
          ...fs,
          lstatSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(blockedAncestor).toLowerCase()) {
              const err = new Error('Access denied on ancestor');
              err.code = 'EACCES';
              throw err;
            }
            return fs.lstatSync(p);
          },
        },
      });
      const res6 = eaccesAncCollector.collectRuntimeState();
      assert.equal(res6.state, 'ERROR');
      assert.equal(res6.error.code, 'PATH_INACCESSIBLE');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-2-R3: Non-Directory Ancestor & Strict ISO-8601 UTC Validation', () => {
  test('1. Rejects non-directory dataDir and regular-file intermediate ancestors fail-closed while preserving ABSENT/dangling/EACCES', () => {
    const tmp = makeTmpDir('gov-p1-2-r3-enotdir-');
    try {
      // 1. Existing dataDir is a regular file -> ERROR (ANCESTOR_NOT_DIRECTORY), never ABSENT
      const regularFileDir = path.join(tmp, 'file-as-datadir');
      fs.writeFileSync(regularFileDir, 'not-a-directory', 'utf8');
      const fileDirStore = createCoreStore({ dataDir: regularFileDir });
      const res1 = createEvidenceCollector(fileDirStore).collectRuntimeState();
      assert.equal(res1.state, 'ERROR');
      assert.equal(res1.error.code, 'ANCESTOR_NOT_DIRECTORY');

      // 2. Intermediate ancestor is a regular file -> ERROR (ANCESTOR_NOT_DIRECTORY), never ABSENT
      const fileAncestorStore = createCoreStore({ dataDir: path.join(regularFileDir, 'sub', 'v2') });
      const res2 = createEvidenceCollector(fileAncestorStore).collectRuntimeState();
      assert.equal(res2.state, 'ERROR');
      assert.equal(res2.error.code, 'ANCESTOR_NOT_DIRECTORY');

      // 3. Ordinary missing child under a valid directory -> ABSENT
      const validParent = path.join(tmp, 'valid-parent');
      fs.mkdirSync(validParent, { recursive: true });
      const missingChildStore = createCoreStore({ dataDir: path.join(validParent, 'v2') });
      assert.equal(createEvidenceCollector(missingChildStore).collectRuntimeState().state, 'ABSENT');

      // 4. Existing dangling junction -> ERROR (DANGLING_SYMLINK_BLOCKED)
      const vanishDir = path.join(tmp, 'vanish-r3');
      fs.mkdirSync(vanishDir, { recursive: true });
      const danglingJunc = path.join(tmp, 'dangling-r3');
      fs.symlinkSync(vanishDir, danglingJunc, 'junction');
      fs.rmdirSync(vanishDir);
      const danglingStore = createCoreStore({ dataDir: path.join(danglingJunc, 'v2') });
      const res4 = createEvidenceCollector(danglingStore).collectRuntimeState();
      assert.equal(res4.state, 'ERROR');
      assert.equal(res4.error.code, 'DANGLING_SYMLINK_BLOCKED');

      // 5. Ancestor inspection EACCES -> ERROR (PATH_INACCESSIBLE)
      const eaccesStore = createCoreStore({ dataDir: path.join(validParent, 'sub', 'v2') });
      const eaccesCol = createEvidenceCollector(eaccesStore, {
        fsOps: {
          ...fs,
          lstatSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(validParent).toLowerCase()) {
              const err = new Error('Access denied');
              err.code = 'EACCES';
              throw err;
            }
            return fs.lstatSync(p);
          },
        },
      });
      const res5 = eaccesCol.collectRuntimeState();
      assert.equal(res5.state, 'ERROR');
      assert.equal(res5.error.code, 'PATH_INACCESSIBLE');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. Enforces strict ISO-8601 UTC timestamp format and rejects non-ISO, invalid-calendar, and missing timestamps', () => {
    const tmp = makeTmpDir('gov-p1-2-r3-ts-');
    try {
      const nowMs = 1797800000000;
      const store = createCoreStore({ dataDir: path.join(tmp, 'v2'), nowFn: () => new Date(nowMs).toISOString() });
      store.initialize();
      const collector = createEvidenceCollector(store, { nowMsFn: () => nowMs });
      const base = collector.collectRuntimeState({ ttlSeconds: 60 });

      // Valid generated UTC timestamps pass
      assert.equal(Number.isNaN(parseStrictIsoUtc(base.collectedAtUtc)), false);
      assert.equal(verifyEvidenceRecord(base).ok, true);

      // Existing fresh/stale JSON round-trip and expiry boundary preserved
      const atBoundary = evaluateEvidenceFreshness(base, nowMs + 60000);
      assert.equal(atBoundary.state, 'PRESENT');
      assert.equal(verifyEvidenceRecord(JSON.parse(JSON.stringify(atBoundary))).ok, true);

      const stale = evaluateEvidenceFreshness(base, nowMs + 61000);
      assert.equal(stale.state, 'STALE');
      assert.equal(verifyEvidenceRecord(JSON.parse(JSON.stringify(stale))).ok, true);

      // Non-ISO JS-parseable strings, invalid calendar dates, and missing timestamps must fail closed
      const badTimestamps = [
        'Dec 17, 2026 00:00:00 GMT',
        '2026-12-17',
        '2026-12-17T00:00:00+00:00',
        '2026-12-17 00:00:00.000Z',
        '2026-02-30T00:00:00.000Z',
        '2026-04-31T00:00:00.000Z',
        '2026-13-01T00:00:00.000Z',
        '',
        null,
        undefined,
      ];

      for (const badTs of badTimestamps) {
        // Check collectedAtUtc
        const recCol = structuredClone(base);
        if (badTs === undefined) delete recCol.collectedAtUtc;
        else recCol.collectedAtUtc = badTs;
        recCol.integrity.contentHash = computeEvidenceHash(recCol);
        assert.equal(verifyEvidenceRecord(recCol).ok, false, `collectedAtUtc=${String(badTs)} should fail`);

        // Check expiresAtUtc
        const recExp = structuredClone(base);
        if (badTs === undefined) delete recExp.freshness.expiresAtUtc;
        else recExp.freshness.expiresAtUtc = badTs;
        recExp.integrity.contentHash = computeEvidenceHash(recExp);
        assert.equal(verifyEvidenceRecord(recExp).ok, false, `expiresAtUtc=${String(badTs)} should fail`);

        // Check evaluatedAtUtc
        const recEval = structuredClone(base);
        if (badTs === undefined) delete recEval.freshness.evaluatedAtUtc;
        else recEval.freshness.evaluatedAtUtc = badTs;
        assert.equal(verifyEvidenceRecord(recEval).ok, false, `evaluatedAtUtc=${String(badTs)} should fail`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-2-R4: Evidence Builder Initial State Contract', () => {
  test('rejects initial STALE, keeps PRESENT/ABSENT verifiable, and preserves expiry transitions', () => {
    const nowMs = 1797900000000;

    // 1. Builder rejects initial STALE
    assert.throws(
      () => buildEvidenceRecord({
        evidenceType: 'runtime_state',
        state: 'STALE',
        source: 'test',
        collectionMethod: 'test',
        scope: 'governance-v2',
        target: 'v2-core-store',
        nowMs,
      }),
      (e) => e instanceof EvidenceCollectorError && e.code === 'INVALID_INITIAL_EVIDENCE_STATE'
    );

    // 2 & 3. PRESENT and ABSENT remain valid and evaluate into verifiable STALE after expiry
    for (const initialState of ['PRESENT', 'ABSENT']) {
      const rec = buildEvidenceRecord({
        evidenceType: 'runtime_state',
        state: initialState,
        source: 'test',
        collectionMethod: 'test',
        scope: 'governance-v2',
        target: 'v2-core-store',
        ttlSeconds: 60,
        nowMs,
      });
      assert.equal(rec.collectedState, initialState);
      assert.equal(rec.freshness.isStale, false);
      assert.equal(verifyEvidenceRecord(rec).ok, true);

      const expired = evaluateEvidenceFreshness(rec, nowMs + 61000);
      assert.equal(expired.state, 'STALE');
      assert.equal(expired.collectedState, initialState);
      assert.equal(expired.freshness.isStale, true);
      assert.equal(verifyEvidenceRecord(expired).ok, true);
    }

    // 4. UNKNOWN and ERROR retain existing expiry semantics
    for (const nonPresentState of ['UNKNOWN', 'ERROR']) {
      const rec = buildEvidenceRecord({
        evidenceType: 'service_health',
        state: nonPresentState,
        source: 'http://127.0.0.1:1/health',
        collectionMethod: 'loopback_http_get',
        scope: 'governance-services',
        target: 'test-svc',
        ttlSeconds: 60,
        nowMs,
        error: { code: 'TEST_ERR', message: 'test' },
      });
      assert.equal(verifyEvidenceRecord(rec).ok, true);

      const expired = evaluateEvidenceFreshness(rec, nowMs + 61000);
      assert.equal(expired.state, nonPresentState);
      assert.equal(expired.collectedState, nonPresentState);
      assert.equal(expired.freshness.isStale, true);
      assert.equal(verifyEvidenceRecord(expired).ok, true);
    }
  });
});

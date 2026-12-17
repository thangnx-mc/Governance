const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const {
  COLLECTOR_NAME,
  COLLECTOR_VERSION,
  EVIDENCE_STATES,
  MAX_LOG_TAIL_BYTES,
  EvidenceCollectorError,
  createCoreStore,
  createEvidenceCollector,
  createGovernanceCore,
  verifyEvidenceRecord,
  evaluateEvidenceFreshness,
} = require('../src');

function makeTmpDir(prefix = 'gov-p1-2-ev-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

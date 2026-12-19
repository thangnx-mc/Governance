const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const {
  createGovernanceCore,
  MAX_PENDING_INBOX_ITEMS,
  MAX_SUBMISSIONS_PER_MINUTE,
} = require('../../core/src');
const {
  PROTOCOL_VERSION,
  DEFAULT_TOOL_TIMEOUT_MS,
  MAX_TOOL_TIMEOUT_MS,
  MAX_READ_FILE_BYTES,
  MAX_SCAN_ERRORS,
  TOOL_DEFINITIONS,
  createMcpGateway,
} = require('../src/mcp-gateway');

const STDIO_SERVER_PATH = path.resolve(__dirname, '../src/mcp-stdio-server.js');

const workspace = createWorkspaceTracker();
afterEach(() => workspace.cleanupAll());

function makeTmpDir(prefix = 'gov-p1-3-mcp-') {
  return workspace.makeTmpDir(prefix);
}

function makeValidTaskArgs(overrides = {}) {
  return {
    taskId: 'GOV-P1-3-TEST',
    projectId: 'gov-test',
    phase: 'P1',
    title: 'Validate MCP Gateway Intake',
    scope: 'Verify strict schema validation and pending approval state.',
    nonGoals: ['Do not auto-approve'],
    dependencies: ['GOV-P1-2'],
    deliverables: ['implementation/v2/mcp/src/mcp-gateway.js'],
    acceptanceCriteria: ['All MCP gateway tests pass'],
    ...overrides,
  };
}

function setupFixture(tmp, options = {}) {
  const dataDir = path.join(tmp, 'v2');
  const projRoot = path.join(tmp, 'proj');
  const outsideDir = path.join(tmp, 'outside');
  fs.mkdirSync(path.join(projRoot, 'docs', 'planning'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'reports', 'p1'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, '.git'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'src'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  fs.writeFileSync(path.join(projRoot, 'README.md'), '# Test Project\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Docs Index\nBearer token_abc1234567890123456\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'planning', 'PHASE-PLAN.md'), '# Phase Plan\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'reports', 'p1', 'RPT.md'), '# Report 1\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, '.git', 'config'), '[core]\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, '.env'), 'SECRET=1\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'owner-token.dpapi.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'src', 'private.js'), 'secret\n', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'escape.txt'), 'outside\n', 'utf8');

  const core = createGovernanceCore({ dataDir, ...options });
  core.registry.registerProject({
    projectId: 'gov-test',
    name: 'Governance Test',
    canonicalRootPath: projRoot,
    allowedReadRoots: ['docs', 'reports', 'README.md'],
  });

  // Seed a task in tasks.json
  const tasksCol = core.store.readCollection('tasks');
  tasksCol.tasks.push({
    taskId: 'GOV-SEED-1',
    projectId: 'gov-test',
    phase: 'P1',
    title: 'Seeded Core Task',
    status: 'COMPLETED',
  });
  core.store.writeCollection('tasks', tasksCol);

  // Seed Local Evidence
  core.evidence.collectRuntimeState({ persist: true });

  return { dataDir, projRoot, outsideDir, core };
}

describe('GOV-P1-3: Minimal MCP Gateway', () => {
  test('1. Handles initialize, notifications/initialized, ping, and tools/list with exact 9 tools', async () => {
    const tmp = makeTmpDir();
    try {
      const { core } = setupFixture(tmp);
      const gw = createMcpGateway(core, { tunnelId: 'tun_test_1' });

      const initResp = await gw.handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, clientInfo: { name: 'test', version: '1.0' } },
      });
      assert.equal(initResp.id, 1);
      assert.equal(initResp.result.protocolVersion, PROTOCOL_VERSION);
      assert.equal(initResp.result.serverInfo.name, 'governance-mcp-gateway');

      const notifResp = await gw.handleJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.equal(notifResp, null);

      const pingResp = await gw.handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
      assert.deepEqual(pingResp.result, {});

      const listResp = await gw.handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      const names = listResp.result.tools.map((t) => t.name);
      assert.deepEqual(names, [
        'list_projects',
        'get_project_context',
        'list_project_docs',
        'read_project_file',
        'list_tasks',
        'get_task_detail',
        'list_reports',
        'get_local_evidence',
        'submit_task_inbox',
      ]);
      assert.equal(TOOL_DEFINITIONS.filter((t) => t.annotations.readOnlyHint === true).length, 8);
      assert.equal(TOOL_DEFINITIONS.filter((t) => t.annotations.readOnlyHint === false).length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2 & 3. All 8 read-only tools enforce schemas, 128 KB bounds, redaction, traversal, symlink, and protected-path rejection', async () => {
    const tmp = makeTmpDir();
    try {
      const { projRoot, outsideDir, core } = setupFixture(tmp);
      const gw = createMcpGateway(core);

      // 1. list_projects (never exposes canonicalRootPath)
      const lp = await gw.callToolWithTimeout('list_projects', {});
      assert.equal(lp.ok, true);
      assert.equal(lp.count, 1);
      assert.equal(lp.projects[0].canonicalRootPath, undefined);
      assert.equal((await gw.callToolWithTimeout('list_projects', { unknown: 1 })).code, 'UNKNOWN_FIELD');

      // 2. get_project_context
      const ctx = await gw.callToolWithTimeout('get_project_context', { projectId: 'gov-test' });
      assert.equal(ctx.ok, true);
      assert.equal(ctx.docsReadme.ok, true);
      assert.match(ctx.docsReadme.content, /Bearer \[REDACTED\]/);
      assert.equal(ctx.phasePlan.ok, true);
      assert.equal(ctx.counts.tasks, 1);
      assert.equal((await gw.callToolWithTimeout('get_project_context', { projectId: 'missing-proj' })).code, 'PROJECT_NOT_FOUND');

      // 3. list_project_docs
      const docs = await gw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(docs.ok, true);
      assert.ok(docs.files.some((f) => f.relativePath === 'docs/README.md'));
      assert.ok(docs.files.some((f) => f.relativePath === 'reports/p1/RPT.md'));
      assert.equal(docs.files.some((f) => f.relativePath.includes('dpapi')), false);

      // 4. read_project_file (valid, >128 KB truncation, missing file, traversal, protected paths, symlink escape)
      const bigFile = path.join(projRoot, 'docs', 'big.txt');
      fs.writeFileSync(bigFile, 'A'.repeat(MAX_READ_FILE_BYTES + 5000), 'utf8');
      const bigRead = await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'docs/big.txt' });
      assert.equal(bigRead.ok, true);
      assert.equal(bigRead.truncated, true);
      assert.equal(bigRead.byteLength, MAX_READ_FILE_BYTES);

      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'docs/nope.md' })).code, 'FILE_NOT_FOUND');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'docs/../docs/README.md' })).code, 'PATH_TRAVERSAL_BLOCKED');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: '.git/config' })).code, 'PROHIBITED_PATH');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: '.env' })).code, 'PROHIBITED_PATH');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'docs/owner-token.dpapi.json' })).code, 'PROHIBITED_PATH');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'src/private.js' })).code, 'PATH_OUTSIDE_ALLOWED_ROOTS');

      fs.symlinkSync(outsideDir, path.join(projRoot, 'docs', 'esc'), 'junction');
      assert.equal((await gw.callToolWithTimeout('read_project_file', { projectId: 'gov-test', relativePath: 'docs/esc/escape.txt' })).code, 'SYMLINK_ESCAPE_BLOCKED');

      // 5 & 6. list_tasks & get_task_detail
      const lt = await gw.callToolWithTimeout('list_tasks', { projectId: 'gov-test' });
      assert.equal(lt.ok, true);
      assert.equal(lt.tasks.length, 1);
      const td = await gw.callToolWithTimeout('get_task_detail', { projectId: 'gov-test', taskId: 'GOV-SEED-1' });
      assert.equal(td.ok, true);
      assert.equal(td.task.status, 'COMPLETED');
      assert.equal((await gw.callToolWithTimeout('get_task_detail', { projectId: 'gov-test', taskId: 'NOPE' })).code, 'TASK_NOT_FOUND');

      // 7. list_reports
      const lr = await gw.callToolWithTimeout('list_reports', { projectId: 'gov-test' });
      assert.equal(lr.ok, true);
      assert.equal(lr.reports.length, 1);
      assert.equal(lr.reports[0].relativePath, 'reports/p1/RPT.md');

      // 8. get_local_evidence (with integrity, freshness, and runtimeState)
      const ev = await gw.callToolWithTimeout('get_local_evidence', { includeRuntimeState: true });
      assert.equal(ev.ok, true);
      assert.equal(ev.count, 1);
      assert.equal(ev.records[0].state, 'PRESENT');
      assert.equal(ev.records[0].integrity.complete, true);
      assert.equal(ev.runtimeState.state, 'PRESENT');
      assert.equal(path.isAbsolute(ev.records[0].source), false, 'Should not expose full host dataDir path');
      assert.equal((await gw.callToolWithTimeout('get_local_evidence', { evidenceType: 'invalid_type' })).code, 'INVALID_INPUT');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('4–9. submit_task_inbox enforces schema, anti-spoofing, rate limit, pending cap, idempotency/conflict, and blocks MCP approvals', async () => {
    const tmp = makeTmpDir();
    try {
      let nowMs = 1798000000000;
      const { core } = setupFixture(tmp, {
        nowMsFn: () => nowMs,
        nowIsoFn: () => new Date(nowMs).toISOString(),
        nowFn: () => new Date(nowMs).toISOString(),
      });
      const gw = createMcpGateway(core, { tunnelId: 'tun_abc' });

      // 4. Valid submission -> 201 INBOX_PENDING_OWNER_APPROVAL, UNKNOWN_ACTOR
      const ok1 = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs());
      assert.equal(ok1.ok, true);
      assert.equal(ok1.statusCode, 201);
      assert.equal(ok1.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');
      assert.equal(ok1.submission.submissionSource, 'chatgpt-web-tunnel:tun_abc');
      assert.equal(ok1.submission.submittedBy, 'UNKNOWN_ACTOR');

      // 5. Unknown-field & server-owned-field spoofing rejection
      const unk = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ extra: 'bad' }));
      assert.equal(unk.ok, false);
      assert.equal(unk.errors[0].code, 'UNKNOWN_FIELD');

      for (const spoof of ['submittedBy', 'submittedAtUtc', 'submissionSource', 'status', 'approvedBy', 'approvalSource', 'approvedPrincipal', 'approvedAtUtc']) {
        const sp = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ [spoof]: 'spoof' }));
        assert.equal(sp.ok, false);
        assert.equal(sp.errors[0].code, 'FORBIDDEN_SERVER_OWNED_FIELD');
      }

      // 8. Idempotent replay (200) and conflict (409)
      const idem = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs());
      assert.equal(idem.ok, true);
      assert.equal(idem.statusCode, 200);
      assert.equal(idem.idempotent, true);

      const conflict = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ title: 'Different Title Conflict' }));
      assert.equal(conflict.ok, false);
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.code, 'DUPLICATE_TASK_ID_CONFLICT');

      // 9. MCP cannot approve tasks
      const noApproveTool = await gw.callToolWithTimeout('approve_inbox_task', { projectId: 'gov-test', taskId: 'GOV-P1-3-TEST', confirm: true });
      assert.equal(noApproveTool.ok, false);
      assert.equal(noApproveTool.code, 'TOOL_NOT_FOUND');

      // 6. Rate-limit enforcement (10/min; 1 already used above -> 9 more succeed, 11th 429)
      for (let i = 2; i <= MAX_SUBMISSIONS_PER_MINUTE; i++) {
        const r = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ taskId: `GOV-RATE-${i}` }));
        assert.equal(r.statusCode, 201);
      }
      const rateBlocked = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ taskId: 'GOV-RATE-OVER' }));
      assert.equal(rateBlocked.statusCode, 429);
      assert.equal(rateBlocked.code, 'RATE_LIMITED');

      // 7. Pending-cap enforcement (50 items)
      for (let i = 11; i <= MAX_PENDING_INBOX_ITEMS; i++) {
        nowMs += 61000;
        const r = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ taskId: `GOV-CAP-${i}` }));
        assert.equal(r.statusCode, 201);
      }
      nowMs += 61000;
      const capBlocked = await gw.callToolWithTimeout('submit_task_inbox', makeValidTaskArgs({ taskId: 'GOV-CAP-OVER' }));
      assert.equal(capBlocked.statusCode, 409);
      assert.equal(capBlocked.code, 'INBOX_FULL');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('10 & 11. Enforces bounded tool timeouts (25s default / 30s ceiling) and handles malformed protocol messages', async () => {
    const tmp = makeTmpDir();
    try {
      const { core } = setupFixture(tmp);

      // Default 25s and hard 30s ceiling
      assert.equal(createMcpGateway(core).effectiveTimeoutMs, DEFAULT_TOOL_TIMEOUT_MS);
      assert.equal(createMcpGateway(core, { toolTimeoutMs: 999999 }).effectiveTimeoutMs, MAX_TOOL_TIMEOUT_MS);

      // Deterministic timeout test
      const fastTimeoutGw = createMcpGateway(core, {
        toolTimeoutMs: 50,
        _testToolOverrides: {
          list_projects: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 500)),
        },
      });
      const toResp = await fastTimeoutGw.handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} },
      });
      const toPayload = JSON.parse(toResp.result.content[0].text);
      assert.equal(toResp.result.isError, true);
      assert.equal(toPayload.code, 'TOOL_TIMEOUT');

      // Malformed JSON (-32700), invalid JSON-RPC (-32600), unknown method (-32601)
      const parseErr = await fastTimeoutGw.handleRawLine('{bad-json');
      assert.equal(parseErr.error.code, -32700);

      const invalidReq = await fastTimeoutGw.handleRawLine(JSON.stringify({ method: 'ping' }));
      assert.equal(invalidReq.error.code, -32600);

      const methodErr = await fastTimeoutGw.handleRawLine(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'resources/list' }));
      assert.equal(methodErr.error.code, -32601);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('12. Stdio server separates stdout (JSON-RPC only) from stderr and shuts down gracefully on stdin EOF', async () => {
    const tmp = makeTmpDir();
    try {
      const { dataDir } = setupFixture(tmp);

      const result = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [STDIO_SERVER_PATH], {
          env: {
            ...process.env,
            GOVERNANCE_V2_DIR: dataDir,
            GOVERNANCE_TUNNEL_ID: 'tun_stdio_e2e',
          },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout, stderr }));

        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION } })}\n`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } })}\n`);
        child.stdin.end();
      });

      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stderr, /\[governance-mcp-stdio\] Ready/);

      const lines = result.stdout.trim().split(/\r?\n/);
      assert.equal(lines.length, 3, 'stdout must contain strictly the 3 JSON-RPC responses');
      const r1 = JSON.parse(lines[0]);
      const r2 = JSON.parse(lines[1]);
      const r3 = JSON.parse(lines[2]);
      assert.equal(r1.id, 1);
      assert.equal(r1.result.serverInfo.name, 'governance-mcp-gateway');
      assert.equal(r2.id, 2);
      assert.equal(r2.result.tools.length, 9);
      assert.equal(r3.id, 3);
      const callData = JSON.parse(r3.result.content[0].text);
      assert.equal(callData.ok, true);
      assert.equal(callData.projects[0].projectId, 'gov-test');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-3-R1: Bounded Traversal & Aggregate Task Limits', () => {
  test('R1.1: enforces directory count limit, entry scan limit, truncation metadata, and path jail', async () => {
    const tmp = makeTmpDir('gov-p1-3-r1-trav-');
    try {
      const { projRoot, outsideDir, core } = setupFixture(tmp);

      // Add an escaping junction inside docs/ to verify traversal never leaves allowed roots
      fs.symlinkSync(outsideDir, path.join(projRoot, 'docs', 'outside-link'), 'junction');

      // 1. Normal small directory returns truncated=false
      const normalGw = createMcpGateway(core);
      const normalRes = await normalGw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(normalRes.ok, true);
      assert.equal(normalRes.truncated, false);
      assert.equal(normalRes.truncationReason, null);
      assert.equal(normalRes.files.some((f) => f.relativePath.includes('outside-link')), false);

      // Create 5 subdirectories under docs/ for directory budget testing
      for (let d = 1; d <= 5; d++) {
        const sub = path.join(projRoot, 'docs', `sub-${d}`);
        fs.mkdirSync(sub, { recursive: true });
        fs.writeFileSync(path.join(sub, `f-${d}.md`), `# ${d}\n`, 'utf8');
      }

      // 2. Directory count limit (maxTraversalDirs: 2)
      const dirCapGw = createMcpGateway(core, { maxTraversalDirs: 2 });
      const dirCapRes = await dirCapGw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(dirCapRes.ok, true);
      assert.equal(dirCapRes.truncated, true);
      assert.equal(dirCapRes.truncationReason, 'MAX_DIRS_REACHED');
      assert.ok(dirCapRes.traversalStats.dirsVisited <= 2);

      // 3. Entry scan limit (maxTraversalEntries: 5)
      const entryCapDir = path.join(projRoot, 'reports', 'many');
      fs.mkdirSync(entryCapDir, { recursive: true });
      for (let i = 1; i <= 12; i++) {
        fs.writeFileSync(path.join(entryCapDir, `r-${i}.md`), `# R${i}\n`, 'utf8');
      }
      const entryCapGw = createMcpGateway(core, { maxTraversalEntries: 5 });
      const entryCapRes = await entryCapGw.callToolWithTimeout('list_reports', { projectId: 'gov-test' });
      assert.equal(entryCapRes.ok, true);
      assert.equal(entryCapRes.truncated, true);
      assert.equal(entryCapRes.truncationReason, 'MAX_ENTRIES_SCANNED');
      assert.ok(entryCapRes.traversalStats.entriesScanned <= 5);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('R1.2: enforces aggregate list_tasks limit (tasks.length + inbox.length <= requestedLimit)', async () => {
    const tmp = makeTmpDir('gov-p1-3-r1-tasks-');
    try {
      const { core } = setupFixture(tmp);

      // Seed 200 total tasks (1 already seeded + 199 more) and 200 inbox items
      const tasksCol = core.store.readCollection('tasks');
      for (let i = 2; i <= 200; i++) {
        tasksCol.tasks.push({
          taskId: `GOV-TASK-${i}`,
          projectId: 'gov-test',
          phase: 'P1',
          title: `Task ${i}`,
          status: 'COMPLETED',
        });
      }
      core.store.writeCollection('tasks', tasksCol);

      const inboxCol = core.store.readCollection('inbox');
      for (let i = 1; i <= 200; i++) {
        inboxCol.submissions.push({
          taskId: `GOV-INBOX-${i}`,
          projectId: 'gov-test',
          phase: 'P1',
          title: `Inbox ${i}`,
          status: 'INBOX_PENDING_OWNER_APPROVAL',
        });
      }
      core.store.writeCollection('inbox', inboxCol);

      const gw = createMcpGateway(core);

      // 1. Default limit (200) -> 200 tasks + 0 inbox = 200 total, truncated=true
      const defRes = await gw.callToolWithTimeout('list_tasks', { projectId: 'gov-test' });
      assert.equal(defRes.ok, true);
      assert.equal(defRes.tasks.length + defRes.inbox.length, 200);
      assert.equal(defRes.truncated, true);
      assert.equal(defRes.counts.totalReturned, 200);
      assert.equal(defRes.counts.totalAvailable, 400);

      // 2. Custom limit (50)
      const custom50 = await gw.callToolWithTimeout('list_tasks', { projectId: 'gov-test', limit: 50 });
      assert.equal(custom50.tasks.length + custom50.inbox.length, 50);
      assert.equal(custom50.truncated, true);

      // 3. includeInbox: false with limit 50
      const noInbox = await gw.callToolWithTimeout('list_tasks', { projectId: 'gov-test', includeInbox: false, limit: 50 });
      assert.equal(noInbox.tasks.length, 50);
      assert.equal(noInbox.inbox.length, 0);
      assert.equal(noInbox.truncated, true);
      assert.equal(noInbox.counts.inboxAvailable, 0);

      // 4. Tasks < limit (10 tasks + 200 inbox with limit=25) -> 10 tasks + 15 inbox = 25 aggregate
      const smallTasksCol = core.store.readCollection('tasks');
      smallTasksCol.tasks = smallTasksCol.tasks.slice(0, 10);
      core.store.writeCollection('tasks', smallTasksCol);

      const mixed = await gw.callToolWithTimeout('list_tasks', { projectId: 'gov-test', limit: 25 });
      assert.equal(mixed.tasks.length, 10);
      assert.equal(mixed.inbox.length, 15);
      assert.equal(mixed.tasks.length + mixed.inbox.length, 25);
      assert.equal(mixed.truncated, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-3-R2: Strict Entry Budget & Incomplete Scan Signaling', () => {
  test('R2.1: actual entries inspected never exceed maxEntries and exact exhaustion conservatively sets truncated=true', async () => {
    const tmp = makeTmpDir('gov-p1-3-r2-budget-');
    try {
      const { projRoot, core } = setupFixture(tmp);
      const manyDir = path.join(projRoot, 'reports', 'batch');
      fs.mkdirSync(manyDir, { recursive: true });
      for (let i = 1; i <= 12; i++) {
        fs.writeFileSync(path.join(manyDir, `r-${i}.md`), `# R${i}\n`, 'utf8');
      }

      // 1. Spy on opendirSync/readSync to count actual dirents read (12 files in batch + 1 in p1 = 13+, budget=5)
      let actualDirentsRead = 0;
      const countingFsOps = {
        ...fs,
        opendirSync: (dirPath) => {
          const realHandle = fs.opendirSync(dirPath);
          return {
            readSync: () => {
              const d = realHandle.readSync();
              if (d) actualDirentsRead += 1;
              return d;
            },
            closeSync: () => realHandle.closeSync(),
          };
        },
      };
      const gw5 = createMcpGateway(core, { maxTraversalEntries: 5, fsOps: countingFsOps });
      const res5 = await gw5.callToolWithTimeout('list_reports', { projectId: 'gov-test' });
      assert.equal(res5.ok, true);
      assert.equal(actualDirentsRead, 5, 'Must never read an uncounted lookahead entry');
      assert.equal(res5.traversalStats.entriesScanned, 5);
      assert.equal(res5.truncated, true);
      assert.equal(res5.truncationReason, 'MAX_ENTRIES_SCANNED');

      // 2. Exact budget exhaustion (5 total entries in docs/: README.md, big/none, planning, etc.)
      // Create isolated project with exact 5 entries in docs/
      const exactRoot = path.join(tmp, 'exact-proj');
      fs.mkdirSync(path.join(exactRoot, 'docs'), { recursive: true });
      for (let i = 1; i <= 5; i++) {
        fs.writeFileSync(path.join(exactRoot, 'docs', `doc-${i}.md`), `# D${i}\n`, 'utf8');
      }
      core.registry.registerProject({
        projectId: 'exact-proj',
        name: 'Exact Budget',
        canonicalRootPath: exactRoot,
        allowedReadRoots: ['docs'],
      });
      let exactReads = 0;
      const exactGw = createMcpGateway(core, {
        maxTraversalEntries: 5,
        fsOps: {
          ...fs,
          opendirSync: (dirPath) => {
            const realHandle = fs.opendirSync(dirPath);
            return {
              readSync: () => {
                const d = realHandle.readSync();
                if (d) exactReads += 1;
                return d;
              },
              closeSync: () => realHandle.closeSync(),
            };
          },
        },
      });
      const exactRes = await exactGw.callToolWithTimeout('list_project_docs', { projectId: 'exact-proj' });
      assert.equal(exactReads, 5);
      assert.equal(exactRes.traversalStats.entriesScanned, 5);
      assert.equal(exactRes.truncated, true, 'Exact budget exhaustion without EOF must conservatively mark truncated=true');
      assert.equal(exactRes.truncationReason, 'MAX_ENTRIES_SCANNED');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('R2.2: signals SCAN_INCOMPLETE with bounded sanitized scanErrors on dir/file failures while preserving excluded symlinks and clean small dirs', async () => {
    const tmp = makeTmpDir('gov-p1-3-r2-inc-');
    try {
      const { projRoot, outsideDir, core } = setupFixture(tmp);

      // 7. Normal fully accessible small directory -> truncated=false, scanErrors=[]
      const cleanGw = createMcpGateway(core);
      const cleanRes = await cleanGw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(cleanRes.ok, true);
      assert.equal(cleanRes.truncated, false);
      assert.equal(cleanRes.truncationReason, null);
      assert.deepEqual(cleanRes.scanErrors, []);
      assert.equal(cleanRes.scanErrorsTruncated, false);

      // 5. Intentionally rejected outside-root symlink stays excluded without SCAN_INCOMPLETE or exposing target
      fs.symlinkSync(outsideDir, path.join(projRoot, 'docs', 'outside-link'), 'junction');
      const symRes = await cleanGw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(symRes.ok, true);
      assert.equal(symRes.truncated, false);
      assert.deepEqual(symRes.scanErrors, []);
      assert.equal(JSON.stringify(symRes).includes(outsideDir), false);

      // 3. Inaccessible directory (opendirSync throws EACCES) -> truncated=true, SCAN_INCOMPLETE
      const lockedSub = path.join(projRoot, 'docs', 'locked-dir');
      fs.mkdirSync(lockedSub, { recursive: true });
      const dirErrGw = createMcpGateway(core, {
        fsOps: {
          ...fs,
          opendirSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(lockedSub).toLowerCase()) {
              const err = new Error(`EACCES: ${p}`);
              err.code = 'EACCES';
              throw err;
            }
            return fs.opendirSync(p);
          },
        },
      });
      const dirErrRes = await dirErrGw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(dirErrRes.ok, true);
      assert.equal(dirErrRes.truncated, true);
      assert.equal(dirErrRes.truncationReason, 'SCAN_INCOMPLETE');
      assert.equal(dirErrRes.scanErrors.length, 1);
      assert.equal(dirErrRes.scanErrors[0].code, 'EACCES');
      assert.equal(dirErrRes.scanErrors[0].relativePath, 'docs/locked-dir');

      // 4 & 6. File metadata inspection failures (>20 files) -> bounded scanErrors (<=20), scanErrorsTruncated=true, no absolute paths
      const errReportsDir = path.join(projRoot, 'reports', 'failing');
      fs.mkdirSync(errReportsDir, { recursive: true });
      for (let i = 1; i <= 25; i++) {
        fs.writeFileSync(path.join(errReportsDir, `bad-${i}.md`), `# ${i}\n`, 'utf8');
      }
      const fileErrGw = createMcpGateway(core, {
        fsOps: {
          ...fs,
          statSync: (p) => {
            if (path.basename(p).startsWith('bad-')) {
              const err = new Error(`EIO: ${p}`);
              err.code = 'EIO';
              throw err;
            }
            return fs.statSync(p);
          },
        },
      });
      const fileErrRes = await fileErrGw.callToolWithTimeout('list_reports', { projectId: 'gov-test' });
      assert.equal(fileErrRes.ok, true);
      assert.equal(fileErrRes.truncated, true);
      assert.equal(fileErrRes.truncationReason, 'SCAN_INCOMPLETE');
      assert.equal(fileErrRes.scanErrors.length, MAX_SCAN_ERRORS);
      assert.equal(fileErrRes.scanErrorsTruncated, true);
      for (const se of fileErrRes.scanErrors) {
        assert.equal(se.code, 'EIO');
        assert.equal(path.isAbsolute(se.relativePath), false);
        assert.equal(se.relativePath.includes(tmp), false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GOV-P1-3-R3: Root Accessibility & Dangling Symlink Classification', () => {
  test('R3.1: detects inaccessible top-level scan roots even when existsSync returns false, while skipping genuinely missing roots', async () => {
    const tmp = makeTmpDir('gov-p1-3-r3-roots-');
    try {
      const { projRoot, core } = setupFixture(tmp);
      const reportsDir = path.join(projRoot, 'reports');

      // 1. Inaccessible top-level reports root where existsSync returns false and lstatSync throws EACCES
      const inaccessibleGw = createMcpGateway(core, {
        fsOps: {
          ...fs,
          existsSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(reportsDir).toLowerCase()) {
              return false;
            }
            return fs.existsSync(p);
          },
          lstatSync: (p) => {
            if (path.resolve(p).toLowerCase() === path.resolve(reportsDir).toLowerCase()) {
              const err = new Error(`EACCES: ${p}`);
              err.code = 'EACCES';
              throw err;
            }
            return fs.lstatSync(p);
          },
        },
      });
      const incRes = await inaccessibleGw.callToolWithTimeout('list_reports', { projectId: 'gov-test' });
      assert.equal(incRes.ok, true);
      assert.equal(incRes.truncated, true);
      assert.equal(incRes.truncationReason, 'SCAN_INCOMPLETE');
      assert.equal(incRes.scanErrors.length, 1);
      assert.equal(incRes.scanErrors[0].relativePath, 'reports');
      assert.equal(incRes.scanErrors[0].code, 'PATH_INACCESSIBLE');

      // 2. Genuinely missing optional reports root -> skipped cleanly with truncated=false, scanErrors=[]
      const noReportsRoot = path.join(tmp, 'proj-no-reports');
      fs.mkdirSync(path.join(noReportsRoot, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(noReportsRoot, 'docs', 'README.md'), '# Docs\n', 'utf8');
      core.registry.registerProject({
        projectId: 'no-reports-proj',
        name: 'No Reports',
        canonicalRootPath: noReportsRoot,
        allowedReadRoots: ['docs', 'reports'],
      });
      const missingRes = await createMcpGateway(core).callToolWithTimeout('list_reports', { projectId: 'no-reports-proj' });
      assert.equal(missingRes.ok, true);
      assert.equal(missingRes.count, 0);
      assert.equal(missingRes.truncated, false);
      assert.equal(missingRes.truncationReason, null);
      assert.deepEqual(missingRes.scanErrors, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('R3.2: treats DANGLING_SYMLINK_BLOCKED inside allowed root as intentional exclusion without SCAN_INCOMPLETE or target leakage', async () => {
    const tmp = makeTmpDir('gov-p1-3-r3-dangling-');
    try {
      const { projRoot, core } = setupFixture(tmp);
      const vanishTarget = path.join(tmp, 'secret-vanish-target');
      fs.mkdirSync(vanishTarget, { recursive: true });
      const danglingDoc = path.join(projRoot, 'docs', 'dangling-doc');
      fs.symlinkSync(vanishTarget, danglingDoc, 'junction');
      fs.rmdirSync(vanishTarget);

      const gw = createMcpGateway(core);
      const res = await gw.callToolWithTimeout('list_project_docs', { projectId: 'gov-test' });
      assert.equal(res.ok, true);
      assert.equal(res.truncated, false);
      assert.equal(res.truncationReason, null);
      assert.deepEqual(res.scanErrors, []);
      assert.equal(res.files.some((f) => f.relativePath.includes('dangling-doc')), false);
      assert.equal(JSON.stringify(res).includes(vanishTarget), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

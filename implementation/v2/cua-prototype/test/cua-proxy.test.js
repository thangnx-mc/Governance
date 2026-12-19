'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  GovernanceCuaProxy,
  RESULT_CLASSIFICATIONS,
  AUDIT_DEGRADED_STATES,
  RECOVERY_STATUSES,
  classifyToolResult,
  getIncidentFilePath,
  parseCliArgs,
  runOperationalAuditRecovery
} = require('../src/governance-cua-mcp-proxy');
const PROXY_JS = path.resolve(__dirname, '../src/governance-cua-mcp-proxy.js');

const GOV_EXE = 'C:\\PROJECT\\Governance\\implementation\\v2\\desktop\\src\\Governance.V2.Desktop\\bin\\Release\\net10.0-windows\\GovernanceV2Desktop.exe';

function createMockDriverSpawn(windowsList, counters = null, customResponder = null) {
  return () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; };

    let buf = '';
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const req = JSON.parse(line);
        if (req.id === undefined) {
          if (counters) counters.notifications += 1;
          continue;
        }
        if (counters && req.method === 'tools/call') {
          counters.toolCalls += 1;
          counters.lastTool = req.params.name;
        }
        if (customResponder) {
          const handled = customResponder(req, child);
          if (handled) continue;
        }
        if (req.method === 'tools/list') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [
                { name: 'list_windows' },
                { name: 'get_window_state' },
                { name: 'get_accessibility_tree' },
                { name: 'verify_state' },
                { name: 'click' },
                { name: 'type_text' },
                { name: 'set_value' },
                { name: 'run_steps' },
                { name: 'bring_to_front' },
                { name: 'kill_app' },
                { name: 'launch_app' }
              ]
            }
          }) + '\n');
        } else if (req.method === 'tools/call' && req.params.name === 'list_windows') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ windows: windowsList }) }],
              structuredContent: { windows: windowsList }
            }
          }) + '\n');
        } else if (req.method === 'tools/call' && req.params.name === 'get_window_state') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              content: [{
                type: 'text',
                text: 'snapshot_id=s1\n  - [1] Button "Dashboard"\n  - [2] Button "Approve Selected"\n  - [3] Button "Reject Selected"'
              }]
            }
          }) + '\n');
        } else {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: req.params.name }) }] }
          }) + '\n');
        }
      }
    });

    return child;
  };
}

const defaultMockInspector = (pid) => {
  if (pid === 1001) {
    return { pid: 1001, processName: 'GovernanceV2Desktop.exe', executablePath: GOV_EXE, creationDate: '20261217000000' };
  }
  if (pid === 5555) {
    return { pid: 5555, processName: 'notepad.exe', executablePath: 'C:\\Windows\\System32\\notepad.exe', creationDate: '20261217000001' };
  }
  return null;
};

const DEFAULT_WINDOWS = [
  { pid: 1001, window_id: 2001, app_name: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' },
  { pid: 5555, window_id: 6666, app_name: 'notepad.exe', title: 'Untitled - Notepad' }
];

test('readonly mode filters tools/list and refuses mutating click', async () => {
  const replies = [];
  const proxy = new GovernanceCuaProxy({
    mode: 'readonly',
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.deepEqual(replies[0].result.tools.map((t) => t.name), ['list_windows', 'get_window_state', 'get_accessibility_tree', 'verify_state']);

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } }
  });
  assert.equal(replies[1].error.data.status, 'REFUSED');
  assert.equal(replies[1].error.data.reason, 'READONLY_MODE_POLICY');
  proxy.stop();
});

test('restricted mode allows GovernanceV2Desktop and refuses Notepad and kill_app', async () => {
  const replies = [];
  const proxy = new GovernanceCuaProxy({
    mode: 'restricted',
    allowProcesses: ['GovernanceV2Desktop'],
    allowTitlePrefixes: ['Governance V2'],
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } }
  });
  assert.ok(replies[0].result);

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 5555, window_id: 6666, element_token: 's1:1' } }
  });
  assert.equal(replies[1].error.data.reason, 'TARGET_OUT_OF_ALLOWLIST');

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'kill_app', arguments: { pid: 1001 } }
  });
  assert.equal(replies[2].error.data.reason, 'TOOL_NOT_ALLOWLISTED');
  proxy.stop();
});

test('background-only mode enforces foreground block, screenshot confinement, approval protection, get_accessibility_tree block, and COMMAND_ACCEPTED classification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-unit-'));
  const allowedShots = path.join(tmpDir, 'shots');
  fs.mkdirSync(allowedShots, { recursive: true });
  const freshShotFile = path.join(allowedShots, 'fresh.png');
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const replies = [];
  const counters = { toolCalls: 0, notifications: 0 };

  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
    allowProcesses: ['GovernanceV2Desktop'],
    allowExecutables: [GOV_EXE],
    allowTitlePrefixes: ['Governance V2'],
    allowScreenshotDir: allowedShots,
    auditLog: auditFile,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    probeHostStateFn: () => ({ fgPid: 9999, cursorX: 100, cursorY: 200 }),
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters, (req, child) => {
      if (req.method === 'tools/call' && req.params.name === 'get_window_state' && req.params.arguments?.screenshot_out_file === freshShotFile) {
        fs.writeFileSync(freshShotFile, 'fresh-png-bytes', 'utf8');
        child.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { content: [{ type: 'text', text: 'snapshot_id=s1\n  - [1] Button "Dashboard"' }] }
        }) + '\n');
        return true;
      }
      return false;
    }),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  // 1. get_accessibility_tree is excluded from background-only mode
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'get_accessibility_tree', arguments: {} }
  });
  assert.equal(replies[0].error.data.reason, 'TOOL_NOT_ALLOWLISTED');
  assert.equal(counters.toolCalls, 0);

  // 2. list_windows filters out Notepad
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies[1].result.structuredContent.windows.length, 1);

  // 3. get_window_state producing fresh screenshot file -> CONFIRMED
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001, screenshot_out_file: freshShotFile } }
  });
  assert.ok(replies[2].result);

  // 4. get_window_state with non-existent screenshot file -> UNVERIFIABLE
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001, screenshot_out_file: path.join(allowedShots, 'missing.png') } }
  });

  // 5. mutating click emits COMMAND_ACCEPTED (never CONFIRMED)
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } }
  });
  assert.ok(replies[4].result);

  // 6. bring_to_front, Approve Selected, unverified PID all refused
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'bring_to_front', arguments: { pid: 1001, window_id: 2001 } } });
  assert.equal(replies[5].error.data.reason, 'FOREGROUND_ACTIVATION_FORBIDDEN');

  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:2' } } });
  assert.equal(replies[6].error.data.reason, 'OWNER_APPROVAL_ACTION_FORBIDDEN');

  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'click', arguments: { pid: 8888, window_id: 2001, element_token: 's1:1' } } });
  assert.equal(replies[7].error.data.reason, 'PROCESS_IDENTITY_UNVERIFIED');

  const auditLines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const shotOkPost = auditLines.find((a) => a.phase === 'post_exec' && a.verificationEvidenceRef === freshShotFile);
  const shotMissingPost = auditLines.find((a) => a.phase === 'post_exec' && a.verificationEvidenceRef && a.verificationEvidenceRef.endsWith('missing.png'));
  const clickPost = auditLines.find((a) => a.phase === 'post_exec' && a.tool === 'click');

  assert.equal(shotOkPost.resultClassification, RESULT_CLASSIFICATIONS.CONFIRMED);
  assert.equal(shotMissingPost.resultClassification, RESULT_CLASSIFICATIONS.UNVERIFIABLE);
  assert.equal(clickPost.resultClassification, RESULT_CLASSIFICATIONS.COMMAND_ACCEPTED);

  proxy.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R1-01: nested run_steps validates every step independently before reaching driver', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r1-'));
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const replies = [];
  const counters = { toolCalls: 0, notifications: 0 };
  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    allowProcesses: ['GovernanceV2Desktop'],
    allowExecutables: [GOV_EXE],
    allowTitlePrefixes: ['Governance V2'],
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001 } } });
  const baselineCalls = counters.toolCalls;

  const attacks = [
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { pid: 5555, window_id: 6666, element_token: 's1:1' } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'type_text', args: { pid: 5555, text: 'hi' } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { element_token: 's1:1', delivery_mode: 'foreground' } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { element_token: 's1:2' } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { scope: 'desktop', x: 10, y: 10 } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'bring_to_front', args: { pid: 1001, window_id: 2001 } }] },
    { pid: 1001, window_id: 2001, steps: [{ tool: 'launch_app', args: { path: 'cmd.exe' } }] }
  ];

  for (let i = 0; i < attacks.length; i += 1) {
    await proxy.handleClientMessage({
      jsonrpc: '2.0',
      id: 10 + i,
      method: 'tools/call',
      params: { name: 'run_steps', arguments: attacks[i] }
    });
    const resp = replies[replies.length - 1];
    assert.equal(resp.error?.data?.status, 'REFUSED', `Attack ${i} must be REFUSED`);
  }

  assert.equal(counters.toolCalls, baselineCalls, 'Zero nested attacks may reach the upstream driver');
  proxy.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R2-01: upstream timeout, child exit, broken pipe, and malformed response produce OUTCOME_UNKNOWN terminal audit records', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r2-01-'));

  // 1. Timeout
  {
    const auditFile = path.join(tmpDir, 'timeout.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      upstreamTimeoutMs: 60,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, null, (req) => req.params?.name === 'click'), // never respond to click
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    assert.equal(replies[1].error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.equal(replies[1].error?.data?.reason, 'UPSTREAM_TIMEOUT');
    const reqId = replies[1].error.data.auditRequestId;
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const term = lines.find((l) => l.auditRequestId === reqId && l.phase === 'terminal_error');
    assert.equal(term.resultClassification, 'OUTCOME_UNKNOWN');
    assert.equal(term.errorCode, 'UPSTREAM_TIMEOUT');
    proxy.stop();
  }

  // 2. Child exit mid-request
  {
    const auditFile = path.join(tmpDir, 'exit.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, null, (req, child) => {
        if (req.params?.name === 'click') {
          setTimeout(() => child.emit('exit', 1, null), 10);
          return true;
        }
        return false;
      }),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    assert.equal(replies[1].error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.equal(replies[1].error?.data?.reason, 'UPSTREAM_EXITED');
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.phase === 'terminal_error' && l.errorCode === 'UPSTREAM_EXITED'));
    proxy.stop();
  }

  // 3. Broken pipe (stdin.write throws)
  {
    const auditFile = path.join(tmpDir, 'pipe.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    proxy.child.stdin.write = () => { throw new Error('EPIPE broken pipe'); };
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    assert.equal(replies[1].error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.equal(replies[1].error?.data?.reason, 'UPSTREAM_TRANSPORT_ERROR');
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.phase === 'terminal_error' && l.errorCode === 'UPSTREAM_TRANSPORT_ERROR'));
    proxy.stop();
  }

  // 4. Malformed upstream JSON
  {
    const auditFile = path.join(tmpDir, 'malformed.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, null, (req, child) => {
        if (req.params?.name === 'click') {
          child.stdout.write('{not-valid-json\n');
          return true;
        }
        return false;
      }),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    assert.equal(replies[1].error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.equal(replies[1].error?.data?.reason, 'MALFORMED_UPSTREAM_RESPONSE');
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.phase === 'terminal_error' && l.errorCode === 'MALFORMED_UPSTREAM_RESPONSE'));
    proxy.stop();
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R2-02: distinguishes pre-audit failure from post-audit failure, enters degraded state, and recovers durably', async () => {
  const counters = { toolCalls: 0, notifications: 0 };
  const replies = [];
  let appendCalls = 0;
  let failPost = true;
  const writtenLines = [];

  const files = new Map();
  const mockAuditFs = {
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p) || '',
    writeFileSync: (p, d) => files.set(p, d),
    unlinkSync: (p) => files.delete(p),
    mkdirSync: () => {},
    openSync: () => 42,
    writeSync: (_fd, buf, offset, len) => {
      const s = buf.toString('utf8', offset, offset + len);
      files.set('C:\\ok\\audit.jsonl', (files.get('C:\\ok\\audit.jsonl') || '') + s);
      writtenLines.push(JSON.parse(s));
      return len;
    },
    fsyncSync: () => {},
    closeSync: () => {},
    appendFileSync: (p, line) => {
      appendCalls += 1;
      if (failPost && appendCalls === 2) {
        const e = new Error('ENOSPC');
        e.code = 'ENOSPC';
        throw e;
      }
      files.set(p, (files.get(p) || '') + line);
      writtenLines.push(JSON.parse(line));
    }
  };

  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: 'C:\\ok\\audit.jsonl',
    auditFs: mockAuditFs,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  // First call: pre_exec succeeds (append 1), driver executes (toolCalls=1), post_exec fails (append 2)
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(counters.toolCalls, 1);
  assert.equal(replies[0].error?.data?.status, 'OUTCOME_UNKNOWN');
  assert.equal(replies[0].error?.data?.reason, 'POST_AUDIT_WRITE_FAILED');
  assert.equal(replies[0].error?.data?.driverInvoked, true);
  assert.equal(proxy.auditDegraded, true);

  // Subsequent call while degraded: blocked BEFORE driver invocation
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(counters.toolCalls, 1);
  assert.equal(replies[1].error?.data?.reason, 'AUDIT_DEGRADED');
  assert.equal(replies[1].error?.data?.driverInvoked, false);

  // Restore audit persistence and explicitly recover
  failPost = false;
  const rec = proxy.recoverAuditDegraded();
  assert.equal(rec.ok, true);
  assert.equal(rec.recovered, true);
  assert.equal(proxy.auditDegraded, false);
  assert.ok(writtenLines.some((l) => l.operation === 'audit_degraded_recovered'));

  // Subsequent call now succeeds
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(counters.toolCalls, 2);
  assert.ok(replies[2].result);
  proxy.stop();
});

test('R2-03: classifyToolResult enforces request-specific screenshot freshness and strict structured verify_state', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r2-03-'));
  const stalePath = path.join(tmpDir, 'stale.png');
  fs.writeFileSync(stalePath, 'same-bytes', 'utf8');
  const st = fs.statSync(stalePath);
  const pre = { exists: true, size: st.size, mtimeMs: st.mtimeMs, sha256: require('node:crypto').createHash('sha256').update('same-bytes').digest('hex') };

  // Stale screenshot -> UNVERIFIABLE
  assert.equal(
    classifyToolResult('get_window_state', { screenshot_out_file: stalePath }, { result: { content: [{ type: 'text', text: 'ok' }] } }, { preScreenshot: pre, postScreenshot: pre }),
    RESULT_CLASSIFICATIONS.UNVERIFIABLE
  );

  // Empty / malformed responses -> UNVERIFIABLE
  assert.equal(classifyToolResult('list_windows', {}, { result: { content: [] } }), RESULT_CLASSIFICATIONS.UNVERIFIABLE);
  assert.equal(classifyToolResult('list_windows', {}, { result: 'bad' }), RESULT_CLASSIFICATIONS.UNVERIFIABLE);

  // verify_state "not verified" -> UNVERIFIABLE; explicit structured verified: true -> CONFIRMED
  assert.equal(
    classifyToolResult('verify_state', {}, { result: { content: [{ type: 'text', text: 'State is not verified' }] } }),
    RESULT_CLASSIFICATIONS.UNVERIFIABLE
  );
  assert.equal(
    classifyToolResult('verify_state', {}, { result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { verified: true } } }),
    RESULT_CLASSIFICATIONS.CONFIRMED
  );

  // Mutating click -> COMMAND_ACCEPTED
  assert.equal(
    classifyToolResult('click', {}, { result: { content: [{ type: 'text', text: 'Sent' }] } }),
    RESULT_CLASSIFICATIONS.COMMAND_ACCEPTED
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R2-04: background-only requires auditLog and blocks unauthorized notifications', async () => {
  const counters = { toolCalls: 0, notifications: 0 };
  const replies = [];

  // Missing auditLog in background-only mode
  const pNoAudit = new GovernanceCuaProxy({
    mode: 'background-only',
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  pNoAudit.start();
  await pNoAudit.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies[0].error?.data?.reason, 'AUDIT_CONFIG_REQUIRED');
  assert.equal(counters.toolCalls, 0);
  pNoAudit.stop();

  // Notification bypass attempt blocked
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r2-04-'));
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const pWithAudit = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  pWithAudit.start();

  // Allowed notification
  await pWithAudit.handleClientMessage({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  // Forbidden notification-form tools/call
  await pWithAudit.handleClientMessage({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'launch_app', arguments: { path: 'cmd.exe' } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(counters.notifications, 1, 'Only notifications/initialized may be forwarded');
  const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.errorCode === 'NOTIFICATION_FORBIDDEN'));

  pWithAudit.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R3-01: operational CLI recovery persists incident across restarts, blocks until recovered, and leaves degraded on failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r3-01-'));
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const incidentFile = getIncidentFilePath(auditFile);
  const counters = { toolCalls: 0, notifications: 0 };
  const replies = [];

  // Simulate a post-audit write failure on real filesystem using a wrapper fs where append fails once
  let failAppend = true;
  const flakyFs = {
    existsSync: (p) => fs.existsSync(p),
    readFileSync: (p, enc) => fs.readFileSync(p, enc),
    writeFileSync: (p, data, enc) => fs.writeFileSync(p, data, enc),
    unlinkSync: (p) => fs.unlinkSync(p),
    mkdirSync: (p, opts) => fs.mkdirSync(p, opts),
    openSync: (p, flags) => fs.openSync(p, flags),
    closeSync: (fd) => fs.closeSync(fd),
    appendFileSync: (p, data, enc) => {
      if (failAppend && JSON.parse(data).phase === 'post_exec') {
        const e = new Error('ENOSPC simulated');
        e.code = 'ENOSPC';
        throw e;
      }
      return fs.appendFileSync(p, data, enc);
    }
  };

  const p1 = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    auditFs: flakyFs,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  p1.start();
  await p1.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies[0].error?.data?.reason, 'POST_AUDIT_WRITE_FAILED');
  assert.equal(fs.existsSync(incidentFile), true, 'Degraded incident marker must be persisted on disk');
  p1.stop();

  // Restart a brand-new proxy instance: must load persisted incident and stay degraded
  const replies2 = [];
  const p2 = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies2.push(m)
  });
  p2.start();
  await p2.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies2[0].error?.data?.reason, 'AUDIT_DEGRADED');
  assert.equal(counters.toolCalls, 1, 'Restarted proxy must not invoke driver while incident is unresolved');
  p2.stop();

  // Recovery failure leaves incident marker intact
  const failedRec = runOperationalAuditRecovery({
    auditLog: auditFile,
    auditFs: {
      existsSync: (p) => fs.existsSync(p),
      readFileSync: (p, e) => fs.readFileSync(p, e),
      mkdirSync: () => {},
      openSync: () => 1,
      writeSync: () => { throw new Error('EACCES'); },
      fsyncSync: () => {},
      closeSync: () => {},
      appendFileSync: () => { throw new Error('EACCES'); },
      unlinkSync: () => { throw new Error('should not unlink'); }
    }
  });
  assert.equal(failedRec.ok, false);
  assert.equal(fs.existsSync(incidentFile), true);

  // Operational CLI recovery succeeds and clears incident marker only after durable append
  const cliOut = execFileSync(process.execPath, [PROXY_JS, '--recover-audit-degraded', '--audit-log', auditFile], { encoding: 'utf8' });
  const cliRes = JSON.parse(cliOut.trim());
  assert.equal(cliRes.ok, true);
  assert.equal(cliRes.recovered, true);
  assert.equal(fs.existsSync(incidentFile), false);
  const auditLines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(auditLines.some((l) => l.operation === 'audit_degraded_recovered' && l.incident && l.incident.tool === 'list_windows'));

  // New proxy instance after recovery resumes normally
  const replies3 = [];
  const p3 = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies3.push(m)
  });
  p3.start();
  await p3.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.ok(replies3[0].result);
  assert.equal(counters.toolCalls, 2);
  p3.stop();

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R3-02: concurrent pending requests on malformed JSON and child exit produce distinct OUTCOME_UNKNOWN records and block further calls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r3-02-'));

  // 1. Two concurrent pending requests when malformed JSON arrives
  {
    const auditFile = path.join(tmpDir, 'malformed-concurrent.jsonl');
    const replies = [];
    const counters = { toolCalls: 0, notifications: 0 };
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters, (req) => req.params?.name === 'click'), // hold clicks pending
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });

    const pA = proxy.handleClientMessage({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    const pB = proxy.handleClientMessage({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    await new Promise((r) => setTimeout(r, 20));
    proxy.child.stdout.write('{corrupt-json-line\n');
    await Promise.all([pA, pB]);

    const r10 = replies.find((r) => r.id === 10);
    const r11 = replies.find((r) => r.id === 11);
    assert.equal(r10.error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.equal(r11.error?.data?.status, 'OUTCOME_UNKNOWN');
    assert.notEqual(r10.error.data.auditRequestId, r11.error.data.auditRequestId);

    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const termA = lines.filter((l) => l.auditRequestId === r10.error.data.auditRequestId && l.phase === 'terminal_error');
    const termB = lines.filter((l) => l.auditRequestId === r11.error.data.auditRequestId && l.phase === 'terminal_error');
    assert.equal(termA.length, 1);
    assert.equal(termB.length, 1);

    // Subsequent executable call must be blocked
    const callsBefore = counters.toolCalls;
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    const r12 = replies.find((r) => r.id === 12);
    assert.equal(r12.error?.data?.reason, 'UPSTREAM_STREAM_CORRUPTED');
    assert.equal(counters.toolCalls, callsBefore);
    proxy.stop();
  }

  // 2. Two concurrent pending requests when child exits unexpectedly
  {
    const auditFile = path.join(tmpDir, 'exit-concurrent.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, null, (req) => req.params?.name === 'click'),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });

    const pA = proxy.handleClientMessage({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    const pB = proxy.handleClientMessage({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
    await new Promise((r) => setTimeout(r, 20));
    proxy.child.emit('exit', 1, null);
    await Promise.all([pA, pB]);

    const r20 = replies.find((r) => r.id === 20);
    const r21 = replies.find((r) => r.id === 21);
    assert.equal(r20.error?.data?.reason, 'UPSTREAM_EXITED');
    assert.equal(r21.error?.data?.reason, 'UPSTREAM_EXITED');
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(lines.filter((l) => l.auditRequestId === r20.error.data.auditRequestId && l.phase === 'terminal_error').length, 1);
    assert.equal(lines.filter((l) => l.auditRequestId === r21.error.data.auditRequestId && l.phase === 'terminal_error').length, 1);
    proxy.stop();
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R3-03: unauthorized notification audit failure transitions proxy to auditDegraded and blocks subsequent calls', async () => {
  const counters = { toolCalls: 0, notifications: 0 };
  const replies = [];
  const written = [];

  const failingAuditFs = {
    existsSync: () => false,
    mkdirSync: () => {},
    openSync: () => 1,
    closeSync: () => {},
    writeFileSync: () => {},
    appendFileSync: () => { throw new Error('ENOSPC notification audit'); }
  };

  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: 'C:\\ok\\notif-audit.jsonl',
    auditFs: failingAuditFs,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  // Unauthorized notification triggers audit write failure -> must NOT forward and must degrade proxy
  await proxy.handleClientMessage({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'launch_app', arguments: {} } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(counters.notifications, 0, 'Unauthorized notification must not reach driver');
  assert.equal(proxy.auditDegraded, true);
  assert.equal(proxy.pendingAuditIncident?.reason, 'NOTIFICATION_AUDIT_WRITE_FAILED');

  // Subsequent executable call must be blocked
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies[0].error?.data?.reason, 'AUDIT_DEGRADED');
  assert.equal(counters.toolCalls, 0);
  proxy.stop();
  void written;
});

test('R4-01: distinguishes AUDIT_DEGRADED_PERSISTED vs AUDIT_DEGRADED_PERSISTENCE_UNAVAILABLE and blocks restart on unresolved pre_exec, corrupt, or inaccessible marker', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r4-01-'));

  // 1. Audit append fails with ENOSPC, incident marker succeeds -> AUDIT_DEGRADED_PERSISTED
  {
    const auditFile = path.join(tmpDir, 'a1.jsonl');
    const replies = [];
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      auditFs: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, e) => fs.readFileSync(p, e),
        writeFileSync: (p, d, e) => fs.writeFileSync(p, d, e),
        mkdirSync: (p, o) => fs.mkdirSync(p, o),
        openSync: (p, f) => fs.openSync(p, f),
        writeSync: (fd, buf, off, len) => fs.writeSync(fd, buf, off, len),
        fsyncSync: (fd) => fs.fsyncSync(fd),
        closeSync: (fd) => fs.closeSync(fd),
        appendFileSync: (p, d, e) => {
          if (JSON.parse(d).phase === 'post_exec') throw new Error('ENOSPC');
          return fs.appendFileSync(p, d, e);
        }
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.auditDegradedState, AUDIT_DEGRADED_STATES.PERSISTED);
    proxy.stop();
  }

  // 2 & 3. Both audit append and marker write fail -> AUDIT_DEGRADED_PERSISTENCE_UNAVAILABLE; restart detects unresolved pre_exec
  {
    const auditFile = path.join(tmpDir, 'a2.jsonl');
    const replies = [];
    const counters = { toolCalls: 0, notifications: 0 };
    const proxy = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      auditFs: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, e) => fs.readFileSync(p, e),
        writeFileSync: () => { throw new Error('ENOSPC marker'); },
        mkdirSync: (p, o) => fs.mkdirSync(p, o),
        openSync: (p, f) => fs.openSync(p, f),
        writeSync: (fd, buf, off, len) => fs.writeSync(fd, buf, off, len),
        fsyncSync: (fd) => fs.fsyncSync(fd),
        closeSync: (fd) => fs.closeSync(fd),
        appendFileSync: (p, d, e) => {
          if (JSON.parse(d).phase === 'post_exec') throw new Error('ENOSPC audit');
          return fs.appendFileSync(p, d, e);
        }
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => replies.push(m)
    });
    proxy.start();
    await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.auditDegradedState, AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE);
    assert.equal(fs.existsSync(getIncidentFilePath(auditFile)), false);
    proxy.stop();

    // Restart: no marker file exists, but a2.jsonl has unresolved pre_exec -> must stay degraded!
    const repliesRestart = [];
    const proxyRestart = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => repliesRestart.push(m)
    });
    proxyRestart.start();
    await proxyRestart.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(repliesRestart[0].error?.data?.reason, 'AUDIT_DEGRADED');
    assert.equal(repliesRestart[0].error?.data?.auditDegradedState, AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE);
    assert.equal(counters.toolCalls, 1);
    proxyRestart.stop();
  }

  // 4 & 5. Startup with corrupt marker and inaccessible marker both block executable operations
  {
    const auditFile = path.join(tmpDir, 'a3.jsonl');
    fs.writeFileSync(getIncidentFilePath(auditFile), '{corrupt-marker-bytes', 'utf8');
    const replies = [];
    const pCorrupt = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
      onClientMessage: (m) => replies.push(m)
    });
    pCorrupt.start();
    await pCorrupt.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.reason, 'AUDIT_DEGRADED');
    pCorrupt.stop();

    const repliesInacc = [];
    const pInacc = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: auditFile,
      auditFs: {
        existsSync: () => true,
        readFileSync: () => { throw new Error('EACCES'); },
        mkdirSync: () => {},
        openSync: () => 1,
        closeSync: () => {},
        appendFileSync: () => {}
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS),
      onClientMessage: (m) => repliesInacc.push(m)
    });
    pInacc.start();
    await pInacc.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(repliesInacc[0].error?.data?.reason, 'AUDIT_DEGRADED');
    pInacc.stop();
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R4-02: isolates late client responses, late internal responses, and unknown response IDs without leaking to client', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r4-02-'));
  const auditFile = path.join(tmpDir, 'late.jsonl');
  const replies = [];

  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
    auditLog: auditFile,
    upstreamTimeoutMs: 50,
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, null, (req) => {
      if (req.params?.name === 'click') return true; // simulate timeout for client click
      if (req.id >= 900000) return true; // simulate timeout for internal _refreshWindows
      return false;
    }),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  // 1. Valid pending request still routes normally
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.ok(replies[0].result);

  // 2. Client request times out, then late response arrives -> never forwarded to client
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
  assert.equal(replies[1].error?.data?.reason, 'UPSTREAM_TIMEOUT');
  const countBeforeLate = replies.length;
  proxy.child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'late' }] } }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replies.length, countBeforeLate, 'Late client response must never be forwarded to client');

  // 3. Internal _refreshWindows() times out, then late internal response arrives -> never forwarded to client
  proxy.windowCache.clear();
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } } });
  assert.equal(replies[replies.length - 1].error?.data?.reason, 'UPSTREAM_TIMEOUT');
  const countBeforeInternalLate = replies.length;
  proxy.child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 900001, result: { content: [{ type: 'text', text: 'internal late' }] } }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replies.length, countBeforeInternalLate, 'Late internal response must never leak to client');

  // 4. Unknown response IDs are never forwarded, and 3 repeated anomalies terminate stream
  const countBeforeUnknown = replies.length;
  proxy.child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 777001, result: {} }) + '\n');
  proxy.child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 777002, result: {} }) + '\n');
  proxy.child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 777003, result: {} }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replies.length, countBeforeUnknown, 'Unknown response IDs must never be forwarded');
  assert.equal(proxy.upstreamCorrupted, true);
  assert.equal(proxy.upstreamCorruptionReason, 'UPSTREAM_PROTOCOL_ANOMALY');

  const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.operation === 'late_upstream_response' && l.expiredKind === 'client' && l.auditRequestId));
  assert.ok(lines.some((l) => l.operation === 'late_upstream_response' && l.expiredKind === 'internal'));
  assert.ok(lines.some((l) => l.operation === 'unknown_upstream_response' && l.errorCode === 'UNKNOWN_UPSTREAM_RESPONSE_ID'));

  proxy.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('R4-03: runOperationalAuditRecovery preserves corrupt/unreadable evidence and distinguishes RECOVERED, NO_INCIDENT_PRESENT, and RECOVERY_BLOCKED', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r4-03-'));

  // 1. No marker & no incident -> NO_INCIDENT_PRESENT
  {
    const a = path.join(tmpDir, 'clean.jsonl');
    const r = runOperationalAuditRecovery({ auditLog: a });
    assert.equal(r.ok, true);
    assert.equal(r.status, RECOVERY_STATUSES.NO_INCIDENT_PRESENT);
  }

  // 2. Corrupt marker with readable bytes -> RECOVERED with SHA-256 preserved
  {
    const a = path.join(tmpDir, 'corrupt.jsonl');
    const m = getIncidentFilePath(a);
    const rawCorrupt = '{broken-json-evidence';
    fs.writeFileSync(m, rawCorrupt, 'utf8');
    const expectedHash = require('node:crypto').createHash('sha256').update(rawCorrupt).digest('hex');
    const r = runOperationalAuditRecovery({ auditLog: a });
    assert.equal(r.ok, true);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERED);
    assert.equal(r.corruptIncidentFile, true);
    assert.equal(r.markerSha256, expectedHash);
    assert.equal(fs.existsSync(m), false);
    const recLine = JSON.parse(fs.readFileSync(a, 'utf8').trim());
    assert.equal(recLine.markerSha256, expectedHash);
    assert.equal(recLine.corruptIncidentFile, true);
  }

  // 3. Inaccessible marker -> RECOVERY_BLOCKED, marker retained
  {
    const a = path.join(tmpDir, 'inacc.jsonl');
    const r = runOperationalAuditRecovery({
      auditLog: a,
      auditFs: {
        existsSync: () => true,
        readFileSync: () => { throw new Error('EACCES'); }
      }
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERY_BLOCKED);
    assert.equal(r.errorCode, 'INCIDENT_MARKER_UNREADABLE');
  }

  // 4. Audit append failure -> RECOVERY_BLOCKED, marker preserved
  {
    const a = path.join(tmpDir, 'appendfail.jsonl');
    const m = getIncidentFilePath(a);
    fs.writeFileSync(m, JSON.stringify({ auditRequestId: 'req-1' }), 'utf8');
    let unlinked = false;
    const r = runOperationalAuditRecovery({
      auditLog: a,
      auditFs: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, e) => fs.readFileSync(p, e),
        mkdirSync: () => {},
        openSync: () => 1,
        writeSync: () => { throw new Error('ENOSPC'); },
        fsyncSync: () => {},
        closeSync: () => {},
        appendFileSync: () => { throw new Error('ENOSPC'); },
        unlinkSync: () => { unlinked = true; }
      }
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERY_BLOCKED);
    assert.equal(unlinked, false);
    assert.equal(fs.existsSync(m), true);
  }

  // 5. Marker removal failure -> RECOVERY_BLOCKED (INCIDENT_CLEAR_FAILED)
  {
    const a = path.join(tmpDir, 'unlinkfail.jsonl');
    const m = getIncidentFilePath(a);
    fs.writeFileSync(m, JSON.stringify({ auditRequestId: 'req-2' }), 'utf8');
    const r = runOperationalAuditRecovery({
      auditLog: a,
      auditFs: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, e) => fs.readFileSync(p, e),
        mkdirSync: (p, o) => fs.mkdirSync(p, o),
        openSync: (p, f) => fs.openSync(p, f),
        writeSync: (fd, buf, off, len) => fs.writeSync(fd, buf, off, len),
        fsyncSync: (fd) => fs.fsyncSync(fd),
        closeSync: (fd) => fs.closeSync(fd),
        appendFileSync: (p, d, e) => fs.appendFileSync(p, d, e),
        unlinkSync: () => { throw new Error('EPERM unlink'); }
      }
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERY_BLOCKED);
    assert.equal(r.errorCode, 'INCIDENT_CLEAR_FAILED');
    assert.equal(fs.existsSync(m), true);
  }

  // 6. Missing marker but unresolved pre_exec in auditLog -> RECOVERED (not NO_INCIDENT_PRESENT)
  {
    const a = path.join(tmpDir, 'unresolved-only.jsonl');
    fs.writeFileSync(a, JSON.stringify({ phase: 'pre_exec', auditRequestId: 'orphan-req-99' }) + '\n', 'utf8');
    const r = runOperationalAuditRecovery({ auditLog: a });
    assert.equal(r.ok, true);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERED);
    assert.deepEqual(r.recoveredPreExecIds, ['orphan-req-99']);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('R5-01: preserves complete raw corrupt marker >512 bytes with SHA-256 verification and blocks if oversized', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r5-01-'));
  const crypto = require('node:crypto');

  // 1. Corrupt marker larger than 512 bytes (2048 bytes) -> complete raw bytes preserved and hash-verified
  {
    const a = path.join(tmpDir, 'large-corrupt.jsonl');
    const m = getIncidentFilePath(a);
    const largeCorrupt = Buffer.from('{corrupt-header:' + 'X'.repeat(2020) + ':tail', 'utf8');
    assert.ok(largeCorrupt.length > 512);
    fs.writeFileSync(m, largeCorrupt);
    const expectedHash = crypto.createHash('sha256').update(largeCorrupt).digest('hex');

    const r = runOperationalAuditRecovery({ auditLog: a });
    assert.equal(r.ok, true);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERED);
    assert.equal(r.markerBytes, largeCorrupt.length);
    assert.equal(r.markerSha256, expectedHash);
    assert.equal(fs.existsSync(m), false);

    const recLine = JSON.parse(fs.readFileSync(a, 'utf8').trim());
    assert.equal(recLine.markerRawEncoding, 'base64');
    const restored = Buffer.from(recLine.markerRawBase64, 'base64');
    assert.deepEqual(restored, largeCorrupt);
    assert.equal(crypto.createHash('sha256').update(restored).digest('hex'), expectedHash);
  }

  // 2. Oversized corrupt marker (> maxCorruptMarkerBytes) -> RECOVERY_BLOCKED, marker retained untouched
  {
    const a = path.join(tmpDir, 'oversized.jsonl');
    const m = getIncidentFilePath(a);
    const oversized = Buffer.alloc(1024, 0x41);
    fs.writeFileSync(m, oversized);
    const r = runOperationalAuditRecovery({ auditLog: a, maxCorruptMarkerBytes: 512 });
    assert.equal(r.ok, false);
    assert.equal(r.status, RECOVERY_STATUSES.RECOVERY_BLOCKED);
    assert.equal(r.errorCode, 'INCIDENT_MARKER_TOO_LARGE');
    assert.equal(fs.existsSync(m), true);
    assert.deepEqual(fs.readFileSync(m), oversized);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('R5-02: crash-safe sync ordering retains marker on fsync failure and supports safe repeated recovery', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-r5-02-'));
  const a = path.join(tmpDir, 'sync-test.jsonl');
  const m = getIncidentFilePath(a);
  const originalIncident = { auditRequestId: 'sync-req-1', tool: 'click' };
  fs.writeFileSync(m, JSON.stringify(originalIncident), 'utf8');

  let failFsync = true;
  let unlinkCalled = false;
  const order = [];
  const syncTestFs = {
    existsSync: (p) => fs.existsSync(p),
    readFileSync: (p, e) => fs.readFileSync(p, e),
    mkdirSync: (p, o) => fs.mkdirSync(p, o),
    openSync: (p, f) => { order.push('open'); return fs.openSync(p, f); },
    writeSync: (fd, buf, off, len) => { order.push('write'); return fs.writeSync(fd, buf, off, len); },
    fsyncSync: (fd) => {
      order.push('fsync');
      if (failFsync) throw new Error('EIO fsync failed');
      return fs.fsyncSync(fd);
    },
    closeSync: (fd) => { order.push('close'); return fs.closeSync(fd); },
    unlinkSync: (p) => { order.push('unlink'); unlinkCalled = true; return fs.unlinkSync(p); }
  };

  // Attempt 1: writeSync succeeds, fsyncSync fails -> RECOVERY_BLOCKED, marker retained untouched
  const r1 = runOperationalAuditRecovery({ auditLog: a, auditFs: syncTestFs });
  assert.equal(r1.ok, false);
  assert.equal(r1.status, RECOVERY_STATUSES.RECOVERY_BLOCKED);
  assert.equal(r1.errorCode, 'AUDIT_SYNC_FAILED');
  assert.equal(unlinkCalled, false, 'Marker must NOT be deleted when fsyncSync fails');
  assert.equal(fs.existsSync(m), true);

  // Attempt 2 (repeated recovery after partial failure): fsyncSync succeeds -> RECOVERED, marker deleted AFTER fsync
  failFsync = false;
  order.length = 0;
  const r2 = runOperationalAuditRecovery({ auditLog: a, auditFs: syncTestFs });
  assert.equal(r2.ok, true);
  assert.equal(r2.status, RECOVERY_STATUSES.RECOVERED);
  assert.equal(fs.existsSync(m), false);
  assert.deepEqual(order, ['open', 'write', 'fsync', 'close', 'unlink']);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('R6-01: --allow-executable-sha256 binds allowlist to exact path and verified SHA-256 hash', async () => {
  const controlledWs = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Governance', 'v2', 'test-workspace', 'gov-p1-5');
  fs.mkdirSync(controlledWs, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(controlledWs, 'gov-cua-r6-01-'));
  let pOk = null;
  let pBad = null;
  let pOther = null;
  try {
    const installedExe = 'C:\\Users\\nguye\\AppData\\Local\\Governance\\v2\\app\\GovernanceV2Desktop.exe';
    const expectedSha = '65c6dff7b8fd74d3230c2dd16b19e1f94219dd202607fe96e691b9808e2d1d49';
    const badSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    const parsed = parseCliArgs([
      '--mode', 'background-only',
      '--allow-executable-sha256', `${installedExe}=${expectedSha.toUpperCase()}`
    ]);
    assert.deepEqual(parsed.allowExecutableSha256, [{ path: installedExe, sha256: expectedSha }]);

    assert.throws(
      () => parseCliArgs(['--allow-executable-sha256', `${installedExe}=not-a-hash`]),
      /Invalid --allow-executable-sha256/
    );

    // 1. Matching SHA-256 succeeds and records sha256Verified=true in audit
    const auditOk = path.join(tmpDir, 'audit-ok.jsonl');
    const repliesOk = [];
    const countersOk = { toolCalls: 0, notifications: 0 };
    pOk = new GovernanceCuaProxy({
      mode: 'background-only',
      allowExecutables: ['C:\\PROJECT\\Governance\\build\\GovernanceV2Desktop.exe'],
      allowExecutableSha256: [{ path: installedExe, sha256: expectedSha }],
      auditLog: auditOk,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, countersOk),
      inspectProcessFn: () => ({
        processName: 'GovernanceV2Desktop.exe',
        executablePath: installedExe,
        creationDate: '20261219'
      }),
      hashFileFn: () => expectedSha,
      onClientMessage: (m) => repliesOk.push(m)
    });
    pOk.start();
    await pOk.handleClientMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001 } }
    });
    assert.ok(repliesOk[0].result, 'Matching SHA-256 must allow get_window_state');
    const okAuditLines = fs.readFileSync(auditOk, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const preOk = okAuditLines.find((r) => r.phase === 'pre_exec' && r.tool === 'get_window_state');
    assert.equal(preOk.targetProcessIdentity.sha256Verified, true);
    assert.equal(preOk.targetProcessIdentity.executableSha256, expectedSha);

    // 2. Mismatched SHA-256 refuses fail-closed with EXECUTABLE_HASH_MISMATCH
    const auditBad = path.join(tmpDir, 'audit-bad.jsonl');
    const repliesBad = [];
    const countersBad = { toolCalls: 0, notifications: 0 };
    pBad = new GovernanceCuaProxy({
      mode: 'background-only',
      allowExecutableSha256: [{ path: installedExe, sha256: expectedSha }],
      auditLog: auditBad,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, countersBad),
      inspectProcessFn: () => ({
        processName: 'GovernanceV2Desktop.exe',
        executablePath: installedExe,
        creationDate: '20261219'
      }),
      hashFileFn: () => badSha,
      onClientMessage: (m) => repliesBad.push(m)
    });
    pBad.start();
    await pBad.handleClientMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001 } }
    });
    assert.equal(countersBad.toolCalls, 0);
    assert.equal(repliesBad[0].error?.data?.reason, 'EXECUTABLE_HASH_MISMATCH');

    // 3. Unlisted executable path still refused with TARGET_OUT_OF_ALLOWLIST
    const repliesOther = [];
    pOther = new GovernanceCuaProxy({
      mode: 'background-only',
      allowExecutableSha256: [{ path: installedExe, sha256: expectedSha }],
      auditLog: auditBad,
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, countersBad),
      inspectProcessFn: () => ({
        processName: 'GovernanceV2Desktop.exe',
        executablePath: 'C:\\Temp\\GovernanceV2Desktop.exe',
        creationDate: '20261219'
      }),
      hashFileFn: () => expectedSha,
      onClientMessage: (m) => repliesOther.push(m)
    });
    pOther.start();
    await pOther.handleClientMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001 } }
    });
    assert.equal(repliesOther[0].error?.data?.reason, 'TARGET_OUT_OF_ALLOWLIST');
  } finally {
    if (pOk) pOk.stop();
    if (pBad) pBad.stop();
    if (pOther) pOther.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

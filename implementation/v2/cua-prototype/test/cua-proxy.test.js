'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GovernanceCuaProxy, RESULT_CLASSIFICATIONS } = require('../src/governance-cua-mcp-proxy');

const GOV_EXE = 'C:\\PROJECT\\Governance\\implementation\\v2\\desktop\\src\\Governance.V2.Desktop\\bin\\Release\\net10.0-windows\\GovernanceV2Desktop.exe';

function createMockDriverSpawn(windowsList, counters = null) {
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
        if (req.id === undefined) continue;
        if (counters && req.method === 'tools/call') {
          counters.toolCalls += 1;
          counters.lastTool = req.params.name;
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
  assert.deepEqual(replies[0].result.tools.map((t) => t.name), ['list_windows', 'get_window_state', 'get_accessibility_tree']);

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
  const shotFile = path.join(allowedShots, 'ok.png');
  fs.writeFileSync(shotFile, 'fake-png-bytes', 'utf8');
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const replies = [];
  const counters = { toolCalls: 0 };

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
    spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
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

  // 3. get_window_state with existing screenshot file -> CONFIRMED
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001, screenshot_out_file: shotFile } }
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
  const shotOkPost = auditLines.find((a) => a.phase === 'post_exec' && a.verificationEvidenceRef === shotFile);
  const shotMissingPost = auditLines.find((a) => a.phase === 'post_exec' && a.verificationEvidenceRef && a.verificationEvidenceRef.endsWith('missing.png'));
  const clickPost = auditLines.find((a) => a.phase === 'post_exec' && a.tool === 'click');

  assert.equal(shotOkPost.resultClassification, RESULT_CLASSIFICATIONS.CONFIRMED);
  assert.equal(shotMissingPost.resultClassification, RESULT_CLASSIFICATIONS.UNVERIFIABLE);
  assert.equal(clickPost.resultClassification, RESULT_CLASSIFICATIONS.COMMAND_ACCEPTED);

  proxy.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('R1-01: nested run_steps validates every step independently before reaching driver', async () => {
  const replies = [];
  const counters = { toolCalls: 0 };
  const proxy = new GovernanceCuaProxy({
    mode: 'background-only',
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

  // Prime tokenLabelCache with Approve Selected (s1:2) and windowCache with 1001/5555
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001 } } });
  const baselineCalls = counters.toolCalls;

  const attacks = [
    // 1. Nested click against unrelated PID
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { pid: 5555, window_id: 6666, element_token: 's1:1' } }] },
    // 2. Nested interaction against another process using valid Governance outer PID + window_id omitted
    { pid: 1001, window_id: 2001, steps: [{ tool: 'type_text', args: { pid: 5555, text: 'hi' } }] },
    // 3. Nested foreground delivery
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { element_token: 's1:1', delivery_mode: 'foreground' } }] },
    // 4. Nested protected approval interaction
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { element_token: 's1:2' } }] },
    // 5. Nested desktop/global scope
    { pid: 1001, window_id: 2001, steps: [{ tool: 'click', args: { scope: 'desktop', x: 10, y: 10 } }] },
    // 6. Nested forbidden tool invocation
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
});

test('R1-02: fail-closed audit blocks driver execution on invalid path, unwritable dir, append failure, and ENOSPC', async () => {
  const counters = { toolCalls: 0 };

  // 1. Invalid audit path (NUL byte)
  {
    const replies = [];
    const p = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: 'C:\\invalid\0path\\audit.jsonl',
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => replies.push(m)
    });
    p.start();
    await p.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.reason, 'AUDIT_WRITE_FAILED');
    p.stop();
  }

  // 2. Unwritable audit directory (EACCES)
  {
    const replies = [];
    const p = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: 'C:\\restricted\\audit.jsonl',
      auditFs: {
        mkdirSync: () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => replies.push(m)
    });
    p.start();
    await p.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.reason, 'AUDIT_WRITE_FAILED');
    p.stop();
  }

  // 3. Audit append failure after initialization
  {
    const replies = [];
    const p = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: 'C:\\ok\\audit.jsonl',
      auditFs: {
        mkdirSync: () => {},
        openSync: () => 42,
        closeSync: () => {},
        appendFileSync: () => { throw new Error('EIO append failed'); }
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => replies.push(m)
    });
    p.start();
    await p.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.reason, 'AUDIT_WRITE_FAILED');
    p.stop();
  }

  // 4. Disk/write ENOSPC simulation
  {
    const replies = [];
    const p = new GovernanceCuaProxy({
      mode: 'background-only',
      auditLog: 'C:\\ok\\audit.jsonl',
      auditFs: {
        mkdirSync: () => {},
        openSync: () => 42,
        closeSync: () => {},
        appendFileSync: () => { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; }
      },
      driverPath: 'mock',
      driverHome: 'mock',
      policyFile: 'mock',
      inspectProcessFn: defaultMockInspector,
      spawnFn: createMockDriverSpawn(DEFAULT_WINDOWS, counters),
      onClientMessage: (m) => replies.push(m)
    });
    p.start();
    await p.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
    assert.equal(replies[0].error?.data?.reason, 'AUDIT_WRITE_FAILED');
    p.stop();
  }

  assert.equal(counters.toolCalls, 0, 'No driver operation may execute when audit persistence fails');
});

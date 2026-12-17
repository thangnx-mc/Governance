'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GovernanceCuaProxy } = require('../src/governance-cua-mcp-proxy');

const GOV_EXE = 'C:\\PROJECT\\Governance\\implementation\\v2\\desktop\\src\\Governance.V2.Desktop\\bin\\Release\\net10.0-windows\\GovernanceV2Desktop.exe';

function createMockDriverSpawn(windowsList) {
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
        if (req.method === 'tools/list') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [
                { name: 'list_windows' },
                { name: 'get_window_state' },
                { name: 'click' },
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

test('readonly mode filters tools/list and refuses mutating click', async () => {
  const replies = [];
  const proxy = new GovernanceCuaProxy({
    mode: 'readonly',
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    inspectProcessFn: defaultMockInspector,
    spawnFn: createMockDriverSpawn([
      { pid: 1001, window_id: 2001, app_name: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' }
    ]),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.deepEqual(replies[0].result.tools.map((t) => t.name), ['list_windows', 'get_window_state']);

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
    spawnFn: createMockDriverSpawn([
      { pid: 1001, window_id: 2001, app_name: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' },
      { pid: 5555, window_id: 6666, app_name: 'notepad.exe', title: 'Untitled - Notepad' }
    ]),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1' } }
  });
  assert.ok(replies[0].result, 'Allowed GovernanceV2Desktop click should pass through');

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 5555, window_id: 6666, element_token: 's1:1' } }
  });
  assert.equal(replies[1].error.data.status, 'REFUSED');
  assert.equal(replies[1].error.data.reason, 'TARGET_OUT_OF_ALLOWLIST');

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'kill_app', arguments: { pid: 1001 } }
  });
  assert.equal(replies[2].error.data.status, 'REFUSED');
  assert.equal(replies[2].error.data.reason, 'TOOL_NOT_ALLOWLISTED');
  proxy.stop();
});

test('background-only mode enforces foreground block, screenshot confinement, approval protection, audit, and fail-closed identity', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-unit-'));
  const allowedShots = path.join(tmpDir, 'shots');
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const replies = [];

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
    spawnFn: createMockDriverSpawn([
      { pid: 1001, window_id: 2001, app_name: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' },
      { pid: 5555, window_id: 6666, app_name: 'notepad.exe', title: 'Untitled - Notepad' }
    ]),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  // 1. list_windows filters out unrelated Notepad window
  await proxy.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
  assert.equal(replies[0].result.structuredContent.windows.length, 1);
  assert.equal(replies[0].result.structuredContent.windows[0].pid, 1001);

  // 2. get_window_state into allowlisted screenshot dir succeeds and indexes tokens
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001, screenshot_out_file: path.join(allowedShots, 'ok.png') } }
  });
  assert.ok(replies[1].result);

  // 3. bring_to_front refused
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'bring_to_front', arguments: { pid: 1001, window_id: 2001 } }
  });
  assert.equal(replies[2].error.data.reason, 'FOREGROUND_ACTIVATION_FORBIDDEN');

  // 4. delivery_mode=foreground refused
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:1', delivery_mode: 'foreground' } }
  });
  assert.equal(replies[3].error.data.reason, 'FOREGROUND_DELIVERY_FORBIDDEN');

  // 5. screenshot_out_file traversal outside allowlisted dir refused
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'get_window_state', arguments: { pid: 1001, window_id: 2001, screenshot_out_file: path.join(allowedShots, '..', 'escape.png') } }
  });
  assert.equal(replies[4].error.data.reason, 'FILESYSTEM_MUTATION_FORBIDDEN');

  // 6. Protected Owner approval button refused
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: 's1:2' } }
  });
  assert.equal(replies[5].error.data.reason, 'OWNER_APPROVAL_ACTION_FORBIDDEN');

  // 7. Uninspectable PID fails closed with PROCESS_IDENTITY_UNVERIFIED
  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 8888, window_id: 2001, element_token: 's1:1' } }
  });
  assert.equal(replies[6].error.data.reason, 'PROCESS_IDENTITY_UNVERIFIED');

  // 8. Audit log records every operation with required schema
  const auditLines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(auditLines.length, 7);
  assert.equal(auditLines[1].targetProcessIdentity.executablePath, GOV_EXE);
  assert.equal(auditLines[1].fgPidBefore, 9999);
  assert.equal(auditLines[6].errorCode, 'PROCESS_IDENTITY_UNVERIFIED');

  proxy.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

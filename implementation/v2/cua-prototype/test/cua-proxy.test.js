'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { GovernanceCuaProxy } = require('../src/governance-cua-mcp-proxy');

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
                { name: 'kill_app' },
                { name: 'launch_app' }
              ]
            }
          }) + '\n');
        } else if (req.method === 'tools/call' && req.params.name === 'list_windows') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { content: [{ type: 'text', text: JSON.stringify({ windows: windowsList }) }] }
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

test('readonly mode filters tools/list and refuses mutating click', async () => {
  const replies = [];
  const proxy = new GovernanceCuaProxy({
    mode: 'readonly',
    driverPath: 'mock',
    driverHome: 'mock',
    policyFile: 'mock',
    spawnFn: createMockDriverSpawn([
      { pid: 1001, window_id: 2001, app: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' }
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
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: '1:0' } }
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
    spawnFn: createMockDriverSpawn([
      { pid: 1001, window_id: 2001, app: 'GovernanceV2Desktop.exe', title: 'Governance V2 Workspace' },
      { pid: 5555, window_id: 6666, app: 'notepad.exe', title: 'Untitled - Notepad' }
    ]),
    onClientMessage: (m) => replies.push(m)
  });
  proxy.start();

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, element_token: '1:2' } }
  });
  assert.ok(replies[0].result, 'Allowed GovernanceV2Desktop click should pass through');

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 5555, window_id: 6666, element_token: '1:0' } }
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

  await proxy.handleClientMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'click', arguments: { pid: 1001, window_id: 2001, scope: 'desktop', x: 10, y: 10 } }
  });
  assert.equal(replies[3].error.data.status, 'REFUSED');
  assert.equal(replies[3].error.data.reason, 'DESKTOP_SCOPE_FORBIDDEN');
  proxy.stop();
});

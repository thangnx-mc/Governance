import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAntigravityCliArgs,
  createAntigravityCliAdapter,
  ProviderError,
  ProviderRegistry,
  SupervisedCliAdapter,
  type ProviderEvent,
} from '../src/index.ts';

const SESSION = {
  sessionId: 'sess_t22',
  workspaceId: 'ws_t22',
};

const POLICY = {
  permissionMode: 'AUTO' as const,
};

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    return code !== 'ESRCH';
  }
}

test('T22-1: simulated stream-json CLI streams TEXT_DELTA, TOOL_INTENT, USAGE, TURN_COMPLETE', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-stream-'));
  const scriptPath = path.join(tempDir, 'sim-cli.mjs');
  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ type: 'TEXT_DELTA', delta: 'Hello CLI', timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'TOOL_INTENT', toolCallId: 'tc_cli_1', toolName: 'inspect_git_state', arguments: {}, timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'USAGE', inputTokens: 4, outputTokens: 6, totalTokens: 10, timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'TURN_COMPLETE', finishReason: 'STOP', timestampUtc: new Date().toISOString() }));
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'sim-cli',
      displayName: 'Simulated CLI',
      executable: process.execPath,
      cwd: tempDir,
      healthArgs: ['-e', 'process.exit(0)'],
      buildArgs: () => [scriptPath],
    }),
  );

  assert.equal(await registry.checkHealth('sim-cli'), 'READY');

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('sim-cli', SESSION, 'run', POLICY)) {
    events.push(ev);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['TEXT_DELTA', 'TOOL_INTENT', 'USAGE', 'TURN_COMPLETE'],
  );
});

test('T22-2: child CLI environment strips secret env vars even when requested in allowlist or extraEnv', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-env-'));
  const scriptPath = path.join(tempDir, 'env-cli.mjs');
  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ type: 'TEXT_DELTA', delta: JSON.stringify(Object.keys(process.env)), timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'TURN_COMPLETE', finishReason: 'STOP', timestampUtc: new Date().toISOString() }));
`,
    'utf8',
  );

  const prevGov = process.env.GOV_TEST_SECRET;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevToken = process.env.MY_AUTH_TOKEN;
  process.env.GOV_TEST_SECRET = 'secret-gov-val';
  process.env.OPENAI_API_KEY = 'sk-secret-openai-val';
  process.env.MY_AUTH_TOKEN = 'tok-secret-val';

  t.after(() => {
    if (prevGov === undefined) delete process.env.GOV_TEST_SECRET;
    else process.env.GOV_TEST_SECRET = prevGov;
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevToken === undefined) delete process.env.MY_AUTH_TOKEN;
    else process.env.MY_AUTH_TOKEN = prevToken;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'env-cli',
      displayName: 'Env Check CLI',
      executable: process.execPath,
      cwd: tempDir,
      envAllowlist: ['PATH', 'SystemRoot', 'GOV_TEST_SECRET', 'OPENAI_API_KEY', 'MY_AUTH_TOKEN'],
      extraEnv: {
        SAFE_FLAG: '1',
        INJECTED_API_KEY: 'should-not-pass',
      },
      buildArgs: () => [scriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('env-cli', SESSION, 'env', POLICY)) {
    events.push(ev);
  }
  const deltaEv = events[0];
  assert.equal(deltaEv?.type, 'TEXT_DELTA');
  if (deltaEv?.type === 'TEXT_DELTA') {
    const envKeys = JSON.parse(deltaEv.delta) as string[];
    assert.equal(envKeys.includes('SAFE_FLAG'), true);
    assert.equal(envKeys.includes('GOV_TEST_SECRET'), false);
    assert.equal(envKeys.includes('OPENAI_API_KEY'), false);
    assert.equal(envKeys.includes('MY_AUTH_TOKEN'), false);
    assert.equal(envKeys.includes('INJECTED_API_KEY'), false);
  }
});

test('T22-3: cancel via AbortController terminates entire process tree with zero orphan grandchildren', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-tree-'));
  const pidFile = path.join(tempDir, 'pids.json');
  const scriptPath = path.join(tempDir, 'tree-cli.mjs');
  fs.writeFileSync(
    scriptPath,
    `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ childPid: process.pid, grandchildPid: grand.pid }));
console.log(JSON.stringify({ type: 'TEXT_DELTA', delta: 'started', timestampUtc: new Date().toISOString() }));
setInterval(() => {}, 60000);
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'tree-cli',
      displayName: 'Tree CLI',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );

  const controller = new AbortController();
  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('tree-cli', SESSION, 'tree', POLICY, controller.signal)) {
    events.push(ev);
    if (ev.type === 'TEXT_DELTA') {
      controller.abort();
    }
  }

  assert.equal(events[events.length - 1]?.type, 'TURN_COMPLETE');
  const last = events[events.length - 1];
  if (last?.type === 'TURN_COMPLETE') {
    assert.equal(last.finishReason, 'CANCELLED');
  }

  // Wait briefly for OS process table cleanup after taskkill /T /F
  await new Promise((r) => setTimeout(r, 300));
  const pids = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { childPid: number; grandchildPid: number };
  assert.equal(isPidAlive(pids.childPid), false, 'childPid must not remain alive');
  assert.equal(isPidAlive(pids.grandchildPid), false, 'grandchildPid must not remain alive');
});

test('T22-4: non-zero CLI exit redacts secrets in stderr', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-err-'));
  const scriptPath = path.join(tempDir, 'err-cli.mjs');
  const fakeToken = 'sk-cli-secret-token-123456';
  fs.writeFileSync(
    scriptPath,
    `
console.error('Auth failed with token ${fakeToken}');
process.exit(2);
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'err-cli',
      displayName: 'Err CLI',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('err-cli', SESSION, 'fail', POLICY)) {
    events.push(ev);
  }
  assert.equal(events[0]?.type, 'ERROR');
  assert.equal(JSON.stringify(events).includes(fakeToken), false);
});

test('T22-5: createAntigravityCliAdapter exposes frozen plan-only manifest', () => {
  const adapter = createAntigravityCliAdapter({ cwd: process.cwd() });
  const manifest = adapter.getManifest();
  assert.equal(manifest.adapterId, 'antigravity-cli');
  assert.equal(manifest.kind, 'CLI');
  assert.equal(Object.isFrozen(manifest), true);
  assert.equal(manifest.capabilities.toolCalling, false);
  assert.equal(manifest.capabilities.fileEdit, false);
  assert.equal(manifest.capabilities.shellExec, false);
  assert.equal(manifest.capabilities.mcpClient, false);
});

test('T22-6: standard ProviderEvent JSON objects from CLI pass through redaction', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-redact-std-'));
  const scriptPath = path.join(tempDir, 'std-secret-cli.mjs');
  const apiKey = 'sk-cli-std-secret-999999990000';
  const bearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload.sig';
  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ type: 'TEXT_DELTA', delta: 'Leak ${apiKey}', timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'TOOL_INTENT', toolCallId: 'tc_sec', toolName: 'http_call', arguments: { header: '${bearer}' }, timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'ERROR', code: 'CLI_ERR', message: 'Failed with ${apiKey}', retryable: false, timestampUtc: new Date().toISOString() }));
console.log(JSON.stringify({ type: 'TURN_COMPLETE', finishReason: 'STOP', timestampUtc: new Date().toISOString() }));
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'std-secret-cli',
      displayName: 'Std Secret CLI',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('std-secret-cli', SESSION, 'secret', POLICY)) {
    events.push(ev);
  }

  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(apiKey), false);
  assert.equal(serialized.includes('secretpayload'), false);
});

test('T22-7: agy 1.5.25 stream-json fixture avoids duplicating text_delta + result.response and redacts secrets', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-agy-ok-'));
  const scriptPath = path.join(tempDir, 'agy-ok.mjs');
  const fallbackScriptPath = path.join(tempDir, 'agy-fallback.mjs');
  const secret = 'sk-agy-delta-secret-111122223333';

  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd(), tools: ['read_file'], permission_mode: 'request-review' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Hello from agy with ${secret} ', usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'world', usage: { input_tokens: 5, output_tokens: 6, total_tokens: 11 } } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { path: 'README.md' } } } }));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Hello from agy with ${secret} world', usage: { input_tokens: 5, output_tokens: 6, total_tokens: 11 }, denied_actions: [] } }));
`,
    'utf8',
  );
  fs.writeFileSync(
    fallbackScriptPath,
    `
console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd(), tools: [], permission_mode: 'request-review' } }));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Only result ${secret}', usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 }, denied_actions: [] } }));
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'agy-ok',
      displayName: 'agy ok',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'agy-fallback',
      displayName: 'agy fallback',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [fallbackScriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('agy-ok', SESSION, 'hi', POLICY)) {
    events.push(ev);
  }
  const combinedText = events
    .filter((e): e is Extract<ProviderEvent, { type: 'TEXT_DELTA' }> => e.type === 'TEXT_DELTA')
    .map((e) => e.delta)
    .join('');
  assert.equal(combinedText, 'Hello from agy with [REDACTED_API_KEY] world');
  assert.equal(JSON.stringify(events).includes(secret), false);
  const last = events[events.length - 1];
  assert.equal(last?.type, 'TURN_COMPLETE');
  if (last?.type === 'TURN_COMPLETE') {
    assert.equal(last.finishReason, 'STOP');
  }

  const fbEvents: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('agy-fallback', SESSION, 'hi', POLICY)) {
    fbEvents.push(ev);
  }
  const fbText = fbEvents
    .filter((e): e is Extract<ProviderEvent, { type: 'TEXT_DELTA' }> => e.type === 'TEXT_DELTA')
    .map((e) => e.delta)
    .join('');
  assert.equal(fbText, 'Only result [REDACTED_API_KEY]');
  assert.equal(JSON.stringify(fbEvents).includes(secret), false);
});

test('T22-8: agy 1.5.25 denied_actions and tool ERROR emit visible ERROR and finishReason ERROR with secrets redacted', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-agy-deny-'));
  const scriptPath = path.join(tempDir, 'agy-deny.mjs');
  const toolSecret = 'sk-agy-tool-err-111122223333';
  const deniedSecret = 'sk-agy-denied-111122223333';
  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd(), tools: ['run_command'], permission_mode: 'request-review' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ERROR', tool_name: 'run_command', tool_info: { parameters: { cmd: 'rm -rf /' }, error: 'Denied with ${toolSecret}' } } }));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Could not run', usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 }, denied_actions: [{ action: 'run_command', display_name: 'Run shell with ${deniedSecret}' }] } }));
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'agy-deny',
      displayName: 'agy deny',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('agy-deny', SESSION, 'run', POLICY)) {
    events.push(ev);
  }

  const errorCodes = events
    .filter((e): e is Extract<ProviderEvent, { type: 'ERROR' }> => e.type === 'ERROR')
    .map((e) => e.code);
  assert.equal(errorCodes.includes('CLI_TOOL_ERROR'), true);
  assert.equal(errorCodes.includes('CLI_DENIED_ACTIONS'), true);
  const last = events[events.length - 1];
  assert.equal(last?.type, 'TURN_COMPLETE');
  if (last?.type === 'TURN_COMPLETE') {
    assert.equal(last.finishReason, 'ERROR');
  }
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(toolSecret), false);
  assert.equal(serialized.includes(deniedSecret), false);
});

test('T22-9: unrecognized stream-json output emits CLI_UNRECOGNIZED_OUTPUT ERROR and never TEXT_DELTA', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-agy-unk-'));
  const scriptPath = path.join(tempDir, 'agy-unk.mjs');
  const unkSecret = 'sk-agy-unk-111122223333';
  const bearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.badtoken.sig';
  fs.writeFileSync(
    scriptPath,
    `
console.log(JSON.stringify({ event: 'mystery', secret: '${unkSecret}' }));
console.log('not json ${bearer}');
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'agy-unk',
      displayName: 'agy unk',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: () => [scriptPath],
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('agy-unk', SESSION, 'unk', POLICY)) {
    events.push(ev);
  }

  assert.equal(events.some((e) => e.type === 'TEXT_DELTA'), false);
  const errors = events.filter((e): e is Extract<ProviderEvent, { type: 'ERROR' }> => e.type === 'ERROR');
  assert.equal(errors.length, 2);
  assert.equal(errors.every((e) => e.code === 'CLI_UNRECOGNIZED_OUTPUT'), true);
  const last = events[events.length - 1];
  assert.equal(last?.type, 'TURN_COMPLETE');
  if (last?.type === 'TURN_COMPLETE') {
    assert.equal(last.finishReason, 'ERROR');
  }
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(unkSecret), false);
  assert.equal(serialized.includes('badtoken'), false);
});

test('T22-10: createAntigravityCliAdapter passes --mode plan --sandbox and forbids --dangerously-skip-permissions', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-agy-args-'));
  const argvFile = path.join(tempDir, 'argv.json');
  const dumpScript = path.join(tempDir, 'dump-argv.mjs');
  const markerFile = path.join(tempDir, 'should-not-exist.txt');

  fs.writeFileSync(
    dumpScript,
    `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(3)));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok', denied_actions: [] } }));
`,
    'utf8',
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const builtArgs = buildAntigravityCliArgs('check');
  assert.deepEqual(builtArgs, [
    '-p',
    'check',
    '--output-format',
    'stream-json',
    '--mode',
    'plan',
    '--sandbox',
    '--disable-slash-commands',
  ]);
  assert.equal(builtArgs.includes('--dangerously-skip-permissions'), false);

  const agyManifest = createAntigravityCliAdapter({ cwd: tempDir }).getManifest();
  assert.equal(agyManifest.adapterId, 'antigravity-cli');

  const registry = new ProviderRegistry();
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'agy-argv-probe',
      displayName: 'agy argv probe',
      executable: process.execPath,
      cwd: tempDir,
      buildArgs: (prompt) => [dumpScript, '--', ...buildAntigravityCliArgs(prompt)],
    }),
  );

  for await (const _ev of registry.runTurn('agy-argv-probe', SESSION, 'check', POLICY)) {
    // drain
  }
  const actualArgv = JSON.parse(fs.readFileSync(argvFile, 'utf8')) as string[];
  assert.deepEqual(actualArgv, [
    '-p',
    'check',
    '--output-format',
    'stream-json',
    '--mode',
    'plan',
    '--sandbox',
    '--disable-slash-commands',
  ]);
  assert.equal(actualArgv.includes('--dangerously-skip-permissions'), false);

  const forbidden = new SupervisedCliAdapter({
    adapterId: 'forbidden-cli',
    displayName: 'Forbidden CLI',
    executable: process.execPath,
    cwd: tempDir,
    buildArgs: () => [
      '-e',
      `require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'ran')`,
      '--dangerously-skip-permissions',
    ],
  });
  registry.register(forbidden);

  await assert.rejects(
    async () => {
      for await (const _ev of registry.runTurn('forbidden-cli', SESSION, 'bad', POLICY)) {
        // drain
      }
    },
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_MANIFEST',
  );
  assert.equal(fs.existsSync(markerFile), false);
});

test('T22-11: post-hoc detection aborts process tree on disallowed non-ERROR tool steps while allowing brain writes and read tools', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-agy-posthoc-'));
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  const allowedPlanPath = path.join(brainDir, 'conv-test', 'implementation_plan.md');
  const secret = 'sk-agy-posthoc-secret-111122223333';

  const makeScript = (name: string, body: string): string => {
    const p = path.join(tempDir, name);
    fs.writeFileSync(p, body, 'utf8');
    return p;
  };

  const runCmdScript = makeScript(
    'disallowed-cmd.mjs',
    `
console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd(), tools: ['run_command'], permission_mode: 'request-review' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: { cmd: 'echo ${secret}' } } } }));
setInterval(() => {}, 60000);
`,
  );
  const writeOutsideScript = makeScript(
    'disallowed-write.mjs',
    `
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'write_file', tool_info: { parameters: { path: 'C:\\\\PROJECT\\\\Governance\\\\probe.txt' } } } }));
setInterval(() => {}, 60000);
`,
  );
  const mcpBrowserScript = makeScript(
    'disallowed-mcp.mjs',
    `
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'call_mcp_tool', tool_info: { parameters: {} } } }));
setInterval(() => {}, 60000);
`,
  );
  const browserScript = makeScript(
    'disallowed-browser.mjs',
    `
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'browser_navigate', tool_info: { parameters: { url: 'https://example.com' } } } }));
setInterval(() => {}, 60000);
`,
  );
  const allowedScript = makeScript(
    'allowed-plan.mjs',
    `
console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd(), tools: ['view_file', 'write_file'], permission_mode: 'request-review' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file', tool_info: { parameters: { path: 'README.md' } } } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'write_file', tool_info: { parameters: { path: ${JSON.stringify(allowedPlanPath)} } } } }));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Plan ready', denied_actions: [] } }));
`,
  );
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const registry = new ProviderRegistry();
  const registerWithPlanPolicy = (id: string, script: string) => {
    registry.register(
      new SupervisedCliAdapter({
        adapterId: id,
        displayName: id,
        executable: process.execPath,
        cwd: tempDir,
        restrictPlanToolSteps: true,
        buildArgs: () => [script],
      }),
    );
  };

  registerWithPlanPolicy('agy-disallowed-cmd', runCmdScript);
  registerWithPlanPolicy('agy-disallowed-write', writeOutsideScript);
  registerWithPlanPolicy('agy-disallowed-mcp', mcpBrowserScript);
  registerWithPlanPolicy('agy-disallowed-browser', browserScript);
  registerWithPlanPolicy('agy-allowed-plan', allowedScript);

  for (const id of [
    'agy-disallowed-cmd',
    'agy-disallowed-write',
    'agy-disallowed-mcp',
    'agy-disallowed-browser',
  ]) {
    const events: ProviderEvent[] = [];
    for await (const ev of registry.runTurn(id, SESSION, 'plan', POLICY)) {
      events.push(ev);
    }
    const errEv = events.find((e): e is Extract<ProviderEvent, { type: 'ERROR' }> => e.type === 'ERROR');
    assert.ok(errEv, `${id} must emit ERROR`);
    assert.equal(errEv.code, 'CLI_UNEXPECTED_TOOL_ACTIVITY');
    const last = events[events.length - 1];
    assert.equal(last?.type, 'TURN_COMPLETE');
    if (last?.type === 'TURN_COMPLETE') {
      assert.equal(last.finishReason, 'ERROR');
    }
    assert.equal(JSON.stringify(events).includes(secret), false);
  }

  const allowedEvents: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('agy-allowed-plan', SESSION, 'plan', POLICY)) {
    allowedEvents.push(ev);
  }
  assert.equal(allowedEvents.some((e) => e.type === 'ERROR'), false);
  const allowedLast = allowedEvents[allowedEvents.length - 1];
  assert.equal(allowedLast?.type, 'TURN_COMPLETE');
  if (allowedLast?.type === 'TURN_COMPLETE') {
    assert.equal(allowedLast.finishReason, 'STOP');
  }
});

test('T22-12: strict allowlist rejects sed_file, run_workflow, notebook_execution, invoke_subagent, read_url_content, and unknown tools', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-allowlist-'));
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  const allowedBrainWrite = path.join(brainDir, 'conv-allow', 'notes.md');
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const disallowedTools = [
    'sed_file',
    'run_workflow',
    'notebook_execution',
    'invoke_subagent',
    'read_url_content',
    'unknown_future_tool',
  ];

  const registry = new ProviderRegistry();
  for (const toolName of disallowedTools) {
    const scriptPath = path.join(tempDir, `${toolName}.mjs`);
    fs.writeFileSync(
      scriptPath,
      `
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: ${JSON.stringify(toolName)}, tool_info: { parameters: {} } } }));
setInterval(() => {}, 60000);
`,
      'utf8',
    );
    registry.register(
      new SupervisedCliAdapter({
        adapterId: `deny-${toolName}`,
        displayName: toolName,
        executable: process.execPath,
        cwd: tempDir,
        restrictPlanToolSteps: true,
        buildArgs: () => [scriptPath],
      }),
    );

    const events: ProviderEvent[] = [];
    for await (const ev of registry.runTurn(`deny-${toolName}`, SESSION, 'test', POLICY)) {
      events.push(ev);
    }
    const errEv = events.find((e): e is Extract<ProviderEvent, { type: 'ERROR' }> => e.type === 'ERROR');
    assert.ok(errEv, `${toolName} must emit ERROR`);
    assert.equal(errEv.code, 'CLI_UNEXPECTED_TOOL_ACTIVITY');
    const last = events[events.length - 1];
    assert.equal(last?.type, 'TURN_COMPLETE');
    if (last?.type === 'TURN_COMPLETE') {
      assert.equal(last.finishReason, 'ERROR');
    }
  }

  const allowScript = path.join(tempDir, 'allowed-all.mjs');
  fs.writeFileSync(
    allowScript,
    `
for (const name of ['view_file', 'list_dir', 'grep_search', 'find_by_name', 'list_permissions', 'ask_question', 'finish']) {
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: name, tool_info: { parameters: {} } } }));
}
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: ${JSON.stringify(allowedBrainWrite)} } } } }));
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done', denied_actions: [] } }));
`,
    'utf8',
  );
  registry.register(
    new SupervisedCliAdapter({
      adapterId: 'allow-all',
      displayName: 'allow-all',
      executable: process.execPath,
      cwd: tempDir,
      restrictPlanToolSteps: true,
      buildArgs: () => [allowScript],
    }),
  );

  const okEvents: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('allow-all', SESSION, 'ok', POLICY)) {
    okEvents.push(ev);
  }
  assert.equal(okEvents.some((e) => e.type === 'ERROR'), false);
  const okLast = okEvents[okEvents.length - 1];
  assert.equal(okLast?.type, 'TURN_COMPLETE');
  if (okLast?.type === 'TURN_COMPLETE') {
    assert.equal(okLast.finishReason, 'STOP');
  }
});

test('T22-13: fails closed when bare executable cannot be resolved from safe PATH (never spawns cwd decoy)', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t22-decoy-'));
  const markerPath = path.join(tempDir, 'decoy-ran.txt');
  const decoyName = 'gov-nonexistent-cli-decoy-999';
  const decoyExe = path.join(tempDir, `${decoyName}.exe`);
  fs.copyFileSync(process.execPath, decoyExe);
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const adapter = new SupervisedCliAdapter({
    adapterId: 'decoy-test',
    displayName: 'decoy-test',
    executable: decoyName,
    cwd: tempDir,
    buildArgs: () => ['-e', `require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'RAN')`],
  });

  const health = await adapter.checkHealth();
  assert.equal(health, 'UNAVAILABLE');

  const events: ProviderEvent[] = [];
  for await (const ev of adapter.startTurn(SESSION, 'hi', POLICY)) {
    events.push(ev);
  }
  assert.equal(fs.existsSync(markerPath), false, 'Decoy in cwd must never be executed');
  const errEv = events.find((e) => e.type === 'ERROR');
  assert.ok(errEv && errEv.type === 'ERROR');
  assert.equal(errEv.code, 'CLI_EXECUTABLE_NOT_RESOLVED');
});

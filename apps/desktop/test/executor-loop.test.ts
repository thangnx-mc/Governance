import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AuditAndEvidenceStore, resolveGitExecutable } from '@governance/core';
import { OpenAiCompatibleAdapter } from '@governance/providers';
import { FakeProviderAdapter } from '@governance/providers/testing';
import { DesktopStore } from '../src/core-worker/desktop-store.ts';
import { ExecutionGateway } from '../src/core-worker/execution-gateway.ts';
import { EXECUTOR_ALLOWED_TOOLS, ExecutorLoop } from '../src/core-worker/executor-loop.ts';

function setupEnv(prefix: string) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(tempRoot, 'data');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'sample-app');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'hello.txt'), 'before\n', 'utf8');

  const store = new DesktopStore(dataDir);
  store.setProjectsRootDir(projectsRoot);
  const tree = store.getWorkspaceTree();
  const project = tree.projects[0]!;
  const session = store.createRootSession({
    projectId: project.projectId,
    title: 'Executor T42',
    role: 'EXECUTOR',
  });
  store.updateProjectPolicy({
    projectId: project.projectId,
    permissionMode: 'AUTO',
    allowRules: ['git --version'],
    askRules: [],
    denyRules: [],
  });
  const gateway = new ExecutionGateway(store);
  const audit = new AuditAndEvidenceStore(dataDir);
  const loop = new ExecutorLoop({ store, gateway, audit });
  return { tempRoot, dataDir, projDir, store, project, session, gateway, audit, loop };
}

test('T42-1: OpenAI-compatible loopback (Ollama-style without API key) completes code-edit task via ExecutionGateway with evidence', async (t) => {
  const env = setupEnv('gov-t42-ollama-');
  let reqCount = 0;
  let sawAuthHeader = false;
  let sawToolsPayload = false;
  let sawUntrustedFrame = false;

  const server = http.createServer((req, res) => {
    if (req.headers.authorization) sawAuthHeader = true;
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages?: Array<{ content: string }> };
      if (Array.isArray(parsed.tools)) {
        sawToolsPayload = true;
        const toolNames = parsed.tools.map((x) => x.function.name);
        assert.deepEqual(toolNames, [...EXECUTOR_ALLOWED_TOOLS]);
      }
      if (parsed.messages?.some((m) => m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="read_file"]'))) {
        sawUntrustedFrame = true;
      }

      reqCount++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (deltaObj: Record<string, unknown>, finishReason: string | null = null) => {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: deltaObj, finish_reason: finishReason }],
          })}\n\n`,
        );
      };
      if (reqCount === 1) {
        emit({
          tool_calls: [
            { index: 0, id: 'tc1', function: { name: 'read_file', arguments: JSON.stringify({ relativePath: 'hello.txt' }) } },
          ],
        });
        emit({}, 'tool_calls');
      } else if (reqCount === 2) {
        emit({
          tool_calls: [
            { index: 0, id: 'tc2', function: { name: 'write_file', arguments: JSON.stringify({ relativePath: 'hello.txt', content: 'after\n' }) } },
            { index: 1, id: 'tc3', function: { name: 'run_command', arguments: JSON.stringify({ executable: resolveGitExecutable(), args: ['--version'] }) } },
          ],
        });
        emit({}, 'tool_calls');
      } else {
        emit({ content: 'Edited hello.txt and ran verification.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    env.gateway.closeAll();
    env.store.close();
    fs.rmSync(env.tempRoot, { recursive: true, force: true });
  });

  const adapter = new OpenAiCompatibleAdapter({
    adapterId: 'ollama-loopback',
    displayName: 'Ollama Loopback',
    baseUrl: `http://127.0.0.1:${addr.port}`,
    defaultModel: 'qwen2.5-coder:7b',
    allowNoAuthOnLoopback: true,
  });

  const report = await env.loop.runTask(
    {
      taskId: 'task-1',
      projectId: env.project.projectId,
      sessionId: env.session.sessionId,
      goal: 'Update hello.txt and verify',
    },
    adapter,
  );

  assert.equal(report.status, 'COMPLETED');
  assert.equal(sawAuthHeader, false);
  assert.equal(sawToolsPayload, true);
  assert.equal(sawUntrustedFrame, true);
  assert.equal(fs.readFileSync(path.join(env.projDir, 'hello.txt'), 'utf8'), 'after\n');
  const ev = env.audit.getEvidence(report.evidenceId);
  assert.ok(ev, 'Expected persisted EvidenceRecord');
});

test('T42-2: Forbidden tools (terminal-create, terminal-write, approval, policy, reset-kill-switch) are rejected', async (t) => {
  const env = setupEnv('gov-t42-forbidden-');
  t.after(() => {
    env.gateway.closeAll();
    env.store.close();
    fs.rmSync(env.tempRoot, { recursive: true, force: true });
  });

  const adapter = new FakeProviderAdapter({
    adapterId: 'fake-forbidden',
    displayName: 'Fake Forbidden',
    onTurn: async function* () {
      yield {
        type: 'TOOL_INTENT',
        toolCallId: 'tc_bad',
        toolName: 'terminal-create',
        arguments: { projectId: env.project.projectId },
        timestampUtc: new Date().toISOString(),
      };
      yield { type: 'TURN_COMPLETE', finishReason: 'TOOL_CALLS', timestampUtc: new Date().toISOString() };
    },
  });

  const report = await env.loop.runTask(
    {
      taskId: 'task-bad-tool',
      projectId: env.project.projectId,
      sessionId: env.session.sessionId,
      goal: 'Try forbidden tool',
      maxIterations: 4,
    },
    adapter,
  );

  assert.equal(report.status, 'BLOCKED');
  assert.equal(report.reason, 'REPEATED_FAILURE_LIMIT');
  assert.equal(report.toolCalls.every((c) => c.code === 'TOOL_NOT_ALLOWED'), true);
});

test('T42-3: Failing the same action twice produces BLOCKED; bounds & Kill Switch abort loop', async (t) => {
  const env = setupEnv('gov-t42-limits-');
  t.after(() => {
    env.gateway.closeAll();
    env.store.close();
    fs.rmSync(env.tempRoot, { recursive: true, force: true });
  });

  const repeatFailAdapter = new FakeProviderAdapter({
    adapterId: 'fake-fail2',
    displayName: 'Fake Fail 2',
    onTurn: async function* () {
      yield {
        type: 'TOOL_INTENT',
        toolCallId: 'tc_miss',
        toolName: 'read_file',
        arguments: { relativePath: 'does-not-exist.txt' },
        timestampUtc: new Date().toISOString(),
      };
      yield { type: 'TURN_COMPLETE', finishReason: 'TOOL_CALLS', timestampUtc: new Date().toISOString() };
    },
  });

  const blockedReport = await env.loop.runTask(
    {
      taskId: 'task-fail2',
      projectId: env.project.projectId,
      sessionId: env.session.sessionId,
      goal: 'Read missing file',
      maxIterations: 5,
    },
    repeatFailAdapter,
  );
  assert.equal(blockedReport.status, 'BLOCKED');
  assert.equal(blockedReport.reason, 'REPEATED_FAILURE_LIMIT');
  assert.equal(blockedReport.iterations, 2);

  // Kill Switch aborts active loop
  const slowAdapter = new FakeProviderAdapter({
    adapterId: 'fake-slow',
    displayName: 'Fake Slow',
    onTurn: async function* (_ctx, _prompt, _policy, signal) {
      setTimeout(() => env.gateway.activateKillSwitch('T42_KILL_TEST'), 50);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      yield { type: 'TURN_COMPLETE', finishReason: 'CANCELLED', timestampUtc: new Date().toISOString() };
    },
  });

  const killedReport = await env.loop.runTask(
    {
      taskId: 'task-kill',
      projectId: env.project.projectId,
      sessionId: env.session.sessionId,
      goal: 'Slow task killed by Owner',
    },
    slowAdapter,
  );
  assert.equal(killedReport.status, 'CANCELLED');
  assert.equal(killedReport.reason, 'KILL_SWITCH_ACTIVE');
});

test('T42-4: Non-loopback OpenAI-compatible without API key fails closed as MISCONFIGURED', async () => {
  const adapter = new OpenAiCompatibleAdapter({
    adapterId: 'remote-nokey',
    displayName: 'Remote No Key',
    baseUrl: 'https://api.example.com',
    defaultModel: 'gpt-4o',
    allowNoAuthOnLoopback: true,
  });
  assert.equal(await adapter.checkHealth(), 'MISCONFIGURED');
});

test('T80-1: ExecutorLoop preserves original goal, all tool_calls, and tool results in history even when model returns no text', async (t) => {
  const env = setupEnv('gov-t80-history-');
  const capturedRequests: Array<{ messages: Array<{ role: string; content: string }> }> = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
      capturedRequests.push(parsed);
      const turn = capturedRequests.length;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (deltaObj: Record<string, unknown>, finishReason: string | null = null) => {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: deltaObj, finish_reason: finishReason }],
          })}\n\n`,
        );
      };
      if (turn === 1) {
        // Pure tool_calls with NO content text
        emit({
          tool_calls: [
            { index: 0, id: 'tc_1', function: { name: 'read_file', arguments: JSON.stringify({ relativePath: 'hello.txt' }) } },
          ],
        });
        emit({}, 'tool_calls');
      } else if (turn === 2) {
        // Pure tool_calls with NO content text
        emit({
          tool_calls: [
            { index: 0, id: 'tc_2', function: { name: 'write_file', arguments: JSON.stringify({ relativePath: 'hello.txt', content: 't80-after\n' }) } },
          ],
        });
        emit({}, 'tool_calls');
      } else {
        emit({ content: 'Done after tool-only turns.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    env.gateway.closeAll();
    env.store.close();
    fs.rmSync(env.tempRoot, { recursive: true, force: true });
  });

  const adapter = new OpenAiCompatibleAdapter({
    adapterId: 't80-loopback',
    displayName: 'T80 Loopback',
    baseUrl: `http://127.0.0.1:${addr.port}`,
    defaultModel: 'qwen2.5-coder:3b',
    allowNoAuthOnLoopback: true,
  });

  const report = await env.loop.runTask(
    {
      taskId: 'task-t80',
      projectId: env.project.projectId,
      sessionId: env.session.sessionId,
      goal: 'UNIQUE_GOAL_T80_PRESERVE_ME',
    },
    adapter,
  );

  assert.equal(report.status, 'COMPLETED');
  assert.equal(capturedRequests.length, 3);
  const lastMessages = capturedRequests[2]!.messages.map((m) => `${m.role}:${m.content}`).join('\n');
  assert.ok(lastMessages.includes('UNIQUE_GOAL_T80_PRESERVE_ME'), 'Final request must retain original goal');
  assert.ok(lastMessages.includes('read_file'), 'Final request must retain turn 1 tool call');
  assert.ok(lastMessages.includes('[UNTRUSTED_TOOL_OUTPUT tool="read_file"]'), 'Final request must retain turn 1 tool result');
  assert.ok(lastMessages.includes('write_file'), 'Final request must retain turn 2 tool call');
  assert.ok(lastMessages.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'), 'Final request must retain turn 2 tool result');
});

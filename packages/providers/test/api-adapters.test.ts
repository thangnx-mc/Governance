import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { writeSecretDpapiFile } from '@governance/core';
import {
  AnthropicApiAdapter,
  OpenAiCompatibleAdapter,
  ProviderRegistry,
  type ProviderEvent,
} from '../src/index.ts';

const SESSION = {
  sessionId: 'sess_t21',
  workspaceId: 'ws_t21',
};

const POLICY = {
  permissionMode: 'AUTO' as const,
};

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startLoopbackServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test('T21-1: OpenAiCompatibleAdapter loads key from DPAPI and streams TEXT_DELTA, TOOL_INTENT, USAGE, TURN_COMPLETE', async (t) => {
  const tempDir = createTempDir('gov-t21-oai-');
  const secretPath = path.join(tempDir, 'openai.dpapi.json');
  const fakeKey = 'sk-test-openai-loopback-99999';
  writeSecretDpapiFile(secretPath, fakeKey);

  let seenAuth = '';
  const server = await startLoopbackServer((req, res) => {
    seenAuth = String(req.headers.authorization ?? '');
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"World"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_doc","arguments":"{\\"path\\":"}}]}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n');
      res.write('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const registry = new ProviderRegistry();
  const adapter = new OpenAiCompatibleAdapter({
    adapterId: 'openai-loopback',
    displayName: 'OpenAI Loopback',
    baseUrl: server.url,
    defaultModel: 'gpt-loopback',
    apiKeySecretPath: secretPath,
  });
  registry.register(adapter);

  assert.equal(await registry.checkHealth('openai-loopback'), 'READY');
  assert.equal(seenAuth, `Bearer ${fakeKey}`);

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('openai-loopback', SESSION, 'hi', POLICY)) {
    events.push(ev);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['TEXT_DELTA', 'TEXT_DELTA', 'TOOL_INTENT', 'USAGE', 'TURN_COMPLETE'],
  );
  const toolEv = events[2];
  assert.equal(toolEv?.type, 'TOOL_INTENT');
  if (toolEv?.type === 'TOOL_INTENT') {
    assert.deepEqual(toolEv.arguments, { path: 'README.md' });
  }
  const doneEv = events[4];
  assert.equal(doneEv?.type, 'TURN_COMPLETE');
  if (doneEv?.type === 'TURN_COMPLETE') {
    assert.equal(doneEv.finishReason, 'TOOL_CALLS');
  }
});

test('T21-2: AnthropicApiAdapter loads key from DPAPI and streams TEXT_DELTA, TOOL_INTENT, USAGE, TURN_COMPLETE', async (t) => {
  const tempDir = createTempDir('gov-t21-ant-');
  const secretPath = path.join(tempDir, 'anthropic.dpapi.json');
  const fakeKey = 'sk-ant-test-loopback-88888';
  writeSecretDpapiFile(secretPath, fakeKey);

  let seenKey = '';
  const server = await startLoopbackServer((req, res) => {
    seenKey = String(req.headers['x-api-key'] ?? '');
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
      return;
    }
    if (req.url === '/v1/messages') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":15}}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi there"}}\n\n');
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"list_docs"}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"root\\":\\"docs\\"}"}}\n\n');
      res.write('event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n');
      res.write('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}\n\n');
      res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const registry = new ProviderRegistry();
  const adapter = new AnthropicApiAdapter({
    adapterId: 'anthropic-loopback',
    displayName: 'Anthropic Loopback',
    baseUrl: server.url,
    defaultModel: 'claude-loopback',
    apiKeySecretPath: secretPath,
  });
  registry.register(adapter);

  assert.equal(await registry.checkHealth('anthropic-loopback'), 'READY');
  assert.equal(seenKey, fakeKey);

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('anthropic-loopback', SESSION, 'hi', POLICY)) {
    events.push(ev);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['TEXT_DELTA', 'TOOL_INTENT', 'USAGE', 'TURN_COMPLETE'],
  );
  const usageEv = events[2];
  assert.equal(usageEv?.type, 'USAGE');
  if (usageEv?.type === 'USAGE') {
    assert.equal(usageEv.totalTokens, 24);
  }
});

test('T21-3: API key never leaks in error events or logs when server echoes key in 401 body', async (t) => {
  const tempDir = createTempDir('gov-t21-leak-');
  const secretPath = path.join(tempDir, 'leak.dpapi.json');
  const secretKey = 'sk-super-secret-do-not-leak-77777';
  writeSecretDpapiFile(secretPath, secretKey);

  const server = await startLoopbackServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Invalid key provided: ${secretKey}` } }));
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const logs: string[] = [];
  const registry = new ProviderRegistry();
  registry.register(
    new OpenAiCompatibleAdapter({
      adapterId: 'openai-401',
      displayName: 'OpenAI 401',
      baseUrl: server.url,
      defaultModel: 'gpt-test',
      apiKeySecretPath: secretPath,
      logger: (line) => logs.push(line),
    }),
  );

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('openai-401', SESSION, 'hello', POLICY)) {
    events.push(ev);
  }

  assert.equal(events[0]?.type, 'ERROR');
  assert.equal(events[1]?.type, 'TURN_COMPLETE');
  const serializedEvents = JSON.stringify(events);
  const serializedLogs = logs.join('\n');
  assert.equal(serializedEvents.includes(secretKey), false);
  assert.equal(serializedLogs.includes(secretKey), false);
});

test('T21-4: Missing DPAPI secret fails closed as MISCONFIGURED without HTTP requests', async (t) => {
  const tempDir = createTempDir('gov-t21-missing-');
  let requestsSeen = 0;
  const server = await startLoopbackServer((_req, res) => {
    requestsSeen += 1;
    res.writeHead(200).end();
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const registry = new ProviderRegistry();
  registry.register(
    new OpenAiCompatibleAdapter({
      adapterId: 'missing-secret',
      displayName: 'Missing Secret',
      baseUrl: server.url,
      defaultModel: 'gpt-test',
      apiKeySecretPath: path.join(tempDir, 'nonexistent.dpapi.json'),
    }),
  );

  assert.equal(await registry.checkHealth('missing-secret'), 'MISCONFIGURED');
  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('missing-secret', SESSION, 'hi', POLICY)) {
    events.push(ev);
  }
  assert.equal(requestsSeen, 0);
  assert.equal(events[0]?.type, 'ERROR');
  assert.equal(events[1]?.type, 'TURN_COMPLETE');
});

test('T21-5: AbortController cancels SSE stream mid-flight and emits TURN_COMPLETE CANCELLED', async (t) => {
  const tempDir = createTempDir('gov-t21-abort-');
  const secretPath = path.join(tempDir, 'abort.dpapi.json');
  writeSecretDpapiFile(secretPath, 'sk-abort-test-12345');

  const server = await startLoopbackServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"part-1"}}]}\n\n');
      const timer = setInterval(() => {
        res.write('data: {"choices":[{"delta":{"content":"part-n"}}]}\n\n');
      }, 40);
      req.on('close', () => clearInterval(timer));
      return;
    }
    res.writeHead(404).end();
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const registry = new ProviderRegistry();
  registry.register(
    new OpenAiCompatibleAdapter({
      adapterId: 'openai-abort',
      displayName: 'OpenAI Abort',
      baseUrl: server.url,
      defaultModel: 'gpt-test',
      apiKeySecretPath: secretPath,
    }),
  );

  const controller = new AbortController();
  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('openai-abort', SESSION, 'stream', POLICY, controller.signal)) {
    events.push(ev);
    if (ev.type === 'TEXT_DELTA') {
      controller.abort();
    }
  }

  assert.equal(events[0]?.type, 'TEXT_DELTA');
  assert.equal(events[events.length - 1]?.type, 'TURN_COMPLETE');
  const last = events[events.length - 1];
  if (last?.type === 'TURN_COMPLETE') {
    assert.equal(last.finishReason, 'CANCELLED');
  }
});

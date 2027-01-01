import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeSecretDpapiFile } from '@governance/core';
import {
  OpenAiCompatibleAdapter,
  formatProviderHttpErrorVi,
  resolveOpenAiEndpointUrl,
} from '../src/api-adapters.ts';

test('T76-1: resolveOpenAiEndpointUrl does not double-append /v1 for /v1beta/openai', () => {
  assert.equal(
    resolveOpenAiEndpointUrl('https://generativelanguage.googleapis.com/v1beta/openai/', undefined, '/models'),
    'https://generativelanguage.googleapis.com/v1beta/openai/models',
  );
  assert.equal(
    resolveOpenAiEndpointUrl('https://generativelanguage.googleapis.com/v1beta/openai', undefined, '/chat/completions'),
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  );
  assert.equal(
    resolveOpenAiEndpointUrl('http://127.0.0.1:11434', undefined, '/models'),
    'http://127.0.0.1:11434/v1/models',
  );
  assert.equal(
    resolveOpenAiEndpointUrl('http://127.0.0.1:11434/', undefined, '/chat/completions'),
    'http://127.0.0.1:11434/v1/chat/completions',
  );
});

test('T76-2: formatProviderHttpErrorVi formats 401, 403, 429 rate-limit and quota in Vietnamese', () => {
  const err401 = formatProviderHttpErrorVi(401, 'Invalid API key', 'Google Gemini');
  assert.equal(err401.code, 'HTTP_401');
  assert.equal(err401.retryable, false);
  assert.match(err401.message, /API key không hợp lệ/i);

  const errQuota = formatProviderHttpErrorVi(429, 'RESOURCE_EXHAUSTED: insufficient_quota', 'Google Gemini');
  assert.equal(errQuota.code, 'HTTP_429');
  assert.match(errQuota.message, /hết hạn mức/i);

  const errRate = formatProviderHttpErrorVi(429, 'Too many requests', 'Google Gemini');
  assert.equal(errRate.code, 'HTTP_429');
  assert.match(errRate.message, /Quá giới hạn tốc độ/i);
});

test('T76-3: OpenAiCompatibleAdapter listModels, 429 bounded retry, 401 redaction, and streaming against /v1beta/openai', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t76-prov-'));
  const secretPath = path.join(tmpDir, 'gemini.dpapi.json');
  const secretValue = 'AIzaSyTestSecretKey1234567890';
  writeSecretDpapiFile(secretPath, secretValue);

  let mode: 'ok' | 'retry429_then_ok' | 'always429' | '401' = 'ok';
  let chatAttempts = 0;
  const seenPaths: string[] = [];

  const server = http.createServer((req, res) => {
    seenPaths.push(`${req.method} ${req.url}`);
    if (req.url === '/v1beta/openai/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'models/gemini-2.5-flash' },
            { id: 'models/gemini-2.5-pro' },
            { id: 'gemini-2.0-flash' },
          ],
        }),
      );
      return;
    }

    if (req.url === '/v1beta/openai/chat/completions' && req.method === 'POST') {
      chatAttempts += 1;
      if (mode === '401') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Invalid key: ${secretValue}` } }));
        return;
      }
      if (mode === 'always429' || (mode === 'retry429_then_ok' && chatAttempts < 3)) {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '0',
        });
        res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Xin chào từ Gemini' }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/v1beta/openai`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const adapter = new OpenAiCompatibleAdapter({
    adapterId: 'gemini',
    displayName: 'Google Gemini',
    baseUrl,
    defaultModel: 'gemini-2.5-flash',
    apiKeySecretPath: secretPath,
    maxRetries: 2,
    retryBaseDelayMs: 10,
    maxRetryDelayMs: 50,
  });

  // 1. listModels hits /v1beta/openai/models (no double /v1) and strips models/
  const listRes = await adapter.listModels();
  assert.equal(listRes.ok, true);
  if (listRes.ok) {
    assert.deepEqual(listRes.models, ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro']);
  }
  assert.ok(seenPaths.includes('GET /v1beta/openai/models'));
  assert.ok(!seenPaths.some((p) => p.includes('/v1/models')));

  // 2. 429 retry succeeds on 3rd attempt
  mode = 'retry429_then_ok';
  chatAttempts = 0;
  const eventsOk: Array<{ type: string; delta?: string; totalTokens?: number }> = [];
  for await (const ev of adapter.startTurn(
    { sessionId: 's1', workspaceId: 'w1', modelId: 'gemini-2.5-flash' },
    'hello',
    { permissionMode: 'AUTO' },
  )) {
    eventsOk.push(ev as { type: string; delta?: string; totalTokens?: number });
  }
  assert.equal(chatAttempts, 3);
  assert.ok(eventsOk.some((e) => e.type === 'TEXT_DELTA' && e.delta === 'Xin chào từ Gemini'));
  assert.ok(eventsOk.some((e) => e.type === 'USAGE' && e.totalTokens === 17));
  assert.ok(seenPaths.includes('POST /v1beta/openai/chat/completions'));

  // 3. Exhausted 429 returns Vietnamese error
  mode = 'always429';
  chatAttempts = 0;
  const events429: Array<{ type: string; code?: string; message?: string }> = [];
  for await (const ev of adapter.startTurn(
    { sessionId: 's1', workspaceId: 'w1', modelId: 'gemini-2.5-flash' },
    'hello',
    { permissionMode: 'AUTO' },
  )) {
    events429.push(ev as { type: string; code?: string; message?: string });
  }
  assert.equal(chatAttempts, 3); // 1 initial + 2 retries
  const errEv429 = events429.find((e) => e.type === 'ERROR');
  assert.ok(errEv429);
  assert.equal(errEv429.code, 'HTTP_429');
  assert.match(errEv429.message ?? '', /Quá giới hạn tốc độ/);

  // 4. 401 returns Vietnamese error and never leaks secret
  mode = '401';
  const events401: Array<{ type: string; code?: string; message?: string }> = [];
  for await (const ev of adapter.startTurn(
    { sessionId: 's1', workspaceId: 'w1', modelId: 'gemini-2.5-flash' },
    'hello',
    { permissionMode: 'AUTO' },
  )) {
    events401.push(ev as { type: string; code?: string; message?: string });
  }
  const errEv401 = events401.find((e) => e.type === 'ERROR');
  assert.ok(errEv401);
  assert.equal(errEv401.code, 'HTTP_401');
  assert.match(errEv401.message ?? '', /API key không hợp lệ/);
  assert.ok(!(errEv401.message ?? '').includes(secretValue));
});

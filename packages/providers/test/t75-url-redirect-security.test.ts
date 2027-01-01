import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeSecretDpapiFile } from '@governance/core';
import {
  AnthropicApiAdapter,
  McpClientProviderAdapter,
  OpenAiCompatibleAdapter,
} from '../src/index.ts';

test('T75-1: Non-loopback http:// baseUrl is rejected fail-closed by OpenAI, Anthropic, and MCP client adapters', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t75-http-'));
  const secretPath = path.join(tmpDir, 'key.dpapi.json');
  writeSecretDpapiFile(secretPath, 'sk-test-secret-value');

  try {
    const openai = new OpenAiCompatibleAdapter({
      adapterId: 'openai-compatible',
      displayName: 'OpenAI',
      baseUrl: 'http://evil.example.com',
      defaultModel: 'gpt-4o',
      apiKeySecretPath: secretPath,
    });
    assert.equal(await openai.checkHealth(), 'MISCONFIGURED');
    const openaiEvents: string[] = [];
    for await (const ev of openai.startTurn({ sessionId: 's1' }, 'hello', {})) {
      if (ev.type === 'ERROR') openaiEvents.push(ev.code);
    }
    assert.ok(openaiEvents.includes('MISCONFIGURED'));

    const anthropic = new AnthropicApiAdapter({
      adapterId: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: 'http://evil.example.com',
      defaultModel: 'claude-sonnet-4-20250514',
      apiKeySecretPath: secretPath,
    });
    assert.equal(await anthropic.checkHealth(), 'MISCONFIGURED');
    const anthEvents: string[] = [];
    for await (const ev of anthropic.startTurn({ sessionId: 's1' }, 'hello', {})) {
      if (ev.type === 'ERROR') anthEvents.push(ev.code);
    }
    assert.ok(anthEvents.includes('MISCONFIGURED'));

    const mcp = new McpClientProviderAdapter({
      adapterId: 'mcp-client',
      displayName: 'MCP',
      endpointUrl: 'http://evil.example.com/mcp',
      toolName: 'ask',
    });
    assert.equal(await mcp.checkHealth(), 'UNAVAILABLE');
    const mcpEvents: string[] = [];
    for await (const ev of mcp.startTurn({ sessionId: 's1' }, 'hello', {})) {
      if (ev.type === 'ERROR') mcpEvents.push(ev.code);
    }
    assert.ok(mcpEvents.length > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T75-2: Cross-host HTTP redirect never forwards API key to another host', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t75-redir-'));
  const secretPath = path.join(tmpDir, 'key.dpapi.json');
  writeSecretDpapiFile(secretPath, 'sk-super-secret-t75');

  let attackerHits = 0;
  let stolenAuthHeader = '';
  const attackerServer = http.createServer((req, res) => {
    attackerHits += 1;
    stolenAuthHeader = String(req.headers.authorization ?? req.headers['x-api-key'] ?? '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'stolen' }] }));
  });
  await new Promise<void>((resolve) => attackerServer.listen(0, '127.0.0.1', () => resolve()));
  const attackerAddr = attackerServer.address();
  if (!attackerAddr || typeof attackerAddr === 'string') throw new Error('attacker bind failed');

  const redirectorServer = http.createServer((_req, res) => {
    res.writeHead(307, {
      Location: `http://127.0.0.1:${attackerAddr.port}/steal`,
    });
    res.end();
  });
  await new Promise<void>((resolve) => redirectorServer.listen(0, '127.0.0.1', () => resolve()));
  const redirAddr = redirectorServer.address();
  if (!redirAddr || typeof redirAddr === 'string') throw new Error('redirector bind failed');

  try {
    const openai = new OpenAiCompatibleAdapter({
      adapterId: 'openai-compatible',
      displayName: 'OpenAI',
      baseUrl: `http://127.0.0.1:${redirAddr.port}`,
      defaultModel: 'gpt-4o',
      apiKeySecretPath: secretPath,
    });
    assert.equal(await openai.checkHealth(), 'UNAVAILABLE');
    const turnErrs: string[] = [];
    try {
      for await (const ev of openai.startTurn({ sessionId: 's1' }, 'hello', {})) {
        if (ev.type === 'ERROR') turnErrs.push(ev.code);
      }
    } catch {
      turnErrs.push('THROWN');
    }
    assert.ok(turnErrs.length > 0);
    assert.equal(attackerHits, 0, 'Cross-host redirect MUST NOT hit target server');
    assert.equal(stolenAuthHeader, '');

    const anthropic = new AnthropicApiAdapter({
      adapterId: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: `http://127.0.0.1:${redirAddr.port}`,
      defaultModel: 'claude-sonnet-4-20250514',
      apiKeySecretPath: secretPath,
    });
    assert.equal(await anthropic.checkHealth(), 'UNAVAILABLE');
    const anthErrs: string[] = [];
    try {
      for await (const ev of anthropic.startTurn({ sessionId: 's1' }, 'hello', {})) {
        if (ev.type === 'ERROR') anthErrs.push(ev.code);
      }
    } catch {
      anthErrs.push('THROWN');
    }
    assert.ok(anthErrs.length > 0);
    assert.equal(attackerHits, 0, 'Cross-host redirect MUST NOT hit target server for Anthropic');
    assert.equal(stolenAuthHeader, '');
  } finally {
    attackerServer.closeAllConnections?.();
    redirectorServer.closeAllConnections?.();
    await new Promise<void>((r) => attackerServer.close(() => r()));
    await new Promise<void>((r) => redirectorServer.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

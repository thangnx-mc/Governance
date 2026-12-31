import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createOAuthPairingCode } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import {
  computeS256Challenge,
  createGovernanceHttpMcpServer,
  ensureBridgeSecret,
  ModeABroker,
  verifyBridgeRequest,
  writeBridgeDescriptor,
} from '../src/index.ts';

async function getAccessToken(baseUrl: string, dataDir: string, scope: string): Promise<string> {
  const regRes = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Mode A Broker Test',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    }),
  });
  const reg = (await regRes.json()) as { client_id: string };
  const verifier = crypto.randomBytes(32).toString('base64url');
  const pairing = createOAuthPairingCode(
    { dataDir },
    { stdinIsTty: true, stdoutIsTty: true },
  );
  const authRes = await fetch(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
    body: new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      code_challenge: computeS256Challenge(verifier),
      code_challenge_method: 'S256',
      scope,
      resource: baseUrl,
      pairing_code: pairing.pairingCode,
    }),
  });
  const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const tokRes = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: reg.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      code_verifier: verifier,
      resource: baseUrl,
    }),
  });
  const tok = (await tokRes.json()) as { access_token: string };
  return tok.access_token;
}

async function callMcpTool(
  baseUrl: string,
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

function parseToolPayload(mcpResponse: Record<string, unknown>): Record<string, unknown> {
  const result = mcpResponse.result as { content: Array<{ text: string }> };
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

test('T15: Mode A SQLite WAL broker fails closed APP_OFFLINE, enforces scopes, handles simulated App round-trip, deduplicates idempotencyKey, and expires ttlMs', async (t) => {
  const dir = createIsolatedTestDir(t, 't15-mode-a-broker');
  const dataDir = path.join(dir, 'data');
  const httpServer = await createGovernanceHttpMcpServer({ dataDir });
  try {

  const readToken = await getAccessToken(httpServer.baseUrl, dataDir, 'mcp:read');
  const appWriteToken = await getAccessToken(httpServer.baseUrl, dataDir, 'mcp:read mcp:app:write');

  // 1. No App registered -> APP_OFFLINE fail-closed
  const offlineWork = await callMcpTool(httpServer.baseUrl, appWriteToken, 1, 'submit_work_request', {
    workspaceId: 'ws-alpha',
    title: 'Implement feature X',
    description: 'Build feature X cleanly',
  });
  assert.equal(offlineWork.status, 200);
  const offlineWorkPayload = parseToolPayload(offlineWork.json);
  assert.equal(offlineWorkPayload.ok, false);
  assert.equal(offlineWorkPayload.code, 'APP_OFFLINE');

  const offlineChange = await callMcpTool(httpServer.baseUrl, appWriteToken, 2, 'apply_app_code_change', {
    workspaceId: 'ws-alpha',
    summary: 'Update file',
    files: [{ path: 'src/app.ts', content: 'export const x = 1;\n' }],
  });
  assert.equal(offlineChange.status, 200);
  const offlineChangePayload = parseToolPayload(offlineChange.json);
  assert.equal(offlineChangePayload.ok, false);
  assert.equal(offlineChangePayload.code, 'APP_OFFLINE');

  // 2. Scope enforcement -> 403 insufficient_scope with mcp:read only
  const forbiddenWork = await callMcpTool(httpServer.baseUrl, readToken, 3, 'submit_work_request', {
    workspaceId: 'ws-alpha',
    title: 'No write scope',
    description: 'Should fail 403',
  });
  assert.equal(forbiddenWork.status, 403);
  assert.equal(forbiddenWork.json.error, 'insufficient_scope');

  const forbiddenChange = await callMcpTool(httpServer.baseUrl, readToken, 4, 'apply_app_code_change', {
    workspaceId: 'ws-alpha',
    summary: 'No write scope',
    files: [{ path: 'src/app.ts', content: 'export const y = 2;\n' }],
  });
  assert.equal(forbiddenChange.status, 403);
  assert.equal(forbiddenChange.json.error, 'insufficient_scope');

  // 3. Simulated App round-trip
  let handlerCalls = 0;
  httpServer.broker.registerAppHandler(async (req) => {
    handlerCalls += 1;
    return {
      ok: true,
      result: { handledType: req.type, workspaceId: req.workspaceId },
      evidenceId: `ev-app-${handlerCalls}`,
    };
  });

  const workRes = await callMcpTool(httpServer.baseUrl, appWriteToken, 5, 'submit_work_request', {
    workspaceId: 'ws-alpha',
    title: 'Build dashboard',
    description: 'Create dashboard view',
    idempotencyKey: 'idem-work-1',
    correlationId: 'corr-1',
  });
  assert.equal(workRes.status, 200);
  const workPayload = parseToolPayload(workRes.json);
  assert.equal(workPayload.ok, true);
  assert.equal(workPayload.status, 'COMPLETED');
  assert.equal(workPayload.requestType, 'WORK_REQUEST');
  assert.equal(workPayload.evidenceId, 'ev-app-1');
  assert.ok(typeof workPayload.enqueuedAtUtc === 'string');
  assert.ok(typeof workPayload.claimedAtUtc === 'string');
  assert.ok(typeof workPayload.completedAtUtc === 'string');
  assert.ok(typeof workPayload.respondedAtUtc === 'string');

  const changeRes = await callMcpTool(httpServer.baseUrl, appWriteToken, 6, 'apply_app_code_change', {
    workspaceId: 'ws-alpha',
    summary: 'Apply patch to app.ts',
    files: [{ path: 'src/app.ts', content: 'export const ok = true;\n' }],
    correlationId: 'corr-2',
  });
  assert.equal(changeRes.status, 200);
  const changePayload = parseToolPayload(changeRes.json);
  assert.equal(changePayload.ok, true);
  assert.equal(changePayload.status, 'COMPLETED');
  assert.equal(changePayload.requestType, 'APP_CODE_CHANGE');
  assert.equal(changePayload.evidenceId, 'ev-app-2');
  assert.equal(handlerCalls, 2);

  // Verify get_execution_status with mcp:read returns persisted SQLite WAL record
  assert.equal(fs.existsSync(path.join(dataDir, 'mcp-broker.db')), true);
  const statusRes = await callMcpTool(httpServer.baseUrl, readToken, 7, 'get_execution_status', {
    requestId: String(workPayload.requestId),
  });
  assert.equal(statusRes.status, 200);
  const statusPayload = parseToolPayload(statusRes.json);
  assert.equal(statusPayload.ok, true);
  assert.equal(statusPayload.requestId, workPayload.requestId);
  assert.equal(statusPayload.status, 'COMPLETED');
  assert.equal(statusPayload.evidenceId, 'ev-app-1');
  assert.equal(statusPayload.enqueuedAtUtc, workPayload.enqueuedAtUtc);
  assert.equal(statusPayload.claimedAtUtc, workPayload.claimedAtUtc);
  assert.equal(statusPayload.completedAtUtc, workPayload.completedAtUtc);
  assert.equal(statusPayload.respondedAtUtc, workPayload.respondedAtUtc);

  // 4. idempotencyKey deduplication -> same requestId, handler not called again
  const replayRes = await callMcpTool(httpServer.baseUrl, appWriteToken, 8, 'submit_work_request', {
    workspaceId: 'ws-alpha',
    title: 'Build dashboard',
    description: 'Create dashboard view',
    idempotencyKey: 'idem-work-1',
  });
  assert.equal(replayRes.status, 200);
  const replayPayload = parseToolPayload(replayRes.json);
  assert.equal(replayPayload.ok, true);
  assert.equal(replayPayload.deduplicated, true);
  assert.equal(replayPayload.requestId, workPayload.requestId);
  assert.equal(handlerCalls, 2);

  // 5. ttlMs expiration with slow handler
  httpServer.broker.registerAppHandler(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return { ok: true, result: { late: true } };
  });

  const expiredRes = await callMcpTool(httpServer.baseUrl, appWriteToken, 9, 'submit_work_request', {
    workspaceId: 'ws-alpha',
    title: 'Slow task',
    description: 'Should expire before completion',
    ttlMs: 25,
  });
  assert.equal(expiredRes.status, 200);
  const expiredPayload = parseToolPayload(expiredRes.json);
  assert.equal(expiredPayload.ok, false);
  assert.equal(expiredPayload.code, 'EXPIRED');
  assert.equal(expiredPayload.status, 'EXPIRED');

  const expiredStatusRes = await callMcpTool(httpServer.baseUrl, readToken, 10, 'get_execution_status', {
    requestId: String(expiredPayload.requestId),
  });
  assert.equal(expiredStatusRes.status, 200);
  const expiredStatusPayload = parseToolPayload(expiredStatusRes.json);
  assert.equal(expiredStatusPayload.ok, false);
  assert.equal(expiredStatusPayload.code, 'EXPIRED');
  assert.equal(expiredStatusPayload.status, 'EXPIRED');

  // Allow slow handler timer to settle cleanly before test cleanup
  await new Promise((resolve) => setTimeout(resolve, 130));
  } finally {
    await httpServer.close();
  }
});

test('T52T-1: ModeABroker defaults to 5-min TTL, forwards expiresAtMs, and queries app status before marking EXPIRED', async (t) => {
  const dir = createIsolatedTestDir(t, 't52t-broker-status');
  const dataDir = path.join(dir, 'data');
  const bridgeDir = path.join(dir, 'bridge');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(bridgeDir, { recursive: true });

  const secret = ensureBridgeSecret(bridgeDir);
  const seenNonces = new Map<string, number>();
  const dispatchedBodies: Array<Record<string, unknown>> = [];
  const bridgeStates = new Map<string, Record<string, unknown>>();

  const bridgeServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const auth = verifyBridgeRequest({
        secret,
        timestampHeader: typeof req.headers['x-gov-timestamp'] === 'string' ? req.headers['x-gov-timestamp'] : undefined,
        nonceHeader: typeof req.headers['x-gov-nonce'] === 'string' ? req.headers['x-gov-nonce'] : undefined,
        signatureHeader: typeof req.headers['x-gov-signature'] === 'string' ? req.headers['x-gov-signature'] : undefined,
        bodyStr,
        seenNonces,
      });
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: auth.reason }));
        return;
      }
      const parsed = JSON.parse(bodyStr) as Record<string, unknown>;
      if (req.url === '/bridge/dispatch') {
        dispatchedBodies.push(parsed);
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, accepted: true, status: 'QUEUED', requestId: parsed.requestId }));
        return;
      }
      if (req.url === '/bridge/status') {
        const st = bridgeStates.get(String(parsed.requestId)) ?? { status: 'QUEUED' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...st }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve));
  const bridgeAddr = bridgeServer.address() as { port: number };
  writeBridgeDescriptor(bridgeDir, {
    url: `http://127.0.0.1:${bridgeAddr.port}/bridge/dispatch`,
    pid: process.pid,
    startedAtUtc: new Date().toISOString(),
  });

  let fakeNowMs = 1_700_000_000_000;
  const broker = new ModeABroker({ dataDir, nowFn: () => fakeNowMs });
  broker.enableAuthenticatedLocalBridge(bridgeDir);

  try {

  // Case 1: Default TTL is 5 minutes (300_000 ms) and expiresAtMs is forwarded to app bridge
  const defaultDispatch = await broker.applyAppCodeChange({
    workspaceId: 'ws-t52t',
    summary: 'Default TTL check',
    files: [{ path: 'a.txt', content: 'hi' }],
  });
  assert.equal(defaultDispatch.ok, true);
  assert.equal(dispatchedBodies.length, 1);
  assert.equal(dispatchedBodies[0]!.expiresAtMs, 1_700_000_000_000 + 300_000);

  // Case 2: App COMPLETED before expiry, but broker is queried AFTER expiresAtMs -> must return COMPLETED + evidenceId
  const completedDispatch = await broker.applyAppCodeChange({
    workspaceId: 'ws-t52t',
    summary: 'Completed late poll',
    files: [{ path: 'b.txt', content: 'ok' }],
    ttlMs: 150,
  });
  assert.equal(completedDispatch.ok, true);
  bridgeStates.set(completedDispatch.requestId, {
    status: 'COMPLETED',
    evidenceId: 'ev_late_poll_1',
    result: { written: ['b.txt'] },
  });
  fakeNowMs += 500;
  const completedLate = await broker.getExecutionStatusAsync(completedDispatch.requestId);
  assert.equal(completedLate.ok, true);
  assert.equal(completedLate.status, 'COMPLETED');
  assert.equal(completedLate.evidenceId, 'ev_late_poll_1');

  // Case 3: App FAILED with OWNER_APPROVAL_DENIED, queried AFTER expiresAtMs -> must return FAILED + OWNER_APPROVAL_DENIED
  const deniedDispatch = await broker.applyAppCodeChange({
    workspaceId: 'ws-t52t',
    summary: 'Denied late poll',
    files: [{ path: 'c.txt', content: 'no' }],
    ttlMs: 150,
  });
  assert.equal(deniedDispatch.ok, true);
  bridgeStates.set(deniedDispatch.requestId, {
    status: 'FAILED',
    error: 'OWNER_APPROVAL_DENIED',
  });
  fakeNowMs += 500;
  const deniedLate = await broker.getExecutionStatusAsync(deniedDispatch.requestId);
  assert.equal(deniedLate.ok, false);
  assert.equal(deniedLate.status, 'FAILED');
  assert.equal(deniedLate.error, 'OWNER_APPROVAL_DENIED');

  // Case 4: App still QUEUED after expiry -> falls back to EXPIRED
  const stillQueued = await broker.applyAppCodeChange({
    workspaceId: 'ws-t52t',
    summary: 'Still queued after expiry',
    files: [{ path: 'd.txt', content: 'exp' }],
    ttlMs: 150,
  });
  assert.equal(stillQueued.ok, true);
  bridgeStates.set(stillQueued.requestId, { status: 'QUEUED' });
  fakeNowMs += 500;
  const expiredRes = await broker.getExecutionStatusAsync(stillQueued.requestId);
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.status, 'EXPIRED');
  assert.equal(expiredRes.code, 'EXPIRED');
  } finally {
    broker.close();
    await new Promise<void>((resolve) => {
      bridgeServer.closeAllConnections?.();
      bridgeServer.close(() => resolve());
    });
  }
});

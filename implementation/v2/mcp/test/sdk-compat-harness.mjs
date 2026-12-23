import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');
const { createGovernanceCore } = require('../../core/src');
const { createMcpHttpServer, computeS256Challenge } = require('../src');

const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) throw new Error('LOCALAPPDATA is required.');

const sdkBase = path.join(localAppData, 'Governance', 'v2', 'test-workspace', 'gov-p1-5', 'mcp-sdk-harness', 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
const { Client } = await import(pathToFileURL(path.join(sdkBase, 'client', 'index.js')).href);
const { StreamableHTTPClientTransport } = await import(pathToFileURL(path.join(sdkBase, 'client', 'streamableHttp.js')).href);

function httpReq(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request({ hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

const tracker = createWorkspaceTracker();
const tmpDir = tracker.makeTmpDir('sdk-compat-');

try {
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(path.join(projDir, 'docs', 'planning'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'docs', 'README.md'), '# SDK Compat Docs\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'docs', 'planning', 'PHASE-PLAN.md'), '# SDK Compat Phase Plan\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'reports', 'sdk-report.md'), '# SDK Compat Report\n', 'utf8');

  const dataDir = path.join(tmpDir, 'v2-data');
  const core = createGovernanceCore({
    dataDir,
    getCurrentPrincipalFn: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
    applyAclFn: () => ({ ok: true }),
    verifyAclFn: () => ({ ok: true }),
  });
  core.owner.enrollOwnerSid({ confirm: true, expectedSid: 'S-1-5-21-1000-2000-3000-1001' });
  core.registry.registerProject({
    projectId: 'gov-core',
    name: 'Governance',
    canonicalRootPath: projDir,
    docsRoot: 'docs',
    reportsRoot: 'reports',
    allowedReadRoots: ['docs', 'reports'],
  });

  const srv = createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    oauthOptions: {
      dpapiOps: {
        protect: (p) => Buffer.from(p, 'utf8').toString('base64'),
        unprotect: (c) => Buffer.from(c, 'base64').toString('utf8'),
      },
      aclOps: {
        getPrincipal: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
        applyAndVerify: () => ({ ok: true }),
        verify: () => ({ ok: true }),
      },
    },
  });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const mcpUrl = new URL(`${baseUrl}/mcp`);

  async function mintToken(scope, resource = `${baseUrl}/mcp`) {
    const reg = await httpReq(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'SDK Harness', redirect_uris: ['https://chatgpt.com/connector/oauth/sdk'], scope }),
    });
    assert.equal(reg.status, 201);
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = computeS256Challenge(verifier);
    const getAuth = await httpReq(`${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/sdk')}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=${encodeURIComponent(scope)}&state=s1&resource=${encodeURIComponent(resource)}`);
    assert.equal(getAuth.status, 200);
    const csrf = getAuth.text.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    const setCookieHeader = Array.isArray(getAuth.headers['set-cookie'])
      ? getAuth.headers['set-cookie'].join('; ')
      : String(getAuth.headers['set-cookie'] || '');
    const sidMatch = setCookieHeader.match(/gov_oauth_sid=([a-f0-9]+)/);
    assert.ok(sidMatch, 'gov_oauth_sid cookie must be set on GET /oauth/authorize');
    const postAuth = await httpReq(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `gov_oauth_sid=${sidMatch[1]}`,
      },
      body: `csrf=${csrf}&client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/sdk')}&state=s1&decision=approve`,
    });
    assert.equal(postAuth.status, 302);
    const code = new URL(postAuth.headers.location).searchParams.get('code');
    const tok = await httpReq(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/sdk')}&code_verifier=${encodeURIComponent(verifier)}&resource=${encodeURIComponent(resource)}`,
    });
    assert.equal(tok.status, 200);
    return tok.json.access_token;
  }

  try {
    // 1. Official SDK Client + StreamableHTTPClientTransport with full read+write token
    const rwToken = await mintToken('mcp:read mcp:inbox:write');
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${rwToken}` } },
    });
    const client = new Client({ name: 'gov-sdk-compat-harness', version: '1.0.0' });
    await client.connect(transport);

    const listed = await client.listTools();
    assert.equal(listed.tools.length, 9);
    const names = listed.tools.map((t) => t.name);
    for (const expected of ['list_projects', 'read_project_file', 'submit_task_inbox']) {
      assert.ok(names.includes(expected), `Missing tool ${expected}`);
    }
    for (const tool of listed.tools) {
      assert.ok(tool.name && tool.description && tool.inputSchema && tool.inputSchema.type === 'object');
    }

    const sdkEvidence = [];
    const recordSdk = (name, args, res, parsed) => {
      sdkEvidence.push({
        toolName: name,
        arguments: args,
        isError: Boolean(res && res.isError),
        ok: Boolean(parsed && parsed.ok),
        jsonBytes: Buffer.byteLength(res.content[0].text, 'utf8'),
        hasContentKeyCollision: Object.prototype.hasOwnProperty.call(parsed || {}, 'content'),
      });
    };

    const projRes = await client.callTool({ name: 'list_projects', arguments: {} });
    const projJson = JSON.parse(projRes.content[0].text);
    assert.equal(projJson.ok, true);
    assert.equal(projJson.projects[0].projectId, 'gov-core');
    recordSdk('list_projects', {}, projRes, projJson);

    const ctxRes = await client.callTool({ name: 'get_project_context', arguments: { projectId: 'gov-core' } });
    const ctxJson = JSON.parse(ctxRes.content[0].text);
    assert.equal(ctxJson.ok, true);
    assert.match(ctxJson.docsReadme.fileText, /SDK Compat Docs/);
    recordSdk('get_project_context', { projectId: 'gov-core' }, ctxRes, ctxJson);

    const docsRes = await client.callTool({ name: 'list_project_docs', arguments: { projectId: 'gov-core', limit: 20 } });
    const docsJson = JSON.parse(docsRes.content[0].text);
    assert.equal(docsJson.ok, true);
    assert.ok(docsJson.count >= 2);
    recordSdk('list_project_docs', { projectId: 'gov-core', limit: 20 }, docsRes, docsJson);

    const readRes = await client.callTool({ name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: 'docs/README.md' } });
    const readJson = JSON.parse(readRes.content[0].text);
    assert.equal(readJson.ok, true);
    assert.equal(typeof readJson.fileText, 'string');
    assert.match(readJson.fileText, /SDK Compat Docs/);
    assert.equal(Object.prototype.hasOwnProperty.call(readJson, 'content'), false);
    recordSdk('read_project_file', { projectId: 'gov-core', relativePath: 'docs/README.md' }, readRes, readJson);

    const submitArgs = {
      taskId: 'GOV-SDK-1',
      projectId: 'gov-core',
      phase: 'Phase 1',
      title: 'SDK Compatibility Verification',
      scope: 'Verify submit_task_inbox via official @modelcontextprotocol/sdk.',
      nonGoals: ['No Phase 2'],
      dependencies: [],
      deliverables: ['Inbox item'],
      acceptanceCriteria: ['Pending Owner approval'],
    };
    const submitRes = await client.callTool({ name: 'submit_task_inbox', arguments: submitArgs });
    const submitJson = JSON.parse(submitRes.content[0].text);
    assert.equal(submitJson.ok, true);
    assert.equal(submitJson.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');
    assert.equal(submitJson.submission.submissionSource, 'chatgpt-web-oauth');
    assert.equal(submitJson.submission.submittedBy, 'owner-oauth-approved');
    recordSdk('submit_task_inbox', { taskId: 'GOV-SDK-1', projectId: 'gov-core' }, submitRes, submitJson);

    const tasksRes = await client.callTool({ name: 'list_tasks', arguments: { projectId: 'gov-core', limit: 20 } });
    const tasksJson = JSON.parse(tasksRes.content[0].text);
    assert.equal(tasksJson.ok, true);
    assert.ok(tasksJson.inbox.some((i) => i.taskId === 'GOV-SDK-1'));
    recordSdk('list_tasks', { projectId: 'gov-core', limit: 20 }, tasksRes, tasksJson);

    const detailRes = await client.callTool({ name: 'get_task_detail', arguments: { projectId: 'gov-core', taskId: 'GOV-SDK-1' } });
    const detailJson = JSON.parse(detailRes.content[0].text);
    assert.equal(detailJson.ok, true);
    assert.equal(detailJson.inboxSubmission.status, 'INBOX_PENDING_OWNER_APPROVAL');
    recordSdk('get_task_detail', { projectId: 'gov-core', taskId: 'GOV-SDK-1' }, detailRes, detailJson);

    const reportsRes = await client.callTool({ name: 'list_reports', arguments: { projectId: 'gov-core', limit: 20 } });
    const reportsJson = JSON.parse(reportsRes.content[0].text);
    assert.equal(reportsJson.ok, true);
    assert.ok(reportsJson.count >= 1);
    recordSdk('list_reports', { projectId: 'gov-core', limit: 20 }, reportsRes, reportsJson);

    const evidRes = await client.callTool({ name: 'get_local_evidence', arguments: { includeRuntimeState: true, limit: 10 } });
    const evidJson = JSON.parse(evidRes.content[0].text);
    assert.equal(evidJson.ok, true);
    recordSdk('get_local_evidence', { includeRuntimeState: true, limit: 10 }, evidRes, evidJson);

    const evidenceOutPath = path.resolve(import.meta.dirname, '../../../../reports/p1/evidence/phase-1/all-9-tools-sdk-evidence.json');
    fs.writeFileSync(evidenceOutPath, `${JSON.stringify({ verifiedAtUtc: new Date().toISOString(), sdkVersion: '1.25.2', results: sdkEvidence }, null, 2)}\n`, 'utf8');
    await transport.close();

    // 2. Rejected auth cases via SDK transport: invalid token & wrong audience
    const badTransport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: 'Bearer invalid.jwt.token' } },
    });
    const badClient = new Client({ name: 'bad-client', version: '1.0.0' });
    await assert.rejects(() => badClient.connect(badTransport));

    const wrongAudToken = await mintToken('mcp:read', 'https://other-server.example/mcp');
    const wrongAudTransport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${wrongAudToken}` } },
    });
    const wrongAudClient = new Client({ name: 'wrong-aud-client', version: '1.0.0' });
    await assert.rejects(() => wrongAudClient.connect(wrongAudTransport));

    // 3. Read-only scope cannot call submit_task_inbox via SDK
    const roToken = await mintToken('mcp:read');
    const roTransport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${roToken}` } },
    });
    const roClient = new Client({ name: 'ro-client', version: '1.0.0' });
    await roClient.connect(roTransport);
    await assert.rejects(() => roClient.callTool({ name: 'submit_task_inbox', arguments: { taskId: 'GOV-RO-1', projectId: 'gov-core', phase: 'Phase 1', title: 'Should fail', scope: 's', nonGoals: ['n'], dependencies: [], deliverables: ['d'], acceptanceCriteria: ['a'] } }));
    await roTransport.close();

    console.log('SDK_COMPAT_HARNESS_PASSED=True');
  } finally {
    await srv.stop();
  }
} finally {
  tracker.cleanupAll();
}

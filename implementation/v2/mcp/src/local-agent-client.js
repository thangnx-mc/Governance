'use strict';

// Governance V2 Outbound-Only Windows Local Agent (GOV-MCP-FREE-CLOUD-MIGRATION-01)
// Initiates outbound HTTPS requests to the Cloudflare Workers Remote MCP server.
// Zero inbound listening ports. Never approves or dispatches tasks.

const fs = require('node:fs');
const path = require('node:path');

const { createMcpGateway } = require('./mcp-gateway');
const { defaultProtectDpapi, defaultUnprotectDpapi } = require('./oauth-store');
const { writeJsonAtomic } = require('../../core/src/core-store');
const {
  getDefaultWindowsPrincipal,
  applyAndVerifyRestrictiveAcl,
  verifyRestrictiveAcl,
} = require('../../core/src/owner-sid');

const ALLOWED_LOCAL_TOOLS = Object.freeze([
  'read_project_file',
  'list_project_docs',
  'list_reports',
  'get_local_evidence',
  'get_project_context',
]);

const MAX_COMPLETED_CACHE = 500;

function validateCloudBaseUrl(rawUrl, { allowInsecureLoopbackForTest = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('INVALID_CLOUD_URL: cloudBaseUrl is required.');
  }
  const u = new URL(rawUrl.trim());
  const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol === 'https:') {
    return u.origin;
  }
  if (allowInsecureLoopbackForTest && u.protocol === 'http:' && isLoopback) {
    return u.origin;
  }
  throw new Error(`INSECURE_CLOUD_URL: cloudBaseUrl must use https:// (got ${u.protocol}).`);
}

function saveDpapiAgentToken(tokenFilePath, plainToken, { dpapiOps = null, aclOps = null } = {}) {
  if (typeof plainToken !== 'string' || !plainToken.trim()) {
    throw new Error('INVALID_AGENT_TOKEN: Token must be non-empty.');
  }
  const protect = (dpapiOps && dpapiOps.protect) || defaultProtectDpapi;
  const getPrincipal = (aclOps && aclOps.getPrincipal) || getDefaultWindowsPrincipal;
  const applyAcl = (aclOps && aclOps.applyAndVerify) || applyAndVerifyRestrictiveAcl;

  const ownerSid = getPrincipal().sid;
  const ciphertext = protect(plainToken.trim());
  writeJsonAtomic(tokenFilePath, {
    schemaVersion: 1,
    protection: 'dpapi-currentuser',
    ciphertext,
    updatedAtUtc: new Date().toISOString(),
  });
  const aclCheck = applyAcl(tokenFilePath, ownerSid);
  if (!aclCheck || aclCheck.ok !== true) {
    throw new Error(`AGENT_TOKEN_ACL_ERROR: ${(aclCheck && aclCheck.reason) || 'ACL check failed.'}`);
  }
  return { ok: true, tokenFilePath };
}

function loadDpapiAgentToken(tokenFilePath, { dpapiOps = null, aclOps = null } = {}) {
  if (!fs.existsSync(tokenFilePath)) {
    throw new Error(`AGENT_TOKEN_MISSING: ${tokenFilePath} does not exist.`);
  }
  const unprotect = (dpapiOps && dpapiOps.unprotect) || defaultUnprotectDpapi;
  const getPrincipal = (aclOps && aclOps.getPrincipal) || getDefaultWindowsPrincipal;
  const verifyAcl = (aclOps && aclOps.verify) || verifyRestrictiveAcl;

  const ownerSid = getPrincipal().sid;
  const aclCheck = verifyAcl(tokenFilePath, ownerSid);
  if (!aclCheck || aclCheck.ok !== true) {
    throw new Error(`AGENT_TOKEN_ACL_ERROR: ${(aclCheck && aclCheck.reason) || 'ACL verification failed.'}`);
  }
  const envelope = JSON.parse(fs.readFileSync(tokenFilePath, 'utf8'));
  if (!envelope || typeof envelope.ciphertext !== 'string' || !envelope.ciphertext) {
    throw new Error('AGENT_TOKEN_CORRUPT: Missing DPAPI ciphertext.');
  }
  const token = unprotect(envelope.ciphertext);
  if (!token || typeof token !== 'string' || !token.trim()) {
    throw new Error('AGENT_TOKEN_DECRYPT_FAILED: Empty token.');
  }
  return token.trim();
}

function computeBackoffMs(consecutiveFailures, { baseMs = 1000, maxMs = 30000, randomFn = Math.random } = {}) {
  if (consecutiveFailures <= 0) return 0;
  const exp = Math.min(maxMs, baseMs * (2 ** Math.min(consecutiveFailures - 1, 6)));
  const jitter = Math.floor(exp * 0.2 * randomFn());
  return Math.min(maxMs, exp + jitter);
}

function createLocalAgentClient(core, options = {}) {
  if (!core || !core.store || !core.registry || !core.inbox || !core.evidence) {
    throw new Error('INVALID_CORE: createLocalAgentClient requires a Governance Core instance.');
  }

  const cloudOrigin = validateCloudBaseUrl(options.cloudBaseUrl, {
    allowInsecureLoopbackForTest: options.allowInsecureLoopbackForTest === true,
  });
  const agentId = typeof options.agentId === 'string' && options.agentId.trim()
    ? options.agentId.trim().slice(0, 64)
    : `win-local-${process.pid}`;
  const agentVersion = String(options.agentVersion || '1.0.0');
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : globalThis.fetch;
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const pollIntervalMs = Number.isInteger(options.pollIntervalMs) ? options.pollIntervalMs : 2000;
  const heartbeatIntervalMs = Number.isInteger(options.heartbeatIntervalMs) ? options.heartbeatIntervalMs : 15000;
  const gateway = createMcpGateway(core, { toolTimeoutMs: options.toolTimeoutMs || 15000 });

  const tokenProvider = typeof options.tokenProvider === 'function'
    ? options.tokenProvider
    : () => loadDpapiAgentToken(
        options.tokenFilePath || path.join(core.store.paths.dataDir, 'local-agent-token.dpapi.json'),
        { dpapiOps: options.dpapiOps, aclOps: options.aclOps }
      );

  const completedCache = new Map();
  let running = false;
  let timer = null;
  let lastHeartbeatMs = 0;
  let consecutiveFailures = 0;

  function rememberCompleted(requestId, outcome) {
    if (completedCache.size >= MAX_COMPLETED_CACHE) {
      const oldestKey = completedCache.keys().next().value;
      completedCache.delete(oldestKey);
    }
    completedCache.set(requestId, outcome);
  }

  async function postCloudJson(pathname, body = {}, method = 'POST') {
    const token = await tokenProvider();
    const res = await fetchFn(`${cloudOrigin}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Governance-Agent-Id': agentId,
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { ok: false, code: 'INVALID_CLOUD_RESPONSE', raw: text.slice(0, 200) };
    }
    if (!res.ok) {
      const err = new Error(parsed.message || `Cloud HTTP ${res.status}`);
      err.statusCode = res.status;
      err.code = parsed.code || 'CLOUD_HTTP_ERROR';
      throw err;
    }
    return parsed;
  }

  async function sendHeartbeat() {
    return postCloudJson('/agent/heartbeat', {
      agentVersion,
      capabilities: [...ALLOWED_LOCAL_TOOLS],
    });
  }

  async function syncPermittedMetadata() {
    const projects = core.registry.listProjects().map((p) => ({
      projectId: p.projectId,
      name: p.name,
      status: p.status,
      activePhase: p.activePhase || null,
      description: p.description || null,
      // Explicitly omit rootPath, allowedReadRoots, docsRoot, reportsRoot
    }));
    const tasks = core.store.readCollection('tasks').tasks.map((t) => ({
      projectId: t.projectId,
      taskId: t.taskId,
      phase: t.phase || null,
      title: t.title,
      status: t.status,
      scope: t.scope || null,
      dependencies: Array.isArray(t.dependencies) ? t.dependencies : [],
      deliverables: Array.isArray(t.deliverables) ? t.deliverables : [],
      acceptanceCriteria: Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria : [],
    }));
    return postCloudJson('/agent/sync-metadata', { projects, tasks });
  }

  async function pollCloudInbox() {
    return postCloudJson('/agent/inbox', {}, 'GET');
  }

  async function executeClaimedRequest(claimed) {
    const { requestId, toolName, args, expiresAtMs } = claimed;

    // 1. Duplicate delivery guard
    if (completedCache.has(requestId)) {
      const cached = completedCache.get(requestId);
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, cached);
      return { deduplicated: true, ...cached };
    }

    // 2. Expiry guard
    if (typeof expiresAtMs === 'number' && nowMsFn() >= expiresAtMs) {
      const expiredOutcome = {
        ok: false,
        errorCode: 'TASK_EXPIRED',
        errorMessage: 'Claimed local request is already expired.',
      };
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, expiredOutcome);
      rememberCompleted(requestId, expiredOutcome);
      return expiredOutcome;
    }

    // 3. Strict read-only allowlist guard (never allow submit_task_inbox, approval, or dispatch)
    if (!ALLOWED_LOCAL_TOOLS.includes(toolName)) {
      const unauthorizedOutcome = {
        ok: false,
        errorCode: 'UNAUTHORIZED_LOCAL_TOOL',
        errorMessage: `Local Agent refused non-allowlisted tool '${String(toolName)}'.`,
      };
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, unauthorizedOutcome);
      rememberCompleted(requestId, unauthorizedOutcome);
      return unauthorizedOutcome;
    }

    // 4. Execute through Governance Core MCP Gateway (path jail + 128 KB cap + secret redaction)
    const result = await gateway.callToolWithTimeout(toolName, args || {});
    const outcome = { ok: true, result };
    await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, outcome);
    rememberCompleted(requestId, outcome);
    return outcome;
  }

  async function runOnce() {
    const now = nowMsFn();
    if (now - lastHeartbeatMs >= heartbeatIntervalMs) {
      await sendHeartbeat();
      lastHeartbeatMs = now;
    }
    const claimResp = await postCloudJson('/agent/requests/claim', {});
    if (!claimResp || !claimResp.claimed) {
      consecutiveFailures = 0;
      return { ok: true, processed: false };
    }
    const outcome = await executeClaimedRequest(claimResp.claimed);
    consecutiveFailures = 0;
    return { ok: true, processed: true, requestId: claimResp.claimed.requestId, outcome };
  }

  function scheduleNext(delayMs) {
    if (!running) return;
    timer = setTimeout(async () => {
      if (!running) return;
      try {
        await runOnce();
        scheduleNext(pollIntervalMs);
      } catch {
        consecutiveFailures += 1;
        scheduleNext(computeBackoffMs(consecutiveFailures, { baseMs: Math.min(pollIntervalMs, 1000) }));
      }
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function start() {
    if (running) return;
    running = true;
    consecutiveFailures = 0;
    try {
      await sendHeartbeat();
      lastHeartbeatMs = nowMsFn();
    } catch {
      consecutiveFailures += 1;
    }
    scheduleNext(consecutiveFailures > 0 ? computeBackoffMs(consecutiveFailures) : pollIntervalMs);
  }

  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    agentId,
    cloudOrigin,
    sendHeartbeat,
    syncPermittedMetadata,
    pollCloudInbox,
    executeClaimedRequest,
    runOnce,
    start,
    stop,
    get consecutiveFailures() {
      return consecutiveFailures;
    },
    get isRunning() {
      return running;
    },
  };
}

module.exports = {
  ALLOWED_LOCAL_TOOLS,
  validateCloudBaseUrl,
  saveDpapiAgentToken,
  loadDpapiAgentToken,
  computeBackoffMs,
  createLocalAgentClient,
};

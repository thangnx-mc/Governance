// Governance V2 Cloud Remote MCP Server (Cloudflare Workers Free + D1 Free)
// Zero-cost serverless architecture ($0/month). No Workers Paid or Durable Objects.

import { sha256Hex, timingSafeEqualStr } from './crypto-web.js';
import { validateOriginAndHost } from './origin-guard-web.js';
import { createOAuthD1Store, OAuthD1Error } from './oauth-d1.js';
import { createCloudInbox } from './cloud-inbox.js';
import {
  ackInboxItemSynced,
  authenticateLocalAgent,
  claimNextLocalRequest,
  enqueueLocalRequest,
  getLocalRequestStatus,
  getMetadataSyncProvenance,
  isLocalAgentOnline,
  recordAgentHeartbeat,
  submitLocalRequestResult,
  syncPermittedMetadata,
} from './local-agent-api.js';

export const SERVER_NAME = 'governance-mcp-cloud';
export const SERVER_VERSION = '2.0.0';
export const STREAMABLE_HTTP_PROTOCOL_VERSIONS = Object.freeze(['2025-03-26', '2025-06-18', '2025-11-25']);
export const LATEST_STREAMABLE_HTTP_VERSION = '2025-11-25';
export const MCP_SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_LIST_ITEMS = 200;
export const MAX_RPC_BYTES = 256 * 1024;
export const EVIDENCE_CATEGORIES = Object.freeze(['build', 'test', 'runtime_state', 'git', 'doc_freshness']);

export const TOOL_CLASSIFICATION = Object.freeze({
  list_projects: 'CLOUD_NATIVE',
  get_project_context: 'HYBRID',
  list_project_docs: 'LOCAL_AGENT_REQUIRED',
  read_project_file: 'LOCAL_AGENT_REQUIRED',
  list_tasks: 'CLOUD_NATIVE',
  get_task_detail: 'CLOUD_NATIVE',
  list_reports: 'LOCAL_AGENT_REQUIRED',
  get_local_evidence: 'LOCAL_AGENT_REQUIRED',
  submit_task_inbox: 'CLOUD_NATIVE',
});

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'list_projects',
    description: 'List registered Governance projects and non-sensitive metadata (read-only, cloud-native).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_project_context',
    description: 'Return registered project summary, task/inbox counts, and local docs/phase plan when Local Agent is online (read-only, hybrid).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_project_docs',
    description: 'List readable documentation and report files under a registered project via Local Agent (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_project_file',
    description: 'Read a bounded (<= 128 KB) UTF-8 text file inside a registered project via Local Agent (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        relativePath: { type: 'string', minLength: 1, maxLength: 500 },
      },
      required: ['projectId', 'relativePath'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_tasks',
    description: 'List Governance tasks and Task Inbox submissions with optional filters (read-only, cloud-native).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        status: { type: 'string', minLength: 1, maxLength: 64 },
        includeInbox: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_task_detail',
    description: 'Return full task contract or Task Inbox submission detail for (projectId, taskId) (read-only, cloud-native).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        taskId: { type: 'string', minLength: 3, maxLength: 64 },
      },
      required: ['projectId', 'taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_reports',
    description: 'List report files under reportsRoot for a registered project via Local Agent (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_local_evidence',
    description: 'Return collected Local Evidence records and optional live runtime_state via Local Agent (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        evidenceType: { type: 'string', enum: [...EVIDENCE_CATEGORIES] },
        scope: { type: 'string', minLength: 1, maxLength: 100 },
        target: { type: 'string', minLength: 1, maxLength: 100 },
        includeRuntimeState: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'submit_task_inbox',
    description: 'Validate and enqueue a structured task into the cloud Task Inbox (INBOX_PENDING_OWNER_APPROVAL). Never approves or dispatches execution.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 3, maxLength: 64 },
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        phase: { type: 'string', minLength: 1, maxLength: 40 },
        title: { type: 'string', minLength: 5, maxLength: 140 },
        scope: { type: 'string', minLength: 1, maxLength: 4000 },
        nonGoals: { type: 'array', items: { type: 'string' }, minItems: 1 },
        dependencies: { type: 'array', items: { type: 'string' } },
        deliverables: { type: 'array', items: { type: 'string' }, minItems: 1 },
        acceptanceCriteria: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['taskId', 'projectId', 'phase', 'title', 'scope', 'nonGoals', 'dependencies', 'deliverables', 'acceptanceCriteria'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
]);

const READ_ONLY_TOOLS = Object.freeze(
  TOOL_DEFINITIONS.filter((t) => t.annotations && t.annotations.readOnlyHint === true).map((t) => t.name)
);
const WRITE_TOOLS = Object.freeze(['submit_task_inbox']);

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function htmlResponse(html, status = 200, extraHeaders = {}, { formActionOrigins = [] } = {}) {
  const safeOrigins = [];
  for (const origin of formActionOrigins) {
    if (typeof origin === 'string' && /^https?:\/\/[A-Za-z0-9.:-]+$/.test(origin)) {
      safeOrigins.push(origin);
    }
  }
  const formAction = ["'self'", ...safeOrigins].join(' ');
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}`,
      ...extraHeaders,
    },
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function normalizeHttpToolPayload(toolName, payload) {
  if (!payload || typeof payload !== 'object' || payload.ok !== true) return payload;
  if (toolName === 'read_project_file' && typeof payload.content === 'string') {
    const { content, ...rest } = payload;
    return { ...rest, fileText: content };
  }
  if (toolName === 'get_project_context') {
    const out = { ...payload };
    if (out.docsReadme && typeof out.docsReadme === 'object' && typeof out.docsReadme.content === 'string') {
      const { content, ...rest } = out.docsReadme;
      out.docsReadme = { ...rest, fileText: content };
    }
    if (out.phasePlan && typeof out.phasePlan === 'object' && typeof out.phasePlan.content === 'string') {
      const { content, ...rest } = out.phasePlan;
      out.phasePlan = { ...rest, fileText: content };
    }
    return out;
  }
  return payload;
}

function clampLimit(rawLimit) {
  if (rawLimit === undefined) return MAX_LIST_ITEMS;
  if (!Number.isInteger(rawLimit) || rawLimit < 1) return null;
  return Math.min(rawLimit, MAX_LIST_ITEMS);
}

function validateAllowedArgs(args, allowedKeys, requiredKeys = []) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Tool arguments must be a JSON object.' };
  }
  const allowedSet = new Set(allowedKeys);
  for (const key of Object.keys(args)) {
    if (!allowedSet.has(key)) {
      return { ok: false, code: 'UNKNOWN_FIELD', message: `Unknown argument '${key}' is not allowed.` };
    }
  }
  for (const req of requiredKeys) {
    if (args[req] === undefined || args[req] === null || (typeof args[req] === 'string' && !args[req].trim())) {
      return { ok: false, code: 'INVALID_INPUT', message: `Missing required argument '${req}'.` };
    }
  }
  return { ok: true };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createCloudWorker(options = {}) {
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const sleepFn = typeof options.sleepFn === 'function' ? options.sleepFn : sleep;

  async function recordAudit(db, eventType, details = {}) {
    try {
      await db
        .prepare(
          `INSERT INTO cloud_audit_events (timestamp_utc, event_type, correlation_id, actor, tool_name, status_code, outcome, details_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          new Date(nowMsFn()).toISOString(),
          eventType,
          details.correlationId || null,
          details.actor || null,
          details.toolName || null,
          Number.isInteger(details.statusCode) ? details.statusCode : null,
          details.outcome || null,
          JSON.stringify(details)
        )
        .run();
    } catch {
      // Never leak internals on audit write failure
    }
  }

  async function checkAndIncrementQuota(db, env, { isWrite = false } = {}) {
    const dayUtc = new Date(nowMsFn()).toISOString().slice(0, 10);
    const maxReq = Number(env.MAX_DAILY_REQUESTS_GUARD || 80000);
    const maxWrites = Number(env.MAX_DAILY_WRITES_GUARD || 80000);
    const nowIso = new Date(nowMsFn()).toISOString();

    await db
      .prepare(
        `INSERT INTO daily_quota_counters (day_utc, request_count, write_count, updated_at_utc)
         VALUES (?, 0, 0, ?)
         ON CONFLICT(day_utc) DO NOTHING`
      )
      .bind(dayUtc, nowIso)
      .run();

    const row = await db.prepare('SELECT request_count, write_count FROM daily_quota_counters WHERE day_utc = ?').bind(dayUtc).first();
    const reqCount = Number((row && row.request_count) || 0);
    const writeCount = Number((row && row.write_count) || 0);

    if (reqCount >= maxReq || (isWrite && writeCount >= maxWrites)) {
      return {
        ok: false,
        dayUtc,
        requestCount: reqCount,
        writeCount,
        maxReq,
        maxWrites,
      };
    }

    await db
      .prepare('UPDATE daily_quota_counters SET request_count = request_count + 1, write_count = write_count + ?, updated_at_utc = ? WHERE day_utc = ?')
      .bind(isWrite ? 1 : 0, nowIso, dayUtc)
      .run();

    return { ok: true, dayUtc, requestCount: reqCount + 1, writeCount: writeCount + (isWrite ? 1 : 0) };
  }

  async function executeLocalDependentTool(db, env, toolName, args, actor, { correlationId = null } = {}) {
    const ttlMs = Number(env.LOCAL_AGENT_HEARTBEAT_TTL_MS || 150000);
    const reqTtlMs = Number(env.LOCAL_REQUEST_TTL_MS || 45000);
    const waitTimeoutMs = Number(env.LOCAL_WAIT_TIMEOUT_MS || 28000);
    const pollIntervalMs = Number(env.LOCAL_POLL_INTERVAL_MS || 500);
    const now = nowMsFn();
    const corrId = correlationId || crypto.randomUUID();

    const agentState = await isLocalAgentOnline(db, now, ttlMs);
    if (!agentState.online) {
      return {
        ok: false,
        code: 'LOCAL_AGENT_OFFLINE',
        correlationId: corrId,
        localAgentStatus: 'LOCAL_AGENT_OFFLINE',
        message: `Local Agent is offline; '${toolName}' requires an online Owner Windows Local Agent.`,
      };
    }

    const enq = await enqueueLocalRequest(db, {
      toolName,
      args,
      requestedBy: actor || 'owner-oauth-approved',
      correlationId: corrId,
      ttlMs: reqTtlMs,
      nowMs: now,
    });
    if (!enq.ok) return enq;

    const requestId = enq.request.request_id;
    const deadline = nowMsFn() + waitTimeoutMs;
    while (nowMsFn() <= deadline) {
      const st = await getLocalRequestStatus(db, requestId);
      if (!st) {
        return { ok: false, code: 'REQUEST_NOT_FOUND', correlationId: corrId, message: 'Local request record missing.' };
      }
      if (st.status === 'COMPLETED') {
        const respondedAtUtc = new Date(nowMsFn()).toISOString();
        return {
          ...(st.result || { ok: true }),
          correlationId: corrId,
          lifecycle: {
            correlationId: corrId,
            requestId,
            enqueuedAtUtc: st.enqueuedAtUtc,
            claimedAtUtc: st.claimedAtUtc,
            completedAtUtc: st.completedAtUtc,
            respondedAtUtc,
          },
        };
      }
      if (st.status === 'FAILED' || st.status === 'EXPIRED') {
        const respondedAtUtc = new Date(nowMsFn()).toISOString();
        return {
          ok: false,
          code: st.errorCode || st.status,
          correlationId: corrId,
          lifecycle: {
            correlationId: corrId,
            requestId,
            enqueuedAtUtc: st.enqueuedAtUtc,
            claimedAtUtc: st.claimedAtUtc,
            completedAtUtc: st.completedAtUtc,
            respondedAtUtc,
          },
          message: st.errorMessage || `Local tool '${toolName}' ${st.status.toLowerCase()}.`,
        };
      }
      await sleepFn(pollIntervalMs);
    }

    const lastSt = await getLocalRequestStatus(db, requestId);
    const respondedAtUtc = new Date(nowMsFn()).toISOString();
    return {
      ok: false,
      code: 'LOCAL_AGENT_TIMEOUT',
      requestId,
      correlationId: corrId,
      lifecycle: {
        correlationId: corrId,
        requestId,
        enqueuedAtUtc: (lastSt && lastSt.enqueuedAtUtc) || enq.request.enqueued_at_utc || null,
        claimedAtUtc: (lastSt && lastSt.claimedAtUtc) || null,
        completedAtUtc: (lastSt && lastSt.completedAtUtc) || null,
        respondedAtUtc,
      },
      message: `Timed out waiting for Local Agent to complete '${toolName}'.`,
    };
  }

  async function executeTool(db, env, toolName, rawArgs, { actor = 'owner-oauth-approved', submissionSource = 'chatgpt-web-oauth', correlationId = null } = {}) {
    const args = rawArgs === undefined ? {} : rawArgs;
    const cloudInbox = createCloudInbox(db, { nowMsFn });

    if (toolName === 'list_projects') {
      const check = validateAllowedArgs(args, ['status', 'limit']);
      if (!check.ok) return check;
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const rows = args.status
        ? await db.prepare('SELECT * FROM projects_metadata WHERE status = ? ORDER BY project_id ASC LIMIT ?').bind(args.status, limit).all()
        : await db.prepare('SELECT * FROM projects_metadata ORDER BY project_id ASC LIMIT ?').bind(limit).all();
      const syncProvenance = await getMetadataSyncProvenance(db);
      const agentState = await isLocalAgentOnline(db, nowMsFn(), Number(env.LOCAL_AGENT_HEARTBEAT_TTL_MS || 150000));
      return {
        ok: true,
        classification: TOOL_CLASSIFICATION.list_projects,
        syncProvenance: {
          ...syncProvenance,
          localAgentStatus: agentState.status,
        },
        projects: (rows.results || []).map((r) => ({
          projectId: r.project_id,
          name: r.name,
          status: r.status,
          activePhase: r.active_phase,
          description: r.description,
          updatedAtUtc: r.updated_at_utc,
        })),
      };
    }

    if (toolName === 'list_tasks') {
      const check = validateAllowedArgs(args, ['projectId', 'status', 'includeInbox', 'limit']);
      if (!check.ok) return check;
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const includeInbox = args.includeInbox !== false;

      const taskWhere = [];
      const taskBinds = [];
      if (args.projectId) {
        taskWhere.push('project_id = ?');
        taskBinds.push(args.projectId);
      }
      if (args.status) {
        taskWhere.push('status = ?');
        taskBinds.push(args.status);
      }
      const taskSql = `SELECT * FROM tasks_metadata ${taskWhere.length ? `WHERE ${taskWhere.join(' AND ')}` : ''} ORDER BY task_id ASC LIMIT ?`;
      const tasksRes = await db.prepare(taskSql).bind(...taskBinds, limit).all();
      const tasks = (tasksRes.results || []).map((t) => ({
        projectId: t.project_id,
        taskId: t.task_id,
        phase: t.phase,
        title: t.title,
        status: t.status,
        scope: t.scope,
        source: 'cloud_tasks_metadata',
      }));

      let inbox = [];
      if (includeInbox) {
        const inboxSql = `SELECT * FROM task_inbox ${taskWhere.length ? `WHERE ${taskWhere.join(' AND ')}` : ''} ORDER BY submitted_at_utc DESC LIMIT ?`;
        const inboxRes = await db.prepare(inboxSql).bind(...taskBinds, limit).all();
        inbox = (inboxRes.results || []).map((r) => cloudInbox.formatRow(r));
      }
      const syncProvenance = await getMetadataSyncProvenance(db);
      const agentState = await isLocalAgentOnline(db, nowMsFn(), Number(env.LOCAL_AGENT_HEARTBEAT_TTL_MS || 150000));
      return {
        ok: true,
        classification: TOOL_CLASSIFICATION.list_tasks,
        syncProvenance: {
          ...syncProvenance,
          localAgentStatus: agentState.status,
        },
        tasks,
        inbox,
      };
    }

    if (toolName === 'get_task_detail') {
      const check = validateAllowedArgs(args, ['projectId', 'taskId'], ['projectId', 'taskId']);
      if (!check.ok) return check;
      const t = await db
        .prepare('SELECT * FROM tasks_metadata WHERE project_id = ? AND task_id = ?')
        .bind(args.projectId, args.taskId)
        .first();
      if (t) {
        return {
          ok: true,
          classification: TOOL_CLASSIFICATION.get_task_detail,
          source: 'tasks_metadata',
          task: {
            projectId: t.project_id,
            taskId: t.task_id,
            phase: t.phase,
            title: t.title,
            status: t.status,
            scope: t.scope,
            dependencies: JSON.parse(t.dependencies_json),
            deliverables: JSON.parse(t.deliverables_json),
            acceptanceCriteria: JSON.parse(t.acceptance_criteria_json),
          },
        };
      }
      const sub = await db
        .prepare('SELECT * FROM task_inbox WHERE project_id = ? AND task_id = ?')
        .bind(args.projectId, args.taskId)
        .first();
      if (sub) {
        return {
          ok: true,
          classification: TOOL_CLASSIFICATION.get_task_detail,
          source: 'task_inbox',
          submission: cloudInbox.formatRow(sub),
        };
      }
      return { ok: false, code: 'TASK_NOT_FOUND', message: `Task '${args.taskId}' not found in project '${args.projectId}'.` };
    }

    if (toolName === 'submit_task_inbox') {
      const res = await cloudInbox.submitTask(args, { submissionSource, verifiedActor: actor });
      return { ...res, classification: TOOL_CLASSIFICATION.submit_task_inbox };
    }

    if (toolName === 'get_project_context') {
      const check = validateAllowedArgs(args, ['projectId'], ['projectId']);
      if (!check.ok) return check;
      const proj = await db.prepare('SELECT * FROM projects_metadata WHERE project_id = ?').bind(args.projectId).first();
      if (!proj) {
        return { ok: false, code: 'UNKNOWN_PROJECT', message: `Project '${args.projectId}' is not registered.` };
      }
      const taskCnt = await db.prepare('SELECT COUNT(*) AS cnt FROM tasks_metadata WHERE project_id = ?').bind(args.projectId).first();
      const pendingInboxCnt = await db
        .prepare("SELECT COUNT(*) AS cnt FROM task_inbox WHERE project_id = ? AND status = 'INBOX_PENDING_OWNER_APPROVAL'")
        .bind(args.projectId)
        .first();

      const baseContext = {
        ok: true,
        classification: TOOL_CLASSIFICATION.get_project_context,
        project: {
          projectId: proj.project_id,
          name: proj.name,
          status: proj.status,
          activePhase: proj.active_phase,
          description: proj.description,
        },
        counts: {
          tasks: Number((taskCnt && taskCnt.cnt) || 0),
          pendingInbox: Number((pendingInboxCnt && pendingInboxCnt.cnt) || 0),
        },
      };

      const localResult = await executeLocalDependentTool(db, env, 'get_project_context', args, actor, { correlationId });
      if (localResult && localResult.ok === true) {
        return {
          ...baseContext,
          localAgentStatus: 'LOCAL_AGENT_ONLINE',
          correlationId: localResult.correlationId || correlationId || null,
          lifecycle: localResult.lifecycle || null,
          docsReadme: localResult.docsReadme || null,
          phasePlan: localResult.phasePlan || null,
        };
      }
      return {
        ...baseContext,
        localAgentStatus: (localResult && localResult.code) || 'LOCAL_AGENT_OFFLINE',
        correlationId: (localResult && localResult.correlationId) || correlationId || null,
        lifecycle: (localResult && localResult.lifecycle) || null,
        localNote: (localResult && localResult.message) || 'Local Agent offline; returning cloud-cached metadata only.',
      };
    }

    if (toolName === 'list_project_docs') {
      const check = validateAllowedArgs(args, ['projectId', 'limit'], ['projectId']);
      if (!check.ok) return check;
      return executeLocalDependentTool(db, env, toolName, args, actor, { correlationId });
    }

    if (toolName === 'read_project_file') {
      const check = validateAllowedArgs(args, ['projectId', 'relativePath'], ['projectId', 'relativePath']);
      if (!check.ok) return check;
      return executeLocalDependentTool(db, env, toolName, args, actor, { correlationId });
    }

    if (toolName === 'list_reports') {
      const check = validateAllowedArgs(args, ['projectId', 'limit'], ['projectId']);
      if (!check.ok) return check;
      return executeLocalDependentTool(db, env, toolName, args, actor, { correlationId });
    }

    if (toolName === 'get_local_evidence') {
      const check = validateAllowedArgs(args, ['evidenceType', 'scope', 'target', 'includeRuntimeState', 'limit']);
      if (!check.ok) return check;
      return executeLocalDependentTool(db, env, toolName, args, actor, { correlationId });
    }

    return { ok: false, code: 'TOOL_NOT_FOUND', message: `Unknown tool: ${toolName}` };
  }

  function getConfigFromEnv(request, env) {
    const reqUrl = new URL(request.url);
    const configuredOrigin = typeof env.PUBLIC_ORIGIN === 'string' && env.PUBLIC_ORIGIN.trim() && !env.PUBLIC_ORIGIN.includes('REPLACE_WITH_')
      ? env.PUBLIC_ORIGIN.trim().replace(/\/+$/, '')
      : reqUrl.origin.replace(/\/+$/, '');
    const publicHost = new URL(configuredOrigin).host;
    const trustedOrigins = typeof env.TRUSTED_ORIGINS === 'string'
      ? env.TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const allowLoopback = reqUrl.hostname === '127.0.0.1' || reqUrl.hostname === 'localhost';
    return { issuer: configuredOrigin, publicOrigin: configuredOrigin, publicHost, trustedOrigins, allowLoopback };
  }

  function extractBearer(request) {
    const auth = request.headers.get('authorization') || '';
    const m = auth.match(/^Bearer\s+(.+)$/i);
    return m ? m[1].trim() : null;
  }

  function sendMcpResponse(request, statusCode, body, extraHeaders = {}) {
    const accept = (request.headers.get('accept') || '').toLowerCase();
    const wantsSse = accept.includes('text/event-stream') && !accept.includes('application/json') && !accept.includes('*/*');
    if (wantsSse) {
      return {
        response: new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
          status: statusCode,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...extraHeaders,
          },
        }),
        contentType: 'text/event-stream; charset=utf-8',
      };
    }
    return {
      response: jsonResponse(body, statusCode, extraHeaders),
      contentType: 'application/json; charset=utf-8',
    };
  }

  async function validateMcpSession(db, request, clientId) {
    const rawSid = request.headers.get('mcp-session-id');
    if (!rawSid || !rawSid.trim()) return { ok: true, session: null };
    const sid = rawSid.trim();
    const sess = await db.prepare('SELECT * FROM mcp_sessions WHERE session_id = ?').bind(sid).first();
    const now = nowMsFn();
    if (!sess || now > Number(sess.expires_at_ms) || (clientId && sess.client_id !== clientId)) {
      if (sess && now > Number(sess.expires_at_ms)) {
        await db.prepare('DELETE FROM mcp_sessions WHERE session_id = ?').bind(sid).run();
      }
      return { ok: false, statusCode: 404, code: 'SESSION_NOT_FOUND', message: 'Invalid or expired Mcp-Session-Id.' };
    }
    await db.prepare('UPDATE mcp_sessions SET expires_at_ms = ? WHERE session_id = ?').bind(now + MCP_SESSION_TTL_MS, sid).run();
    return {
      ok: true,
      session: { sessionId: sess.session_id, protocolVersion: sess.protocol_version, clientId: sess.client_id, sub: sess.sub },
    };
  }

  async function handleMcpPost(request, env, cfg, oauthStore) {
    const db = env.DB;
    const correlationId = crypto.randomUUID();
    const corrHeaders = { 'X-Correlation-Id': correlationId };
    const expectedAudience = `${cfg.issuer}/mcp`;

    const tokenStr = extractBearer(request);
    const tokenResult = tokenStr
      ? await oauthStore.verifyAccessToken(tokenStr, { expectedAudience })
      : { ok: false, code: 'UNAUTHORIZED', message: 'Missing bearer token.' };
    const isAuthenticated = tokenResult.ok === true;

    const originCheck = validateOriginAndHost(request, {
      publicOrigin: cfg.publicOrigin,
      publicHost: cfg.publicHost,
      trustedOrigins: cfg.trustedOrigins,
      allowLoopback: cfg.allowLoopback,
      isAuthenticated,
    });
    if (!originCheck.ok) {
      await recordAudit(db, 'mcp_http_rejected', { correlationId, statusCode: originCheck.statusCode, outcome: originCheck.code });
      if (originCheck.statusCode === 401) {
        return jsonResponse(
          { ok: false, code: tokenResult.code || 'UNAUTHORIZED', message: tokenResult.message || originCheck.message },
          401,
          { ...corrHeaders, 'WWW-Authenticate': `Bearer resource_metadata="${cfg.issuer}/.well-known/oauth-protected-resource"` }
        );
      }
      return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode, corrHeaders);
    }

    if (!isAuthenticated) {
      await recordAudit(db, 'mcp_http_rejected', { correlationId, statusCode: 401, outcome: tokenResult.code });
      return jsonResponse(
        { ok: false, code: tokenResult.code, message: tokenResult.message },
        401,
        { ...corrHeaders, 'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${cfg.issuer}/.well-known/oauth-protected-resource"` }
      );
    }

    const reqCt = (request.headers.get('content-type') || '').toLowerCase();
    const reqAccept = request.headers.get('accept') || '';
    if (!reqCt.includes('application/json')) {
      return jsonResponse({ ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must include application/json.' }, 415, corrHeaders);
    }
    if (reqAccept.trim()) {
      const la = reqAccept.toLowerCase();
      if (!la.includes('application/json') && !la.includes('text/event-stream') && !la.includes('*/*')) {
        return jsonResponse({ ok: false, code: 'NOT_ACCEPTABLE', message: 'Accept must include application/json, text/event-stream, or */*.' }, 406, corrHeaders);
      }
    }

    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).length > MAX_RPC_BYTES) {
      return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Request body exceeds ${MAX_RPC_BYTES} bytes.` } }, 413, corrHeaders);
    }
    let msg;
    try {
      msg = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400, corrHeaders);
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return jsonResponse({
        jsonrpc: '2.0',
        id: msg && !Array.isArray(msg) && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: 'Invalid Request' },
      }, 400, corrHeaders);
    }

    const { id, method, params } = msg;
    const headerVersion = request.headers.get('mcp-protocol-version');
    if (method !== 'initialize' && typeof headerVersion === 'string' && headerVersion.trim()) {
      if (!STREAMABLE_HTTP_PROTOCOL_VERSIONS.includes(headerVersion.trim())) {
        return jsonResponse({
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          error: {
            code: -32602,
            message: `Unsupported Streamable HTTP MCP-Protocol-Version '${headerVersion.trim()}'. Supported: ${STREAMABLE_HTTP_PROTOCOL_VERSIONS.join(', ')}.`,
          },
        }, 400, corrHeaders);
      }
    }

    let activeSession = null;
    if (method !== 'initialize') {
      const sessCheck = await validateMcpSession(db, request, tokenResult.clientId);
      if (!sessCheck.ok) {
        return jsonResponse({ ok: false, code: sessCheck.code, message: sessCheck.message }, sessCheck.statusCode, corrHeaders);
      }
      activeSession = sessCheck.session;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      const hdrs = activeSession ? { 'Mcp-Session-Id': activeSession.sessionId, 'MCP-Protocol-Version': activeSession.protocolVersion } : {};
      return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store', ...corrHeaders, ...hdrs } });
    }

    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion.trim() : LATEST_STREAMABLE_HTTP_VERSION;
      if (requested === '2024-11-05') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          error: {
            code: -32602,
            message: `Unsupported Streamable HTTP protocolVersion '${requested}'. Legacy 2024-11-05 HTTP+SSE is not supported on /mcp.`,
          },
        }, 400, corrHeaders);
      }
      const negotiated = STREAMABLE_HTTP_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_STREAMABLE_HTTP_VERSION;
      const newSessionId = crypto.randomUUID();
      await db
        .prepare('INSERT INTO mcp_sessions (session_id, protocol_version, client_id, sub, expires_at_ms) VALUES (?, ?, ?, ?, ?)')
        .bind(newSessionId, negotiated, tokenResult.clientId || null, tokenResult.sub, nowMsFn() + MCP_SESSION_TTL_MS)
        .run();

      const { response } = sendMcpResponse(request, 200, {
        jsonrpc: '2.0',
        id: id !== undefined ? id : null,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      }, {
        ...corrHeaders,
        'Mcp-Session-Id': newSessionId,
        'MCP-Protocol-Version': negotiated,
      });
      await recordAudit(db, 'mcp_initialize', { correlationId, actor: tokenResult.sub, statusCode: 200, outcome: negotiated });
      return response;
    }

    const sessionHeaders = activeSession
      ? { ...corrHeaders, 'Mcp-Session-Id': activeSession.sessionId, 'MCP-Protocol-Version': activeSession.protocolVersion }
      : { ...corrHeaders, 'MCP-Protocol-Version': (typeof headerVersion === 'string' && headerVersion.trim()) || LATEST_STREAMABLE_HTTP_VERSION };

    if (method === 'ping') {
      return sendMcpResponse(request, 200, { jsonrpc: '2.0', id: id !== undefined ? id : null, result: {} }, sessionHeaders).response;
    }

    if (method === 'tools/list') {
      return sendMcpResponse(request, 200, { jsonrpc: '2.0', id: id !== undefined ? id : null, result: { tools: TOOL_DEFINITIONS } }, sessionHeaders).response;
    }

    if (method === 'tools/call') {
      const toolName = params && typeof params.name === 'string' ? params.name : '';
      const isReadTool = READ_ONLY_TOOLS.includes(toolName);
      const isWriteTool = WRITE_TOOLS.includes(toolName);
      if (!isReadTool && !isWriteTool) {
        return sendMcpResponse(request, 200, {
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'TOOL_NOT_FOUND', message: `Unknown or unauthorized tool: ${toolName}` }) }],
            isError: true,
          },
        }, sessionHeaders).response;
      }

      const requiredScope = isWriteTool ? 'mcp:inbox:write' : 'mcp:read';
      if (!tokenResult.scopes.includes(requiredScope)) {
        await recordAudit(db, 'mcp_scope_denied', { correlationId, actor: tokenResult.sub, toolName, statusCode: 403, outcome: 'INSUFFICIENT_SCOPE' });
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id: id !== undefined ? id : null,
            error: { code: -32003, message: `INSUFFICIENT_SCOPE: Tool '${toolName}' requires scope '${requiredScope}'.` },
          },
          403,
          {
            ...sessionHeaders,
            'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${requiredScope}", resource_metadata="${cfg.issuer}/.well-known/oauth-protected-resource"`,
          }
        );
      }

      const quota = await checkAndIncrementQuota(db, env, { isWrite: isWriteTool });
      if (!quota.ok) {
        return jsonResponse(
          { ok: false, code: 'QUOTA_EXHAUSTED', message: 'Daily Cloudflare Free-tier safety quota guard reached. Try again after UTC reset.' },
          429,
          { ...sessionHeaders, 'Retry-After': '3600' }
        );
      }

      const payload = await executeTool(db, env, toolName, params ? params.arguments : undefined, {
        actor: tokenResult.sub,
        submissionSource: 'chatgpt-web-oauth',
        correlationId,
      });
      await recordAudit(db, 'mcp_tool_call', {
        correlationId,
        actor: tokenResult.sub,
        toolName,
        statusCode: 200,
        outcome: payload && payload.ok ? 'OK' : (payload && payload.code) || 'ERROR',
      });

      const httpPayload = normalizeHttpToolPayload(toolName, payload);
      return sendMcpResponse(request, 200, {
        jsonrpc: '2.0',
        id: id !== undefined ? id : null,
        result: {
          content: [{ type: 'text', text: JSON.stringify(httpPayload) }],
          isError: Boolean(payload && payload.ok === false),
        },
      }, sessionHeaders).response;
    }

    return sendMcpResponse(request, 200, {
      jsonrpc: '2.0',
      id: id !== undefined ? id : null,
      error: { code: -32601, message: `Method not found: ${method}` },
    }, sessionHeaders).response;
  }

  async function fetch(request, env) {
    if (!env || !env.DB) {
      return jsonResponse({ ok: false, code: 'D1_NOT_BOUND', message: 'D1 binding DB is missing.' }, 500);
    }
    const db = env.DB;
    const reqUrl = new URL(request.url);
    const pathname = reqUrl.pathname;
    const method = request.method.toUpperCase();
    const cfg = getConfigFromEnv(request, env);

    try {
      // Public health & status (read-only, no secrets exposed)
      if (method === 'GET' && pathname === '/health') {
        const dbProbe = await db.prepare('SELECT 1 AS ok').first();
        const agent = await isLocalAgentOnline(db, nowMsFn(), Number(env.LOCAL_AGENT_HEARTBEAT_TTL_MS || 150000));
        return jsonResponse({
          ok: Boolean(dbProbe && dbProbe.ok === 1),
          service: SERVER_NAME,
          version: SERVER_VERSION,
          runtime: 'cloudflare-workers-free',
          database: 'cloudflare-d1-free',
          cloudHealth: dbProbe && dbProbe.ok === 1 ? 'HEALTHY' : 'DEGRADED',
          localAgentStatus: agent.status,
          lastAgentSeenAtUtc: agent.lastSeenAtUtc,
          timestampUtc: new Date(nowMsFn()).toISOString(),
        });
      }

      if (method === 'GET' && pathname === '/status') {
        const agent = await isLocalAgentOnline(db, nowMsFn(), Number(env.LOCAL_AGENT_HEARTBEAT_TTL_MS || 150000));
        const pendingRow = await db.prepare("SELECT COUNT(*) AS cnt FROM task_inbox WHERE status = 'INBOX_PENDING_OWNER_APPROVAL'").first();
        const dayUtc = new Date(nowMsFn()).toISOString().slice(0, 10);
        const quotaRow = await db.prepare('SELECT request_count, write_count FROM daily_quota_counters WHERE day_utc = ?').bind(dayUtc).first();
        return jsonResponse({
          ok: true,
          cloudHealth: 'HEALTHY',
          localAgent: agent,
          pendingInboxCount: Number((pendingRow && pendingRow.cnt) || 0),
          dailyQuota: {
            dayUtc,
            requestCount: Number((quotaRow && quotaRow.request_count) || 0),
            writeCount: Number((quotaRow && quotaRow.write_count) || 0),
            maxDailyRequestsGuard: Number(env.MAX_DAILY_REQUESTS_GUARD || 80000),
            maxDailyWritesGuard: Number(env.MAX_DAILY_WRITES_GUARD || 80000),
          },
          toolClassification: TOOL_CLASSIFICATION,
        });
      }

      // Outbound-only Windows Local Agent endpoints (Bearer LOCAL_AGENT_TOKEN)
      if (pathname.startsWith('/agent/')) {
        const auth = await authenticateLocalAgent(request, env);
        if (!auth.ok) {
          return jsonResponse({ ok: false, code: auth.code, message: auth.message }, auth.statusCode);
        }
        const isAgentWrite = method === 'POST' && pathname !== '/agent/requests/claim';
        const quota = await checkAndIncrementQuota(db, env, { isWrite: isAgentWrite });
        if (!quota.ok) {
          return jsonResponse(
            { ok: false, code: 'QUOTA_EXHAUSTED', message: 'Daily Cloudflare Free-tier safety quota guard reached.' },
            429,
            { 'Retry-After': '3600' }
          );
        }
        if (method === 'POST' && pathname === '/agent/heartbeat') {
          const body = await request.json().catch(() => ({}));
          const res = await recordAgentHeartbeat(db, {
            agentId: auth.agentId,
            agentVersion: body.agentVersion || '1.0.0',
            capabilities: Array.isArray(body.capabilities) ? body.capabilities : undefined,
            nowMs: nowMsFn(),
          });
          return jsonResponse(res);
        }
        if (method === 'POST' && pathname === '/agent/requests/claim') {
          const res = await claimNextLocalRequest(db, { agentId: auth.agentId, nowMs: nowMsFn() });
          return jsonResponse(res);
        }
        if (method === 'POST' && pathname.startsWith('/agent/requests/') && pathname.endsWith('/result')) {
          const requestId = pathname.slice('/agent/requests/'.length, -'/result'.length);
          const body = await request.json().catch(() => ({}));
          const res = await submitLocalRequestResult(db, {
            requestId,
            agentId: auth.agentId,
            ok: body.ok === true,
            result: body.result || null,
            errorCode: body.errorCode || null,
            errorMessage: body.errorMessage || null,
            nowMs: nowMsFn(),
          });
          return jsonResponse(res, res.statusCode || (res.ok ? 200 : 400));
        }
        if (method === 'POST' && pathname === '/agent/sync-metadata') {
          const body = await request.json().catch(() => ({}));
          const res = await syncPermittedMetadata(db, body, nowMsFn(), { agentId: auth.agentId });
          return jsonResponse(res, res.statusCode || (res.ok ? 200 : 400));
        }
        if (method === 'GET' && pathname === '/agent/inbox') {
          const onlyUnsynced = reqUrl.searchParams.get('onlyUnsynced') === '1';
          const sql = onlyUnsynced
            ? "SELECT * FROM task_inbox WHERE status = 'INBOX_PENDING_OWNER_APPROVAL' AND local_sync_status = 'PENDING_LOCAL_PULL' ORDER BY submitted_at_utc DESC LIMIT 50"
            : "SELECT * FROM task_inbox WHERE status = 'INBOX_PENDING_OWNER_APPROVAL' ORDER BY submitted_at_utc DESC LIMIT 50";
          const rows = await db.prepare(sql).all();
          const inbox = createCloudInbox(db, { nowMsFn });
          return jsonResponse({ ok: true, items: (rows.results || []).map((r) => inbox.formatRow(r)) });
        }
        if (method === 'POST' && pathname === '/agent/inbox/ack') {
          const body = await request.json().catch(() => ({}));
          const res = await ackInboxItemSynced(db, body);
          return jsonResponse(res, res.statusCode || (res.ok ? 200 : 400));
        }
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Unknown agent endpoint.' }, 404);
      }

      const oauthStore = createOAuthD1Store(db, { signingSecretB64: env.OAUTH_SIGNING_SECRET, nowMsFn });

      // RFC 9728 / RFC 8414 OAuth Discovery
      if (method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
        return jsonResponse({
          resource: `${cfg.issuer}/mcp`,
          authorization_servers: [cfg.issuer],
          scopes_supported: ['mcp:read', 'mcp:inbox:write'],
          bearer_methods_supported: ['header'],
        });
      }

      if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
        return jsonResponse({
          issuer: cfg.issuer,
          authorization_endpoint: `${cfg.issuer}/oauth/authorize`,
          token_endpoint: `${cfg.issuer}/oauth/token`,
          revocation_endpoint: `${cfg.issuer}/oauth/revoke`,
          registration_endpoint: `${cfg.issuer}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: ['mcp:read', 'mcp:inbox:write'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      }

      if (method === 'POST' && pathname === '/oauth/register') {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
        const body = await request.json().catch(() => ({}));
        const client = await oauthStore.registerClient(body);
        return jsonResponse(client, 201);
      }

      if (method === 'GET' && pathname === '/oauth/authorize') {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true, allowTopLevelNavigationGet: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);

        const clientId = reqUrl.searchParams.get('client_id') || '';
        const redirectUri = reqUrl.searchParams.get('redirect_uri') || '';
        const state = reqUrl.searchParams.get('state') || '';
        const scope = reqUrl.searchParams.get('scope') || 'mcp:read mcp:inbox:write';
        const resource = reqUrl.searchParams.get('resource') || `${cfg.issuer}/mcp`;
        const codeChallenge = reqUrl.searchParams.get('code_challenge') || '';
        const codeChallengeMethod = reqUrl.searchParams.get('code_challenge_method') || '';
        const client = await oauthStore.getClient(clientId);
        if (!client || !client.redirect_uris.includes(redirectUri) || codeChallengeMethod !== 'S256' || !codeChallenge) {
          return jsonResponse({ error: 'invalid_request', error_description: 'Invalid client_id, redirect_uri, or missing PKCE S256.' }, 400);
        }
        const { sessionId } = await oauthStore.createAuthSession({
          clientId,
          redirectUri,
          state,
          scope,
          codeChallenge,
          codeChallengeMethod,
          resource,
        });
        const redirectOrigin = new URL(redirectUri).origin;
        const isHttps = cfg.publicOrigin.startsWith('https://');
        const cookieFlags = [
          `gov_oauth_sid=${sessionId}`,
          'HttpOnly',
          'SameSite=Lax',
          'Path=/oauth/authorize',
          'Max-Age=300',
          ...(isHttps ? ['Secure'] : []),
        ].join('; ');
        const requiresPasscode = Boolean(env.OWNER_CONSENT_PASSCODE_HASH && env.OWNER_CONSENT_PASSCODE_HASH.trim());
        const passcodeInput = requiresPasscode
          ? `<p><label>Owner Passcode: <input type="password" name="passcode" required /></label></p>`
          : '';

        return htmlResponse(
          `<!doctype html><html><body>
          <h2>Governance Cloud MCP Authorization</h2>
          <p>Client: <strong>${escapeHtml(client.client_name)}</strong></p>
          <p>Scopes: <code>${escapeHtml(scope)}</code></p>
          <form method="POST" action="/oauth/authorize">
            <input type="hidden" name="csrf" value="${escapeHtml(sessionId)}" />
            <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
            <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
            <input type="hidden" name="state" value="${escapeHtml(state)}" />
            ${passcodeInput}
            <button type="submit" name="decision" value="approve">Approve</button>
            <button type="submit" name="decision" value="deny">Deny</button>
          </form></body></html>`,
          200,
          { 'Set-Cookie': cookieFlags },
          { formActionOrigins: [redirectOrigin] }
        );
      }

      if (method === 'POST' && pathname === '/oauth/authorize') {
        const originCheck = validateOriginAndHost(request, {
          ...cfg,
          trustedOrigins: [cfg.publicOrigin, ...cfg.trustedOrigins],
          isAuthenticated: true,
        });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);

        const raw = await request.text();
        const ct = request.headers.get('content-type') || '';
        const params = ct.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        const cookies = parseCookies(request.headers.get('cookie'));
        const cookieSid = typeof cookies.gov_oauth_sid === 'string' ? cookies.gov_oauth_sid : '';
        const formCsrf = typeof params.csrf === 'string' ? params.csrf : '';
        if (!cookieSid) {
          return jsonResponse({ error: 'invalid_request', error_description: 'Missing or invalid authorization session cookie.' }, 400);
        }
        if (!formCsrf || !timingSafeEqualStr(cookieSid, formCsrf)) {
          return jsonResponse({ error: 'invalid_request', error_description: 'Invalid or expired authorization session.' }, 400);
        }

        if (env.OWNER_CONSENT_PASSCODE_HASH && env.OWNER_CONSENT_PASSCODE_HASH.trim() && params.decision === 'approve') {
          const providedHash = await sha256Hex(String(params.passcode || ''));
          if (!timingSafeEqualStr(providedHash.toLowerCase(), env.OWNER_CONSENT_PASSCODE_HASH.trim().toLowerCase())) {
            return jsonResponse({ error: 'access_denied', error_description: 'Invalid Owner consent passcode.' }, 403);
          }
        }

        const pending = await oauthStore.consumeAuthSession({
          sessionId: formCsrf,
          clientId: params.client_id,
          redirectUri: params.redirect_uri,
          state: params.state,
        });

        const isHttps = cfg.publicOrigin.startsWith('https://');
        const clearCookie = ['gov_oauth_sid=', 'HttpOnly', 'SameSite=Lax', 'Path=/oauth/authorize', 'Max-Age=0', ...(isHttps ? ['Secure'] : [])].join('; ');
        const target = new URL(pending.redirectUri);
        if (params.decision !== 'approve') {
          target.searchParams.set('error', 'access_denied');
          if (pending.state) target.searchParams.set('state', pending.state);
          return new Response(null, { status: 302, headers: { Location: target.toString(), 'Set-Cookie': clearCookie } });
        }

        const code = await oauthStore.createAuthorizationCode({
          clientId: pending.clientId,
          redirectUri: pending.redirectUri,
          codeChallenge: pending.codeChallenge,
          codeChallengeMethod: pending.codeChallengeMethod,
          scope: pending.scope,
          ownerConfirmed: true,
          resource: pending.resource || null,
        });
        await recordAudit(db, 'oauth_authorize_approved', { actor: pending.clientId, statusCode: 302, outcome: 'CODE_ISSUED' });
        target.searchParams.set('code', code);
        if (pending.state) target.searchParams.set('state', pending.state);
        return new Response(null, { status: 302, headers: { Location: target.toString(), 'Set-Cookie': clearCookie } });
      }

      if (method === 'POST' && pathname === '/oauth/token') {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
        const raw = await request.text();
        const ct = request.headers.get('content-type') || '';
        const params = ct.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        let tokenClientId = params.client_id;
        const authHdr = request.headers.get('authorization') || '';
        if (!tokenClientId && authHdr.startsWith('Basic ')) {
          try {
            const decoded = atob(authHdr.slice(6));
            const colonIdx = decoded.indexOf(':');
            tokenClientId = colonIdx >= 0 ? decodeURIComponent(decoded.slice(0, colonIdx)) : decodeURIComponent(decoded);
          } catch {}
        }
        const defaultResource = `${cfg.issuer}/mcp`;
        if (params.grant_type === 'authorization_code') {
          const tokens = await oauthStore.exchangeAuthorizationCode({
            code: params.code,
            clientId: tokenClientId,
            redirectUri: params.redirect_uri,
            codeVerifier: params.code_verifier,
            resource: params.resource || null,
            defaultResource,
          });
          return jsonResponse(tokens, 200);
        }
        if (params.grant_type === 'refresh_token') {
          const tokens = await oauthStore.exchangeRefreshToken({
            refreshToken: params.refresh_token,
            clientId: tokenClientId,
            resource: params.resource || null,
            defaultResource,
          });
          return jsonResponse(tokens, 200);
        }
        return jsonResponse({ error: 'unsupported_grant_type' }, 400);
      }

      if (method === 'POST' && pathname === '/oauth/revoke') {
        const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: true });
        if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
        const raw = await request.text();
        const ct = request.headers.get('content-type') || '';
        const params = ct.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        await oauthStore.revokeToken(params.token);
        return jsonResponse({ revoked: true });
      }

      if (pathname === '/mcp') {
        if (method === 'POST') return handleMcpPost(request, env, cfg, oauthStore);
        if (method === 'GET') {
          const tokenStr = extractBearer(request);
          const tokenResult = tokenStr
            ? await oauthStore.verifyAccessToken(tokenStr, { expectedAudience: `${cfg.issuer}/mcp` })
            : { ok: false };
          const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: tokenResult.ok === true });
          if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
          if (!tokenResult.ok) return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Bearer token required.' }, 401);
          return jsonResponse({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Use POST /mcp for Streamable HTTP JSON-RPC requests.' }, 405, { Allow: 'POST, DELETE' });
        }
        if (method === 'DELETE') {
          const tokenStr = extractBearer(request);
          const tokenResult = tokenStr
            ? await oauthStore.verifyAccessToken(tokenStr, { expectedAudience: `${cfg.issuer}/mcp` })
            : { ok: false };
          const originCheck = validateOriginAndHost(request, { ...cfg, isAuthenticated: tokenResult.ok === true });
          if (!originCheck.ok) return jsonResponse({ ok: false, code: originCheck.code, message: originCheck.message }, originCheck.statusCode);
          if (!tokenResult.ok) return jsonResponse({ ok: false, code: tokenResult.code || 'UNAUTHORIZED', message: 'Bearer token required.' }, 401);
          const rawSid = request.headers.get('mcp-session-id');
          if (rawSid && rawSid.trim()) {
            await db.prepare('DELETE FROM mcp_sessions WHERE session_id = ?').bind(rawSid.trim()).run();
          }
          return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
        }
      }

      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' }, 404);
    } catch (err) {
      if (err instanceof OAuthD1Error) {
        return jsonResponse({ error: err.code, error_description: err.message }, err.statusCode || 400);
      }
      return jsonResponse({ ok: false, code: 'INTERNAL_ERROR', message: 'Internal server error.' }, 500);
    }
  }

  return { fetch };
}

const defaultWorker = createCloudWorker();
export default defaultWorker;

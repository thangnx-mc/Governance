// Cloud-side Coordinator for the Outbound-Only Windows Local Agent.
// Strictly read-only local operations; never authorizes approvals or dispatch.

import { sha256Hex, timingSafeEqualStr } from './crypto-web.js';

export const ALLOWED_LOCAL_TOOLS = Object.freeze([
  'read_project_file',
  'list_project_docs',
  'list_reports',
  'get_local_evidence',
  'get_project_context',
]);

const FORBIDDEN_METADATA_KEYS = new Set([
  'rootPath',
  'allowedReadRoots',
  'docsRoot',
  'reportsRoot',
  'dpapi',
  'ciphertext',
  'token',
  'secret',
  'password',
]);

export async function authenticateLocalAgent(request, env) {
  const expectedHash = typeof env.LOCAL_AGENT_TOKEN_HASH === 'string' ? env.LOCAL_AGENT_TOKEN_HASH.trim().toLowerCase() : '';
  if (!expectedHash) {
    return { ok: false, statusCode: 503, code: 'LOCAL_AGENT_AUTH_NOT_CONFIGURED', message: 'LOCAL_AGENT_TOKEN_HASH is not configured.' };
  }
  const auth = request.headers.get('authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) {
    return { ok: false, statusCode: 401, code: 'UNAUTHORIZED_AGENT', message: 'Missing Local Agent bearer token.' };
  }
  const providedHash = (await sha256Hex(m[1].trim())).toLowerCase();
  if (!timingSafeEqualStr(providedHash, expectedHash)) {
    return { ok: false, statusCode: 401, code: 'UNAUTHORIZED_AGENT', message: 'Invalid Local Agent bearer token.' };
  }
  const agentId = (request.headers.get('x-governance-agent-id') || 'win-local-agent-1').trim().slice(0, 64);
  return { ok: true, agentId };
}

export async function isLocalAgentOnline(db, nowMs, ttlMs = 45000) {
  const row = await db
    .prepare('SELECT agent_id, agent_version, capabilities_json, last_seen_ms, updated_at_utc FROM local_agent_heartbeats ORDER BY last_seen_ms DESC LIMIT 1')
    .first();
  if (!row) {
    return { online: false, status: 'LOCAL_AGENT_OFFLINE', agentId: null, lastSeenAtUtc: null };
  }
  const online = nowMs - Number(row.last_seen_ms) <= ttlMs;
  return {
    online,
    status: online ? 'LOCAL_AGENT_ONLINE' : 'LOCAL_AGENT_OFFLINE',
    agentId: row.agent_id,
    agentVersion: row.agent_version,
    lastSeenAtUtc: row.updated_at_utc,
  };
}

export async function recordAgentHeartbeat(db, { agentId, agentVersion = '1.0.0', capabilities = ALLOWED_LOCAL_TOOLS, nowMs = Date.now() }) {
  const updatedAtUtc = new Date(nowMs).toISOString();
  await db
    .prepare(
      `INSERT INTO local_agent_heartbeats (agent_id, agent_version, capabilities_json, last_seen_ms, updated_at_utc)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         agent_version = excluded.agent_version,
         capabilities_json = excluded.capabilities_json,
         last_seen_ms = excluded.last_seen_ms,
         updated_at_utc = excluded.updated_at_utc`
    )
    .bind(agentId, String(agentVersion).slice(0, 32), JSON.stringify(capabilities), nowMs, updatedAtUtc)
    .run();
  return { ok: true, agentId, status: 'LOCAL_AGENT_ONLINE', updatedAtUtc };
}

export async function enqueueLocalRequest(
  db,
  { toolName, args = {}, requestedBy = 'owner-oauth-approved', idempotencyKey = null, correlationId = null, ttlMs = 45000, maxAttempts = 2, nowMs = Date.now() }
) {
  if (!ALLOWED_LOCAL_TOOLS.includes(toolName)) {
    return { ok: false, code: 'UNAUTHORIZED_LOCAL_TOOL', message: `Tool '${toolName}' cannot be dispatched to Local Agent.` };
  }

  if (idempotencyKey) {
    const existing = await db.prepare('SELECT * FROM local_requests WHERE idempotency_key = ?').bind(idempotencyKey).first();
    if (existing) {
      return { ok: true, deduplicated: true, request: existing };
    }
  }

  const requestId = `lreq_${crypto.randomUUID()}`;
  const resolvedCorrelationId = typeof correlationId === 'string' && correlationId.trim() ? correlationId.trim() : crypto.randomUUID();
  const enqueuedAtUtc = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlMs;
  await db
    .prepare(
      `INSERT INTO local_requests
       (request_id, idempotency_key, correlation_id, tool_name, args_json, requested_by, status, attempt_count, max_attempts, expires_at_ms, enqueued_at_utc, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?, ?, ?)`
    )
    .bind(requestId, idempotencyKey, resolvedCorrelationId, toolName, JSON.stringify(args || {}), requestedBy, maxAttempts, expiresAtMs, enqueuedAtUtc, nowMs, nowMs)
    .run();

  const created = await db.prepare('SELECT * FROM local_requests WHERE request_id = ?').bind(requestId).first();
  return { ok: true, deduplicated: false, request: created };
}

export async function claimNextLocalRequest(db, { agentId, nowMs = Date.now(), claimLeaseMs = 20000 }) {
  // Piggyback heartbeat refresh on active claim poll to avoid redundant heartbeat requests
  await recordAgentHeartbeat(db, { agentId, nowMs });

  const pendingInboxRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM task_inbox WHERE status = 'INBOX_PENDING_OWNER_APPROVAL' AND local_sync_status = 'PENDING_LOCAL_PULL'")
    .first();
  const hasPendingInbox = Boolean(pendingInboxRow && Number(pendingInboxRow.cnt) > 0);

  // 1. Expire timed-out pending or abandoned claimed requests
  await db
    .prepare("UPDATE local_requests SET status = 'EXPIRED', error_code = 'TASK_EXPIRED', error_message = 'Local request TTL exceeded.', updated_at_ms = ? WHERE status IN ('PENDING', 'CLAIMED') AND expires_at_ms <= ?")
    .bind(nowMs, nowMs)
    .run();

  // Requeue claimed requests whose lease expired before completion (if attempts remain)
  await db
    .prepare("UPDATE local_requests SET status = 'PENDING', claimed_by = NULL, claimed_at_ms = NULL, claimed_at_utc = NULL, updated_at_ms = ? WHERE status = 'CLAIMED' AND claimed_at_ms <= ? AND attempt_count < max_attempts AND expires_at_ms > ?")
    .bind(nowMs, nowMs - claimLeaseMs, nowMs)
    .run();

  // 2. Find candidates and claim atomically (only 1 winner under concurrent claims)
  const candidates = await db
    .prepare("SELECT request_id FROM local_requests WHERE status = 'PENDING' AND expires_at_ms > ? AND attempt_count < max_attempts ORDER BY created_at_ms ASC LIMIT 5")
    .bind(nowMs)
    .all();

  const claimedAtUtc = new Date(nowMs).toISOString();
  for (const row of candidates.results || []) {
    const upd = await db
      .prepare(
        `UPDATE local_requests
         SET status = 'CLAIMED', claimed_by = ?, claimed_at_ms = ?, claimed_at_utc = ?, attempt_count = attempt_count + 1, updated_at_ms = ?
         WHERE request_id = ? AND status = 'PENDING' AND expires_at_ms > ? AND attempt_count < max_attempts`
      )
      .bind(agentId, nowMs, claimedAtUtc, nowMs, row.request_id, nowMs)
      .run();

    if (upd.meta && upd.meta.changes === 1) {
      const claimed = await db.prepare('SELECT * FROM local_requests WHERE request_id = ?').bind(row.request_id).first();
      return {
        ok: true,
        hasPendingInbox,
        claimed: {
          requestId: claimed.request_id,
          correlationId: claimed.correlation_id || null,
          toolName: claimed.tool_name,
          args: JSON.parse(claimed.args_json),
          requestedBy: claimed.requested_by,
          attemptCount: claimed.attempt_count,
          expiresAtMs: claimed.expires_at_ms,
          enqueuedAtUtc: claimed.enqueued_at_utc || null,
          claimedAtUtc: claimed.claimed_at_utc || null,
        },
      };
    }
  }

  return { ok: true, hasPendingInbox, claimed: null };
}

export async function submitLocalRequestResult(db, { requestId, agentId, ok, result = null, errorCode = null, errorMessage = null, nowMs = Date.now() }) {
  const existing = await db.prepare('SELECT * FROM local_requests WHERE request_id = ?').bind(requestId).first();
  if (!existing) {
    return { ok: false, statusCode: 404, code: 'REQUEST_NOT_FOUND', message: 'Local request not found.' };
  }
  if (existing.status === 'COMPLETED' || existing.status === 'FAILED') {
    if (existing.claimed_by === agentId) {
      return { ok: true, idempotent: true, status: existing.status };
    }
    return { ok: false, statusCode: 409, code: 'ALREADY_FINALIZED', message: 'Request already finalized by another claim.' };
  }
  if (existing.status === 'EXPIRED' || nowMs > existing.expires_at_ms) {
    await db
      .prepare("UPDATE local_requests SET status = 'EXPIRED', error_code = 'TASK_EXPIRED', updated_at_ms = ? WHERE request_id = ?")
      .bind(nowMs, requestId)
      .run();
    return { ok: false, statusCode: 410, code: 'TASK_EXPIRED', message: 'Local request has expired.' };
  }
  if (existing.status !== 'CLAIMED' || existing.claimed_by !== agentId) {
    return { ok: false, statusCode: 403, code: 'CLAIM_OWNERSHIP_MISMATCH', message: 'Request is not claimed by this agent.' };
  }

  const nextStatus = ok ? 'COMPLETED' : 'FAILED';
  const resultJson = ok ? JSON.stringify(result) : null;
  const completedAtUtc = new Date(nowMs).toISOString();
  await db
    .prepare(
      `UPDATE local_requests
       SET status = ?, result_json = ?, error_code = ?, error_message = ?, completed_at_utc = ?, updated_at_ms = ?
       WHERE request_id = ? AND status = 'CLAIMED' AND claimed_by = ?`
    )
    .bind(nextStatus, resultJson, ok ? null : String(errorCode || 'LOCAL_EXECUTION_ERROR'), ok ? null : String(errorMessage || ''), completedAtUtc, nowMs, requestId, agentId)
    .run();

  return { ok: true, idempotent: false, status: nextStatus, completedAtUtc };
}

export async function getLocalRequestStatus(db, requestId) {
  const row = await db.prepare('SELECT * FROM local_requests WHERE request_id = ?').bind(requestId).first();
  if (!row) return null;
  return {
    requestId: row.request_id,
    correlationId: row.correlation_id || null,
    status: row.status,
    result: row.result_json ? JSON.parse(row.result_json) : null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    enqueuedAtUtc: row.enqueued_at_utc || null,
    claimedAtUtc: row.claimed_at_utc || null,
    completedAtUtc: row.completed_at_utc || null,
  };
}

function buildUpsertSyncStateStatement(
  db,
  { status, nowIso, lastSuccessAtUtc = null, agentId = null, projectsCount = 0, tasksCount = 0, errorCode = null, errorMessage = null }
) {
  return db
    .prepare(
      `INSERT INTO metadata_sync_state
       (singleton_id, last_sync_status, last_sync_at_utc, last_success_at_utc, source_agent_id, source_projects_count, source_tasks_count, last_error_code, last_error_message)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(singleton_id) DO UPDATE SET
         last_sync_status = excluded.last_sync_status,
         last_sync_at_utc = excluded.last_sync_at_utc,
         last_success_at_utc = COALESCE(excluded.last_success_at_utc, metadata_sync_state.last_success_at_utc),
         source_agent_id = COALESCE(excluded.source_agent_id, metadata_sync_state.source_agent_id),
         source_projects_count = excluded.source_projects_count,
         source_tasks_count = excluded.source_tasks_count,
         last_error_code = excluded.last_error_code,
         last_error_message = excluded.last_error_message`
    )
    .bind(
      status,
      nowIso,
      lastSuccessAtUtc,
      agentId ? String(agentId).slice(0, 64) : null,
      Number(projectsCount || 0),
      Number(tasksCount || 0),
      errorCode ? String(errorCode).slice(0, 64) : null,
      errorMessage ? String(errorMessage).slice(0, 500) : null
    );
}

async function upsertSyncState(db, params) {
  await buildUpsertSyncStateStatement(db, params).run();
}

export async function getMetadataSyncProvenance(db) {
  const row = await db.prepare('SELECT * FROM metadata_sync_state WHERE singleton_id = 1').first();
  if (!row) {
    return {
      status: 'NEVER_SYNCED',
      lastSyncAtUtc: null,
      lastSuccessAtUtc: null,
      sourceAgentId: null,
      sourceProjectsCount: null,
      sourceTasksCount: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
  }
  return {
    status: row.last_sync_status,
    lastSyncAtUtc: row.last_sync_at_utc,
    lastSuccessAtUtc: row.last_success_at_utc || null,
    sourceAgentId: row.source_agent_id || null,
    sourceProjectsCount: Number(row.source_projects_count || 0),
    sourceTasksCount: Number(row.source_tasks_count || 0),
    lastErrorCode: row.last_error_code || null,
    lastErrorMessage: row.last_error_message || null,
  };
}

export async function syncPermittedMetadata(db, body = {}, nowMs = Date.now(), { agentId = null } = {}) {
  const updatedAtUtc = new Date(nowMs).toISOString();
  async function failValidation(code, message) {
    await upsertSyncState(db, {
      status: 'SYNC_FAILED',
      nowIso: updatedAtUtc,
      lastSuccessAtUtc: null,
      agentId,
      projectsCount: 0,
      tasksCount: 0,
      errorCode: code,
      errorMessage: message,
    });
    return { ok: false, statusCode: 400, code, syncStatus: 'SYNC_FAILED', message };
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return failValidation('INVALID_METADATA_PAYLOAD', 'Metadata sync body must be a JSON object.');
  }

  if (body.syncError || body.sourceReadVerified === false) {
    const errCode = (body.syncError && body.syncError.code) || 'LOCAL_METADATA_READ_FAILED';
    const errMsg = (body.syncError && body.syncError.message) || 'Local metadata source read failed or was unverified.';
    await upsertSyncState(db, {
      status: 'SYNC_FAILED',
      nowIso: updatedAtUtc,
      lastSuccessAtUtc: null,
      agentId,
      projectsCount: 0,
      tasksCount: 0,
      errorCode: errCode,
      errorMessage: errMsg,
    });
    return {
      ok: true,
      syncStatus: 'SYNC_FAILED',
      recordedFailure: true,
      errorCode: errCode,
      updatedAtUtc,
    };
  }

  if (body.projects !== undefined && !Array.isArray(body.projects)) {
    return failValidation('INVALID_METADATA_PAYLOAD', 'projects must be an array.');
  }
  if (body.tasks !== undefined && !Array.isArray(body.tasks)) {
    return failValidation('INVALID_METADATA_PAYLOAD', 'tasks must be an array.');
  }

  const rawProjects = Array.isArray(body.projects) ? body.projects : [];
  const rawTasks = Array.isArray(body.tasks) ? body.tasks : [];

  // Pre-write strict validation across EVERY entry before any DB writes occur
  const validProjects = [];
  for (let i = 0; i < rawProjects.length; i += 1) {
    const p = rawProjects[i];
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      return failValidation('INVALID_METADATA_PAYLOAD', `Project entry at index ${i} must be a non-null object.`);
    }
    for (const k of Object.keys(p)) {
      if (FORBIDDEN_METADATA_KEYS.has(k)) {
        return failValidation('FORBIDDEN_PRIVATE_FIELD', `Field '${k}' is prohibited in cloud metadata.`);
      }
    }
    if (typeof p.projectId !== 'string' || !p.projectId.trim()) {
      return failValidation('INVALID_METADATA_PAYLOAD', `Project entry at index ${i} is missing a non-empty projectId.`);
    }
    if (p.status !== undefined && p.status !== 'ACTIVE' && p.status !== 'ARCHIVED') {
      return failValidation('INVALID_METADATA_PAYLOAD', `Project entry at index ${i} has invalid status.`);
    }
    validProjects.push(p);
  }

  const validTasks = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const t = rawTasks[i];
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      return failValidation('INVALID_METADATA_PAYLOAD', `Task entry at index ${i} must be a non-null object.`);
    }
    for (const k of Object.keys(t)) {
      if (FORBIDDEN_METADATA_KEYS.has(k)) {
        return failValidation('FORBIDDEN_PRIVATE_FIELD', `Field '${k}' is prohibited in cloud metadata.`);
      }
    }
    if (typeof t.projectId !== 'string' || !t.projectId.trim()) {
      return failValidation('INVALID_METADATA_PAYLOAD', `Task entry at index ${i} is missing a non-empty projectId.`);
    }
    if (typeof t.taskId !== 'string' || !t.taskId.trim()) {
      return failValidation('INVALID_METADATA_PAYLOAD', `Task entry at index ${i} is missing a non-empty taskId.`);
    }
    validTasks.push(t);
  }

  if (validProjects.length === 0 && validTasks.length === 0 && body.sourceReadVerified !== true) {
    return failValidation('UNVERIFIED_EMPTY_SYNC', 'Empty metadata sync requires sourceReadVerified=true.');
  }

  // Build one atomic batch of upserts + optional fullSync pruning + metadata_sync_state update
  const statements = [];
  for (const p of validProjects) {
    statements.push(
      db
        .prepare(
          `INSERT INTO projects_metadata (project_id, name, status, active_phase, description, updated_at_utc)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id) DO UPDATE SET
             name = excluded.name,
             status = excluded.status,
             active_phase = excluded.active_phase,
             description = excluded.description,
             updated_at_utc = excluded.updated_at_utc`
        )
        .bind(
          p.projectId.trim(),
          String(p.name || p.projectId).slice(0, 120),
          p.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
          p.activePhase ? String(p.activePhase).slice(0, 40) : null,
          p.description ? String(p.description).slice(0, 1000) : null,
          updatedAtUtc
        )
    );
  }

  for (const t of validTasks) {
    statements.push(
      db
        .prepare(
          `INSERT INTO tasks_metadata
           (project_id, task_id, phase, title, status, scope, dependencies_json, deliverables_json, acceptance_criteria_json, updated_at_utc)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, task_id) DO UPDATE SET
             phase = excluded.phase,
             title = excluded.title,
             status = excluded.status,
             scope = excluded.scope,
             dependencies_json = excluded.dependencies_json,
             deliverables_json = excluded.deliverables_json,
             acceptance_criteria_json = excluded.acceptance_criteria_json,
             updated_at_utc = excluded.updated_at_utc`
        )
        .bind(
          t.projectId.trim(),
          t.taskId.trim(),
          t.phase ? String(t.phase).slice(0, 40) : null,
          String(t.title || '').slice(0, 140),
          String(t.status || 'UNKNOWN').slice(0, 64),
          t.scope ? String(t.scope).slice(0, 4000) : null,
          JSON.stringify(Array.isArray(t.dependencies) ? t.dependencies : []),
          JSON.stringify(Array.isArray(t.deliverables) ? t.deliverables : []),
          JSON.stringify(Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria : []),
          updatedAtUtc
        )
    );
  }

  const pruneProjectsIndices = [];
  const pruneTasksIndices = [];
  if (body.fullSync === true) {
    const activeProjectIds = [...new Set(validProjects.map((p) => p.projectId.trim()))];
    if (activeProjectIds.length === 0) {
      pruneProjectsIndices.push(statements.length);
      statements.push(db.prepare('DELETE FROM projects_metadata'));
    } else if (activeProjectIds.length <= 500) {
      const placeholders = activeProjectIds.map(() => '?').join(', ');
      pruneProjectsIndices.push(statements.length);
      statements.push(db.prepare(`DELETE FROM projects_metadata WHERE project_id NOT IN (${placeholders})`).bind(...activeProjectIds));
    } else {
      const activeSet = new Set(activeProjectIds);
      const existingProjects = await db.prepare('SELECT project_id FROM projects_metadata').all();
      for (const row of existingProjects.results || []) {
        if (!activeSet.has(row.project_id)) {
          pruneProjectsIndices.push(statements.length);
          statements.push(db.prepare('DELETE FROM projects_metadata WHERE project_id = ?').bind(row.project_id));
        }
      }
    }

    const activeTaskKeys = [...new Set(validTasks.map((t) => `${t.projectId.trim()}::${t.taskId.trim()}`))];
    if (activeTaskKeys.length === 0) {
      pruneTasksIndices.push(statements.length);
      statements.push(db.prepare('DELETE FROM tasks_metadata'));
    } else if (activeTaskKeys.length <= 500) {
      const placeholders = activeTaskKeys.map(() => '?').join(', ');
      pruneTasksIndices.push(statements.length);
      statements.push(db.prepare(`DELETE FROM tasks_metadata WHERE (project_id || '::' || task_id) NOT IN (${placeholders})`).bind(...activeTaskKeys));
    } else {
      const activeTaskSet = new Set(activeTaskKeys);
      const existingTasks = await db.prepare('SELECT project_id, task_id FROM tasks_metadata').all();
      for (const row of existingTasks.results || []) {
        if (!activeTaskSet.has(`${row.project_id}::${row.task_id}`)) {
          pruneTasksIndices.push(statements.length);
          statements.push(
            db.prepare('DELETE FROM tasks_metadata WHERE project_id = ? AND task_id = ?').bind(row.project_id, row.task_id)
          );
        }
      }
    }
  }

  const syncStatus = validProjects.length === 0 && validTasks.length === 0 ? 'SYNCED_EMPTY' : 'SYNCED';
  statements.push(
    buildUpsertSyncStateStatement(db, {
      status: syncStatus,
      nowIso: updatedAtUtc,
      lastSuccessAtUtc: updatedAtUtc,
      agentId,
      projectsCount: validProjects.length,
      tasksCount: validTasks.length,
      errorCode: null,
      errorMessage: null,
    })
  );

  let batchResults;
  try {
    batchResults = await db.batch(statements);
  } catch (batchErr) {
    const errMsg = batchErr && batchErr.message ? String(batchErr.message) : 'Atomic D1 batch sync failed.';
    try {
      await upsertSyncState(db, {
        status: 'SYNC_FAILED',
        nowIso: updatedAtUtc,
        lastSuccessAtUtc: null,
        agentId,
        projectsCount: 0,
        tasksCount: 0,
        errorCode: 'D1_SYNC_BATCH_FAILED',
        errorMessage: errMsg,
      });
    } catch {
      // Best-effort provenance update when DB itself is failing
    }
    return {
      ok: false,
      statusCode: 500,
      code: 'D1_SYNC_BATCH_FAILED',
      syncStatus: 'SYNC_FAILED',
      message: 'Atomic metadata sync failed; no partial metadata changes were applied.',
    };
  }

  let prunedProjects = 0;
  for (const idx of pruneProjectsIndices) {
    prunedProjects += Number((batchResults[idx] && batchResults[idx].meta && batchResults[idx].meta.changes) || 0);
  }
  let prunedTasks = 0;
  for (const idx of pruneTasksIndices) {
    prunedTasks += Number((batchResults[idx] && batchResults[idx].meta && batchResults[idx].meta.changes) || 0);
  }

  return {
    ok: true,
    syncStatus,
    syncedProjects: validProjects.length,
    syncedTasks: validTasks.length,
    prunedProjects,
    prunedTasks,
    updatedAtUtc,
  };
}

export async function ackInboxItemSynced(db, { projectId, taskId } = {}) {
  if (typeof projectId !== 'string' || !projectId.trim() || typeof taskId !== 'string' || !taskId.trim()) {
    return { ok: false, statusCode: 400, code: 'INVALID_INPUT', message: 'projectId and taskId are required.' };
  }
  const upd = await db
    .prepare(
      `UPDATE task_inbox
       SET local_sync_status = 'SYNCED_TO_LOCAL_INBOX'
       WHERE project_id = ? AND task_id = ? AND status = 'INBOX_PENDING_OWNER_APPROVAL'`
    )
    .bind(projectId.trim(), taskId.trim())
    .run();
  return {
    ok: true,
    projectId: projectId.trim(),
    taskId: taskId.trim(),
    updated: Boolean(upd.meta && upd.meta.changes === 1),
  };
}

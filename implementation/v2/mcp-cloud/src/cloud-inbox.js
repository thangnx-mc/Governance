// D1-backed Task Inbox Validator & Cloud Persistence (Workers Free / D1 Free).
// Preserves the exact validation rules and INBOX_PENDING_OWNER_APPROVAL boundary
// of implementation/v2/core/src/task-inbox.js.

import { sha256Hex } from './crypto-web.js';

export const TASK_ID_RE = /^[A-Z0-9-]+$/;
export const MAX_PAYLOAD_BYTES = 32 * 1024;
export const MAX_SUBMISSIONS_PER_MINUTE = 10;
export const MAX_PENDING_INBOX_ITEMS = 50;

const CALLER_ALLOWED_FIELDS = new Set([
  'taskId',
  'projectId',
  'phase',
  'title',
  'scope',
  'nonGoals',
  'dependencies',
  'deliverables',
  'acceptanceCriteria',
]);

const SERVER_OWNED_FIELDS = new Set([
  'submissionSource',
  'submittedBy',
  'submittedAtUtc',
  'approvalSource',
  'approvedPrincipal',
  'approvedBy',
  'approvedAtUtc',
  'rejectedAtUtc',
  'rejectionReason',
  'status',
  'payloadHash',
]);

const encoder = new TextEncoder();

function utf8ByteLength(str) {
  return encoder.encode(str).length;
}

function validateStringArray(val, field, { minItems = 0, maxItems = 50, maxItemLen = 500 } = {}) {
  const errs = [];
  if (!Array.isArray(val)) {
    errs.push({ field, code: 'INVALID_TYPE', message: `${field} must be an array of strings.` });
    return errs;
  }
  if (val.length < minItems) {
    errs.push({ field, code: 'REQUIRED_NON_EMPTY', message: `${field} must contain at least ${minItems} item(s).` });
  }
  if (val.length > maxItems) {
    errs.push({ field, code: 'TOO_MANY_ITEMS', message: `${field} must contain at most ${maxItems} items.` });
  }
  for (let i = 0; i < val.length; i += 1) {
    if (typeof val[i] !== 'string' || !val[i].trim() || val[i].length > maxItemLen) {
      errs.push({ field: `${field}[${i}]`, code: 'INVALID_ITEM', message: `${field}[${i}] must be a non-empty string <= ${maxItemLen} chars.` });
    }
  }
  return errs;
}

export async function canonicalPayloadHash(normalizedPayload) {
  const canonical = JSON.stringify({
    taskId: normalizedPayload.taskId,
    projectId: normalizedPayload.projectId,
    phase: normalizedPayload.phase,
    title: normalizedPayload.title,
    scope: normalizedPayload.scope,
    nonGoals: normalizedPayload.nonGoals,
    dependencies: normalizedPayload.dependencies,
    deliverables: normalizedPayload.deliverables,
    acceptanceCriteria: normalizedPayload.acceptanceCriteria,
  });
  return sha256Hex(canonical);
}

export function createCloudInbox(db, { nowMsFn = () => Date.now() } = {}) {
  async function validateSubmissionPayload(rawInput) {
    let payload = rawInput;
    if (typeof rawInput === 'string') {
      if (utf8ByteLength(rawInput) > MAX_PAYLOAD_BYTES) {
        return {
          ok: false,
          statusCode: 413,
          code: 'PAYLOAD_TOO_LARGE',
          errors: [{ field: 'body', code: 'PAYLOAD_TOO_LARGE', message: `Payload exceeds ${MAX_PAYLOAD_BYTES} bytes.` }],
        };
      }
      try {
        payload = JSON.parse(rawInput);
      } catch {
        return {
          ok: false,
          statusCode: 400,
          code: 'MALFORMED_JSON',
          errors: [{ field: 'body', code: 'MALFORMED_JSON', message: 'Request body must be valid JSON.' }],
        };
      }
    } else if (rawInput && typeof rawInput === 'object') {
      if (utf8ByteLength(JSON.stringify(rawInput)) > MAX_PAYLOAD_BYTES) {
        return {
          ok: false,
          statusCode: 413,
          code: 'PAYLOAD_TOO_LARGE',
          errors: [{ field: 'body', code: 'PAYLOAD_TOO_LARGE', message: `Payload exceeds ${MAX_PAYLOAD_BYTES} bytes.` }],
        };
      }
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        errors: [{ field: 'body', code: 'INVALID_TYPE', message: 'Payload must be a JSON object.' }],
      };
    }

    const errors = [];
    for (const key of Object.keys(payload)) {
      if (SERVER_OWNED_FIELDS.has(key)) {
        errors.push({
          field: key,
          code: 'FORBIDDEN_SERVER_OWNED_FIELD',
          message: `Caller cannot supply server-owned field '${key}'.`,
        });
      } else if (!CALLER_ALLOWED_FIELDS.has(key)) {
        errors.push({
          field: key,
          code: 'UNKNOWN_FIELD',
          message: `Unknown field '${key}' is not allowed.`,
        });
      }
    }

    const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
    if (!TASK_ID_RE.test(taskId) || taskId.length < 3 || taskId.length > 64) {
      errors.push({ field: 'taskId', code: 'INVALID_TASK_ID', message: 'taskId must match ^[A-Z0-9-]+$ (3–64 chars).' });
    }

    const projectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
    if (!projectId) {
      errors.push({ field: 'projectId', code: 'REQUIRED', message: 'projectId is required.' });
    } else {
      const proj = await db
        .prepare('SELECT project_id, status FROM projects_metadata WHERE project_id = ?')
        .bind(projectId)
        .first();
      if (!proj || proj.status !== 'ACTIVE') {
        errors.push({ field: 'projectId', code: 'UNKNOWN_OR_INACTIVE_PROJECT', message: `Project '${projectId}' is not registered and ACTIVE.` });
      }
    }

    const phase = typeof payload.phase === 'string' ? payload.phase.trim() : '';
    if (!phase || phase.length > 40) {
      errors.push({ field: 'phase', code: 'INVALID_PHASE', message: 'phase must be a non-empty string <= 40 chars.' });
    }

    const title = typeof payload.title === 'string' ? payload.title.trim() : '';
    if (title.length < 5 || title.length > 140) {
      errors.push({ field: 'title', code: 'INVALID_TITLE', message: 'title must be 5–140 chars.' });
    }

    const scope = typeof payload.scope === 'string' ? payload.scope.trim() : '';
    if (!scope || scope.length > 4000) {
      errors.push({ field: 'scope', code: 'INVALID_SCOPE', message: 'scope must be 1–4000 chars.' });
    }

    errors.push(...validateStringArray(payload.nonGoals, 'nonGoals', { minItems: 1 }));
    errors.push(...validateStringArray(payload.dependencies, 'dependencies', { minItems: 0 }));
    errors.push(...validateStringArray(payload.deliverables, 'deliverables', { minItems: 1 }));
    errors.push(...validateStringArray(payload.acceptanceCriteria, 'acceptanceCriteria', { minItems: 1 }));

    if (errors.length > 0) {
      return { ok: false, statusCode: 400, code: 'VALIDATION_FAILED', errors };
    }

    const normalized = {
      taskId,
      projectId,
      phase,
      title,
      scope,
      nonGoals: payload.nonGoals.map((s) => s.trim()),
      dependencies: payload.dependencies.map((s) => s.trim()),
      deliverables: payload.deliverables.map((s) => s.trim()),
      acceptanceCriteria: payload.acceptanceCriteria.map((s) => s.trim()),
    };
    return { ok: true, normalized, payloadHash: await canonicalPayloadHash(normalized) };
  }

  function formatRow(row) {
    return {
      taskId: row.task_id,
      projectId: row.project_id,
      phase: row.phase,
      title: row.title,
      scope: row.scope,
      nonGoals: JSON.parse(row.non_goals_json),
      dependencies: JSON.parse(row.dependencies_json),
      deliverables: JSON.parse(row.deliverables_json),
      acceptanceCriteria: JSON.parse(row.acceptance_criteria_json),
      payloadHash: row.payload_hash,
      status: row.status,
      submissionSource: row.submission_source,
      submittedBy: row.submitted_by,
      submittedAtUtc: row.submitted_at_utc,
      localSyncStatus: row.local_sync_status,
    };
  }

  async function submitTask(rawInput, context = {}) {
    const nowMs = nowMsFn();
    const cutoff = nowMs - 60000;
    await db.prepare('DELETE FROM inbox_rate_limits WHERE submitted_at_ms <= ?').bind(cutoff).run();
    const rlRow = await db.prepare('SELECT COUNT(*) AS cnt FROM inbox_rate_limits WHERE submitted_at_ms > ?').bind(cutoff).first();
    if (rlRow && Number(rlRow.cnt) >= MAX_SUBMISSIONS_PER_MINUTE) {
      return {
        ok: false,
        statusCode: 429,
        code: 'RATE_LIMITED',
        errors: [{ field: 'rate', code: 'RATE_LIMITED', message: `Max ${MAX_SUBMISSIONS_PER_MINUTE} submissions/minute exceeded.` }],
      };
    }

    const check = await validateSubmissionPayload(rawInput);
    if (!check.ok) return check;

    const existing = await db
      .prepare('SELECT * FROM task_inbox WHERE project_id = ? AND task_id = ?')
      .bind(check.normalized.projectId, check.normalized.taskId)
      .first();

    if (existing) {
      if (existing.payload_hash === check.payloadHash) {
        return { ok: true, statusCode: 200, idempotent: true, submission: formatRow(existing) };
      }
      return {
        ok: false,
        statusCode: 409,
        code: 'DUPLICATE_TASK_ID_CONFLICT',
        errors: [{ field: 'taskId', code: 'DUPLICATE_TASK_ID_CONFLICT', message: 'Task ID already exists with different payload.' }],
      };
    }

    const pendingRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM task_inbox WHERE status = 'INBOX_PENDING_OWNER_APPROVAL'")
      .first();
    if (pendingRow && Number(pendingRow.cnt) >= MAX_PENDING_INBOX_ITEMS) {
      return {
        ok: false,
        statusCode: 409,
        code: 'INBOX_FULL',
        errors: [{ field: 'inbox', code: 'INBOX_FULL', message: `Pending inbox cap (${MAX_PENDING_INBOX_ITEMS}) reached.` }],
      };
    }

    const submittedAtUtc = new Date(nowMs).toISOString();
    const submissionSource = typeof context.submissionSource === 'string' && context.submissionSource.trim()
      ? context.submissionSource.trim()
      : 'chatgpt-web-oauth';
    const submittedBy = typeof context.verifiedActor === 'string' && context.verifiedActor.trim()
      ? context.verifiedActor.trim()
      : 'owner-oauth-approved';

    try {
      await db
        .prepare(
          `INSERT INTO task_inbox
           (project_id, task_id, phase, title, scope, non_goals_json, dependencies_json, deliverables_json, acceptance_criteria_json,
            payload_hash, status, submission_source, submitted_by, submitted_at_utc, local_sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INBOX_PENDING_OWNER_APPROVAL', ?, ?, ?, 'PENDING_LOCAL_PULL')`
        )
        .bind(
          check.normalized.projectId,
          check.normalized.taskId,
          check.normalized.phase,
          check.normalized.title,
          check.normalized.scope,
          JSON.stringify(check.normalized.nonGoals),
          JSON.stringify(check.normalized.dependencies),
          JSON.stringify(check.normalized.deliverables),
          JSON.stringify(check.normalized.acceptanceCriteria),
          check.payloadHash,
          submissionSource,
          submittedBy,
          submittedAtUtc
        )
        .run();
    } catch {
      // Handle concurrent insert race cleanly
      const raced = await db
        .prepare('SELECT * FROM task_inbox WHERE project_id = ? AND task_id = ?')
        .bind(check.normalized.projectId, check.normalized.taskId)
        .first();
      if (raced && raced.payload_hash === check.payloadHash) {
        return { ok: true, statusCode: 200, idempotent: true, submission: formatRow(raced) };
      }
      return {
        ok: false,
        statusCode: 409,
        code: 'DUPLICATE_TASK_ID_CONFLICT',
        errors: [{ field: 'taskId', code: 'DUPLICATE_TASK_ID_CONFLICT', message: 'Task ID already exists with different payload.' }],
      };
    }

    await db.prepare('INSERT INTO inbox_rate_limits (submitted_at_ms) VALUES (?)').bind(nowMs).run();

    const created = await db
      .prepare('SELECT * FROM task_inbox WHERE project_id = ? AND task_id = ?')
      .bind(check.normalized.projectId, check.normalized.taskId)
      .first();

    return { ok: true, statusCode: 201, idempotent: false, submission: formatRow(created) };
  }

  return {
    validateSubmissionPayload,
    submitTask,
    formatRow,
  };
}

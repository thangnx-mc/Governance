// Governance v2 Strict Task Inbox Validator & Approval Workflow (GOV-P1-1 / R6)

const crypto = require('node:crypto');

const TASK_ID_RE = /^[A-Z0-9-]+$/;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_SUBMISSIONS_PER_MINUTE = 10;
const MAX_PENDING_INBOX_ITEMS = 50;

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
  for (let i = 0; i < val.length; i++) {
    if (typeof val[i] !== 'string' || !val[i].trim() || val[i].length > maxItemLen) {
      errs.push({ field: `${field}[${i}]`, code: 'INVALID_ITEM', message: `${field}[${i}] must be a non-empty string <= ${maxItemLen} chars.` });
    }
  }
  return errs;
}

function canonicalPayloadHash(normalizedPayload) {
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
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function createTaskInbox(coreStore, projectRegistry, ownerSidManager, options = {}) {
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const nowIsoFn = typeof options.nowIsoFn === 'function' ? options.nowIsoFn : () => new Date(nowMsFn()).toISOString();

  function validateSubmissionPayload(rawInput) {
    let payload = rawInput;
    if (typeof rawInput === 'string' || Buffer.isBuffer(rawInput)) {
      const byteLen = Buffer.isBuffer(rawInput) ? rawInput.length : Buffer.byteLength(rawInput, 'utf8');
      if (byteLen > MAX_PAYLOAD_BYTES) {
        return {
          ok: false,
          statusCode: 413,
          code: 'PAYLOAD_TOO_LARGE',
          errors: [{ field: 'body', code: 'PAYLOAD_TOO_LARGE', message: `Payload exceeds ${MAX_PAYLOAD_BYTES} bytes.` }],
        };
      }
      try {
        payload = JSON.parse(Buffer.isBuffer(rawInput) ? rawInput.toString('utf8') : rawInput);
      } catch {
        return {
          ok: false,
          statusCode: 400,
          code: 'MALFORMED_JSON',
          errors: [{ field: 'body', code: 'MALFORMED_JSON', message: 'Request body must be valid JSON.' }],
        };
      }
    } else if (rawInput && typeof rawInput === 'object') {
      const serializedBytes = Buffer.byteLength(JSON.stringify(rawInput), 'utf8');
      if (serializedBytes > MAX_PAYLOAD_BYTES) {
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
      const proj = projectRegistry.getProject(projectId);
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
    return { ok: true, normalized, payloadHash: canonicalPayloadHash(normalized) };
  }

  function submitTask(rawInput, context = {}) {
    try {
      return coreStore.withLock(() => {
        const nowMs = nowMsFn();
        const col = coreStore.readCollection('inbox');
        // Prune persisted timestamps older than 60s before checking rate limit.
        const activeTimestamps = (Array.isArray(col.rateLimitTimestamps) ? col.rateLimitTimestamps : [])
          .filter((t) => typeof t === 'number' && Number.isFinite(t) && nowMs - t < 60000);

        if (activeTimestamps.length >= MAX_SUBMISSIONS_PER_MINUTE) {
          if (activeTimestamps.length !== (col.rateLimitTimestamps || []).length) {
            col.rateLimitTimestamps = activeTimestamps;
            coreStore.writeCollection('inbox', col);
          }
          coreStore.appendAudit('inbox_validation_rejected', { code: 'RATE_LIMITED' });
          return {
            ok: false,
            statusCode: 429,
            code: 'RATE_LIMITED',
            errors: [{ field: 'rate', code: 'RATE_LIMITED', message: `Max ${MAX_SUBMISSIONS_PER_MINUTE} submissions/minute exceeded.` }],
          };
        }

        const check = validateSubmissionPayload(rawInput);
        if (!check.ok) {
          coreStore.appendAudit('inbox_validation_rejected', {
            code: check.code,
            fields: check.errors.map((e) => `${e.field}:${e.code}`),
          });
          return check;
        }

        const existing = col.submissions.find(
          (s) => s.projectId === check.normalized.projectId && s.taskId === check.normalized.taskId
        );
        if (existing) {
          if (existing.payloadHash === check.payloadHash) {
            coreStore.appendAudit('inbox_submission_idempotent', {
              projectId: existing.projectId,
              taskId: existing.taskId,
            });
            return { ok: true, statusCode: 200, idempotent: true, submission: existing };
          }
          coreStore.appendAudit('inbox_submission_conflict', {
            projectId: check.normalized.projectId,
            taskId: check.normalized.taskId,
          });
          return {
            ok: false,
            statusCode: 409,
            code: 'DUPLICATE_TASK_ID_CONFLICT',
            errors: [{ field: 'taskId', code: 'DUPLICATE_TASK_ID_CONFLICT', message: 'Task ID already exists with different payload.' }],
          };
        }

        const pendingCount = col.submissions.filter((s) => s.status === 'INBOX_PENDING_OWNER_APPROVAL').length;
        if (pendingCount >= MAX_PENDING_INBOX_ITEMS) {
          coreStore.appendAudit('inbox_validation_rejected', { code: 'INBOX_FULL' });
          return {
            ok: false,
            statusCode: 409,
            code: 'INBOX_FULL',
            errors: [{ field: 'inbox', code: 'INBOX_FULL', message: `Pending inbox cap (${MAX_PENDING_INBOX_ITEMS}) reached.` }],
          };
        }

        const submissionSource = typeof context.submissionSource === 'string' && context.submissionSource.trim()
          ? context.submissionSource.trim()
          : 'unknown-channel';
        const verifiedActor = typeof context.verifiedActor === 'string' && context.verifiedActor.trim()
          ? context.verifiedActor.trim()
          : 'UNKNOWN_ACTOR';

        const record = {
          ...check.normalized,
          payloadHash: check.payloadHash,
          submissionSource,
          submittedBy: verifiedActor,
          submittedAtUtc: nowIsoFn(),
          status: 'INBOX_PENDING_OWNER_APPROVAL',
        };

        activeTimestamps.push(nowMs);
        col.rateLimitTimestamps = activeTimestamps;
        col.submissions.push(record);
        coreStore.writeCollection('inbox', col);
        coreStore.appendAudit('inbox_submission_accepted', {
          projectId: record.projectId,
          taskId: record.taskId,
          submissionSource: record.submissionSource,
          submittedBy: record.submittedBy,
          status: record.status,
        });

        return { ok: true, statusCode: 201, idempotent: false, submission: record };
      });
    } catch (err) {
      if (err && err.code === 'STORE_LOCK_TIMEOUT') {
        return {
          ok: false,
          statusCode: 409,
          code: 'STORE_LOCK_TIMEOUT',
          errors: [{ field: 'store', code: 'STORE_LOCK_TIMEOUT', message: err.message }],
        };
      }
      throw err;
    }
  }

  function listSubmissions({ projectId, status } = {}) {
    const col = coreStore.readCollection('inbox');
    return col.submissions.filter((s) => {
      if (projectId && s.projectId !== projectId) return false;
      if (status && s.status !== status) return false;
      return true;
    });
  }

  // API LIMITATION: caller-supplied `confirm: true` is a precondition only, not proof of
  // actual Desktop UI confirmation until GOV-P1-5 Desktop confirmation UI is implemented.
  function approveInboxTask(projectId, taskId, { confirm, approvalSource = 'owner-desktop' } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit Owner confirmation is required.' };
    }
    if (approvalSource !== 'owner-desktop') {
      return { ok: false, statusCode: 403, code: 'APPROVAL_CHANNEL_FORBIDDEN', error: 'Approvals are only permitted via local owner-desktop.' };
    }

    try {
      return coreStore.withLock(() => {
        let principal;
        try {
          principal = ownerSidManager.verifyLocalApprovalPrincipal();
        } catch (err) {
          coreStore.appendAudit('inbox_approval_denied', { projectId, taskId, code: err.code || 'OWNER_SID_UNVERIFIED' });
          return { ok: false, statusCode: 403, code: err.code || 'OWNER_SID_UNVERIFIED', error: err.message };
        }

        const col = coreStore.readCollection('inbox');
        const item = col.submissions.find((s) => s.projectId === projectId && s.taskId === taskId);
        if (!item) {
          return { ok: false, statusCode: 404, code: 'SUBMISSION_NOT_FOUND', error: 'Task Inbox submission not found.' };
        }
        if (item.status !== 'INBOX_PENDING_OWNER_APPROVAL') {
          return { ok: false, statusCode: 409, code: 'INVALID_STATUS_TRANSITION', error: `Cannot approve submission in status ${item.status}.` };
        }

        item.status = 'APPROVED_FOR_EXECUTION';
        item.approvalSource = principal.approvalSource;
        item.approvedPrincipal = principal.approvedPrincipal;
        item.approvedBy = principal.approvedBy;
        item.approvedAtUtc = nowIsoFn();
        coreStore.writeCollection('inbox', col);

        coreStore.appendAudit('inbox_submission_approved', {
          projectId: item.projectId,
          taskId: item.taskId,
          approvalSource: item.approvalSource,
          approvedPrincipal: item.approvedPrincipal,
          approvedBy: item.approvedBy,
          status: item.status,
        });

        return { ok: true, statusCode: 200, submission: item };
      });
    } catch (err) {
      if (err && err.code === 'STORE_LOCK_TIMEOUT') {
        return { ok: false, statusCode: 409, code: 'STORE_LOCK_TIMEOUT', error: err.message };
      }
      throw err;
    }
  }

  function rejectInboxTask(projectId, taskId, { confirm, approvalSource = 'owner-desktop', reason = '' } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit Owner confirmation is required.' };
    }
    if (approvalSource !== 'owner-desktop') {
      return { ok: false, statusCode: 403, code: 'APPROVAL_CHANNEL_FORBIDDEN', error: 'Rejections are only permitted via local owner-desktop.' };
    }

    try {
      return coreStore.withLock(() => {
        let principal;
        try {
          principal = ownerSidManager.verifyLocalApprovalPrincipal();
        } catch (err) {
          coreStore.appendAudit('inbox_rejection_denied', { projectId, taskId, code: err.code || 'OWNER_SID_UNVERIFIED' });
          return { ok: false, statusCode: 403, code: err.code || 'OWNER_SID_UNVERIFIED', error: err.message };
        }

        const col = coreStore.readCollection('inbox');
        const item = col.submissions.find((s) => s.projectId === projectId && s.taskId === taskId);
        if (!item) {
          return { ok: false, statusCode: 404, code: 'SUBMISSION_NOT_FOUND', error: 'Task Inbox submission not found.' };
        }
        if (item.status !== 'INBOX_PENDING_OWNER_APPROVAL') {
          return { ok: false, statusCode: 409, code: 'INVALID_STATUS_TRANSITION', error: `Cannot reject submission in status ${item.status}.` };
        }

        const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
        item.status = 'REJECTED_BY_OWNER';
        item.approvalSource = principal.approvalSource;
        item.approvedPrincipal = principal.approvedPrincipal;
        item.approvedBy = principal.approvedBy;
        item.rejectedAtUtc = nowIsoFn();
        item.rejectionReason = cleanReason || 'Rejected by Owner.';
        coreStore.writeCollection('inbox', col);

        coreStore.appendAudit('inbox_submission_rejected', {
          projectId: item.projectId,
          taskId: item.taskId,
          approvalSource: item.approvalSource,
          approvedPrincipal: item.approvedPrincipal,
          approvedBy: item.approvedBy,
          status: item.status,
        });

        return { ok: true, statusCode: 200, submission: item };
      });
    } catch (err) {
      if (err && err.code === 'STORE_LOCK_TIMEOUT') {
        return { ok: false, statusCode: 409, code: 'STORE_LOCK_TIMEOUT', error: err.message };
      }
      throw err;
    }
  }

  return {
    validateSubmissionPayload,
    submitTask,
    listSubmissions,
    approveInboxTask,
    rejectInboxTask,
  };
}

module.exports = {
  TASK_ID_RE,
  MAX_PAYLOAD_BYTES,
  MAX_SUBMISSIONS_PER_MINUTE,
  MAX_PENDING_INBOX_ITEMS,
  CALLER_ALLOWED_FIELDS,
  SERVER_OWNED_FIELDS,
  canonicalPayloadHash,
  createTaskInbox,
};

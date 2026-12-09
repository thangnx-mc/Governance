// Strict sanitization helpers for Owner Console read-only responses.
// Ensures no tokens, secrets, cookies, or sensitive payload fields reach the UI.

const SENSITIVE_KEY_RE = /^(secret|token|ownerToken|apiToken|petToken|extensionToken|authorization|cookie|cookies|password|privateKey|webhookSignature|x-antigravity-csrf-token)$/i;
const SENSITIVE_VALUE_RE = /(whsec_[A-Za-z0-9+/=_-]+|Bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+|(?:own|wrk|pet|ext)_[A-Za-z0-9_-]{20,})/gi;

function redactString(value) {
  if (typeof value !== 'string') return value;
  return value.replace(SENSITIVE_VALUE_RE, '[REDACTED]');
}

function sanitizeValue(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function summarizePayload(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const sanitized = sanitizeValue(payload);
  const parts = [];
  for (const [k, v] of Object.entries(sanitized)) {
    if (v === null || v === undefined) continue;
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    parts.push(`${k}=${text.length > 80 ? `${text.slice(0, 77)}...` : text}`);
  }
  return parts.join(', ');
}

function sanitizeTask(task) {
  if (!task || typeof task !== 'object') return null;
  return {
    id: String(task.id || ''),
    state: String(task.state || 'UNKNOWN'),
    executionGen: Number.isInteger(task.executionGen) ? task.executionGen : null,
    requestId: task.requestId ? redactString(String(task.requestId)) : null,
    summary: task.summary ? redactString(String(task.summary)) : '',
    resultSummary: task.resultSummary ? redactString(String(task.resultSummary)) : null,
    interruptedReason: task.interruptedReason ? redactString(String(task.interruptedReason)) : null,
    leaseExpiresAt: task.leaseExpiresAt || null,
    cancelAckAt: task.cancelAckAt || null,
    createdAt: task.createdAt || null,
    updatedAt: task.updatedAt || null,
  };
}

function sanitizeEvent(evt) {
  if (!evt || typeof evt !== 'object') return null;
  return {
    seq: Number.isInteger(evt.seq) ? evt.seq : null,
    eventId: String(evt.eventId || ''),
    eventKind: String(evt.eventKind || ''),
    eventType: String(evt.eventType || ''),
    taskId: evt.taskId || null,
    executionGen: Number.isInteger(evt.executionGen) ? evt.executionGen : null,
    objectId: evt.objectId || null,
    timestamp: evt.timestamp || null,
    correlationId: evt.correlationId ? redactString(String(evt.correlationId)) : null,
    severity: evt.severity || 'info',
    requiresOwnerAction: Boolean(evt.requiresOwnerAction),
    source: 'governance-broker',
    destination: evt.eventKind === 'task' ? 'task-lifecycle' : (evt.objectId || 'event-stream'),
    outcome: /fail|error|blocked|halted|expired/i.test(String(evt.eventType || '')) ? 'failure_or_halt' : 'committed',
    summary: summarizePayload(evt.payload),
  };
}

function sanitizeSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  return {
    subscriptionId: String(sub.subscriptionId || ''),
    regSeq: Number.isInteger(sub.regSeq) ? sub.regSeq : null,
    consumerId: String(sub.consumerId || ''),
    callbackUrl: sub.callbackUrl ? redactString(String(sub.callbackUrl)) : null,
    state: String(sub.state || 'UNKNOWN'),
    entitled: Boolean(sub.entitled),
    hasSecret: Boolean(sub.hasSecret),
    baselineSeq: Number.isInteger(sub.baselineSeq) ? sub.baselineSeq : null,
    lastDeliveredSeq: Number.isInteger(sub.lastDeliveredSeq) ? sub.lastDeliveredSeq : null,
    retryCount: Number.isInteger(sub.retryCount) ? sub.retryCount : 0,
    deliveryHalted: Boolean(sub.deliveryHalted),
    deliveryHaltedReason: sub.deliveryHaltedReason ? redactString(String(sub.deliveryHaltedReason)) : null,
    updatedAt: sub.updatedAt || null,
  };
}

module.exports = {
  redactString,
  sanitizeValue,
  sanitizeTask,
  sanitizeEvent,
  sanitizeSubscription,
};

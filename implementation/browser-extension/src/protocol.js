// Shared protocol validation for Governance Browser Extension <-> Native Messaging Host.
// Mirrors implementation/extension-host/src/host.js without inventing a parallel protocol.

export const NATIVE_HOST_NAME = 'com.governance.broker_bridge';
export const ALLOWED_OPS = Object.freeze([
  'health',
  'tasks.list',
  'tasks.get',
  'events.list',
  'pairing.status',
  'pairing.complete',
]);
const ALLOWED_OP_SET = new Set(ALLOWED_OPS);
const ALLOWED_TOP_REQUEST_KEYS = new Set(['id', 'op', 'params']);
const ALLOWED_TOP_RESPONSE_KEYS = new Set(['id', 'ok', 'op', 'data', 'error']);
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_TOKEN_RE = /^[0-9a-f]{32,128}$/i;

export const MAX_OUTGOING_BYTES = 16 * 1024;
export const MAX_INCOMING_BYTES = 512 * 1024;
export const MAX_ARRAY_ITEMS = 500;
export const MAX_STRING_LEN = 4096;

export const CONNECTION_STATES = Object.freeze({
  CONNECTED: 'CONNECTED',
  DISCONNECTED: 'DISCONNECTED',
  ERROR: 'ERROR',
  UNKNOWN: 'UNKNOWN',
});

export const BROKER_HEALTH_STATES = Object.freeze({
  HEALTHY: 'HEALTHY',
  UNHEALTHY: 'UNHEALTHY',
  ERROR: 'ERROR',
  UNKNOWN: 'UNKNOWN',
});

export const EXTENSION_INTEGRATION_STATES = Object.freeze({
  ENABLED: 'ENABLED',
  DISABLED: 'DISABLED',
  UNKNOWN: 'UNKNOWN',
});

export const PET_FEATURE_STATES = Object.freeze({
  ENABLED: 'ENABLED',
  DISABLED: 'DISABLED',
  UNKNOWN: 'UNKNOWN',
});

export const PAIRING_STATES = Object.freeze({
  UNPAIRED: 'UNPAIRED',
  PAIRING_PENDING: 'PAIRING_PENDING',
  PAIRED_OFFLINE: 'PAIRED_OFFLINE',
  PAIRED_CONNECTING: 'PAIRED_CONNECTING',
  PAIRED_CONNECTED: 'PAIRED_CONNECTED',
  PAIRING_INVALID: 'PAIRING_INVALID',
  REPAIR_REQUIRED: 'REPAIR_REQUIRED',
  UNKNOWN: 'UNKNOWN',
});

const SENSITIVE_VALUE_RE = /(whsec_[A-Za-z0-9+/=_-]+|Bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+|(?:own|wrk|pet|ext)_[A-Za-z0-9_-]{16,})/gi;

export class ProtocolValidationError extends Error {
  constructor(code, message) {
    super(redactSensitiveText(message));
    this.name = 'ProtocolValidationError';
    this.code = code;
  }
}

export function redactSensitiveText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(SENSITIVE_VALUE_RE, '[REDACTED]');
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function utf8ByteLength(str) {
  return new TextEncoder().encode(str).length;
}

export function validateOutgoingRequest(msg) {
  if (!isPlainObject(msg)) {
    throw new ProtocolValidationError('INVALID_REQUEST', 'Request must be a plain object.');
  }
  for (const key of Object.keys(msg)) {
    if (!ALLOWED_TOP_REQUEST_KEYS.has(key)) {
      throw new ProtocolValidationError('FORBIDDEN_FIELD', `Unsupported request field: ${key}`);
    }
  }

  let id = null;
  if (msg.id !== undefined) {
    if (typeof msg.id === 'string') {
      if (msg.id.length === 0 || msg.id.length > 64) {
        throw new ProtocolValidationError('INVALID_PARAMS', 'Request id string must be 1..64 characters.');
      }
      id = msg.id;
    } else if (Number.isInteger(msg.id)) {
      id = msg.id;
    } else {
      throw new ProtocolValidationError('INVALID_PARAMS', 'Request id must be a string or integer.');
    }
  }

  if (typeof msg.op !== 'string' || !ALLOWED_OP_SET.has(msg.op)) {
    throw new ProtocolValidationError('UNKNOWN_OPERATION', `Operation is not allowlisted: ${String(msg.op || '')}`);
  }

  const params = msg.params === undefined ? {} : msg.params;
  if (!isPlainObject(params)) {
    throw new ProtocolValidationError('INVALID_PARAMS', 'params must be a plain object.');
  }

  let cleanParams;
  if (msg.op === 'health' || msg.op === 'tasks.list' || msg.op === 'pairing.status') {
    if (Object.keys(params).length > 0) {
      throw new ProtocolValidationError('INVALID_PARAMS', `${msg.op} does not accept parameters.`);
    }
    cleanParams = {};
  } else if (msg.op === 'pairing.complete') {
    const keys = Object.keys(params);
    if (keys.length !== 2 || !keys.includes('challengeId') || !keys.includes('nonce')) {
      throw new ProtocolValidationError('INVALID_PARAMS', 'pairing.complete requires only challengeId and nonce.');
    }
    if (typeof params.challengeId !== 'string' || !HEX_TOKEN_RE.test(params.challengeId)) {
      throw new ProtocolValidationError('INVALID_PARAMS', 'params.challengeId must be a valid hex string.');
    }
    if (typeof params.nonce !== 'string' || !HEX_TOKEN_RE.test(params.nonce)) {
      throw new ProtocolValidationError('INVALID_PARAMS', 'params.nonce must be a valid hex string.');
    }
    cleanParams = { challengeId: params.challengeId, nonce: params.nonce };
  } else if (msg.op === 'tasks.get') {
    const keys = Object.keys(params);
    if (keys.length !== 1 || keys[0] !== 'taskId') {
      throw new ProtocolValidationError('INVALID_PARAMS', 'tasks.get requires only params.taskId.');
    }
    if (typeof params.taskId !== 'string' || !TASK_ID_RE.test(params.taskId)) {
      throw new ProtocolValidationError('INVALID_PARAMS', 'params.taskId must match ^[A-Za-z0-9_-]{1,64}$.');
    }
    cleanParams = { taskId: params.taskId };
  } else {
    // msg.op === 'events.list'
    for (const k of Object.keys(params)) {
      if (k !== 'sinceSeq' && k !== 'limit') {
        throw new ProtocolValidationError('INVALID_PARAMS', `Unsupported events.list parameter: ${k}`);
      }
    }
    cleanParams = {};
    if (params.sinceSeq !== undefined) {
      if (!Number.isInteger(params.sinceSeq) || params.sinceSeq < 0) {
        throw new ProtocolValidationError('INVALID_PARAMS', 'sinceSeq must be a non-negative integer.');
      }
      cleanParams.sinceSeq = params.sinceSeq;
    }
    if (params.limit !== undefined) {
      if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 500) {
        throw new ProtocolValidationError('INVALID_PARAMS', 'limit must be an integer between 1 and 500.');
      }
      cleanParams.limit = params.limit;
    }
  }

  const normalized = { id, op: msg.op, params: cleanParams };
  const serialized = JSON.stringify(normalized);
  if (utf8ByteLength(serialized) > MAX_OUTGOING_BYTES) {
    throw new ProtocolValidationError('PAYLOAD_TOO_LARGE', `Outgoing request exceeds ${MAX_OUTGOING_BYTES} bytes.`);
  }
  return normalized;
}

function validateBoundedValue(val, depth = 0) {
  if (depth > 8) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Response nesting exceeds maximum depth.');
  }
  if (val === null || typeof val === 'boolean' || typeof val === 'number') {
    return;
  }
  if (typeof val === 'string') {
    if (val.length > MAX_STRING_LEN) {
      throw new ProtocolValidationError('INVALID_RESPONSE', `Response string exceeds ${MAX_STRING_LEN} characters.`);
    }
    return;
  }
  if (Array.isArray(val)) {
    if (val.length > MAX_ARRAY_ITEMS) {
      throw new ProtocolValidationError('INVALID_RESPONSE', `Response array exceeds ${MAX_ARRAY_ITEMS} items.`);
    }
    for (const item of val) {
      validateBoundedValue(item, depth + 1);
    }
    return;
  }
  if (isPlainObject(val)) {
    for (const v of Object.values(val)) {
      validateBoundedValue(v, depth + 1);
    }
    return;
  }
  throw new ProtocolValidationError('INVALID_RESPONSE', 'Response contains unsupported value type.');
}

export function validateIncomingResponse(msg, expectedOp = null) {
  if (!isPlainObject(msg)) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Response must be a plain object.');
  }
  const serialized = JSON.stringify(msg);
  if (typeof serialized !== 'string' || utf8ByteLength(serialized) > MAX_INCOMING_BYTES) {
    throw new ProtocolValidationError('RESPONSE_TOO_LARGE', `Incoming response exceeds ${MAX_INCOMING_BYTES} bytes.`);
  }
  for (const key of Object.keys(msg)) {
    if (!ALLOWED_TOP_RESPONSE_KEYS.has(key)) {
      throw new ProtocolValidationError('INVALID_RESPONSE', `Unexpected response field: ${key}`);
    }
  }
  if (typeof msg.ok !== 'boolean') {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Response ok field must be boolean.');
  }
  if (msg.id !== undefined && msg.id !== null && typeof msg.id !== 'string' && !Number.isInteger(msg.id)) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Response id must be string, integer, or null.');
  }
  if (msg.op !== undefined && (typeof msg.op !== 'string' || !ALLOWED_OP_SET.has(msg.op))) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Response op is invalid.');
  }
  if (expectedOp && msg.op !== undefined && msg.op !== expectedOp) {
    throw new ProtocolValidationError('INVALID_RESPONSE', `Response op mismatch: expected ${expectedOp}.`);
  }

  if (msg.ok === true) {
    if (!isPlainObject(msg.data) || msg.error !== undefined) {
      throw new ProtocolValidationError('INVALID_RESPONSE', 'Success response requires data object and no error.');
    }
    validateBoundedValue(msg.data, 0);
    const op = msg.op || expectedOp;
    if (op === 'health') {
      if (typeof msg.data.ok !== 'boolean' || typeof msg.data.paused !== 'boolean' || !Number.isInteger(msg.data.count)) {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid health response shape.');
      }
      if (msg.data.petEnabled !== undefined && typeof msg.data.petEnabled !== 'boolean') {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid health response petEnabled flag.');
      }
      if (msg.data.browserExtensionEnabled !== undefined && typeof msg.data.browserExtensionEnabled !== 'boolean') {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid health response browserExtensionEnabled flag.');
      }
    } else if (op === 'pairing.status') {
      if (typeof msg.data.pairingState !== 'string' || typeof msg.data.governanceAvailable !== 'boolean') {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid pairing.status response shape.');
      }
    } else if (op === 'pairing.complete') {
      if (msg.data.ok !== true || typeof msg.data.pairingState !== 'string') {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid pairing.complete response shape.');
      }
    } else if (op === 'tasks.list') {
      if (typeof msg.data.paused !== 'boolean' || !Number.isInteger(msg.data.count) || !Array.isArray(msg.data.tasks)) {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid tasks.list response shape.');
      }
    } else if (op === 'tasks.get') {
      if (!isPlainObject(msg.data.task)) {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid tasks.get response shape.');
      }
    } else if (op === 'events.list') {
      if (!Array.isArray(msg.data.events)) {
        throw new ProtocolValidationError('INVALID_RESPONSE', 'Invalid events.list response shape.');
      }
    }
    return msg;
  }

  // msg.ok === false
  if (!isPlainObject(msg.error) || msg.data !== undefined) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Error response requires error object and no data.');
  }
  if (typeof msg.error.code !== 'string' || msg.error.code.length === 0 || msg.error.code.length > 64) {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Error response requires valid error.code.');
  }
  if (typeof msg.error.message !== 'string') {
    throw new ProtocolValidationError('INVALID_RESPONSE', 'Error response requires string error.message.');
  }
  return {
    ...msg,
    error: {
      code: msg.error.code,
      ...(Number.isInteger(msg.error.statusCode) ? { statusCode: msg.error.statusCode } : {}),
      message: redactSensitiveText(msg.error.message).slice(0, MAX_STRING_LEN),
    },
  };
}

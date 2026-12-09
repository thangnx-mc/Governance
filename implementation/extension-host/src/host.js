// Constrained Chromium Native Messaging Host for Governance Broker (read-only extension surface).
// All protocol frames go to stdout; diagnostics go strictly to stderr.

const {
  DEFAULT_MAX_INBOUND_BYTES,
  DEFAULT_MAX_OUTBOUND_BYTES,
  resolveMaxOutboundBytes,
  encodeMessage,
  createFrameDecoder,
} = require('./framing');
const { createExtensionDpapiCredentialProvider } = require('./credential-provider');
const { BrokerClientError, createBrokerClient, redactText } = require('./broker-client');

const ALLOWED_TOP_KEYS = new Set(['id', 'op', 'params']);
const ALLOWED_OPS = new Set(['health', 'tasks.list', 'tasks.get', 'events.list']);
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

class HostValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HostValidationError';
    this.code = code;
  }
}

function validateRequest(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new HostValidationError('INVALID_MESSAGE', 'Request must be a JSON object.');
  }
  for (const key of Object.keys(msg)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      throw new HostValidationError('FORBIDDEN_FIELD', `Unsupported request field: ${key}`);
    }
  }

  let id = null;
  if (msg.id !== undefined) {
    if (typeof msg.id === 'string') {
      if (msg.id.length === 0 || msg.id.length > 64) {
        throw new HostValidationError('INVALID_PARAMS', 'Request id string must be 1..64 characters.');
      }
      id = msg.id;
    } else if (Number.isInteger(msg.id)) {
      id = msg.id;
    } else {
      throw new HostValidationError('INVALID_PARAMS', 'Request id must be a string or integer.');
    }
  }

  if (typeof msg.op !== 'string' || !ALLOWED_OPS.has(msg.op)) {
    throw new HostValidationError('UNKNOWN_OPERATION', `Operation is not allowlisted: ${String(msg.op || '')}`);
  }

  const params = msg.params === undefined ? {} : msg.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new HostValidationError('INVALID_PARAMS', 'params must be a JSON object when provided.');
  }

  if (msg.op === 'health' || msg.op === 'tasks.list') {
    if (Object.keys(params).length > 0) {
      throw new HostValidationError('INVALID_PARAMS', `${msg.op} does not accept parameters.`);
    }
    return { id, op: msg.op, path: msg.op === 'health' ? '/health' : '/tasks' };
  }

  if (msg.op === 'tasks.get') {
    const keys = Object.keys(params);
    if (keys.length !== 1 || keys[0] !== 'taskId') {
      throw new HostValidationError('INVALID_PARAMS', 'tasks.get requires only params.taskId.');
    }
    if (typeof params.taskId !== 'string' || !TASK_ID_RE.test(params.taskId)) {
      throw new HostValidationError('INVALID_PARAMS', 'params.taskId must match ^[A-Za-z0-9_-]{1,64}$.');
    }
    return { id, op: msg.op, path: `/tasks/${params.taskId}` };
  }

  // msg.op === 'events.list'
  for (const k of Object.keys(params)) {
    if (k !== 'sinceSeq' && k !== 'limit') {
      throw new HostValidationError('INVALID_PARAMS', `Unsupported events.list parameter: ${k}`);
    }
  }
  const query = new URLSearchParams();
  if (params.sinceSeq !== undefined) {
    if (!Number.isInteger(params.sinceSeq) || params.sinceSeq < 0) {
      throw new HostValidationError('INVALID_PARAMS', 'sinceSeq must be a non-negative integer.');
    }
    query.set('sinceSeq', String(params.sinceSeq));
  }
  if (params.limit !== undefined) {
    if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 500) {
      throw new HostValidationError('INVALID_PARAMS', 'limit must be an integer between 1 and 500.');
    }
    query.set('limit', String(params.limit));
  }
  const qs = query.toString();
  return { id, op: msg.op, path: qs ? `/events?${qs}` : '/events' };
}

function createHostHandler(options = {}) {
  const brokerClient = options.brokerClient || createBrokerClient({
    port: options.port,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    credentialProvider: options.credentialProvider || createExtensionDpapiCredentialProvider(),
  });

  async function handleMessage(msg) {
    let validated;
    try {
      validated = validateRequest(msg);
    } catch (err) {
      const id = msg && typeof msg === 'object' && !Array.isArray(msg) && (typeof msg.id === 'string' || Number.isInteger(msg.id))
        ? msg.id
        : null;
      return {
        id,
        ok: false,
        error: {
          code: err instanceof HostValidationError ? err.code : 'INVALID_MESSAGE',
          message: redactText(err.message || 'Invalid request.'),
        },
      };
    }

    try {
      const res = await brokerClient.requestGet(validated.path);
      return {
        id: validated.id,
        ok: true,
        op: validated.op,
        data: res.data,
      };
    } catch (err) {
      if (err instanceof BrokerClientError) {
        return {
          id: validated.id,
          ok: false,
          op: validated.op,
          error: {
            code: err.code,
            ...(err.statusCode !== null ? { statusCode: err.statusCode } : {}),
            message: err.message,
          },
        };
      }
      return {
        id: validated.id,
        ok: false,
        op: validated.op,
        error: {
          code: 'INTERNAL_ERROR',
          message: redactText(err && err.message ? err.message : 'Unexpected host error.'),
        },
      };
    }
  }

  return { handleMessage };
}

function runStdioHost(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const maxInboundBytes = options.maxInboundBytes || DEFAULT_MAX_INBOUND_BYTES;
  const maxOutboundBytes = resolveMaxOutboundBytes(options.maxOutboundBytes);
  const decoder = createFrameDecoder({ maxInboundBytes });
  const { handleMessage } = createHostHandler(options);

  let brokenPipe = false;
  let queue = Promise.resolve();

  function logErr(msg) {
    try {
      stderr.write(`[governance-broker-host] ${redactText(String(msg))}\n`);
    } catch {}
  }

  function writeFrame(obj) {
    if (brokenPipe) return;
    let frame;
    try {
      frame = encodeMessage(obj, maxOutboundBytes);
    } catch (err) {
      logErr(`Outbound framing error: ${err.message}`);
      try {
        frame = encodeMessage({
          id: obj && obj.id !== undefined ? obj.id : null,
          ok: false,
          error: { code: err.code || 'OUTBOUND_TOO_LARGE', message: redactText(err.message) },
        }, maxOutboundBytes);
      } catch (fallbackErr) {
        logErr(`Fallback error frame exceeds limit (${maxOutboundBytes} bytes): ${fallbackErr.message}`);
        return;
      }
    }
    try {
      stdout.write(frame);
    } catch (err) {
      brokenPipe = true;
      logErr(`stdout write error: ${err.code || err.message}`);
    }
  }

  stdout.on('error', (err) => {
    brokenPipe = true;
    logErr(`stdout stream error: ${err.code || err.message}`);
  });

  stdin.on('data', (chunk) => {
    const frames = decoder.push(chunk);
    for (const item of frames) {
      if (!item.ok) {
        logErr(`Framing rejection (${item.error.code}): ${item.error.message}`);
        writeFrame({
          id: null,
          ok: false,
          error: { code: item.error.code, message: item.error.message },
        });
        if (item.fatal) {
          stdin.destroy();
          break;
        }
        continue;
      }
      queue = queue
        .then(() => handleMessage(item.value))
        .then((res) => writeFrame(res))
        .catch((err) => {
          logErr(`Unhandled message error: ${err.message}`);
          writeFrame({ id: null, ok: false, error: { code: 'INTERNAL_ERROR', message: 'Unexpected host error.' } });
        });
    }
  });

  return new Promise((resolve) => {
    stdin.on('end', () => {
      if (decoder.hasPendingBytes()) {
        logErr('EOF reached with incomplete Native Messaging frame.');
      }
      queue.finally(() => resolve());
    });
    stdin.on('close', () => {
      queue.finally(() => resolve());
    });
  });
}

if (require.main === module) {
  const maxIn = Number(process.env.GOVERNANCE_HOST_MAX_INBOUND_BYTES || DEFAULT_MAX_INBOUND_BYTES);
  const rawMaxOut = Number(process.env.GOVERNANCE_HOST_MAX_OUTBOUND_BYTES);
  runStdioHost({
    maxInboundBytes: Number.isInteger(maxIn) && maxIn > 0 ? maxIn : DEFAULT_MAX_INBOUND_BYTES,
    maxOutboundBytes: resolveMaxOutboundBytes(Number.isInteger(rawMaxOut) && rawMaxOut > 0 ? rawMaxOut : DEFAULT_MAX_OUTBOUND_BYTES),
  }).then(() => process.exit(0));
}

module.exports = {
  ALLOWED_OPS,
  HostValidationError,
  validateRequest,
  createHostHandler,
  runStdioHost,
};

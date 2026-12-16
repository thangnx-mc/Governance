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
const {
  PAIRING_STATES,
  BrowserPairingError,
  detectCallerBrowserIdentity,
  createBrowserPairingStore,
} = require('./browser-pairing');

const ALLOWED_TOP_KEYS = new Set(['id', 'op', 'params']);
const ALLOWED_OPS = new Set(['health', 'tasks.list', 'tasks.get', 'events.list', 'pairing.status', 'pairing.complete']);
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_TOKEN_RE = /^[0-9a-f]{32,128}$/i;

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

  if (msg.op === 'health' || msg.op === 'tasks.list' || msg.op === 'pairing.status') {
    if (Object.keys(params).length > 0) {
      throw new HostValidationError('INVALID_PARAMS', `${msg.op} does not accept parameters.`);
    }
    const reqPath = msg.op === 'health' || msg.op === 'pairing.status' ? '/health' : '/tasks';
    return { id, op: msg.op, path: reqPath };
  }

  if (msg.op === 'pairing.complete') {
    const keys = Object.keys(params);
    if (keys.length !== 2 || !keys.includes('challengeId') || !keys.includes('nonce')) {
      throw new HostValidationError('INVALID_PARAMS', 'pairing.complete requires exactly challengeId and nonce.');
    }
    if (typeof params.challengeId !== 'string' || !HEX_TOKEN_RE.test(params.challengeId)) {
      throw new HostValidationError('INVALID_PARAMS', 'params.challengeId must be a valid hex identifier.');
    }
    if (typeof params.nonce !== 'string' || !HEX_TOKEN_RE.test(params.nonce)) {
      throw new HostValidationError('INVALID_PARAMS', 'params.nonce must be a valid hex proof.');
    }
    return { id, op: msg.op, params: { challengeId: params.challengeId, nonce: params.nonce } };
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

const DEFAULT_PRESENCE_KEEPALIVE_MS = 15 * 1000;

function createHostHandler(options = {}) {
  const brokerClient = options.brokerClient || createBrokerClient({
    port: options.port,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    credentialProvider: options.credentialProvider || createExtensionDpapiCredentialProvider(),
  });
  const pairingStore = options.pairingStore || null;
  let connectedPresence = null;
  let callerIdentityPromise = options.callerIdentity
    ? Promise.resolve(options.callerIdentity)
    : (typeof options.detectCallerIdentityFn === 'function'
      ? Promise.resolve().then(() => options.detectCallerIdentityFn())
      : null);

  function setConnectedPresence(caller) {
    if (caller && caller.mode === 'browser' && caller.browserId && caller.extensionId) {
      connectedPresence = {
        browserId: caller.browserId,
        extensionId: caller.extensionId,
        browserPid: caller.browserPid || null,
      };
    }
  }

  function clearConnectedPresence() {
    connectedPresence = null;
  }

  function getConnectedPresence() {
    return connectedPresence ? { ...connectedPresence } : null;
  }

  async function resolveCaller() {
    if (!pairingStore) return { mode: 'legacy_unscoped' };
    if (!callerIdentityPromise) {
      callerIdentityPromise = detectCallerBrowserIdentity({ argv: options.argv || process.argv.slice(2) });
    }
    return callerIdentityPromise;
  }

  async function queryBrokerAvailabilitySafe() {
    try {
      const res = await brokerClient.requestGet('/health');
      const d = res && res.data ? res.data : {};
      return {
        governanceAvailable: true,
        brokerPaused: typeof d.paused === 'boolean' ? d.paused : null,
        taskCount: Number.isInteger(d.count) ? d.count : null,
        extensionPolicyEnabled: d.browserExtensionEnabled !== false,
        petEnabled: typeof d.petEnabled === 'boolean' ? d.petEnabled : null,
        error: null,
      };
    } catch (err) {
      if (err instanceof BrokerClientError && err.code === 'EXTENSION_DISABLED') {
        return {
          governanceAvailable: true,
          brokerPaused: null,
          taskCount: null,
          extensionPolicyEnabled: false,
          petEnabled: null,
          error: null,
        };
      }
      return {
        governanceAvailable: false,
        brokerPaused: null,
        taskCount: null,
        extensionPolicyEnabled: null,
        petEnabled: null,
        error: err ? { code: err.code || 'BROKER_UNAVAILABLE', message: redactText(err.message) } : null,
      };
    }
  }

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
      const caller = await resolveCaller();
      if (caller.mode === 'unverified') {
        return {
          id: validated.id,
          ok: false,
          op: validated.op,
          error: {
            code: 'UNVERIFIED_BROWSER_PROCESS',
            statusCode: 403,
            message: redactText(caller.error || 'Caller process could not be verified as a supported browser.'),
          },
        };
      }

      if (pairingStore && caller.mode === 'self_test') {
        if (validated.op !== 'health') {
          return {
            id: validated.id,
            ok: false,
            op: validated.op,
            error: {
              code: 'BROWSER_NOT_PAIRED',
              statusCode: 403,
              message: 'Operation requires a verified paired browser.',
            },
          };
        }
      }

      if (pairingStore && caller.mode === 'browser') {
        if (validated.op === 'pairing.status') {
          const [statusRec, avail] = await Promise.all([
            pairingStore.resolveBrowserStatus(caller.browserId),
            queryBrokerAvailabilitySafe(),
          ]);
          let pendingChallenge = null;
          if (statusRec.pairingState === PAIRING_STATES.PAIRING_PENDING) {
            pendingChallenge = await pairingStore.discoverPendingChallenge({
              browserId: caller.browserId,
              extensionId: caller.extensionId,
            });
          }
          let effectivePairingState = statusRec.pairingState;
          if (
            effectivePairingState === PAIRING_STATES.PAIRED_OFFLINE ||
            effectivePairingState === PAIRING_STATES.PAIRED_CONNECTING ||
            effectivePairingState === PAIRING_STATES.PAIRED_CONNECTED
          ) {
            const pairCheck = await pairingStore.verifyCallerPairing({
              browserId: caller.browserId,
              extensionId: caller.extensionId,
            });
            if (pairCheck.ok) {
              await pairingStore.touchPresence({
                browserId: caller.browserId,
                extensionId: caller.extensionId,
                hostPid: process.pid,
                browserPid: caller.browserPid,
                phase: 'CONNECTED',
              });
              setConnectedPresence(caller);
              effectivePairingState = PAIRING_STATES.PAIRED_CONNECTED;
            } else {
              clearConnectedPresence();
              effectivePairingState = pairCheck.pairingState;
            }
          }
          return {
            id: validated.id,
            ok: true,
            op: 'pairing.status',
            data: {
              browserId: caller.browserId,
              pairingState: effectivePairingState,
              governanceAvailable: avail.governanceAvailable,
              brokerPaused: avail.brokerPaused,
              extensionPolicyEnabled: avail.extensionPolicyEnabled,
              petEnabled: avail.petEnabled,
              ...(pendingChallenge ? { pendingChallenge } : {}),
            },
          };
        }

        if (validated.op === 'pairing.complete') {
          const completed = await pairingStore.completePairing({
            browserId: caller.browserId,
            extensionId: caller.extensionId,
            challengeId: validated.params.challengeId,
            nonce: validated.params.nonce,
            hostPid: process.pid,
            browserPid: caller.browserPid,
          });
          setConnectedPresence(caller);
          return {
            id: validated.id,
            ok: true,
            op: 'pairing.complete',
            data: completed,
          };
        }

        const pairCheck = await pairingStore.verifyCallerPairing({
          browserId: caller.browserId,
          extensionId: caller.extensionId,
        });
        if (!pairCheck.ok) {
          clearConnectedPresence();
          if (validated.op === 'health' && pairCheck.pairingState !== PAIRING_STATES.PAIRING_INVALID) {
            const avail = await queryBrokerAvailabilitySafe();
            return {
              id: validated.id,
              ok: true,
              op: 'health',
              data: {
                ok: avail.governanceAvailable,
                paused: Boolean(avail.brokerPaused),
                count: 0,
                petEnabled: avail.petEnabled === true,
                browserExtensionEnabled: avail.extensionPolicyEnabled !== false,
                browserId: caller.browserId,
                pairingState: pairCheck.pairingState,
              },
            };
          }
          return {
            id: validated.id,
            ok: false,
            op: validated.op,
            error: {
              code: pairCheck.code || 'BROWSER_NOT_PAIRED',
              statusCode: 403,
              message: redactText(pairCheck.error || 'Browser is not paired with Governance Desktop.'),
            },
          };
        }

        await pairingStore.touchPresence({
          browserId: caller.browserId,
          extensionId: caller.extensionId,
          hostPid: process.pid,
          browserPid: caller.browserPid,
          phase: 'CONNECTED',
        });
        setConnectedPresence(caller);
      }

      const res = await brokerClient.requestGet(validated.path);
      const outData = (pairingStore && caller.mode === 'browser' && validated.op === 'health' && res.data)
        ? { ...res.data, browserId: caller.browserId, pairingState: PAIRING_STATES.PAIRED_CONNECTED }
        : res.data;
      return {
        id: validated.id,
        ok: true,
        op: validated.op,
        data: outData,
      };
    } catch (err) {
      if (err instanceof BrowserPairingError) {
        return {
          id: validated.id,
          ok: false,
          op: validated.op,
          error: {
            code: err.code,
            statusCode: err.statusCode,
            message: redactText(err.message),
          },
        };
      }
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

  return { handleMessage, resolveCaller, getConnectedPresence, clearConnectedPresence };
}

function runStdioHost(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const maxInboundBytes = options.maxInboundBytes || DEFAULT_MAX_INBOUND_BYTES;
  const maxOutboundBytes = resolveMaxOutboundBytes(options.maxOutboundBytes);
  const decoder = createFrameDecoder({ maxInboundBytes });
  const pairingStore = options.pairingStore !== undefined
    ? options.pairingStore
    : (options.enablePairingStore === true ? createBrowserPairingStore() : null);
  const { handleMessage, resolveCaller, getConnectedPresence, clearConnectedPresence } = createHostHandler({ ...options, pairingStore });

  let brokenPipe = false;
  let closing = false;
  let keepaliveInFlight = false;
  let keepaliveTimer = null;
  let queue = Promise.resolve();

  const keepaliveMs = Number.isInteger(options.presenceKeepaliveMs) && options.presenceKeepaliveMs > 0
    ? options.presenceKeepaliveMs
    : DEFAULT_PRESENCE_KEEPALIVE_MS;

  if (pairingStore && keepaliveMs > 0) {
    keepaliveTimer = setInterval(async () => {
      if (closing || keepaliveInFlight || stdin.destroyed || stdin.readableEnded) return;
      const active = getConnectedPresence();
      if (!active) return;
      keepaliveInFlight = true;
      try {
        const pairCheck = await pairingStore.verifyCallerPairing({
          browserId: active.browserId,
          extensionId: active.extensionId,
        });
        if (!pairCheck || !pairCheck.ok) {
          clearConnectedPresence();
          return;
        }
        if (closing || stdin.destroyed || stdin.readableEnded) return;
        await pairingStore.touchPresence({
          browserId: active.browserId,
          extensionId: active.extensionId,
          hostPid: process.pid,
          browserPid: active.browserPid,
          phase: 'CONNECTED',
        });
      } catch {
        // Leave state untouched on transient I/O errors; next tick will retry while pipe stays open.
      } finally {
        keepaliveInFlight = false;
      }
    }, keepaliveMs);
    if (typeof keepaliveTimer.unref === 'function') {
      keepaliveTimer.unref();
    }
  }

  function stopKeepalive() {
    closing = true;
    clearConnectedPresence();
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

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

  let cleanupPromise = null;
  function cleanupPresenceOnExit() {
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        if (!pairingStore || typeof resolveCaller !== 'function') return;
        try {
          const caller = await resolveCaller();
          if (caller && caller.mode === 'browser' && caller.browserId) {
            await pairingStore.clearPresence(caller.browserId, process.pid);
          }
        } catch {}
      })();
    }
    return cleanupPromise;
  }

  return new Promise((resolve) => {
    stdin.on('end', () => {
      stopKeepalive();
      if (decoder.hasPendingBytes()) {
        logErr('EOF reached with incomplete Native Messaging frame.');
      }
      queue.finally(() => cleanupPresenceOnExit().finally(() => resolve()));
    });
    stdin.on('close', () => {
      stopKeepalive();
      queue.finally(() => cleanupPresenceOnExit().finally(() => resolve()));
    });
  });
}

if (require.main === module) {
  const maxIn = Number(process.env.GOVERNANCE_HOST_MAX_INBOUND_BYTES || DEFAULT_MAX_INBOUND_BYTES);
  const rawMaxOut = Number(process.env.GOVERNANCE_HOST_MAX_OUTBOUND_BYTES);
  runStdioHost({
    enablePairingStore: true,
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

// Manifest V3 service worker / event page controller for Governance Browser Extension.
// Communicates exclusively with Native Messaging Host ("com.governance.broker_bridge").
// Never connects directly to Broker HTTP, never stores tokens, and never accepts webpage callers.

import {
  NATIVE_HOST_NAME,
  CONNECTION_STATES,
  BROKER_HEALTH_STATES,
  EXTENSION_INTEGRATION_STATES,
  PET_FEATURE_STATES,
  PAIRING_STATES,
  ProtocolValidationError,
  redactSensitiveText,
  validateOutgoingRequest,
  validateIncomingResponse,
} from './protocol.js';

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_RECONNECT_DELAYS_MS = Object.freeze([1000, 2000, 5000, 10000, 30000]);
const DEFAULT_PAIRED_HEARTBEAT_MS = 10000;
const DEFAULT_UNPAIRED_POLL_MS = 2500;

function getRuntimeApi() {
  return globalThis.browser?.runtime || globalThis.chrome?.runtime || null;
}

export function createBridgeController(options = {}) {
  const runtimeApi = options.runtimeApi || getRuntimeApi();
  const connectNative = options.connectNative
    || ((name) => getRuntimeApi().connectNative(name));
  const runtimeId = options.runtimeId !== undefined
    ? options.runtimeId
    : (runtimeApi?.id || null);
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
  const autoConnect = options.autoConnect === true;
  const reconnectDelaysMs = Array.isArray(options.reconnectDelaysMs) && options.reconnectDelaysMs.length > 0
    ? options.reconnectDelaysMs
    : DEFAULT_RECONNECT_DELAYS_MS;
  const pairedHeartbeatMs = Number.isInteger(options.pairedHeartbeatMs) && options.pairedHeartbeatMs > 0
    ? options.pairedHeartbeatMs
    : DEFAULT_PAIRED_HEARTBEAT_MS;
  const unpairedPollMs = Number.isInteger(options.unpairedPollMs) && options.unpairedPollMs > 0
    ? options.unpairedPollMs
    : DEFAULT_UNPAIRED_POLL_MS;

  let port = null;
  let nextReqSeq = 1;
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let syncInFlight = null;
  let disposed = false;
  const pending = new Map();

  let status = {
    hostConnection: CONNECTION_STATES.DISCONNECTED,
    brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
    extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
    petFeature: PET_FEATURE_STATES.UNKNOWN,
    pairingState: PAIRING_STATES.UNKNOWN,
    browserId: null,
    brokerPaused: null,
    taskCount: null,
    lastError: null,
    lastErrorCode: null,
    lastUpdatedAt: null,
  };

  function getStatus() {
    return { ...status };
  }

  function clearTimers() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function isPairedState(ps) {
    return ps === PAIRING_STATES.PAIRED_CONNECTED ||
      ps === PAIRING_STATES.PAIRED_OFFLINE ||
      ps === PAIRING_STATES.PAIRED_CONNECTING;
  }

  function scheduleReconnect() {
    if (!autoConnect || disposed || reconnectTimer !== null || port !== null) return;
    const idx = Math.min(reconnectAttempt, reconnectDelaysMs.length - 1);
    const delayMs = reconnectDelaysMs[idx];
    reconnectAttempt += 1;
    if (isPairedState(status.pairingState)) {
      status = { ...status, pairingState: PAIRING_STATES.PAIRED_CONNECTING };
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!disposed) {
        void syncPairingAndHealth().catch(() => {});
      }
    }, delayMs);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  }

  function scheduleHeartbeat() {
    if (!autoConnect || disposed) return;
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
    const delayMs = status.pairingState === PAIRING_STATES.PAIRED_CONNECTED
      ? pairedHeartbeatMs
      : unpairedPollMs;
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null;
      if (!disposed) {
        void syncPairingAndHealth().catch(() => {});
      }
    }, delayMs);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }

  function rejectAllPending(code, message) {
    const cleanMsg = redactSensitiveText(message);
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new ProtocolValidationError(code, cleanMsg));
    }
  }

  function handlePortDisconnect(disconnectedPort) {
    if (port && disconnectedPort && disconnectedPort !== port) return;
    const runtimeErr = runtimeApi?.lastError?.message
      || getRuntimeApi()?.lastError?.message
      || disconnectedPort?.error?.message
      || null;
    port = null;
    const preservedPairing = isPairedState(status.pairingState)
      ? PAIRING_STATES.PAIRED_OFFLINE
      : status.pairingState;
    status = {
      ...status,
      hostConnection: runtimeErr ? CONNECTION_STATES.ERROR : CONNECTION_STATES.DISCONNECTED,
      brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
      extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
      petFeature: PET_FEATURE_STATES.UNKNOWN,
      pairingState: preservedPairing,
      brokerPaused: null,
      taskCount: null,
      lastError: runtimeErr ? redactSensitiveText(runtimeErr) : status.lastError,
      lastErrorCode: runtimeErr ? 'HOST_DISCONNECTED' : status.lastErrorCode,
      lastUpdatedAt: new Date().toISOString(),
    };
    rejectAllPending('HOST_DISCONNECTED', runtimeErr || 'Native Messaging Host disconnected.');
    scheduleReconnect();
  }

  function handlePortMessage(rawMsg) {
    const reqId = rawMsg && typeof rawMsg === 'object' && !Array.isArray(rawMsg)
      && (typeof rawMsg.id === 'string' || Number.isInteger(rawMsg.id))
      ? rawMsg.id
      : null;
    const entry = reqId !== null ? pending.get(reqId) : null;
    // Ignore unsolicited, duplicate, late, or uncorrelated responses without mutating state.
    if (!entry) {
      return;
    }

    let validated;
    try {
      validated = validateIncomingResponse(rawMsg, entry.op);
    } catch (err) {
      const cleanErr = redactSensitiveText(err.message || 'Malformed Native Messaging response.');
      clearTimeout(entry.timer);
      pending.delete(reqId);
      status = {
        ...status,
        ...(entry.op === 'health' ? { brokerHealth: BROKER_HEALTH_STATES.ERROR } : {}),
        lastError: cleanErr,
        lastUpdatedAt: new Date().toISOString(),
      };
      entry.reject(err);
      return;
    }

    clearTimeout(entry.timer);
    pending.delete(reqId);
    reconnectAttempt = 0;

    if (entry.op === 'health') {
      if (validated.ok && validated.data.ok === true) {
        const extState = validated.data.browserExtensionEnabled === false
          ? EXTENSION_INTEGRATION_STATES.DISABLED
          : EXTENSION_INTEGRATION_STATES.ENABLED;
        const petState = validated.data.petEnabled === true
          ? PET_FEATURE_STATES.ENABLED
          : (validated.data.petEnabled === false ? PET_FEATURE_STATES.DISABLED : PET_FEATURE_STATES.UNKNOWN);
        status = {
          ...status,
          hostConnection: CONNECTION_STATES.CONNECTED,
          brokerHealth: BROKER_HEALTH_STATES.HEALTHY,
          extensionIntegration: extState,
          petFeature: petState,
          ...(typeof validated.data.pairingState === 'string' ? { pairingState: validated.data.pairingState } : {}),
          ...(typeof validated.data.browserId === 'string' ? { browserId: validated.data.browserId } : {}),
          brokerPaused: validated.data.paused,
          taskCount: validated.data.count,
          lastError: null,
          lastErrorCode: null,
          lastUpdatedAt: new Date().toISOString(),
        };
      } else if (validated.ok) {
        const extState = validated.data.browserExtensionEnabled === false
          ? EXTENSION_INTEGRATION_STATES.DISABLED
          : EXTENSION_INTEGRATION_STATES.ENABLED;
        const petState = validated.data.petEnabled === true
          ? PET_FEATURE_STATES.ENABLED
          : (validated.data.petEnabled === false ? PET_FEATURE_STATES.DISABLED : PET_FEATURE_STATES.UNKNOWN);
        status = {
          ...status,
          hostConnection: CONNECTION_STATES.CONNECTED,
          brokerHealth: BROKER_HEALTH_STATES.UNHEALTHY,
          extensionIntegration: extState,
          petFeature: petState,
          brokerPaused: validated.data.paused,
          taskCount: validated.data.count,
          lastError: 'Governance service reported an unhealthy state.',
          lastErrorCode: 'BROKER_UNHEALTHY',
          lastUpdatedAt: new Date().toISOString(),
        };
      } else if (validated.error.code === 'EXTENSION_DISABLED') {
        status = {
          ...status,
          hostConnection: CONNECTION_STATES.CONNECTED,
          brokerHealth: BROKER_HEALTH_STATES.HEALTHY,
          extensionIntegration: EXTENSION_INTEGRATION_STATES.DISABLED,
          petFeature: PET_FEATURE_STATES.UNKNOWN,
          brokerPaused: null,
          taskCount: null,
          lastError: validated.error.message,
          lastErrorCode: 'EXTENSION_DISABLED',
          lastUpdatedAt: new Date().toISOString(),
        };
      } else {
        status = {
          ...status,
          hostConnection: CONNECTION_STATES.CONNECTED,
          brokerHealth: BROKER_HEALTH_STATES.ERROR,
          extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
          petFeature: PET_FEATURE_STATES.UNKNOWN,
          lastError: validated.error.message,
          lastErrorCode: validated.error.code,
          lastUpdatedAt: new Date().toISOString(),
        };
      }
    } else if (entry.op === 'pairing.status' && validated.ok) {
      const d = validated.data;
      const extState = d.extensionPolicyEnabled === false
        ? EXTENSION_INTEGRATION_STATES.DISABLED
        : (d.extensionPolicyEnabled === true ? EXTENSION_INTEGRATION_STATES.ENABLED : EXTENSION_INTEGRATION_STATES.UNKNOWN);
      const petState = d.petEnabled === true
        ? PET_FEATURE_STATES.ENABLED
        : (d.petEnabled === false ? PET_FEATURE_STATES.DISABLED : PET_FEATURE_STATES.UNKNOWN);
      status = {
        ...status,
        hostConnection: CONNECTION_STATES.CONNECTED,
        browserId: typeof d.browserId === 'string' ? d.browserId : status.browserId,
        pairingState: d.pairingState,
        brokerHealth: d.governanceAvailable ? BROKER_HEALTH_STATES.HEALTHY : BROKER_HEALTH_STATES.UNKNOWN,
        brokerPaused: typeof d.brokerPaused === 'boolean' ? d.brokerPaused : null,
        extensionIntegration: extState,
        petFeature: petState,
        lastError: d.extensionPolicyEnabled === false ? 'Browser Extension integration is disabled in Governance Desktop.' : null,
        lastErrorCode: d.extensionPolicyEnabled === false ? 'EXTENSION_DISABLED' : null,
        lastUpdatedAt: new Date().toISOString(),
      };
    } else if (entry.op === 'pairing.complete' && validated.ok) {
      status = {
        ...status,
        hostConnection: CONNECTION_STATES.CONNECTED,
        pairingState: validated.data.pairingState,
        browserId: typeof validated.data.browserId === 'string' ? validated.data.browserId : status.browserId,
        lastError: null,
        lastErrorCode: null,
        lastUpdatedAt: new Date().toISOString(),
      };
    } else if (!validated.ok) {
      status = {
        ...status,
        ...(validated.error.code === 'EXTENSION_DISABLED' ? {
          extensionIntegration: EXTENSION_INTEGRATION_STATES.DISABLED,
          petFeature: PET_FEATURE_STATES.UNKNOWN,
        } : {}),
        ...(validated.error.code === 'BROWSER_NOT_PAIRED' ? { pairingState: PAIRING_STATES.UNPAIRED } : {}),
        ...(validated.error.code === 'REPAIR_REQUIRED' ? { pairingState: PAIRING_STATES.REPAIR_REQUIRED } : {}),
        ...(validated.error.code === 'PAIRING_INVALID' ? { pairingState: PAIRING_STATES.PAIRING_INVALID } : {}),
        lastError: validated.error.message,
        lastErrorCode: validated.error.code,
        lastUpdatedAt: new Date().toISOString(),
      };
    }

    entry.resolve(validated);
  }

  function ensureConnected() {
    if (port) return port;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    let nextPort;
    try {
      nextPort = connectNative(NATIVE_HOST_NAME);
    } catch (err) {
      const msg = redactSensitiveText(err?.message || 'Failed to connect to Native Messaging Host.');
      status = {
        ...status,
        hostConnection: CONNECTION_STATES.ERROR,
        brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
        extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
        petFeature: PET_FEATURE_STATES.UNKNOWN,
        pairingState: isPairedState(status.pairingState) ? PAIRING_STATES.PAIRED_OFFLINE : status.pairingState,
        lastError: msg,
        lastErrorCode: 'HOST_UNAVAILABLE',
        lastUpdatedAt: new Date().toISOString(),
      };
      scheduleReconnect();
      throw new ProtocolValidationError('HOST_UNAVAILABLE', msg);
    }
    if (!nextPort || typeof nextPort.postMessage !== 'function') {
      status = {
        ...status,
        hostConnection: CONNECTION_STATES.ERROR,
        brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
        extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
        petFeature: PET_FEATURE_STATES.UNKNOWN,
        lastError: 'Native Messaging connectNative returned invalid port.',
        lastErrorCode: 'HOST_UNAVAILABLE',
        lastUpdatedAt: new Date().toISOString(),
      };
      scheduleReconnect();
      throw new ProtocolValidationError('HOST_UNAVAILABLE', 'Native Messaging connectNative returned invalid port.');
    }
    port = nextPort;
    port.onMessage.addListener(handlePortMessage);
    port.onDisconnect.addListener(handlePortDisconnect);
    // Connecting the Native Messaging port does NOT imply Broker is healthy.
    status = {
      ...status,
      hostConnection: CONNECTION_STATES.CONNECTED,
      lastUpdatedAt: new Date().toISOString(),
    };
    return port;
  }

  async function sendQuery(op, params = {}) {
    const id = `ext-${nextReqSeq++}`;
    const validatedReq = validateOutgoingRequest({ id, op, params });
    const activePort = ensureConnected();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        status = {
          ...status,
          lastError: `Request timed out (${op}).`,
          lastErrorCode: 'REQUEST_TIMEOUT',
          lastUpdatedAt: new Date().toISOString(),
        };
        reject(new ProtocolValidationError('REQUEST_TIMEOUT', `Native Messaging request timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      pending.set(id, { op: validatedReq.op, resolve, reject, timer });
      try {
        activePort.postMessage(validatedReq);
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        const msg = redactSensitiveText(err?.message || 'Failed to post Native Messaging request.');
        status = {
          ...status,
          hostConnection: CONNECTION_STATES.ERROR,
          lastError: msg,
          lastErrorCode: 'HOST_SEND_FAILED',
          lastUpdatedAt: new Date().toISOString(),
        };
        scheduleReconnect();
        reject(new ProtocolValidationError('HOST_SEND_FAILED', msg));
      }
    });
  }

  async function runSyncPairingAndHealth() {
    try {
      let psRes = await sendQuery('pairing.status');

      if (psRes.ok && psRes.data?.pendingChallenge?.challengeId && psRes.data?.pendingChallenge?.nonce) {
        const { challengeId, nonce } = psRes.data.pendingChallenge;
        const compRes = await sendQuery('pairing.complete', { challengeId, nonce });
        if (compRes.ok) {
          psRes = await sendQuery('pairing.status');
        }
      }

      if (
        psRes.ok &&
        psRes.data?.pairingState === PAIRING_STATES.PAIRED_CONNECTED &&
        psRes.data?.governanceAvailable === true &&
        psRes.data?.extensionPolicyEnabled !== false
      ) {
        try {
          await sendQuery('health');
        } catch {
          // pairing.status already captured availability
        }
      }

      return { ok: Boolean(psRes.ok), status: getStatus() };
    } catch (err) {
      scheduleReconnect();
      throw err;
    } finally {
      scheduleHeartbeat();
    }
  }

  function syncPairingAndHealth() {
    if (syncInFlight) return syncInFlight;
    syncInFlight = runSyncPairingAndHealth().finally(() => {
      syncInFlight = null;
    });
    return syncInFlight;
  }

  function disconnect() {
    disposed = true;
    clearTimers();
    if (!port) return;
    const active = port;
    port = null;
    try {
      active.onMessage?.removeListener?.(handlePortMessage);
      active.onDisconnect?.removeListener?.(handlePortDisconnect);
      active.disconnect?.();
    } catch {}
    rejectAllPending('HOST_DISCONNECTED', 'Disconnected by extension.');
    status = {
      ...status,
      hostConnection: CONNECTION_STATES.DISCONNECTED,
      brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
      extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
      petFeature: PET_FEATURE_STATES.UNKNOWN,
      pairingState: isPairedState(status.pairingState) ? PAIRING_STATES.PAIRED_OFFLINE : status.pairingState,
      brokerPaused: null,
      taskCount: null,
      lastUpdatedAt: new Date().toISOString(),
    };
  }

  function handleRuntimeMessage(message, sender) {
    // Reject any webpage, tab, or foreign extension sender.
    if (!sender || (runtimeId && sender.id !== runtimeId) || sender.tab) {
      return Promise.resolve({
        ok: false,
        error: { code: 'UNAUTHORIZED_SENDER', message: 'External or tab senders are forbidden.' },
      });
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return Promise.resolve({
        ok: false,
        error: { code: 'INVALID_MESSAGE', message: 'Message must be a plain object.' },
      });
    }
    if (message.type === 'governance.getStatus') {
      return Promise.resolve({ ok: true, status: getStatus() });
    }
    if (message.type === 'governance.sync') {
      return syncPairingAndHealth()
        .catch((err) => ({
          ok: false,
          status: getStatus(),
          error: {
            code: err.code || 'BRIDGE_ERROR',
            message: redactSensitiveText(err.message || 'Bridge sync failed.'),
          },
        }));
    }
    if (message.type === 'governance.query') {
      return sendQuery(message.op, message.params)
        .then((res) => ({ ...res, status: getStatus() }))
        .catch((err) => ({
          ok: false,
          status: getStatus(),
          error: {
            code: err.code || 'BRIDGE_ERROR',
            message: redactSensitiveText(err.message || 'Bridge request failed.'),
          },
        }));
    }
    return Promise.resolve({
      ok: false,
      error: { code: 'UNKNOWN_MESSAGE_TYPE', message: 'Unsupported internal message type.' },
    });
  }

  return {
    getStatus,
    sendQuery,
    syncPairingAndHealth,
    disconnect,
    handleRuntimeMessage,
    handlePortMessage,
    handlePortDisconnect,
  };
}

export function attachRuntimeListeners(controller, env = globalThis) {
  const browserRuntime = env?.browser?.runtime;
  const chromeRuntime = env?.chrome?.runtime;
  const runtime = browserRuntime || chromeRuntime || null;
  if (!runtime?.onMessage) return null;

  if (browserRuntime?.onMessage) {
    // Firefox MV3 Event Page WebExtensions Promise API: return Promise directly.
    browserRuntime.onMessage.addListener((message, sender) => controller.handleRuntimeMessage(message, sender));
  } else {
    // Chromium MV3 Service Worker callback API: invoke sendResponse and return true.
    chromeRuntime.onMessage.addListener((message, sender, sendResponse) => {
      controller.handleRuntimeMessage(message, sender).then(sendResponse);
      return true;
    });
  }

  runtime.onStartup?.addListener?.(() => { void controller.syncPairingAndHealth().catch(() => {}); });
  runtime.onInstalled?.addListener?.(() => { void controller.syncPairingAndHealth().catch(() => {}); });
  runtime.onSuspend?.addListener?.(() => controller.disconnect());
  void controller.syncPairingAndHealth().catch(() => {});
  return controller;
}

const runtime = getRuntimeApi();
if (runtime?.onMessage) {
  const controller = createBridgeController({ autoConnect: true });
  attachRuntimeListeners(controller, globalThis);
}

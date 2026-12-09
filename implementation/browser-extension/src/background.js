// Manifest V3 service worker controller for Governance Browser Extension.
// Communicates exclusively with Native Messaging Host ("com.governance.broker_bridge").
// Never connects directly to Broker HTTP, never stores tokens, and never accepts webpage callers.

import {
  NATIVE_HOST_NAME,
  CONNECTION_STATES,
  BROKER_HEALTH_STATES,
  EXTENSION_INTEGRATION_STATES,
  PET_FEATURE_STATES,
  ProtocolValidationError,
  redactSensitiveText,
  validateOutgoingRequest,
  validateIncomingResponse,
} from './protocol.js';

const DEFAULT_REQUEST_TIMEOUT_MS = 5000;

export function createBridgeController(options = {}) {
  const connectNative = options.connectNative
    || ((name) => globalThis.chrome.runtime.connectNative(name));
  const runtimeId = options.runtimeId !== undefined
    ? options.runtimeId
    : (globalThis.chrome?.runtime?.id || null);
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;

  let port = null;
  let nextReqSeq = 1;
  const pending = new Map();

  let status = {
    hostConnection: CONNECTION_STATES.DISCONNECTED,
    brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
    extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
    petFeature: PET_FEATURE_STATES.UNKNOWN,
    brokerPaused: null,
    taskCount: null,
    lastError: null,
    lastErrorCode: null,
    lastUpdatedAt: null,
  };

  function getStatus() {
    return { ...status };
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
    const runtimeErr = globalThis.chrome?.runtime?.lastError?.message
      || disconnectedPort?.error?.message
      || null;
    port = null;
    status = {
      ...status,
      hostConnection: runtimeErr ? CONNECTION_STATES.ERROR : CONNECTION_STATES.DISCONNECTED,
      brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
      extensionIntegration: EXTENSION_INTEGRATION_STATES.UNKNOWN,
      petFeature: PET_FEATURE_STATES.UNKNOWN,
      brokerPaused: null,
      taskCount: null,
      lastError: runtimeErr ? redactSensitiveText(runtimeErr) : status.lastError,
      lastErrorCode: runtimeErr ? 'HOST_DISCONNECTED' : status.lastErrorCode,
      lastUpdatedAt: new Date().toISOString(),
    };
    rejectAllPending('HOST_DISCONNECTED', runtimeErr || 'Native Messaging Host disconnected.');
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
    } else if (!validated.ok) {
      status = {
        ...status,
        ...(validated.error.code === 'EXTENSION_DISABLED' ? {
          extensionIntegration: EXTENSION_INTEGRATION_STATES.DISABLED,
          petFeature: PET_FEATURE_STATES.UNKNOWN,
        } : {}),
        lastError: validated.error.message,
        lastErrorCode: validated.error.code,
        lastUpdatedAt: new Date().toISOString(),
      };
    }

    entry.resolve(validated);
  }

  function ensureConnected() {
    if (port) return port;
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
        lastError: msg,
        lastErrorCode: 'HOST_UNAVAILABLE',
        lastUpdatedAt: new Date().toISOString(),
      };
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
          lastUpdatedAt: new Date().toISOString(),
        };
        reject(new ProtocolValidationError('HOST_SEND_FAILED', msg));
      }
    });
  }

  function disconnect() {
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
    disconnect,
    handleRuntimeMessage,
    handlePortMessage,
    handlePortDisconnect,
  };
}

if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime?.onMessage) {
  const controller = createBridgeController();
  globalThis.chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    controller.handleRuntimeMessage(message, sender).then(sendResponse);
    return true;
  });
  globalThis.chrome.runtime.onSuspend?.addListener?.(() => controller.disconnect());
}

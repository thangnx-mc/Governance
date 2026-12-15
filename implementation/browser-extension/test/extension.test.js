import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NATIVE_HOST_NAME,
  ALLOWED_OPS,
  CONNECTION_STATES,
  BROKER_HEALTH_STATES,
  PAIRING_STATES,
  MAX_OUTGOING_BYTES,
  ProtocolValidationError,
  validateOutgoingRequest,
  validateIncomingResponse,
} from '../src/protocol.js';
import { createBridgeController, attachRuntimeListeners } from '../src/background.js';
import { renderStatus, renderTasks, renderEvents } from '../src/popup.js';
import {
  SHARED_SOURCE_FILES,
  validateManifestObject,
  validateBrowserExtensionPackage,
} from '../bin/build-extension.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

function createMockPort() {
  const messageListeners = new Set();
  const disconnectListeners = new Set();
  const sentMessages = [];
  let disconnected = false;

  return {
    sentMessages,
    get isDisconnected() { return disconnected; },
    postMessage(msg) {
      if (disconnected) throw new Error('Attempting to use a disconnected port object');
      sentMessages.push(msg);
    },
    disconnect() {
      disconnected = true;
    },
    onMessage: {
      addListener(fn) { messageListeners.add(fn); },
      removeListener(fn) { messageListeners.delete(fn); },
      emit(msg) { for (const fn of messageListeners) fn(msg); },
    },
    onDisconnect: {
      addListener(fn) { disconnectListeners.add(fn); },
      removeListener(fn) { disconnectListeners.delete(fn); },
      emit(portObj) {
        disconnected = true;
        for (const fn of disconnectListeners) fn(portObj);
      },
    },
  };
}

function createMockDocument() {
  const elements = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      _text: '',
      children: [],
      listeners: {},
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); },
      get firstChild() { return this.children[0] || null; },
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
      },
      addEventListener(evt, fn) { this.listeners[evt] = fn; },
    };
    return el;
  };
  for (const id of [
    'overall-pill',
    'governance-state',
    'pairing-state',
    'connection-state',
    'extension-state',
    'pet-state',
    'notice-banner',
    'notice-title',
    'notice-body',
    'btn-refresh',
    'btn-activity',
    'tab-tasks',
    'tab-events',
    'task-count',
    'tasks-list',
    'events-list',
    'last-updated',
  ]) {
    const tag = id.endsWith('-list') ? 'ul' : (id.startsWith('btn-') || id.startsWith('tab-') ? 'button' : 'span');
    elements.set(id, makeEl(tag));
  }
  return {
    getElementById(id) { return elements.get(id) || null; },
    createElement(tag) { return makeEl(tag); },
  };
}

describe('AC-01 & AC-09: Browser-specific Manifest V3 builds & background execution compatibility', () => {
  test('root manifest.json is pure Chromium MV3 and packages/chromium + packages/firefox are valid and synchronized', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
    validateManifestObject('chromium', manifest);
    assert.equal(manifest.background.service_worker, 'src/background.js');
    assert.equal(manifest.background.scripts, undefined);
    assert.equal(manifest.browser_specific_settings, undefined);
    assert.equal(manifest.key, undefined, 'Extension ID/key must not be fabricated');

    const chromiumPkg = path.join(EXT_ROOT, 'packages', 'chromium');
    const firefoxPkg = path.join(EXT_ROOT, 'packages', 'firefox');
    const chromiumManifest = validateBrowserExtensionPackage('chromium', chromiumPkg);
    const firefoxManifest = validateBrowserExtensionPackage('firefox', firefoxPkg);

    assert.equal(chromiumManifest.background.service_worker, 'src/background.js');
    assert.equal(chromiumManifest.background.scripts, undefined);
    assert.deepEqual(firefoxManifest.background.scripts, ['src/background.js']);
    assert.equal(firefoxManifest.background.service_worker, undefined);
    assert.equal(firefoxManifest.browser_specific_settings.gecko.id, 'governance-bridge@governance.local');

    for (const rel of SHARED_SOURCE_FILES) {
      const rootBytes = fs.readFileSync(path.join(EXT_ROOT, rel));
      assert.deepEqual(fs.readFileSync(path.join(chromiumPkg, rel)), rootBytes, `chromium package drift: ${rel}`);
      assert.deepEqual(fs.readFileSync(path.join(firefoxPkg, rel)), rootBytes, `firefox package drift: ${rel}`);
    }
  });

  test('validateManifestObject rejects hybrid manifests, missing gecko.id, low Firefox min_version, and broadened permissions', () => {
    const base = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifests', 'manifest.chromium.json'), 'utf8'));
    assert.throws(() => validateManifestObject('chromium', {
      ...base,
      background: { service_worker: 'src/background.js', scripts: ['src/background.js'], type: 'module' },
    }), /must not declare background\.scripts/);

    assert.throws(() => validateManifestObject('chromium', {
      ...base,
      browser_specific_settings: { gecko: { id: 'x@y' } },
    }), /must not declare browser_specific_settings/);

    const ffBase = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifests', 'manifest.firefox.json'), 'utf8'));
    assert.throws(() => validateManifestObject('firefox', {
      ...ffBase,
      background: { service_worker: 'src/background.js', scripts: ['src/background.js'], type: 'module' },
    }), /must not declare background\.service_worker/);

    assert.throws(() => validateManifestObject('firefox', {
      ...ffBase,
      browser_specific_settings: { gecko: { id: 'governance-bridge@governance.local', strict_min_version: '109.0' } },
    }), /strict_min_version >= 112/);

    assert.throws(() => validateManifestObject('chromium', {
      ...base,
      permissions: ['nativeMessaging', 'tabs'],
    }), /nativeMessaging/);
  });

  test('attachRuntimeListeners supports both Chromium callback sendResponse and Firefox Promise onMessage + port.error', async () => {
    // Chromium callback model
    let chromeListener = null;
    const chromeEnv = {
      chrome: {
        runtime: {
          id: 'ext-chrome-1',
          lastError: { message: 'Specified native messaging host not found.' },
          onMessage: { addListener(fn) { chromeListener = fn; } },
        },
      },
    };
    const chromeCtrl = createBridgeController({
      runtimeApi: chromeEnv.chrome.runtime,
      runtimeId: 'ext-chrome-1',
      connectNative: () => createMockPort(),
    });
    attachRuntimeListeners(chromeCtrl, chromeEnv);
    assert.equal(typeof chromeListener, 'function');
    const chromeReply = await new Promise((resolve) => {
      const keepOpen = chromeListener({ type: 'governance.getStatus' }, { id: 'ext-chrome-1' }, resolve);
      assert.equal(keepOpen, true, 'Chromium onMessage listener must return true for async sendResponse');
    });
    assert.equal(chromeReply.ok, true);

    // Firefox Promise model + port.error
    let ffListener = null;
    const ffPort = createMockPort();
    ffPort.error = { message: 'No such native application com.governance.broker_bridge' };
    const ffEnv = {
      browser: {
        runtime: {
          id: 'governance-bridge@governance.local',
          onMessage: { addListener(fn) { ffListener = fn; } },
        },
      },
    };
    const ffCtrl = createBridgeController({
      runtimeApi: ffEnv.browser.runtime,
      runtimeId: 'governance-bridge@governance.local',
      connectNative: () => ffPort,
    });
    attachRuntimeListeners(ffCtrl, ffEnv);
    const ffPromise = ffListener({ type: 'governance.getStatus' }, { id: 'governance-bridge@governance.local' });
    assert.equal(typeof ffPromise?.then, 'function', 'Firefox onMessage listener must return a Promise');
    const ffReply = await ffPromise;
    assert.equal(ffReply.ok, true);

    const pQuery = ffCtrl.sendQuery('health');
    ffPort.onDisconnect.emit(ffPort);
    await assert.rejects(() => pQuery, /No such native application/);
    assert.equal(ffCtrl.getStatus().lastError, 'No such native application com.governance.broker_bridge');
  });
});

describe('AC-03 & AC-04 & AC-05: Protocol allowlist, request & response validation', () => {
  test('AC-03: allows only the 6 allowlisted ops and rejects mutations and arbitrary fields', () => {
    assert.deepEqual([...ALLOWED_OPS], ['health', 'tasks.list', 'tasks.get', 'events.list', 'pairing.status', 'pairing.complete']);
    assert.equal(validateOutgoingRequest({ id: 1, op: 'health' }).op, 'health');
    assert.equal(validateOutgoingRequest({ id: 2, op: 'tasks.list' }).op, 'tasks.list');
    assert.equal(validateOutgoingRequest({ id: 3, op: 'tasks.get', params: { taskId: 'tsk-1' } }).params.taskId, 'tsk-1');
    assert.equal(validateOutgoingRequest({ id: 4, op: 'events.list', params: { sinceSeq: 0, limit: 25 } }).params.limit, 25);

    for (const badOp of ['tasks.create', 'tasks.claim', 'tasks.approve', 'consumers.ack', 'consumers.resync', 'pause', 'unknown']) {
      assert.throws(() => validateOutgoingRequest({ id: 1, op: badOp }), (e) => e instanceof ProtocolValidationError && e.code === 'UNKNOWN_OPERATION');
    }
    for (const badFieldMsg of [
      { id: 1, op: 'health', url: 'http://127.0.0.1:5761/health' },
      { id: 1, op: 'health', path: '/tasks' },
      { id: 1, op: 'health', headers: { Authorization: 'Bearer x' } },
      { id: 1, op: 'health', command: 'cmd.exe' },
    ]) {
      assert.throws(() => validateOutgoingRequest(badFieldMsg), (e) => e.code === 'FORBIDDEN_FIELD');
    }
  });

  test('AC-04: rejects invalid taskIds, types, missing required fields, and oversized requests', () => {
    for (const bad of [
      null,
      [],
      { id: {}, op: 'health' },
      { id: 'x'.repeat(65), op: 'health' },
      { id: 1, op: 'health', params: { extra: true } },
      { id: 1, op: 'tasks.get', params: {} },
      { id: 1, op: 'tasks.get', params: { taskId: '../bad' } },
      { id: 1, op: 'tasks.get', params: { taskId: 'tsk?x=1' } },
      { id: 1, op: 'events.list', params: { sinceSeq: -1 } },
      { id: 1, op: 'events.list', params: { limit: 501 } },
      { id: 'x'.repeat(MAX_OUTGOING_BYTES), op: 'health' },
    ]) {
      assert.throws(() => validateOutgoingRequest(bad), (e) => e instanceof ProtocolValidationError);
    }
  });

  test('AC-05: validates Host responses, rejects malformed/unexpected fields, and redacts error tokens', () => {
    const okHealth = validateIncomingResponse({ id: '1', ok: true, op: 'health', data: { ok: true, paused: false, count: 0 } }, 'health');
    assert.equal(okHealth.data.paused, false);

    for (const badRes of [
      null,
      [],
      { ok: 'yes' },
      { ok: true, data: { ok: true, paused: false, count: 0 }, extraTopKey: 1 },
      { ok: true, op: 'health', data: { ok: 'true', paused: false, count: 0 } },
      { ok: true, op: 'tasks.list', data: { paused: false, count: 0, tasks: 'not-array' } },
      { ok: false, data: { leak: 1 }, error: { code: 'ERR', message: 'x' } },
      { ok: false, error: { code: '', message: 'x' } },
    ]) {
      assert.throws(() => validateIncomingResponse(badRes), (e) => e instanceof ProtocolValidationError);
    }

    const redactedErr = validateIncomingResponse({
      id: '2',
      ok: false,
      op: 'health',
      error: { code: 'UNAUTHORIZED', statusCode: 401, message: 'Bad Bearer tok_secret_leak_123' },
    }, 'health');
    assert.equal(redactedErr.error.message.includes('tok_secret_leak_123'), false);
    assert.equal(redactedErr.error.message.includes('[REDACTED]'), true);
  });
});

describe('AC-02 & AC-07: Native Messaging lifecycle, truthful UI state, and sender isolation', () => {
  test('connects exclusively to com.governance.broker_bridge and separates Host transport from Broker health', async () => {
    const seenHosts = [];
    const mockPort = createMockPort();
    const ctrl = createBridgeController({
      runtimeId: 'ext-id-1',
      timeoutMs: 100,
      connectNative: (hostName) => {
        seenHosts.push(hostName);
        return mockPort;
      },
    });

    assert.equal(ctrl.getStatus().hostConnection, CONNECTION_STATES.DISCONNECTED);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);

    // Start health query -> Host connects, but Broker health MUST remain UNKNOWN until response arrives
    const healthPromise = ctrl.sendQuery('health');
    assert.deepEqual(seenHosts, [NATIVE_HOST_NAME]);
    assert.equal(ctrl.getStatus().hostConnection, CONNECTION_STATES.CONNECTED);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);

    const sentReq = mockPort.sentMessages[0];
    mockPort.onMessage.emit({
      id: sentReq.id,
      ok: true,
      op: 'health',
      data: { ok: true, paused: false, count: 2 },
    });
    const res = await healthPromise;
    assert.equal(res.ok, true);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.HEALTHY);
    assert.equal(ctrl.getStatus().taskCount, 2);

    // Disconnect -> Host DISCONNECTED, Broker health UNKNOWN
    mockPort.onDisconnect.emit(mockPort);
    assert.equal(ctrl.getStatus().hostConnection, CONNECTION_STATES.DISCONNECTED);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);
  });

  test('handles connectNative failure, request timeout, and rejects webpage/tab senders', async () => {
    const failCtrl = createBridgeController({
      runtimeId: 'ext-id-1',
      connectNative: () => { throw new Error('Specified native messaging host not found.'); },
    });
    const errRes = await failCtrl.handleRuntimeMessage(
      { type: 'governance.query', op: 'health' },
      { id: 'ext-id-1' }
    );
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error.code, 'HOST_UNAVAILABLE');
    assert.equal(failCtrl.getStatus().hostConnection, CONNECTION_STATES.ERROR);
    assert.equal(failCtrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);

    // Rejects tab/webpage sender
    const tabRes = await failCtrl.handleRuntimeMessage(
      { type: 'governance.query', op: 'health' },
      { id: 'ext-id-1', tab: { id: 10 } }
    );
    assert.equal(tabRes.ok, false);
    assert.equal(tabRes.error.code, 'UNAUTHORIZED_SENDER');

    // Timeout
    const slowPort = createMockPort();
    const slowCtrl = createBridgeController({
      runtimeId: 'ext-id-1',
      timeoutMs: 30,
      connectNative: () => slowPort,
    });
    await assert.rejects(() => slowCtrl.sendQuery('tasks.list'), (e) => e.code === 'REQUEST_TIMEOUT');
    slowCtrl.disconnect();
  });

  test('C1-01: ignores unsolicited, late, and duplicate responses; rejects mismatched op; preserves error-without-op compatibility', async () => {
    const port = createMockPort();
    const ctrl = createBridgeController({
      runtimeId: 'ext-id-1',
      timeoutMs: 30,
      connectNative: () => port,
    });

    // 1. Unsolicited health response cannot set Broker Health to HEALTHY
    const pTasks = ctrl.sendQuery('tasks.list');
    const tasksReqId = port.sentMessages[0].id;
    port.onMessage.emit({ id: 'unsolicited-999', ok: true, op: 'health', data: { ok: true, paused: false, count: 5 } });
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);
    assert.equal(ctrl.getStatus().taskCount, null);

    // 4. Mismatched op on pending request cannot resolve it as tasks.list
    port.onMessage.emit({ id: tasksReqId, ok: true, op: 'health', data: { ok: true, paused: false, count: 5 } });
    await assert.rejects(() => pTasks, (e) => e.code === 'INVALID_RESPONSE');
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);

    // 5. Concurrent pending requests resolve strictly by matching id and op
    const pHealth = ctrl.sendQuery('health');
    const pEvents = ctrl.sendQuery('events.list');
    const healthId = port.sentMessages[1].id;
    const eventsId = port.sentMessages[2].id;
    port.onMessage.emit({ id: eventsId, ok: true, op: 'events.list', data: { events: [] } });
    const evRes = await pEvents;
    assert.equal(evRes.id, eventsId);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);

    port.onMessage.emit({ id: healthId, ok: true, op: 'health', data: { ok: true, paused: true, count: 3 } });
    const hRes = await pHealth;
    assert.equal(hRes.id, healthId);
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.HEALTHY);
    assert.equal(ctrl.getStatus().brokerPaused, true);
    assert.equal(ctrl.getStatus().taskCount, 3);

    // 3. Duplicate response after completion cannot overwrite health state
    port.onMessage.emit({ id: healthId, ok: true, op: 'health', data: { ok: false, paused: false, count: 99 } });
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.HEALTHY);
    assert.equal(ctrl.getStatus().taskCount, 3);

    // 2. Late response after timeout cannot change health state
    const pTimedOut = ctrl.sendQuery('health');
    const timedOutId = port.sentMessages[3].id;
    await assert.rejects(() => pTimedOut, (e) => e.code === 'REQUEST_TIMEOUT');
    port.onMessage.emit({ id: timedOutId, ok: true, op: 'health', data: { ok: false, paused: false, count: 77 } });
    assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES.HEALTHY);
    assert.equal(ctrl.getStatus().taskCount, 3);

    // 6. Host validation-error response omitting `op` remains compatible when `id` matches
    const pErrNoOp = ctrl.sendQuery('tasks.list');
    const errNoOpId = port.sentMessages[4].id;
    port.onMessage.emit({ id: errNoOpId, ok: false, error: { code: 'INVALID_JSON', message: 'Malformed JSON' } });
    const errRes = await pErrNoOp;
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error.code, 'INVALID_JSON');
  });

  test('C1-02: disconnect from HEALTHY, UNHEALTHY, and ERROR sets brokerHealth=UNKNOWN, clears metrics, and rejects pending', async () => {
    for (const [label, healthPayload] of [
      ['HEALTHY', { ok: true, op: 'health', data: { ok: true, paused: true, count: 4 } }],
      ['UNHEALTHY', { ok: true, op: 'health', data: { ok: false, paused: false, count: 2 } }],
      ['ERROR', { ok: false, op: 'health', error: { code: 'BROKER_UNAVAILABLE', message: 'down' } }],
    ]) {
      const port = createMockPort();
      const ctrl = createBridgeController({
        runtimeId: 'ext-id-1',
        timeoutMs: 5000,
        connectNative: () => port,
      });
      const pHealth = ctrl.sendQuery('health');
      const hId = port.sentMessages[0].id;
      port.onMessage.emit({ id: hId, ...healthPayload });
      await pHealth;
      assert.equal(ctrl.getStatus().brokerHealth, BROKER_HEALTH_STATES[label]);

      const pPending = ctrl.sendQuery('tasks.list');
      port.onDisconnect.emit(port);
      await assert.rejects(() => pPending, (e) => e.code === 'HOST_DISCONNECTED');

      const after = ctrl.getStatus();
      assert.equal(after.hostConnection, CONNECTION_STATES.DISCONNECTED);
      assert.equal(after.brokerHealth, BROKER_HEALTH_STATES.UNKNOWN);
      assert.equal(after.brokerPaused, null);
      assert.equal(after.taskCount, null);
    }
  });
});

describe('AC-06 & AC-08 & AC-10: Credential hygiene & safe DOM text rendering', () => {
  test('C2-R1: auto-pairing discovers pending challenge, completes once, and reconnects with bounded backoff without reverting to UNPAIRED', async () => {
    let connectCalls = 0;
    const ports = [];
    const ctrl = createBridgeController({
      runtimeId: 'ext-id-1',
      timeoutMs: 200,
      autoConnect: true,
      reconnectDelaysMs: [15, 30, 60],
      pairedHeartbeatMs: 5000,
      unpairedPollMs: 5000,
      connectNative: () => {
        connectCalls += 1;
        const p = createMockPort();
        ports.push(p);
        const origPost = p.postMessage.bind(p);
        p.postMessage = (msg) => {
          origPost(msg);
          queueMicrotask(() => {
            if (msg.op === 'pairing.status') {
              if (connectCalls === 1 && p.sentMessages.length === 1) {
                p.onMessage.emit({
                  id: msg.id,
                  ok: true,
                  op: 'pairing.status',
                  data: {
                    browserId: 'opera_gx',
                    pairingState: PAIRING_STATES.PAIRING_PENDING,
                    governanceAvailable: true,
                    extensionPolicyEnabled: true,
                    petEnabled: true,
                    pendingChallenge: {
                      challengeId: 'a'.repeat(32),
                      nonce: 'b'.repeat(64),
                      expiresAt: new Date(Date.now() + 30000).toISOString(),
                    },
                  },
                });
              } else {
                p.onMessage.emit({
                  id: msg.id,
                  ok: true,
                  op: 'pairing.status',
                  data: {
                    browserId: 'opera_gx',
                    pairingState: PAIRING_STATES.PAIRED_CONNECTED,
                    governanceAvailable: true,
                    extensionPolicyEnabled: true,
                    petEnabled: true,
                  },
                });
              }
            } else if (msg.op === 'pairing.complete') {
              p.onMessage.emit({
                id: msg.id,
                ok: true,
                op: 'pairing.complete',
                data: { ok: true, browserId: 'opera_gx', pairingState: PAIRING_STATES.PAIRED_CONNECTED },
              });
            } else if (msg.op === 'health') {
              p.onMessage.emit({
                id: msg.id,
                ok: true,
                op: 'health',
                data: { ok: true, paused: false, count: 1, petEnabled: true, browserExtensionEnabled: true },
              });
            }
          });
        };
        return p;
      },
    });

    const sync1 = await ctrl.syncPairingAndHealth();
    assert.equal(sync1.ok, true);
    assert.equal(ctrl.getStatus().pairingState, PAIRING_STATES.PAIRED_CONNECTED);
    assert.equal(ctrl.getStatus().browserId, 'opera_gx');
    assert.equal(connectCalls, 1, 'Single Native Messaging port reused without duplicates');

    // Simulate Host disconnect -> transitions to PAIRED_OFFLINE (never UNPAIRED), then auto-reconnects
    ports[0].onDisconnect.emit(ports[0]);
    assert.equal(ctrl.getStatus().pairingState, PAIRING_STATES.PAIRED_CONNECTING);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(connectCalls, 2);
    assert.equal(ctrl.getStatus().pairingState, PAIRING_STATES.PAIRED_CONNECTED);
    ctrl.disconnect();
  });

  test('AC-08: popup renders consumer status, pairing state, independent PET/Extension states, and untrusted strings strictly via textContent', () => {
    const doc = createMockDocument();
    renderStatus(doc, {
      hostConnection: 'CONNECTED',
      brokerHealth: 'HEALTHY',
      pairingState: 'PAIRED_CONNECTED',
      extensionIntegration: 'ENABLED',
      petFeature: 'DISABLED',
      brokerPaused: false,
      taskCount: 2,
      lastUpdatedAt: '2026-12-10T04:00:00Z',
    });
    assert.equal(doc.getElementById('overall-pill').textContent, 'Ready');
    assert.equal(doc.getElementById('governance-state').textContent, 'Available');
    assert.equal(doc.getElementById('pairing-state').textContent, 'Paired');
    assert.equal(doc.getElementById('connection-state').textContent, 'Connected');
    assert.equal(doc.getElementById('extension-state').textContent, 'Enabled');
    assert.equal(doc.getElementById('pet-state').textContent, 'Disabled');
    assert.equal(doc.getElementById('task-count').textContent, '2');

    // Paired offline never asks user to re-pair
    renderStatus(doc, {
      hostConnection: 'DISCONNECTED',
      brokerHealth: 'UNKNOWN',
      pairingState: 'PAIRED_OFFLINE',
    });
    assert.equal(doc.getElementById('pairing-state').textContent, 'Paired');
    assert.equal(doc.getElementById('connection-state').textContent, 'Offline');
    assert.equal(doc.getElementById('notice-title').textContent, 'Reconnecting to Governance');

    // Unpaired browser prompts Connect in Desktop
    renderStatus(doc, {
      hostConnection: 'CONNECTED',
      brokerHealth: 'HEALTHY',
      pairingState: 'UNPAIRED',
    });
    assert.equal(doc.getElementById('overall-pill').textContent, 'Not Paired');
    assert.equal(doc.getElementById('pairing-state').textContent, 'Not Paired');

    // Extension disabled by Owner must show Disabled in Desktop and NOT claim PET is enabled.
    renderStatus(doc, {
      hostConnection: 'CONNECTED',
      brokerHealth: 'HEALTHY',
      extensionIntegration: 'DISABLED',
      petFeature: 'UNKNOWN',
      lastErrorCode: 'EXTENSION_DISABLED',
      lastError: 'Browser Extension integration is disabled by Owner policy.',
    });
    assert.equal(doc.getElementById('overall-pill').textContent, 'Disabled');
    assert.equal(doc.getElementById('extension-state').textContent, 'Disabled in Desktop');
    assert.equal(doc.getElementById('pet-state').textContent, 'Unknown');

    // Error redaction & XSS-safe textContent rendering
    renderStatus(doc, {
      hostConnection: 'ERROR',
      brokerHealth: 'ERROR',
      lastError: 'Bearer tok_secret_ui_test <script>alert(1)</script>',
    });
    assert.equal(doc.getElementById('overall-pill').textContent, 'Offline');
    assert.equal(doc.getElementById('notice-body').textContent.includes('tok_secret_ui_test'), false);
    assert.equal(doc.getElementById('notice-body').textContent, '[REDACTED] <script>alert(1)</script>');

    renderTasks(doc, [{ id: 'tsk-1', state: 'QUEUED', summary: '<img src=x onerror=alert(1)>' }]);
    assert.equal(doc.getElementById('tasks-list').children[0].textContent, '<img src=x onerror=alert(1)> — In Progress');

    renderEvents(doc, [{ seq: 5, eventType: 'task.created', taskId: 'tsk-1' }]);
    assert.equal(doc.getElementById('events-list').children[0].textContent, 'Task created (tsk-1)');
  });

  test('AC-06: extension source contains no tokens, chrome.storage usage, innerHTML, or direct Broker HTTP calls', () => {
    for (const rel of ['manifest.json', 'src/protocol.js', 'src/background.js', 'src/popup.js', 'src/popup.html']) {
      const content = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
      assert.equal(/chrome\.storage|localStorage|sessionStorage|innerHTML|insertAdjacentHTML|127\.0\.0\.1|fetch\(|XMLHttpRequest|WebSocket/.test(content), false, `Forbidden pattern found in ${rel}`);
      assert.equal(/\btok_[owp]_|\b(own|wrk|pet|ext)_[A-Za-z0-9_-]{16,}|\bwhsec_[A-Za-z0-9]|\bsk-[A-Za-z0-9]/.test(content), false, `Hardcoded secret pattern found in ${rel}`);
    }
  });
});

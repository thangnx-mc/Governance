const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { provisionRoleCredential, readAndDecryptRoleFile } = require('../../extension-host/src/dpapi');
const { createOwnerConsoleServer } = require('../src/server');
const { inspectWindowsProcess, terminateProcessByPid } = require('../src/windows-inspect');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function httpRequest(port, method, urlPath, opts = {}) {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined
      ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
      : undefined;
    const headers = {
      host: opts.hostHeader || `127.0.0.1:${port}`,
      ...(opts.headers || {}),
    };
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.origin !== null) {
      headers.origin = opts.origin || `http://127.0.0.1:${port}`;
    }
    if (opts.csrfToken) headers['x-governance-csrf'] = opts.csrfToken;
    if (payload !== undefined && !headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
    if (payload !== undefined) headers['content-length'] = Buffer.byteLength(payload, 'utf8');

    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers,
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function armPipe(pipePath) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(JSON.stringify({ action: 'arm_launch_unlock' }) + '\n');
    });
    sock.on('data', (chunk) => {
      raw += chunk;
      const nl = raw.indexOf('\n');
      if (nl !== -1) {
        try { sock.destroy(); } catch {}
        try { resolve(JSON.parse(raw.slice(0, nl))); } catch (err) { reject(err); }
      }
    });
    sock.on('error', reject);
  });
}

// Lightweight deterministic DOM + browser harness for executing actual public/index.html + public/app.js in Node vm.
function createUiHarness(fetchHandler) {
  const byId = new Map();
  const docListeners = new Map();

  class FakeClassList {
    constructor(el) { this.el = el; }
    _set() {
      return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean));
    }
    _save(s) {
      this.el.className = Array.from(s).join(' ');
    }
    toggle(cls, force) {
      const s = this._set();
      const shouldAdd = force !== undefined ? Boolean(force) : !s.has(cls);
      if (shouldAdd) s.add(cls);
      else s.delete(cls);
      this._save(s);
      return shouldAdd;
    }
    add(cls) { return this.toggle(cls, true); }
    remove(cls) { return this.toggle(cls, false); }
    contains(cls) { return this._set().has(cls); }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.attrs = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.className = '';
      this.classList = new FakeClassList(this);
      this.disabled = false;
      this.value = '';
      this._text = '';
    }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.setAttribute('id', v); }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? '');
    }
    get firstChild() { return this.children[0] || null; }
    hasChildNodes() { return this.children.length > 0 || this._text.length > 0; }
    setAttribute(k, v) {
      const val = String(v);
      this.attrs[k] = val;
      if (k === 'id') byId.set(val, this);
      if (k === 'class') this.className = val;
    }
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    get dataset() {
      const out = {};
      for (const [k, v] of Object.entries(this.attrs)) {
        if (k.startsWith('data-')) out[k.slice(5)] = v;
      }
      return out;
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    addEventListener(evt, fn) {
      if (!this.listeners.has(evt)) this.listeners.set(evt, []);
      this.listeners.get(evt).push(fn);
    }
    async dispatch(evt, eventObj = {}) {
      const list = this.listeners.get(evt) || [];
      let res;
      for (const fn of list) {
        res = await fn({ target: this, preventDefault: () => {}, ...eventObj });
      }
      return res;
    }
    click() { return this.dispatch('click', {}); }
    focus() {}
    querySelector(sel) {
      if (!sel || !sel.startsWith('#')) return null;
      return byId.get(sel.slice(1)) || null;
    }
  }

  const createById = (id, tag = 'div', cls = '') => {
    const node = new FakeElement(tag);
    if (cls) node.className = cls;
    node.setAttribute('id', id);
    return node;
  };

  const rootIds = [
    ['view-title', 'h1'],
    ['view-subtitle', 'div'],
    ['broker-target', 'span'],
    ['last-poll', 'span'],
    ['refresh-btn', 'button'],
    ['quit-governance-btn', 'button', 'btn btn-danger-ghost btn-sm hidden'],
    ['theme-toggle-btn', 'button'],
    ['cmd-palette-btn', 'button'],
    ['sidebar-engine-status', 'div'],
    ['nav-dot-overview', 'span', 'status-dot dot-unk'],
    ['nav-dot-services', 'span', 'status-dot dot-unk'],
    ['nav-dot-activity', 'span', 'status-dot dot-unk'],
    ['nav-dot-security', 'span', 'status-dot dot-unk'],
    ['nav-dot-diagnostics', 'span', 'status-dot dot-unk'],
    ['global-banner', 'div', 'banner hidden'],
    ['toast-region', 'div', 'toast-region'],
    ['auth-panel', 'section', 'panel auth-panel hidden'],
    ['bootstrap-form', 'form'],
    ['bootstrap-code', 'input'],
    ['bootstrap-submit', 'button'],
    ['request-bootstrap-btn', 'button'],
    ['auth-fallback-msg', 'p'],
    ['quit-screen', 'section', 'panel quit-screen hidden'],
    ['quit-screen-msg', 'p'],
    ['main-views', 'main', 'content'],
    ['view-overview', 'section', 'view active'],
    ['view-services', 'section', 'view'],
    ['view-activity', 'section', 'view'],
    ['view-security', 'section', 'view'],
    ['view-diagnostics', 'section', 'view'],
    ['confirm-modal', 'div', 'modal-backdrop hidden'],
    ['confirm-modal-title', 'h2'],
    ['confirm-modal-body', 'p'],
    ['confirm-modal-meta', 'div'],
    ['confirm-modal-cancel', 'button'],
    ['confirm-modal-confirm', 'button'],
    ['cmd-modal', 'div', 'modal-backdrop hidden'],
    ['cmd-search', 'input'],
    ['cmd-list', 'div'],
    ['cmd-close', 'button'],
  ];
  for (const [id, tag, cls] of rootIds) createById(id, tag, cls);
  byId.get('view-title').textContent = 'Overview';

  const viewsList = ['overview', 'services', 'activity', 'security', 'diagnostics'];
  const navBtns = viewsList.map((v) => {
    const b = new FakeElement('button');
    b.className = v === 'overview' ? 'nav-btn active' : 'nav-btn';
    b.setAttribute('data-view', v);
    if (v === 'overview') b.setAttribute('aria-current', 'page');
    return b;
  });
  const viewEls = viewsList.map((v) => byId.get(`view-${v}`));
  const docEl = new FakeElement('html');
  docEl.setAttribute('data-theme', 'dark');

  const fakeDocument = {
    documentElement: docEl,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (txt) => {
      const t = new FakeElement('#text');
      t._text = String(txt ?? '');
      return t;
    },
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => {
      if (sel === '.nav-btn') return navBtns;
      if (sel === '.view') return viewEls;
      return [];
    },
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
  };

  const sandbox = {
    document: fakeDocument,
    window: {},
    fetch: fetchHandler,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    console,
  };
  vm.createContext(sandbox);
  const appSource = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  vm.runInContext(appSource, sandbox, { filename: 'public/app.js' });

  return {
    getElementById: (id) => byId.get(id) || null,
    getDocumentElement: () => docEl,
    clickNav: (view) => {
      const b = navBtns.find((n) => n.getAttribute('data-view') === view);
      return b ? b.click() : null;
    },
    acceptConfirm: () => byId.get('confirm-modal-confirm').click(),
    cancelConfirm: () => byId.get('confirm-modal-cancel').click(),
    dispatchKeydown: async (evt) => {
      for (const fn of (docListeners.get('keydown') || [])) {
        await fn({ preventDefault: () => {}, ...evt });
      }
    },
  };
}

function flushMicrotasks(ms = 30) {
  return new Promise((r) => setTimeout(r, ms));
}

test('GOV-P2-4.6: 5-section IA, Precision Instrument UI, PET Option A management, Ctrl+K Command Palette, Confirm Modal, and Quit UI', async () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const appSource = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.ok(indexHtml.includes('id="quit-governance-btn"'));
  assert.ok(indexHtml.includes('id="quit-screen"'));
  assert.ok(indexHtml.includes('id="confirm-modal"'));
  assert.ok(indexHtml.includes('id="cmd-modal"'));
  assert.equal(indexHtml.includes('id="logout-btn"'), false, 'Logout button must not be exposed in normal UI');
  assert.equal(appSource.includes('window.confirm'), false, 'Must use accessible in-app confirmation modal');
  assert.equal(appSource.includes('localStorage'), false);
  assert.equal(appSource.includes('sessionStorage'), false);
  assert.equal(appSource.includes('innerHTML'), false);
  assert.equal(/(own|wrk|pet)_[A-Za-z0-9_-]{20,}/.test(appSource), false);

  const calls = [];
  let currentScenario = 'initial_ready';
  let petEnabledState = true;
  let slowOverviewGate = null;
  let forceNextBrokerStatus401 = false;

  const makeComponentsPayload = () => {
    if (currentScenario === 'degraded_paused') {
      return {
        checkedAt: '2026-12-09T14:05:00.000Z',
        manualStopFlags: { broker: true, mcp: true, extension: false },
        autostartInFlight: false,
        components: {
          broker: {
            state: 'STOPPED',
            ownership: 'NONE',
            manuallyStoppedInSession: true,
            healthVerified: false,
            pid: null,
            port: 5761,
            capabilities: { canStart: true, canStop: false, canRestart: false },
            lastOperation: { action: 'stop', status: 'STOPPED' },
          },
          mcp: {
            state: 'STOPPED',
            ownership: 'EXTERNAL_CLIENT_MANAGED',
            monitoringPaused: true,
            externalClientConnected: null,
          },
          extension: {
            state: 'DEGRADED',
            ownership: 'BROWSER_MANAGED',
            monitoringPaused: false,
            extensionConnected: null,
            petEnabled: petEnabledState,
            petPolicyAuthoritative: false,
            lastError: { code: 'HOST_UNAVAILABLE', message: 'Host bridge unavailable' },
          },
        },
      };
    }
    return {
      checkedAt: '2026-12-09T14:00:00.000Z',
      manualStopFlags: { broker: false, mcp: false, extension: false },
      autostartInFlight: false,
      components: {
        broker: {
          state: 'RUNNING_SUPERVISED',
          ownership: 'SUPERVISED',
          manuallyStoppedInSession: false,
          healthVerified: true,
          pid: 4321,
          port: 5761,
          capabilities: { canStart: false, canStop: true, canRestart: true },
          lastOperation: { action: 'start', status: 'RUNNING_SUPERVISED' },
        },
        mcp: {
          state: 'READY',
          ownership: 'EXTERNAL_CLIENT_MANAGED',
          monitoringPaused: false,
          externalClientConnected: null,
          lastProbedAt: '2026-12-09T14:00:00.000Z',
          details: { protocolVersion: '2025-06-18', serverName: 'broker-mcp', toolCount: 7, brokerTaskStateOk: true },
        },
        extension: {
          state: petEnabledState ? 'READY' : 'DISABLED_BY_OWNER',
          ownership: 'BROWSER_MANAGED',
          monitoringPaused: false,
          extensionConnected: null,
          petEnabled: petEnabledState,
          petPolicyAuthoritative: true,
          petPolicyUpdatedAt: '2026-12-09T14:00:00.000Z',
          lastProbedAt: '2026-12-09T14:00:00.000Z',
          lastError: petEnabledState ? null : { code: 'PET_DISABLED', message: 'PET access is disabled by Owner policy.' },
          details: { op: 'health', brokerOk: true, petEnabled: petEnabledState },
        },
      },
    };
  };

  const makeOverviewPayload = (checkedAt) => ({
    checkedAt,
    brokerTarget: 'http://127.0.0.1:5761',
    brokerLayers: {
      processAlive: currentScenario === 'degraded_paused' ? 'UNREACHABLE' : 'REACHABLE_LISTENER',
      serviceResponding: currentScenario !== 'degraded_paused',
      protocolHandshake: currentScenario !== 'degraded_paused',
      requestSucceeded: currentScenario !== 'degraded_paused',
    },
    brokerHealth: currentScenario === 'degraded_paused' ? null : { ok: true, paused: false, taskCount: 1, latencyMs: 5 },
    warnings: [],
    missingInterfaces: ['GET /agentloop/health'],
  });

  const makeBrokerStatusPayload = () => (currentScenario === 'degraded_paused'
    ? { state: 'STOPPED', ownership: 'NONE', pid: null, host: '127.0.0.1', port: 5761, health: null }
    : { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', pid: 4321, host: '127.0.0.1', port: 5761, health: { ok: true, paused: false, taskCount: 1 } });

  let slowProbeGate = null;
  const fetchHandler = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, headers: init.headers || {}, body });
    const jsonRes = (status, obj) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });

    if (url === '/api/session') return jsonRes(200, { authenticated: true, csrfToken: 'csrf_test_123' });
    if (url === '/api/auth/launcher-exchange') return jsonRes(200, { ok: true, csrfToken: 'csrf_recovered_456' });
    if (url === '/api/overview') {
      if (slowOverviewGate) {
        const gate = slowOverviewGate;
        slowOverviewGate = null;
        await gate.promise;
        return jsonRes(200, makeOverviewPayload('STALE_SNAPSHOT_1999'));
      }
      return jsonRes(200, makeOverviewPayload(currentScenario === 'degraded_paused' ? '2026-12-09T14:05:00.000Z' : '2026-12-09T14:00:00.000Z'));
    }
    if (url === '/api/broker/status') {
      if (forceNextBrokerStatus401) {
        forceNextBrokerStatus401 = false;
        return jsonRes(401, { error: 'Authentication required.' });
      }
      return jsonRes(200, makeBrokerStatusPayload());
    }
    if (url === '/api/credentials/status') {
      return jsonRes(200, {
        roles: {
          owner: { ok: true, status: 'PROVISIONED', keyId: 'own-key-1', createdAt: '2026-12-09T10:00:00Z', aclOk: true },
          worker: { ok: false, status: 'CREDENTIAL_NOT_PROVISIONED', keyId: null, createdAt: null, aclOk: false },
          pet: { ok: true, status: 'PROVISIONED', keyId: 'pet-key-1', createdAt: '2026-12-08T14:51:28Z', aclOk: true },
        },
      });
    }
    if (url === '/api/edge/native-messaging/status') {
      return jsonRes(200, {
        status: currentScenario === 'degraded_paused' ? 'NOT_REGISTERED' : 'VERIFIED_OK',
        registryStatus: currentScenario === 'degraded_paused' ? 'NOT_REGISTERED' : 'REGISTERED',
        manifestExists: true,
        launcherExists: true,
        extensionIdConsistent: true,
        allowedExtensionIds: ['oedbgdahjdbpahemcfnmjcleccdhlgpi'],
        detail: 'Edge Native Messaging check.',
      });
    }
    if (url === '/api/lifecycle/components') return jsonRes(200, makeComponentsPayload());
    if (url === '/api/pet/status') {
      return jsonRes(200, {
        ok: true,
        policy: { petEnabled: petEnabledState, authoritative: true, updatedAt: '2026-12-09T14:00:00.000Z' },
        extensionConnected: null,
      });
    }
    if (url === '/api/pet/disable') {
      petEnabledState = false;
      return jsonRes(200, { ok: true, policy: { petEnabled: false, authoritative: true } });
    }
    if (url === '/api/pet/enable') {
      petEnabledState = true;
      return jsonRes(200, { ok: true, policy: { petEnabled: true, authoritative: true } });
    }
    if (url === '/api/connections') {
      return jsonRes(200, {
        connections: [
          { component: 'Governance Broker HTTP API', endpointIdentity: 'http://127.0.0.1:5761', verifiedState: 'VERIFIED_OK' },
          { component: 'Webhook Consumer (sub-1)', endpointIdentity: 'https://example.invalid/hook', verifiedState: 'ACTIVE' },
        ],
      });
    }
    if (url === '/api/tasks') {
      return jsonRes(200, {
        ok: true,
        tasks: [
          { id: 'task-run-1', executionGen: 2, state: 'RUNNING', updatedAt: '2026-12-09T13:59:00Z', summary: 'Active verification task' },
          { id: 'task-done-2', executionGen: 1, state: 'COMPLETED', updatedAt: '2026-12-09T13:10:00Z', resultSummary: 'Completed build check' },
        ],
      });
    }
    if (url.startsWith('/api/events')) {
      return jsonRes(200, {
        ok: true,
        events: [
          { seq: 12, timestamp: '2026-12-09T14:00:00Z', eventType: 'TASK_COMPLETED', correlationId: 'corr-12', outcome: 'committed', summary: 'Finished build check' },
          { seq: 11, timestamp: '2026-12-09T13:55:00Z', eventType: 'DELIVERY_FAILED', correlationId: 'corr-11', outcome: 'failure_or_halt', summary: 'Timeout reaching webhook' },
        ],
      });
    }
    if (url === '/api/diagnostics/run') {
      return jsonRes(200, { checks: [{ name: 'Broker Health Check', status: 'PASS', latencyMs: 4, detail: 'ok=true' }] });
    }
    if (url === '/api/mcp/probe' && slowProbeGate) {
      await slowProbeGate.promise;
      return jsonRes(200, { ok: true });
    }
    if (url.startsWith('/api/broker/') || url.startsWith('/api/mcp/') || url.startsWith('/api/extension/') || url === '/api/lifecycle/autostart') {
      return jsonRes(200, { ok: true });
    }
    if (url === '/api/lifecycle/quit') {
      return jsonRes(200, { ok: true, quitting: true, brokerStopped: false, message: 'Owner Console stopped; Broker remains running.' });
    }
    return jsonRes(404, { error: 'Not found' });
  };

  const ui = createUiHarness(fetchHandler);
  await flushMicrotasks(40);

  // 1. Overview is concise: Verdict + 4 core rows + recent activity; NO credential key IDs or Edge NM dumps.
  assert.equal(ui.getElementById('view-title').textContent, 'Overview');
  assert.ok(ui.getElementById('overview-verdict-card').textContent.includes('READY'));
  assert.ok(ui.getElementById('ov-row-broker').textContent.includes('RUNNING_SUPERVISED'));
  assert.ok(ui.getElementById('ov-row-pet').textContent.includes('Enabled'));
  assert.ok(ui.getElementById('ov-row-mcp').textContent.includes('READY'));
  assert.ok(ui.getElementById('ov-row-antigravity').textContent.includes('UNKNOWN'));
  assert.ok(ui.getElementById('sidebar-engine-status').textContent.includes('Broker Running (4321)'));
  assert.equal(ui.getElementById('view-overview').textContent.includes('own-key-1'), false);

  // 2. Services & Integrations: Broker modal confirmation + PET Disable/Enable + MCP Probe/Pause + duplicate guard.
  await ui.clickNav('services');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Services & Integrations');
  assert.ok(ui.getElementById('broker-lifecycle-card').textContent.includes('RUNNING_SUPERVISED'));
  assert.ok(ui.getElementById('pet-management-card').textContent.includes('ENABLED'));
  assert.ok(ui.getElementById('pet-box-attachment').textContent.includes('UNKNOWN'));

  // Stop Broker: Cancel modal -> no API call; Confirm modal -> sends POST /api/broker/stop.
  const stopPromiseCancel = ui.getElementById('btn-broker-stop').click();
  await flushMicrotasks(10);
  assert.equal(ui.getElementById('confirm-modal').classList.contains('hidden'), false);
  await ui.cancelConfirm();
  await stopPromiseCancel;
  assert.equal(calls.some((c) => c.url === '/api/broker/stop'), false);

  const stopPromiseOk = ui.getElementById('btn-broker-stop').click();
  await flushMicrotasks(10);
  await ui.acceptConfirm();
  await stopPromiseOk;
  await flushMicrotasks(25);
  const stopCall = calls.find((c) => c.url === '/api/broker/stop');
  assert.ok(stopCall && stopCall.body.confirm === true);

  // Disable PET -> modal -> POST /api/pet/disable -> UI reflects DISABLED_BY_OWNER and Overview degrades honestly.
  const disablePetP = ui.getElementById('btn-pet-disable').click();
  await flushMicrotasks(10);
  assert.ok(ui.getElementById('confirm-modal-body').textContent.includes('PET_DISABLED'));
  await ui.acceptConfirm();
  await disablePetP;
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/pet/disable' && c.body.confirm === true));
  assert.ok(ui.getElementById('pet-management-card').textContent.includes('DISABLED_BY_OWNER'));

  // Enable PET -> modal -> POST /api/pet/enable -> UI reflects READY.
  const enablePetP = ui.getElementById('btn-pet-enable').click();
  await flushMicrotasks(10);
  await ui.acceptConfirm();
  await enablePetP;
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/pet/enable' && c.body.confirm === true));
  assert.ok(ui.getElementById('pet-management-card').textContent.includes('READY'));

  // Duplicate guard on MCP probe.
  let releaseProbe;
  slowProbeGate = { promise: new Promise((r) => { releaseProbe = r; }) };
  const probeClick1 = ui.getElementById('btn-mcp-probe').click();
  await flushMicrotasks(10);
  assert.equal(ui.getElementById('btn-mcp-probe').disabled, true);
  const mcpBefore = calls.filter((c) => c.url === '/api/mcp/probe').length;
  await ui.getElementById('btn-mcp-probe').click();
  assert.equal(calls.filter((c) => c.url === '/api/mcp/probe').length, mcpBefore);
  slowProbeGate = null;
  releaseProbe();
  await probeClick1;
  await flushMicrotasks(25);

  // 3. Activity view: Tasks & Events segmented tabs.
  await ui.clickNav('activity');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Activity');
  assert.ok(ui.getElementById('task-detail-panel').textContent.includes('task-run-1'));
  await ui.getElementById('activity-tab-events').click();
  await flushMicrotasks(10);
  assert.ok(ui.getElementById('events-panel').textContent.includes('TASK_COMPLETED'));
  ui.getElementById('event-search-input').value = 'corr-11';
  await ui.getElementById('event-search-input').dispatch('input', {});
  assert.ok(ui.getElementById('events-panel').textContent.includes('DELIVERY_FAILED'));
  assert.equal(ui.getElementById('events-panel').textContent.includes('TASK_COMPLETED'), false);

  // 4. Security & Credentials view: DPAPI roles + corrected CLI guidance.
  await ui.clickNav('security');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Security & Credentials');
  assert.ok(ui.getElementById('credentials-status-card').textContent.includes('own-key-1'));
  assert.ok(ui.getElementById('credentials-status-card').textContent.includes('manage-credential.js worker provision'));

  // 5. Diagnostics & Recovery view: collapsed Edge NM when VERIFIED_OK, expanded when NOT_REGISTERED.
  await ui.clickNav('diagnostics');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('diag-group-edge-nm').getAttribute('open'), null);
  await ui.getElementById('run-diagnostics-btn').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/diagnostics/run'));

  // 6. Ctrl+K Command Palette opens, filters, and toggles theme.
  await ui.dispatchKeydown({ ctrlKey: true, key: 'k' });
  assert.equal(ui.getElementById('cmd-modal').classList.contains('hidden'), false);
  ui.getElementById('cmd-search').value = 'Theme';
  await ui.getElementById('cmd-search').dispatch('input', {});
  assert.ok(ui.getElementById('cmd-list').textContent.includes('Switch to Light Theme'));
  await ui.getElementById('theme-toggle-btn').click();
  assert.equal(ui.getDocumentElement().getAttribute('data-theme'), 'light');
  await ui.dispatchKeydown({ key: 'Escape' });
  assert.equal(ui.getElementById('cmd-modal').classList.contains('hidden'), true);

  // 7. 401 session expiry recovery via launcher-exchange restores session transparently.
  forceNextBrokerStatus401 = true;
  await ui.clickNav('services');
  await flushMicrotasks(30);
  assert.ok(calls.some((c) => c.url === '/api/auth/launcher-exchange'));

  // 8. Stale-response protection on Overview.
  await ui.clickNav('overview');
  await flushMicrotasks(25);
  let releaseSlowOverview;
  slowOverviewGate = { promise: new Promise((r) => { releaseSlowOverview = r; }) };
  const slowRefresh = ui.getElementById('refresh-btn').click();
  await flushMicrotasks(10);
  currentScenario = 'degraded_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(25);
  assert.ok(ui.getElementById('ov-row-broker').textContent.includes('STOPPED'));
  releaseSlowOverview();
  await slowRefresh;
  await flushMicrotasks(25);
  assert.ok(ui.getElementById('ov-row-broker').textContent.includes('STOPPED'));

  // 9. Quit Governance: cancelled confirm does not quit; confirmed quit sends POST /api/lifecycle/quit with recovered CSRF.
  const quitCancelP = ui.getElementById('quit-governance-btn').click();
  await flushMicrotasks(10);
  await ui.cancelConfirm();
  await quitCancelP;
  assert.equal(calls.some((c) => c.url === '/api/lifecycle/quit'), false);

  const quitOkP = ui.getElementById('quit-governance-btn').click();
  await flushMicrotasks(10);
  await ui.acceptConfirm();
  await quitOkP;
  await flushMicrotasks(25);
  const quitCall = calls.find((c) => c.url === '/api/lifecycle/quit');
  assert.ok(quitCall);
  assert.equal(quitCall.headers['x-governance-csrf'], 'csrf_recovered_456');
  assert.equal(quitCall.body.confirm, true);
  assert.equal(ui.getElementById('quit-screen').classList.contains('hidden'), false);
  assert.equal(ui.getElementById('main-views').classList.contains('hidden'), true);
});

test('GOV-P2-4.4: POST /api/lifecycle/quit security (401/403/415/400) and clean Owner Console teardown without stopping Broker', async () => {
  let stopBrokerCalls = 0;
  let onQuitCount = 0;
  const fakeSupervisor = {
    getStatus: async () => ({
      state: 'RUNNING_SUPERVISED',
      ownership: 'SUPERVISED',
      pid: 99999,
      host: '127.0.0.1',
      port: 5761,
      credentialsOk: true,
      health: { ok: true, paused: false, taskCount: 0 },
    }),
    getCredentialsStatus: async () => ({
      ok: true,
      roles: { owner: { ok: true, status: 'PROVISIONED' }, worker: { ok: true, status: 'PROVISIONED' }, pet: { ok: true, status: 'PROVISIONED' } },
    }),
    getOwnerTokenForHealth: async () => null,
    stopBrokerProcess: async () => {
      stopBrokerCalls += 1;
      return { ok: true };
    },
  };

  const oc = createOwnerConsoleServer({
    port: 0,
    autoStartOnLaunch: false,
    brokerSupervisor: fakeSupervisor,
    onQuitRequest: async () => { onQuitCount += 1; },
  });
  const info = await oc.start();
  let closed = false;
  try {
    const noAuth = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', { body: { confirm: true } });
    assert.equal(noAuth.statusCode, 401);

    await armPipe(info.bootstrapPipePath);
    const exch = await httpRequest(info.port, 'POST', '/api/auth/launcher-exchange', {
      headers: { 'sec-fetch-site': 'same-origin' },
      body: {},
    });
    assert.equal(exch.statusCode, 200);
    const cookie = exch.headers['set-cookie'][0].split(';')[0];
    const csrfToken = exch.json.csrfToken;

    const badOrigin = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken,
      origin: 'http://evil.example',
      body: { confirm: true },
    });
    assert.equal(badOrigin.statusCode, 403);

    const badCsrf = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken: 'wrong_csrf',
      body: { confirm: true },
    });
    assert.equal(badCsrf.statusCode, 403);

    const badContentType = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken,
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(badContentType.statusCode, 415);

    const noConfirm = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken,
      body: {},
    });
    assert.equal(noConfirm.statusCode, 400);

    const quitRes = await httpRequest(info.port, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken,
      body: { confirm: true },
    });
    assert.equal(quitRes.statusCode, 200);
    assert.equal(quitRes.json.ok, true);
    assert.equal(quitRes.json.quitting, true);
    assert.equal(quitRes.json.brokerStopped, false);
    assert.ok(quitRes.headers['set-cookie'] && quitRes.headers['set-cookie'][0].includes('Max-Age=0'));

    await flushMicrotasks(350);
    closed = true;
    assert.equal(onQuitCount, 1);
    assert.equal(stopBrokerCalls, 0);
    await assert.rejects(() => httpRequest(info.port, 'GET', '/api/session', { cookie }));
  } finally {
    if (!closed) {
      await oc.close().catch(() => {});
    }
  }
});

test('GOV-P2-4.4-WIN: Real coordinator + server.js Quit Governance exits backend & coordinator while preserving isolated Broker', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-4-win-');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  const stateDir = path.join(tmpRoot, 'broker-state');
  const credDir = path.join(tmpRoot, 'creds');
  const instrumentPath = path.join(tmpRoot, 'launcher-events.jsonl');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(credDir, { recursive: true });

  const brokerPort = await getFreePort();
  const consolePort = await getFreePort();
  let brokerProc = null;
  let coordProc = null;
  let serverPid = null;

  try {
    const ownerProv = await provisionRoleCredential('owner', { dir: credDir });
    const ownerToken = await readAndDecryptRoleFile('owner', ownerProv.filePath);
    await provisionRoleCredential('worker', { dir: credDir });
    await provisionRoleCredential('pet', { dir: credDir });

    const brokerScript = path.join(__dirname, '..', '..', 'broker', 'src', 'broker.js');
    brokerProc = spawn(process.execPath, [brokerScript], {
      cwd: path.dirname(brokerScript),
      env: {
        ...process.env,
        BROKER_PORT: String(brokerPort),
        BROKER_STATE_DIR: stateDir,
        BROKER_CREDENTIAL_DIR: credDir,
        BROKER_OWNER_TOKEN: ownerToken,
        BROKER_API_TOKEN: 'wrk_test_dummy_12345678901234567890',
        BROKER_PET_TOKEN: 'pet_test_dummy_12345678901234567890',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Isolated Broker startup timeout: ${stderr}`)), 8000);
      brokerProc.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
        if (stderr.includes(`http://127.0.0.1:${brokerPort}`)) {
          clearTimeout(timer);
          resolve();
        }
      });
      brokerProc.on('exit', (c) => {
        clearTimeout(timer);
        reject(new Error(`Isolated Broker exited early (${c}): ${stderr}`));
      });
    });

    const launcherScript = path.join(__dirname, '..', 'bin', 'launch-owner-console.js');
    coordProc = spawn(process.execPath, [launcherScript], {
      cwd: path.dirname(launcherScript),
      env: {
        ...process.env,
        OWNER_CONSOLE_PORT: String(consolePort),
        BROKER_PORT: String(brokerPort),
        BROKER_STATE_DIR: stateDir,
        GOVERNANCE_RUNTIME_DIR: runtimeDir,
        GOVERNANCE_AUTOSTART: '0',
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_TEST_INSTRUMENT_PATH: instrumentPath,
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const readyPayload = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Coordinator READY timeout. stdout=${stdout} stderr=${stderr}`)), 12000);
      coordProc.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
        for (const line of stdout.split(/\r?\n/)) {
          if (line.startsWith('GOVERNANCE_LAUNCHER_READY ')) {
            clearTimeout(timer);
            resolve(JSON.parse(line.slice('GOVERNANCE_LAUNCHER_READY '.length)));
            return;
          }
        }
      });
      coordProc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      coordProc.on('exit', (c) => {
        clearTimeout(timer);
        reject(new Error(`Coordinator exited early (${c}): ${stderr}`));
      });
    });

    serverPid = readyPayload.serverPid;
    assert.ok(Number.isInteger(serverPid) && serverPid > 0);
    const lockPath = path.join(runtimeDir, '.launcher.lock');
    assert.equal(fs.existsSync(lockPath), true);
    const lockData = JSON.parse(fs.readFileSync(lockPath, 'utf8'));

    assert.equal((await inspectWindowsProcess(serverPid)).status, 'FOUND');
    assert.equal((await inspectWindowsProcess(coordProc.pid)).status, 'FOUND');
    assert.equal((await inspectWindowsProcess(brokerProc.pid)).status, 'FOUND');

    await armPipe(lockData.pipePath);
    const exch = await httpRequest(consolePort, 'POST', '/api/auth/launcher-exchange', {
      headers: { 'sec-fetch-site': 'same-origin' },
      body: {},
    });
    assert.equal(exch.statusCode, 200);
    const cookie = exch.headers['set-cookie'][0].split(';')[0];

    const quitRes = await httpRequest(consolePort, 'POST', '/api/lifecycle/quit', {
      cookie,
      csrfToken: exch.json.csrfToken,
      body: { confirm: true },
    });
    assert.equal(quitRes.statusCode, 200);
    assert.equal(quitRes.json.ok, true);
    assert.equal(quitRes.json.quitting, true);
    assert.equal(quitRes.json.brokerStopped, false);

    const coordExitCode = await new Promise((resolve, reject) => {
      if (coordProc.exitCode !== null) return resolve(coordProc.exitCode);
      const t = setTimeout(() => reject(new Error('Coordinator did not exit after Quit Governance')), 6000);
      coordProc.once('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(coordExitCode, 0);

    assert.equal((await inspectWindowsProcess(serverPid)).status, 'NOT_FOUND');
    assert.equal((await inspectWindowsProcess(coordProc.pid)).status, 'NOT_FOUND');
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal((await inspectWindowsProcess(brokerProc.pid)).status, 'FOUND');
    const brokerHealth = await httpRequest(brokerPort, 'GET', '/health', {
      origin: null,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(brokerHealth.statusCode, 200);
    assert.equal(brokerHealth.json.ok, true);
  } finally {
    if (coordProc && coordProc.exitCode === null) {
      try { await terminateProcessByPid(coordProc.pid); } catch {}
    }
    if (serverPid) {
      try { await terminateProcessByPid(serverPid); } catch {}
    }
    if (brokerProc && brokerProc.exitCode === null) {
      try { await terminateProcessByPid(brokerProc.pid); } catch {}
      assert.equal((await inspectWindowsProcess(brokerProc.pid)).status, 'NOT_FOUND');
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.5-C1: Overall Governance status never reports READY when MCP or Extension monitoring is paused', async () => {
  let mode = 'both_ready';
  const fetchHandler = async (url) => {
    const jsonRes = (status, obj) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => obj,
    });
    if (url === '/api/session') return jsonRes(200, { authenticated: true, csrfToken: 'csrf_c1' });
    if (url === '/api/overview') {
      return jsonRes(200, {
        checkedAt: '2026-12-09T17:00:00Z',
        brokerTarget: 'http://127.0.0.1:5761',
        brokerLayers: { processAlive: 'REACHABLE_LISTENER', serviceResponding: true, protocolHandshake: true, requestSucceeded: true },
        warnings: [],
        missingInterfaces: [],
      });
    }
    if (url === '/api/edge/native-messaging/status') {
      return jsonRes(200, { status: 'VERIFIED_OK', registryStatus: 'REGISTERED', manifestExists: true, launcherExists: true, extensionIdConsistent: true });
    }
    if (url.startsWith('/api/events')) return jsonRes(200, { ok: true, events: [] });
    if (url === '/api/tasks') return jsonRes(200, { ok: true, tasks: [] });
    if (url === '/api/connections') return jsonRes(200, { connections: [] });
    if (url === '/api/lifecycle/components') {
      const mcpPaused = mode === 'mcp_paused' || mode === 'both_paused';
      const extPaused = mode === 'ext_paused' || mode === 'both_paused';
      return jsonRes(200, {
        checkedAt: '2026-12-09T17:00:00Z',
        manualStopFlags: { broker: false, mcp: mcpPaused, extension: extPaused },
        autostartInFlight: false,
        components: {
          broker: { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', healthVerified: true, pid: 1111, port: 5761 },
          mcp: {
            state: mcpPaused ? 'STOPPED' : 'READY',
            ownership: 'EXTERNAL_CLIENT_MANAGED',
            monitoringPaused: mcpPaused,
            externalClientConnected: null,
          },
          extension: {
            state: extPaused ? 'STOPPED' : 'READY',
            ownership: 'BROWSER_MANAGED',
            monitoringPaused: extPaused,
            petEnabled: true,
            extensionConnected: null,
          },
        },
      });
    }
    return jsonRes(404, { error: 'Not found' });
  };

  const ui = createUiHarness(fetchHandler);
  await flushMicrotasks(40);

  const overallReady = ui.getElementById('overview-verdict-card').textContent;
  assert.ok(overallReady.includes('READY'));
  assert.ok(overallReady.includes('UNKNOWN'));
  assert.ok(ui.getElementById('ov-row-antigravity').textContent.includes('UNKNOWN'));

  mode = 'mcp_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallMcpPaused = ui.getElementById('overview-verdict-card').textContent;
  assert.ok(overallMcpPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallMcpPaused.includes('MCP Bridge'));

  mode = 'ext_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallExtPaused = ui.getElementById('overview-verdict-card').textContent;
  assert.ok(overallExtPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallExtPaused.includes('Extension Bridge'));

  mode = 'both_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallBothPaused = ui.getElementById('overview-verdict-card').textContent;
  assert.ok(overallBothPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallBothPaused.includes('MCP Bridge and Extension Bridge'));
});

test('GOV-P2-4.5-C2: Diagnostics Edge NM group stays collapsed for VERIFIED_OK and expands on NOT_REGISTERED', async () => {
  let edgeNmStatus = 'VERIFIED_OK';
  const fetchHandler = async (url) => {
    const jsonRes = (status, obj) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => obj,
    });
    if (url === '/api/session') return jsonRes(200, { authenticated: true, csrfToken: 'csrf_c2' });
    if (url === '/api/overview') {
      return jsonRes(200, {
        checkedAt: '2026-12-09T17:30:00Z',
        brokerTarget: 'http://127.0.0.1:5761',
        brokerLayers: { processAlive: 'REACHABLE_LISTENER', serviceResponding: true, protocolHandshake: true, requestSucceeded: true },
        warnings: [],
        missingInterfaces: [],
      });
    }
    if (url === '/api/broker/status') {
      return jsonRes(200, { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', pid: 1111, port: 5761, health: { ok: true, paused: false, taskCount: 0 } });
    }
    if (url === '/api/edge/native-messaging/status') {
      return jsonRes(200, {
        status: edgeNmStatus,
        registryStatus: edgeNmStatus === 'VERIFIED_OK' ? 'REGISTERED' : 'NOT_REGISTERED',
        manifestExists: edgeNmStatus === 'VERIFIED_OK',
        launcherExists: edgeNmStatus === 'VERIFIED_OK',
        extensionIdConsistent: edgeNmStatus === 'VERIFIED_OK',
      });
    }
    if (url === '/api/lifecycle/components') {
      return jsonRes(200, {
        checkedAt: '2026-12-09T17:30:00Z',
        manualStopFlags: { broker: false, mcp: false, extension: false },
        components: {
          broker: { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', healthVerified: true, pid: 1111, port: 5761 },
          mcp: { state: 'READY', ownership: 'EXTERNAL_CLIENT_MANAGED', externalClientConnected: null },
          extension: { state: 'READY', ownership: 'BROWSER_MANAGED', petEnabled: true, extensionConnected: null },
        },
      });
    }
    if (url.startsWith('/api/events')) return jsonRes(200, { ok: true, events: [] });
    if (url === '/api/tasks') return jsonRes(200, { ok: true, tasks: [] });
    if (url === '/api/connections') return jsonRes(200, { connections: [] });
    return jsonRes(404, { error: 'Not found' });
  };

  const ui = createUiHarness(fetchHandler);
  await flushMicrotasks(40);

  await ui.clickNav('diagnostics');
  await flushMicrotasks(30);
  const edgeGroupOk = ui.getElementById('diag-group-edge-nm');
  assert.ok(edgeGroupOk);
  assert.equal(edgeGroupOk.getAttribute('open'), null);

  edgeNmStatus = 'NOT_REGISTERED';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const edgeGroupBad = ui.getElementById('diag-group-edge-nm');
  assert.ok(edgeGroupBad);
  assert.equal(edgeGroupBad.getAttribute('open'), 'open');
});

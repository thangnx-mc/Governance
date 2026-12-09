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
function createUiHarness(fetchHandler, options = {}) {
  const byId = new Map();
  const confirmResults = Array.isArray(options.confirmResults) ? [...options.confirmResults] : [];
  const confirmPrompts = [];
  let closedCount = 0;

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
    removeAttribute(k) {
      delete this.attrs[k];
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      const list = this.listeners.get(type) || [];
      for (const fn of list) {
        await fn({ preventDefault() {}, ...ev });
      }
    }
    async click() {
      if (this.disabled) return;
      await this.dispatch('click', {});
    }
  }

  function createById(id, tag = 'div', className = '') {
    const el = new FakeElement(tag);
    el.setAttribute('id', id);
    if (className) el.className = className;
    return el;
  }

  const rootIds = [
    ['view-title', 'h1', ''],
    ['broker-target', 'span', 'mono muted'],
    ['last-poll', 'span', 'mono muted'],
    ['refresh-btn', 'button', 'btn'],
    ['quit-governance-btn', 'button', 'btn btn-danger hidden'],
    ['global-banner', 'div', 'banner hidden'],
    ['auth-panel', 'section', 'panel hidden'],
    ['bootstrap-form', 'form', ''],
    ['bootstrap-code', 'input', ''],
    ['bootstrap-submit', 'button', 'btn'],
    ['request-bootstrap-btn', 'button', 'btn'],
    ['auth-fallback-msg', 'p', 'muted'],
    ['quit-screen', 'section', 'panel quit-screen hidden'],
    ['quit-screen-msg', 'p', 'muted'],
    ['main-views', 'main', 'content'],
    ['view-dashboard', 'section', 'view active'],
    ['view-connections', 'section', 'view'],
    ['view-operations', 'section', 'view'],
    ['view-credentials', 'section', 'view'],
    ['view-tasks', 'section', 'view'],
    ['view-events', 'section', 'view'],
    ['view-diagnostics', 'section', 'view'],
  ];
  for (const [id, tag, cls] of rootIds) createById(id, tag, cls);
  byId.get('view-title').textContent = 'Dashboard';

  const viewsList = ['dashboard', 'connections', 'operations', 'credentials', 'tasks', 'events', 'diagnostics'];
  const navBtns = viewsList.map((v) => {
    const b = new FakeElement('button');
    b.className = v === 'dashboard' ? 'nav-btn active' : 'nav-btn';
    b.setAttribute('data-view', v);
    if (v === 'dashboard') b.setAttribute('aria-current', 'page');
    return b;
  });
  const viewEls = viewsList.map((v) => byId.get(`view-${v}`));

  const fakeDocument = {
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
  };

  const fakeWindow = {
    confirm: (msg) => {
      confirmPrompts.push(String(msg));
      return confirmResults.length > 0 ? Boolean(confirmResults.shift()) : true;
    },
    close: () => { closedCount += 1; },
  };

  const sandbox = {
    document: fakeDocument,
    window: fakeWindow,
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
    getConfirmPrompts: () => confirmPrompts,
    pushConfirm: (val) => confirmResults.push(val),
    getClosedCount: () => closedCount,
    clickNav: (view) => {
      const b = navBtns.find((n) => n.getAttribute('data-view') === view);
      return b ? b.click() : null;
    },
  };
}

function flushMicrotasks(ms = 30) {
  return new Promise((r) => setTimeout(r, ms));
}

test('GOV-P2-4.5: 7-page navigation, concise Dashboard, Connections, Operations, Credentials, Tasks, Events, Diagnostics, session recovery, no Logout, and Quit UI', async () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const appSource = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.ok(indexHtml.includes('id="quit-governance-btn"'));
  assert.ok(indexHtml.includes('id="quit-screen"'));
  assert.equal(indexHtml.includes('id="logout-btn"'), false, 'Logout button must not be exposed in normal UI');
  assert.equal(appSource.includes('logout-btn'), false);
  assert.equal(appSource.includes('localStorage'), false);
  assert.equal(appSource.includes('sessionStorage'), false);
  assert.equal(appSource.includes('innerHTML'), false);
  assert.equal(/(own|wrk|pet)_[A-Za-z0-9_-]{20,}/.test(appSource), false);

  const calls = [];
  let currentScenario = 'initial_ready';
  let slowOverviewGate = null;
  let forceNextBrokerStatus401 = false;

  const makeComponentsPayload = () => {
    if (currentScenario === 'degraded_paused') {
      return {
        checkedAt: '2026-12-09T14:05:00.000Z',
        manualStopFlags: { broker: true, mcp: true, extension: false },
        autostartInFlight: false,
        lastAutostart: { ok: false, completedAt: '2026-12-09T14:04:00.000Z' },
        components: {
          broker: {
            state: 'STOPPED',
            ownership: 'NONE',
            manuallyStoppedInSession: true,
            healthVerified: false,
            pid: null,
            port: 5761,
            lastOperation: { action: 'stop', status: 'STOPPED' },
          },
          mcp: {
            state: 'STOPPED',
            ownership: 'EXTERNAL_CLIENT_MANAGED',
            probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
            monitoringPaused: true,
            externalClientConnected: null,
            lastProbedAt: '2026-12-09T14:00:00.000Z',
            lastOperation: { action: 'pause_monitoring', status: 'SUCCESS' },
            lastError: null,
          },
          extension: {
            state: 'DEGRADED',
            ownership: 'BROWSER_MANAGED',
            probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
            monitoringPaused: false,
            extensionConnected: null,
            lastProbedAt: '2026-12-09T14:04:30.000Z',
            lastOperation: { action: 'probe', status: 'FAILED' },
            lastError: { code: 'HOST_PROBE_FAILED', message: 'Host bridge unavailable' },
            details: { registryStatus: 'NOT_REGISTERED', hostOk: false },
          },
        },
      };
    }
    return {
      checkedAt: '2026-12-09T14:00:00.000Z',
      manualStopFlags: { broker: false, mcp: false, extension: false },
      autostartInFlight: false,
      lastAutostart: { ok: true, completedAt: '2026-12-09T13:59:59.000Z' },
      components: {
        broker: {
          state: 'RUNNING_SUPERVISED',
          ownership: 'SUPERVISED',
          manuallyStoppedInSession: false,
          healthVerified: true,
          pid: 4321,
          port: 5761,
          lastOperation: { action: 'start', status: 'RUNNING_SUPERVISED' },
        },
        mcp: {
          state: 'READY',
          ownership: 'EXTERNAL_CLIENT_MANAGED',
          probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
          monitoringPaused: false,
          externalClientConnected: null,
          lastProbedAt: '2026-12-09T14:00:00.000Z',
          lastOperation: { action: 'probe', status: 'SUCCESS' },
          details: { toolNames: ['broker_task_state', 'broker_next_task'], brokerTaskStateOk: true },
        },
        extension: {
          state: 'READY',
          ownership: 'BROWSER_MANAGED',
          probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
          monitoringPaused: false,
          extensionConnected: null,
          lastProbedAt: '2026-12-09T14:00:00.000Z',
          lastOperation: { action: 'probe', status: 'SUCCESS' },
          details: { hostOk: true, brokerOk: true, registryStatus: 'REGISTERED' },
        },
      },
    };
  };

  const makeOverviewPayload = (tag) => ({
    checkedAt: tag || '2026-12-09T14:00:00.000Z',
    brokerTarget: 'http://127.0.0.1:5761',
    brokerLayers: {
      processAlive: 'REACHABLE_LISTENER',
      serviceResponding: true,
      protocolHandshake: true,
      requestSucceeded: true,
    },
    lastSuccessfulCommunicationAt: '2026-12-09T14:00:00.000Z',
    lastErrorAt: null,
    lastError: null,
    warnings: currentScenario === 'degraded_paused' ? ['Owner DPAPI credential warning sample'] : [],
    missingInterfaces: ['GET /agentloop/health'],
  });

  const makeBrokerStatusPayload = () => {
    if (currentScenario === 'degraded_paused') {
      return {
        state: 'STOPPED',
        ownership: 'NONE',
        pid: null,
        host: '127.0.0.1',
        port: 5761,
        health: null,
        lastOperation: { action: 'stop', status: 'STOPPED' },
      };
    }
    return {
      state: 'RUNNING_SUPERVISED',
      ownership: 'SUPERVISED',
      pid: 4321,
      host: '127.0.0.1',
      port: 5761,
      health: { ok: true, paused: false, taskCount: 1 },
      lastOperation: { action: 'start', status: 'RUNNING_SUPERVISED' },
    };
  };

  let slowProbeGate = null;
  const fetchHandler = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, headers: init.headers || {}, body });

    const jsonRes = (status, obj) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => obj,
    });

    if (url === '/api/session') return jsonRes(200, { authenticated: true, csrfToken: 'csrf_test_123' });
    if (url === '/api/auth/launcher-exchange') {
      return jsonRes(200, { ok: true, csrfToken: 'csrf_recovered_456' });
    }
    if (url === '/api/overview') {
      if (slowOverviewGate) {
        const gate = slowOverviewGate;
        slowOverviewGate = null;
        await gate.promise;
        return jsonRes(200, makeOverviewPayload('STALE_SNAPSHOT_1999'));
      }
      return jsonRes(200, makeOverviewPayload(currentScenario === 'degraded_paused' ? 'FRESH_SNAPSHOT_2026' : '2026-12-09T14:00:00.000Z'));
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
          owner: { status: 'PROVISIONED', keyId: 'own-key-1', createdAt: '2026-12-09T10:00:00Z', aclOk: true },
          worker: { status: 'CREDENTIAL_NOT_PROVISIONED', keyId: null, createdAt: null, aclOk: false },
          pet: { status: 'PROVISIONED', keyId: 'pet-key-1', createdAt: '2026-12-08T14:51:28Z', aclOk: true },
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
        manifestHostName: 'com.governance.broker_bridge',
        allowedExtensionIds: ['oedbgdahjdbpahemcfnmjcleccdhlgpi'],
      });
    }
    if (url === '/api/lifecycle/components') return jsonRes(200, makeComponentsPayload());
    if (url === '/api/connections') {
      return jsonRes(200, {
        connections: [
          { component: 'Governance Broker HTTP API', endpointIdentity: 'http://127.0.0.1:5761', verifiedState: 'VERIFIED_OK', lastSuccessfulRequestAt: '2026-12-09T14:00:00Z', lastError: null },
          { component: 'Webhook Consumer (sub-1)', endpointIdentity: 'https://example.invalid/hook', verifiedState: 'ACTIVE', lastSuccessfulRequestAt: '2026-12-09T13:55:00Z', lastError: null },
        ],
      });
    }
    if (url === '/api/tasks') {
      return jsonRes(200, {
        ok: true,
        checkedAt: '2026-12-09T14:00:00Z',
        paused: false,
        tasks: [
          { id: 'task-run-1', executionGen: 2, state: 'RUNNING', createdAt: '2026-12-09T13:50:00Z', updatedAt: '2026-12-09T13:59:00Z', summary: 'Active verification task' },
          { id: 'task-done-2', executionGen: 1, state: 'COMPLETED', createdAt: '2026-12-09T13:00:00Z', updatedAt: '2026-12-09T13:10:00Z', resultSummary: 'Completed build check' },
        ],
      });
    }
    if (url.startsWith('/api/events')) {
      return jsonRes(200, {
        ok: true,
        events: [
          { seq: 12, timestamp: '2026-12-09T14:00:00Z', eventType: 'TASK_COMPLETED', source: 'broker', destination: 'sub-1', correlationId: 'corr-12', outcome: 'committed', summary: 'Finished build check' },
          { seq: 11, timestamp: '2026-12-09T13:55:00Z', eventType: 'DELIVERY_FAILED', source: 'webhook', destination: 'sub-2', correlationId: 'corr-11', outcome: 'failure_or_halt', summary: 'Timeout reaching webhook' },
        ],
      });
    }
    if (url === '/api/diagnostics/run') {
      return jsonRes(200, {
        executedAt: '2026-12-09T14:01:00Z',
        checks: [{ name: 'Broker Health Check', supported: true, status: 'PASS', latencyMs: 4, detail: 'ok=true' }],
      });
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

  // 1. Dashboard is concise: shows summaries and quick nav links, NO credential tables, NO detailed probe/NM dumps.
  assert.equal(ui.getElementById('view-title').textContent, 'Dashboard');
  assert.ok(ui.getElementById('dashboard-overall-card').textContent.includes('READY'));
  assert.ok(ui.getElementById('dash-card-broker').textContent.includes('RUNNING_SUPERVISED'));
  assert.ok(ui.getElementById('dash-card-mcp').textContent.includes('READY'));
  assert.ok(ui.getElementById('dash-card-extension').textContent.includes('VERIFIED_OK'));
  assert.ok(ui.getElementById('dash-card-antigravity').textContent.includes('UNKNOWN'));
  assert.ok(ui.getElementById('dashboard-recent-events').textContent.includes('TASK_COMPLETED'));
  assert.equal(ui.getElementById('credentials-status-card'), null, 'Credential table must not render on Dashboard');
  assert.equal(ui.getElementById('edge-nm-status-card'), null, 'Detailed Edge NM breakdown must not render on Dashboard');
  assert.equal(ui.getElementById('view-dashboard').textContent.includes('own-key-1'), false);
  assert.equal(ui.getElementById('view-dashboard').textContent.includes('broker_task_state'), false);

  // Dashboard quick navigation link navigates to Operations.
  await ui.getElementById('dash-nav-operations').click();
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Operations');

  // 2. Operations page: Auto-start All + Broker Start/Stop/Restart + confirmation + duplicate guard.
  const brokerCard = ui.getElementById('broker-lifecycle-card');
  assert.ok(brokerCard && brokerCard.textContent.includes('RUNNING_SUPERVISED'));
  await ui.getElementById('btn-run-autostart').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/lifecycle/autostart'));

  ui.pushConfirm(false);
  await ui.getElementById('btn-broker-stop').click();
  assert.equal(calls.some((c) => c.url === '/api/broker/stop'), false);

  ui.pushConfirm(true);
  await ui.getElementById('btn-broker-stop').click();
  await flushMicrotasks(25);
  const stopCall = calls.find((c) => c.url === '/api/broker/stop');
  assert.ok(stopCall);
  assert.equal(stopCall.headers['x-governance-csrf'], 'csrf_test_123');
  assert.equal(stopCall.body.confirm, true);

  ui.pushConfirm(true);
  await ui.getElementById('btn-broker-restart').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/broker/restart' && c.body.confirm === true));

  // 3. Connections page: all 5 separate entities, honest UNKNOWN for Desktop & Edge Extension, Probe/Pause/Resume + duplicate guard.
  await ui.clickNav('connections');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Connections');
  assert.ok(ui.getElementById('conn-card-broker').textContent.includes('VERIFIED_OK'));
  assert.ok(ui.getElementById('mcp-bridge-card').textContent.includes('READY'));
  assert.ok(ui.getElementById('conn-card-antigravity').textContent.includes('UNKNOWN'));
  assert.ok(ui.getElementById('conn-card-edge-extension').textContent.includes('UNKNOWN'));
  assert.ok(ui.getElementById('extension-bridge-card').textContent.includes('VERIFIED_OK'));
  assert.equal(ui.getElementById('mcp-bridge-card').textContent.includes('Start MCP'), false);
  assert.equal(ui.getElementById('extension-bridge-card').textContent.includes('Enable Extension'), false);

  let releaseProbe;
  slowProbeGate = { promise: new Promise((r) => { releaseProbe = r; }) };
  const probeClick1 = ui.getElementById('btn-mcp-probe').click();
  await flushMicrotasks(10);
  assert.equal(ui.getElementById('btn-mcp-probe').disabled, true);
  assert.equal(ui.getElementById('btn-mcp-pause').disabled, true);
  const mcpProbeCallsBefore = calls.filter((c) => c.url === '/api/mcp/probe').length;
  await ui.getElementById('btn-mcp-probe').click();
  assert.equal(calls.filter((c) => c.url === '/api/mcp/probe').length, mcpProbeCallsBefore);
  slowProbeGate = null;
  releaseProbe();
  await probeClick1;
  await flushMicrotasks(25);

  ui.pushConfirm(true);
  await ui.getElementById('btn-mcp-pause').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/mcp/stop' && c.body.confirm === true));
  await ui.getElementById('btn-extension-probe').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/extension/probe'));

  // 4. Credentials & Security page: exclusive home of DPAPI credential table & actionable guidance (no secrets).
  await ui.clickNav('credentials');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Credentials & Security');
  const credCard = ui.getElementById('credentials-status-card');
  const credGuide = ui.getElementById('credentials-guidance-card');
  assert.ok(credCard && credCard.textContent.includes('own-key-1') && credCard.textContent.includes('pet-key-1'));
  assert.ok(credGuide && credGuide.textContent.includes('manage-credential.js worker provision'));

  // 5. Task Monitor page: filtering + task detail panel.
  await ui.clickNav('tasks');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Task Monitor');
  assert.ok(ui.getElementById('task-detail-panel').textContent.includes('task-run-1'));
  ui.getElementById('task-state-filter').value = 'COMPLETED';
  await ui.getElementById('task-state-filter').dispatch('change', {});
  assert.ok(ui.getElementById('task-detail-panel').textContent.includes('task-done-2'));

  // 6. Event Timeline page: search + outcome filter + expandable detail.
  await ui.clickNav('events');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Event Timeline');
  assert.ok(ui.getElementById('event-timeline-panel').textContent.includes('TASK_COMPLETED'));
  ui.getElementById('event-search-input').value = 'corr-11';
  await ui.getElementById('event-search-input').dispatch('input', {});
  assert.ok(ui.getElementById('event-timeline-panel').textContent.includes('DELIVERY_FAILED'));
  assert.equal(ui.getElementById('event-timeline-panel').textContent.includes('TASK_COMPLETED'), false);

  // 7. Diagnostics page: grouped sections, Edge NM breakdown, detailed probe output, and on-demand diagnostics runner.
  await ui.clickNav('diagnostics');
  await flushMicrotasks(30);
  assert.equal(ui.getElementById('view-title').textContent, 'Diagnostics');
  assert.ok(ui.getElementById('diag-group-layers'));
  assert.ok(ui.getElementById('edge-nm-status-card').textContent.includes('com.governance.broker_bridge'));
  assert.ok(ui.getElementById('diagnostics-probes-section').textContent.includes('broker_task_state'));
  assert.equal(ui.getElementById('view-diagnostics').textContent.includes('own-key-1'), false, 'Credential details must not appear in Diagnostics');
  assert.equal(ui.getElementById('view-diagnostics').textContent.includes('DPAPI Credential Store Status'), false, 'Credential card must not appear in Diagnostics');
  await ui.getElementById('btn-run-diagnostics').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/diagnostics/run'));

  // 8. 401 session expiry recovery via launcher-exchange restores session transparently.
  forceNextBrokerStatus401 = true;
  await ui.clickNav('operations');
  await flushMicrotasks(30);
  assert.ok(calls.some((c) => c.url === '/api/auth/launcher-exchange'));
  assert.ok(ui.getElementById('broker-lifecycle-card').textContent.includes('RUNNING_SUPERVISED'));

  // 9. Stale-response protection on Dashboard + Broker Start action when STOPPED on Operations.
  await ui.clickNav('dashboard');
  await flushMicrotasks(25);
  let releaseSlowOverview;
  slowOverviewGate = { promise: new Promise((r) => { releaseSlowOverview = r; }) };
  const slowRefresh = ui.getElementById('refresh-btn').click();
  await flushMicrotasks(10);
  currentScenario = 'degraded_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(25);
  assert.ok(ui.getElementById('last-poll').textContent.includes('FRESH_SNAPSHOT_2026'));
  assert.ok(ui.getElementById('dash-card-broker').textContent.includes('STOPPED'));
  assert.ok(ui.getElementById('dashboard-alerts-card').textContent.includes('Host bridge unavailable'));
  releaseSlowOverview();
  await slowRefresh;
  await flushMicrotasks(25);
  assert.ok(ui.getElementById('last-poll').textContent.includes('FRESH_SNAPSHOT_2026'));

  await ui.clickNav('operations');
  await flushMicrotasks(25);
  await ui.getElementById('btn-broker-start').click();
  await flushMicrotasks(25);
  assert.ok(calls.some((c) => c.url === '/api/broker/start' && c.body.confirm === true));

  // 10. Quit Governance: cancelled confirm does not quit; confirmed quit posts /api/lifecycle/quit with recovered CSRF, shows #quit-screen, and calls window.close().
  ui.pushConfirm(false);
  await ui.getElementById('quit-governance-btn').click();
  assert.equal(calls.some((c) => c.url === '/api/lifecycle/quit'), false);
  assert.equal(ui.getElementById('quit-screen').classList.contains('hidden'), true);

  ui.pushConfirm(true);
  await ui.getElementById('quit-governance-btn').click();
  await flushMicrotasks(25);
  const quitCall = calls.find((c) => c.url === '/api/lifecycle/quit');
  assert.ok(quitCall);
  assert.equal(quitCall.headers['x-governance-csrf'], 'csrf_recovered_456');
  assert.equal(quitCall.body.confirm, true);
  assert.equal(ui.getClosedCount(), 1);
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
    // 1. Security checks before quit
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

    // 2. Valid quit closes Owner Console server and Named Pipe cleanly without stopping Broker.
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
    // Provision isolated DPAPI tokens and start isolated Broker process.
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

    // Launch real coordinator (bin/launch-owner-console.js) spawning real src/server.js.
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

    // Before Quit (closing UI window without Quit): backend, coordinator, and Broker all stay alive.
    assert.equal((await inspectWindowsProcess(serverPid)).status, 'FOUND');
    assert.equal((await inspectWindowsProcess(coordProc.pid)).status, 'FOUND');
    assert.equal((await inspectWindowsProcess(brokerProc.pid)).status, 'FOUND');

    // Authenticate via Named Pipe arm + launcher-exchange, then invoke Quit Governance.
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

    // Wait for coordinator and server.js to exit cleanly.
    const coordExitCode = await new Promise((resolve, reject) => {
      if (coordProc.exitCode !== null) return resolve(coordProc.exitCode);
      const t = setTimeout(() => reject(new Error('Coordinator did not exit after Quit Governance')), 6000);
      coordProc.once('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(coordExitCode, 0);

    // Verify server.js NOT_FOUND, coordinator NOT_FOUND, .launcher.lock removed, and isolated Broker STILL RUNNING.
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
            extensionConnected: null,
          },
        },
      });
    }
    return jsonRes(404, { error: 'Not found' });
  };

  const ui = createUiHarness(fetchHandler);
  await flushMicrotasks(40);

  // 1. Both probes READY -> overall READY and external Antigravity/Extension remain UNKNOWN.
  const overallReady = ui.getElementById('dashboard-overall-card').textContent;
  assert.ok(overallReady.includes('READY'));
  assert.ok(overallReady.includes('UNKNOWN'));
  assert.ok(ui.getElementById('dash-card-antigravity').textContent.includes('UNKNOWN'));

  // 2. MCP monitoring paused -> overall NOT READY, mentions MCP Bridge & paused monitoring.
  mode = 'mcp_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallMcpPaused = ui.getElementById('dashboard-overall-card').textContent;
  assert.equal(overallMcpPaused.includes('Overall Governance StatusREADY'), false);
  assert.ok(overallMcpPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallMcpPaused.includes('MCP Bridge'));
  assert.ok(overallMcpPaused.includes('UNKNOWN'));

  // 3. Extension monitoring paused -> overall NOT READY, mentions Extension Bridge & paused monitoring.
  mode = 'ext_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallExtPaused = ui.getElementById('dashboard-overall-card').textContent;
  assert.equal(overallExtPaused.includes('Overall Governance StatusREADY'), false);
  assert.ok(overallExtPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallExtPaused.includes('Extension Bridge'));
  assert.ok(overallExtPaused.includes('UNKNOWN'));

  // 4. Both monitoring paused -> overall NOT READY, mentions both bridges.
  mode = 'both_paused';
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(30);
  const overallBothPaused = ui.getElementById('dashboard-overall-card').textContent;
  assert.equal(overallBothPaused.includes('Overall Governance StatusREADY'), false);
  assert.ok(overallBothPaused.includes('PAUSED_IN_SESSION'));
  assert.ok(overallBothPaused.includes('MCP Bridge and Extension Bridge'));
  assert.ok(overallBothPaused.includes('UNKNOWN'));

  // 5. Connections page preserves UNKNOWN for external Antigravity Desktop and Edge Extension.
  await ui.clickNav('connections');
  await flushMicrotasks(30);
  assert.ok(ui.getElementById('conn-card-antigravity').textContent.includes('UNKNOWN'));
  assert.ok(ui.getElementById('conn-card-edge-extension').textContent.includes('UNKNOWN'));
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
          extension: { state: 'READY', ownership: 'BROWSER_MANAGED', extensionConnected: null },
        },
      });
    }
    if (url.startsWith('/api/events')) return jsonRes(200, { ok: true, events: [] });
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

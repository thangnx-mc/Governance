const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  provisionRoleCredential,
  rotateRoleCredential,
  verifyRestrictiveAclsBatch,
} = require('../../extension-host/src/dpapi');
const { createBrokerSupervisor } = require('../src/broker-supervisor');
const { createOwnerConsoleServer } = require('../src/server');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
      agent: false,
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

function flushMicrotasks(ms = 30) {
  return new Promise((r) => setTimeout(r, ms));
}

function createPhase2UiHarness(fetchHandler, clipboardSink = null) {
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

  const viewsList = ['overview', 'services', 'activity', 'security', 'diagnostics'];
  const navBtns = viewsList.map((v) => {
    const b = new FakeElement('button');
    b.className = v === 'overview' ? 'nav-btn active' : 'nav-btn';
    b.setAttribute('data-view', v);
    return b;
  });
  const viewEls = viewsList.map((v) => byId.get(`view-${v}`));
  const docEl = new FakeElement('html');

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
    navigator: clipboardSink
      ? { clipboard: { writeText: async (text) => { clipboardSink.push(text); } } }
      : undefined,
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
    clickNav: (view) => {
      const b = navBtns.find((n) => n.getAttribute('data-view') === view);
      return b ? b.click() : null;
    },
  };
}

test('GOV-P2-4.7-P2: verifyRestrictiveAclsBatch verifies multiple DPAPI credentials in one call and fails closed on missing path', async () => {
  const credDir = makeTempDir('gov-p2-batch-acl-');
  try {
    const own = await provisionRoleCredential('owner', { dir: credDir });
    const wrk = await provisionRoleCredential('worker', { dir: credDir });
    const pet = await provisionRoleCredential('pet', { dir: credDir });
    const ext = await provisionRoleCredential('extension', { dir: credDir });
    const missingPath = path.join(credDir, 'missing.dpapi.json');

    const res = await verifyRestrictiveAclsBatch([own.filePath, wrk.filePath, pet.filePath, missingPath]);
    assert.equal(res[own.filePath].ok, true);
    assert.equal(res[wrk.filePath].ok, true);
    assert.equal(res[pet.filePath].ok, true);
    assert.equal(res[missingPath].ok, false);
  } finally {
    fs.rmSync(credDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.7-P2: Supervisor caches credentials (batched + 30s TTL), status (2s single-flight), and owner token (mtime/size)', async () => {
  const tmpRoot = makeTempDir('gov-p2-sup-cache-');
  const credDir = path.join(tmpRoot, 'creds');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(credDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  try {
    await provisionRoleCredential('owner', { dir: credDir });
    await provisionRoleCredential('worker', { dir: credDir });
    await provisionRoleCredential('pet', { dir: credDir });
    await provisionRoleCredential('extension', { dir: credDir });

    let nowMs = 1000000;
    let batchCalls = 0;
    let checkPortCalls = 0;
    let unprotectCalls = 0;

    const sup = createBrokerSupervisor({
      credentialDir: credDir,
      stateDir,
      nowFn: () => nowMs,
      credentialsCacheTtlMs: 30000,
      statusCacheTtlMs: 2000,
      verifyAclsBatchFn: async (paths) => {
        batchCalls += 1;
        const out = {};
        for (const p of paths) out[p] = { ok: true };
        return out;
      },
      unprotectFn: async (cipher, entropy) => {
        unprotectCalls += 1;
        const { dpapiUnprotect } = require('../../extension-host/src/dpapi');
        return dpapiUnprotect(cipher, entropy);
      },
      checkTcpPortFn: async () => {
        checkPortCalls += 1;
        return false;
      },
      inspectProcessFn: async () => ({ status: 'NOT_FOUND', exists: false }),
    });

    // 1. Concurrent getCredentialsStatus coalesces to 1 batch call; repeated call within 30s hits cache.
    const [c1, c2] = await Promise.all([sup.getCredentialsStatus(), sup.getCredentialsStatus()]);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.equal(batchCalls, 1);

    await sup.getCredentialsStatus();
    assert.equal(batchCalls, 1);

    // forceRefresh bypasses TTL.
    await sup.getCredentialsStatus({ forceRefresh: true });
    assert.equal(batchCalls, 2);

    // 2. Concurrent getStatus coalesces within 2s TTL; expires after 2s.
    const [s1, s2, s3] = await Promise.all([sup.getStatus(), sup.getStatus(), sup.getStatus()]);
    assert.equal(s1.state, 'STOPPED');
    assert.equal(s2.state, 'STOPPED');
    assert.equal(s3.state, 'STOPPED');
    assert.equal(checkPortCalls, 1);

    await sup.getStatus();
    assert.equal(checkPortCalls, 1);

    nowMs += 2500;
    await sup.getStatus();
    assert.equal(checkPortCalls, 2);

    // Mutation immediately invalidates 2s status cache within TTL.
    await sup.adoptExternalBroker();
    await sup.getStatus();
    assert.equal(checkPortCalls, 3);

    // 3. getOwnerTokenForHealth caches decrypted token until file rotates.
    const tok1 = await sup.getOwnerTokenForHealth();
    const tok2 = await sup.getOwnerTokenForHealth();
    assert.equal(tok1, tok2);
    assert.equal(unprotectCalls, 1);

    await rotateRoleCredential('owner', { dir: credDir });
    const tok3 = await sup.getOwnerTokenForHealth();
    assert.notEqual(tok3, tok1);
    assert.equal(unprotectCalls, 2);

    // File fingerprint change also invalidates credentials cache immediately within TTL.
    await sup.getCredentialsStatus();
    assert.equal(batchCalls, 3);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.7-P2: Server caches Edge NM status (30s TTL + forceRefresh=1) and serves authenticated GET /api/companion/summary with 0 PowerShell spawns', async () => {
  let edgeInspectCount = 0;
  let psStatusCount = 0;
  let nowMs = 2000000;

  const mockTasks = [
    { id: 't-run', state: 'RUNNING', summary: 'Running task', updatedAt: '2026-12-10T01:00:00Z' },
    { id: 't-cancel', state: 'CANCELLING', summary: 'Cancelling task', updatedAt: '2026-12-10T01:01:00Z' },
    { id: 't-queue', state: 'QUEUED', summary: 'Queued task', updatedAt: '2026-12-10T01:02:00Z' },
    { id: 't-wait', state: 'AWAITING_APPROVAL', summary: 'Needs approval', updatedAt: '2026-12-10T01:03:00Z' },
    { id: 't-int', state: 'INTERRUPTED', summary: 'Interrupted task', updatedAt: '2026-12-10T01:04:00Z' },
    { id: 't-done', state: 'COMPLETED', resultSummary: 'Done task', updatedAt: '2026-12-10T01:05:00Z' },
    { id: 't-fail', state: 'FAILED', summary: 'Failed task', updatedAt: '2026-12-10T01:06:00Z' },
    { id: 't-arch', state: 'CANCELLED', summary: 'Cancelled task', updatedAt: '2026-12-10T01:07:00Z' },
  ];

  let summaryHealthy = true;
  let summaryPaused = false;
  let summaryTasks = mockTasks;

  const fakeClient = {
    target: 'http://127.0.0.1:5761',
    hasTokenConfigured: () => true,
    getHealth: async () => (summaryHealthy
      ? { ok: true, tcpReachable: true, serviceResponding: true, protocolValid: true, latencyMs: 2, data: { ok: true, paused: summaryPaused, count: summaryTasks.length } }
      : { ok: false, tcpReachable: false, serviceResponding: false, protocolValid: false, latencyMs: 1, error: 'Connection refused' }),
    getTasks: async () => ({ ok: true, tcpReachable: true, serviceResponding: true, protocolValid: true, latencyMs: 2, data: { tasks: summaryTasks, paused: summaryPaused, count: summaryTasks.length } }),
    getSubscriptions: async () => ({ ok: true, data: { subscriptions: [] } }),
    getEvents: async () => ({ ok: true, data: { events: [] } }),
  };

  const fakeSupervisor = {
    getStatus: async () => {
      psStatusCount += 1;
      return { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', pid: 4444, port: 5761, credentialsOk: true, health: { ok: true, paused: false, taskCount: mockTasks.length } };
    },
    getCachedStatusSnapshot: () => ({ state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', pid: 4444, port: 5761, lastError: null }),
    getCredentialsStatus: async () => ({ ok: true, roles: { owner: { ok: true }, worker: { ok: true }, pet: { ok: true } } }),
  };

  const oc = createOwnerConsoleServer({
    port: 0,
    autoStartOnLaunch: false,
    brokerClient: fakeClient,
    brokerSupervisor: fakeSupervisor,
    nowFn: () => nowMs,
    edgeNmCacheTtlMs: 30000,
    inspectEdgeNativeMessagingFn: async () => {
      edgeInspectCount += 1;
      return { status: 'VERIFIED_OK', registryStatus: 'REGISTERED' };
    },
  });

  const info = await oc.start();
  try {
    // 1. Unauthenticated /api/companion/summary is rejected with 401.
    const unauth = await httpRequest(info.port, 'GET', '/api/companion/summary');
    assert.equal(unauth.statusCode, 401);

    await armPipe(info.bootstrapPipePath);
    const exch = await httpRequest(info.port, 'POST', '/api/auth/launcher-exchange', {
      headers: { 'sec-fetch-site': 'same-origin' },
      body: {},
    });
    assert.equal(exch.statusCode, 200);
    const cookie = exch.headers['set-cookie'][0].split(';')[0];

    // 2. Bad Host rejected with 403.
    const badHost = await httpRequest(info.port, 'GET', '/api/companion/summary', {
      cookie,
      hostHeader: 'evil.example:5762',
    });
    assert.equal(badHost.statusCode, 403);

    // 3. Edge NM TTL caching + ?forceRefresh=1 bypass.
    await httpRequest(info.port, 'GET', '/api/edge/native-messaging/status', { cookie });
    await httpRequest(info.port, 'GET', '/api/edge/native-messaging/status', { cookie });
    assert.equal(edgeInspectCount, 1);

    await httpRequest(info.port, 'GET', '/api/edge/native-messaging/status?forceRefresh=1', { cookie });
    assert.equal(edgeInspectCount, 2);

    // 4. GET /api/companion/summary latency < 50 ms, zero supervisor.getStatus() spawns, exact 8-state mapping.
    const t0 = Date.now();
    const sumRes = await httpRequest(info.port, 'GET', '/api/companion/summary', { cookie });
    const elapsedMs = Date.now() - t0;
    assert.equal(sumRes.statusCode, 200);
    assert.equal(psStatusCount, 0);
    assert.ok(elapsedMs < 50, `Expected < 50 ms, got ${elapsedMs} ms`);
    assert.equal(sumRes.json.broker.state, 'RUNNING_SUPERVISED');
    assert.equal(sumRes.json.broker.healthy, true);
    assert.equal(sumRes.json.broker.paused, false);
    assert.equal(sumRes.json.broker.fault, false);
    assert.deepEqual(sumRes.json.counts, {
      running: 3,
      needsInput: 2,
      ready: 1,
      blocked: 1,
      unreadAttention: 3,
    });
    const byId = Object.fromEntries(sumRes.json.tasks.map((t) => [t.id, t]));
    assert.equal(byId['t-run'].companionBucket, 'RUNNING');
    assert.equal(byId['t-cancel'].companionBucket, 'RUNNING');
    assert.equal(byId['t-queue'].companionBucket, 'RUNNING');
    assert.equal(byId['t-wait'].companionBucket, 'NEEDS_INPUT');
    assert.equal(byId['t-int'].companionBucket, 'NEEDS_INPUT');
    assert.equal(byId['t-done'].companionBucket, 'READY');
    assert.equal(byId['t-fail'].companionBucket, 'BLOCKED');
    assert.equal(byId['t-arch'].companionBucket, 'ARCHIVED');

    // 5. Broker fault separation: paused or unreachable Broker sets broker.fault=true without inflating counts.blocked.
    summaryPaused = true;
    summaryTasks = [];
    const pausedRes = await httpRequest(info.port, 'GET', '/api/companion/summary', { cookie });
    assert.equal(pausedRes.statusCode, 200);
    assert.equal(pausedRes.json.broker.paused, true);
    assert.equal(pausedRes.json.broker.fault, true);
    assert.equal(pausedRes.json.counts.blocked, 0);
    assert.equal(pausedRes.json.counts.unreadAttention, 1);
    assert.ok(pausedRes.json.warnings.length > 0);

    summaryHealthy = false;
    summaryPaused = false;
    const downRes = await httpRequest(info.port, 'GET', '/api/companion/summary', { cookie });
    assert.equal(downRes.statusCode, 200);
    assert.equal(downRes.json.broker.healthy, false);
    assert.equal(downRes.json.broker.fault, true);
    assert.equal(downRes.json.counts.blocked, 0);
    assert.equal(downRes.json.counts.unreadAttention, 1);
    assert.ok(downRes.json.warnings.length > 0);
  } finally {
    await info.close();
  }
});

test('GOV-P2-4.7-P2: UI renders cached tabs synchronously, collapses probe telemetry with Copy button, and sends forceRefresh=1 on manual Refresh', async () => {
  const stylesCss = fs.readFileSync(path.join(__dirname, '../public/styles.css'), 'utf8');
  assert.match(stylesCss, /\.telemetry-pre\s*\{[^}]*max-height:\s*350px;[^}]*overflow:\s*auto;/);

  const calls = [];
  const clipboardSink = [];
  let slowServicesGate = null;

  const ui = createPhase2UiHarness(async (url) => {
    calls.push(url);
    const cleanUrl = String(url).split('?')[0];
    if (cleanUrl === '/api/lifecycle/components' && slowServicesGate) {
      await slowServicesGate.promise;
    }
    const jsonRes = (status, obj) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
    if (cleanUrl === '/api/session') return jsonRes(200, { authenticated: true, csrfToken: 'csrf_p2' });
    if (cleanUrl === '/api/overview') {
      return jsonRes(200, {
        checkedAt: '2026-12-10T02:00:00Z',
        brokerTarget: 'http://127.0.0.1:5761',
        brokerLayers: { processAlive: 'REACHABLE_LISTENER', serviceResponding: true, protocolHandshake: true, requestSucceeded: true },
        warnings: [],
        missingInterfaces: [],
      });
    }
    if (cleanUrl === '/api/lifecycle/components') {
      return jsonRes(200, {
        checkedAt: '2026-12-10T02:00:00Z',
        manualStopFlags: { broker: false, mcp: false, extension: false },
        components: {
          broker: { state: 'RUNNING_SUPERVISED', ownership: 'SUPERVISED', healthVerified: true, pid: 2222, port: 5761, capabilities: { canStart: false, canStop: true, canRestart: true } },
          mcp: { state: 'READY', ownership: 'EXTERNAL_CLIENT_MANAGED', details: { toolCount: 7 } },
          extension: { state: 'READY', ownership: 'BROWSER_MANAGED', petEnabled: true, extensionConnected: null },
        },
      });
    }
    if (cleanUrl === '/api/edge/native-messaging/status') return jsonRes(200, { status: 'VERIFIED_OK', registryStatus: 'REGISTERED' });
    if (cleanUrl === '/api/credentials/status') return jsonRes(200, { roles: { owner: { ok: true }, worker: { ok: true }, pet: { ok: true } } });
    if (cleanUrl === '/api/broker/status') return jsonRes(200, { state: 'RUNNING_SUPERVISED', pid: 2222, port: 5761 });
    if (cleanUrl === '/api/connections') return jsonRes(200, { connections: [] });
    if (cleanUrl === '/api/pet/status') return jsonRes(200, { ok: true, policy: { petEnabled: true, authoritative: true } });
    if (cleanUrl === '/api/tasks') return jsonRes(200, { ok: true, tasks: [] });
    if (cleanUrl === '/api/events') return jsonRes(200, { ok: true, events: [] });
    return jsonRes(404, { error: 'Not found' });
  }, clipboardSink);

  await flushMicrotasks(40);

  // Instant synchronous tab render from stateCache even when background fetch is pending.
  let releaseSlow;
  slowServicesGate = { promise: new Promise((r) => { releaseSlow = r; }) };
  await ui.clickNav('services');
  assert.ok(ui.getElementById('broker-lifecycle-card').textContent.includes('RUNNING_SUPERVISED'));
  assert.equal(ui.getElementById('btn-pet-enable'), null);
  assert.equal(ui.getElementById('btn-pet-disable'), null);
  slowServicesGate = null;
  releaseSlow();
  await flushMicrotasks(25);

  // Diagnostics telemetry collapsed by default + Copy Telemetry button works.
  await ui.clickNav('diagnostics');
  await flushMicrotasks(25);
  const diagDetails = ui.getElementById('diagnostics-probes-section');
  assert.equal(diagDetails.tagName, 'DETAILS');
  assert.equal(diagDetails.getAttribute('open'), null);
  const diagPre = ui.getElementById('diagnostics-probes-pre');
  assert.ok(diagPre.className.includes('telemetry-pre'));
  await ui.getElementById('btn-copy-telemetry').click();
  assert.equal(clipboardSink.length, 1);
  assert.ok(clipboardSink[0].includes('"mcp"'));

  // Manual Refresh sends ?forceRefresh=1.
  calls.length = 0;
  await ui.getElementById('refresh-btn').click();
  await flushMicrotasks(25);
  assert.ok(calls.includes('/api/overview?forceRefresh=1'));
  assert.ok(calls.includes('/api/lifecycle/components?forceRefresh=1'));
  assert.ok(calls.includes('/api/edge/native-messaging/status?forceRefresh=1'));
});

// Local-first Owner Console HTTP server + read-only BFF (127.0.0.1:5762).
// Zero external dependencies; preserves Broker origin/auth boundaries.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createBrokerClient } = require('./broker-client');
const { sanitizeTask, sanitizeEvent, sanitizeSubscription, redactString } = require('./sanitize');
const { createAuthManager } = require('./auth');
const { createBrokerSupervisor } = require('./broker-supervisor');
const { createAutostartCoordinator } = require('./autostart-coordinator');
const { createBridgeProbes } = require('./bridge-probes');
const { inspectEdgeNativeMessaging } = require('./windows-inspect');
const {
  createBrowserPairingStore,
  BrowserPairingError,
  BROWSER_IDS,
} = require('../../extension-host/src/browser-pairing');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
});

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function parseJsonContentType(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return false;
  const parts = headerValue.split(';');
  const mediaType = parts[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return false;

  let seenCharset = false;
  for (const rawParam of parts.slice(1)) {
    const param = rawParam.trim();
    if (!param) return false;
    const eqIdx = param.indexOf('=');
    if (eqIdx <= 0) return false;
    const key = param.slice(0, eqIdx).trim().toLowerCase();
    let val = param.slice(eqIdx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key !== 'charset' || seenCharset) return false;
    if (val.toLowerCase() !== 'utf-8' && val.toLowerCase() !== 'utf8') return false;
    seenCharset = true;
  }
  return true;
}

function readJsonBody(req, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    if (!parseJsonContentType(req.headers?.['content-type'])) {
      reject(Object.assign(new Error('Content-Type must be application/json (optional charset=utf-8).'), { statusCode: 415 }));
      return;
    }
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Request body must be a JSON object.'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(Object.assign(err, { statusCode: 400 })));
  });
}

function sendStatic(res, filePath, ext) {
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'content-length': data.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'",
  });
  res.end(data);
}

function createOwnerConsoleServer(options = {}) {
  const host = '127.0.0.1';
  const onBootstrapDialogRequest = typeof options.onBootstrapDialogRequest === 'function'
    ? options.onBootstrapDialogRequest
    : null;
  let lastBootstrapDialogRequestMs = 0;
  const port = Number.isInteger(options.port) ? options.port : Number(process.env.OWNER_CONSOLE_PORT || 5762);
  const staleThresholdMs = Number.isInteger(options.staleThresholdMs) ? options.staleThresholdMs : 15000;
  const client = options.brokerClient || createBrokerClient(options);
  const auth = options.authManager || createAuthManager(options);
  const supervisor = options.brokerSupervisor || createBrokerSupervisor({
    brokerClient: client,
    brokerHost: options.brokerHost,
    brokerPort: options.brokerPort,
    brokerEntryScript: options.brokerEntryScript,
    brokerCwd: options.brokerCwd,
    stateDir: options.stateDir,
    credentialDir: options.credentialDir || process.env.BROKER_CREDENTIAL_DIR,
    nodeExecutable: options.nodeExecutable,
    startTimeoutMs: options.startTimeoutMs,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    unprotectFn: options.unprotectFn,
    verifyAclFn: options.verifyAclFn,
    inspectProcessFn: options.inspectProcessFn,
    getCurrentUserSidFn: options.getCurrentUserSidFn,
    checkTcpPortFn: options.checkTcpPortFn,
    inspectTcpListenerPidFn: options.inspectTcpListenerPidFn,
    terminatePidFn: options.terminatePidFn,
    spawnFn: options.spawnFn,
    getStaticOwnerToken: options.ownerToken !== undefined
      ? () => String(options.ownerToken).trim()
      : undefined,
    ...(options.supervisorOptions || {}),
  });
  if (typeof client.setAsyncTokenResolver === 'function') {
    client.setAsyncTokenResolver(() => supervisor.getOwnerTokenForHealth());
  }
  const autoStartOnLaunch = options.autoStartOnLaunch !== undefined
    ? options.autoStartOnLaunch === true
    : process.env.GOVERNANCE_AUTOSTART !== '0';
  const inspectEdgeNmFn = typeof options.inspectEdgeNativeMessagingFn === 'function'
    ? options.inspectEdgeNativeMessagingFn
    : () => inspectEdgeNativeMessaging(options.edgeInspectOptions);
  const edgeNmCacheTtlMs = Number.isInteger(options.edgeNmCacheTtlMs) && options.edgeNmCacheTtlMs >= 0
    ? options.edgeNmCacheTtlMs
    : 30000;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  let edgeNmCache = { value: null, expiresAt: 0 };
  let edgeNmInFlight = null;

  async function getEdgeNativeMessagingStatus({ forceRefresh = false } = {}) {
    if (!forceRefresh && edgeNmCacheTtlMs > 0 && edgeNmCache.value && nowFn() < edgeNmCache.expiresAt) {
      return edgeNmCache.value;
    }
    if (!forceRefresh && edgeNmInFlight) {
      return edgeNmInFlight;
    }
    const run = async () => {
      const res = await inspectEdgeNmFn();
      if (edgeNmCacheTtlMs > 0) {
        edgeNmCache = {
          value: res,
          expiresAt: nowFn() + edgeNmCacheTtlMs,
        };
      }
      return res;
    };
    if (forceRefresh) {
      return run();
    }
    edgeNmInFlight = run().finally(() => {
      edgeNmInFlight = null;
    });
    return edgeNmInFlight;
  }
  const bridgeProbes = options.bridgeProbes !== undefined
    ? options.bridgeProbes
    : createBridgeProbes({
        brokerPort: options.brokerPort,
        credentialDir: options.credentialDir || process.env.BROKER_CREDENTIAL_DIR,
        nodeExecutable: options.nodeExecutable,
        inspectEdgeNativeMessagingFn: inspectEdgeNmFn,
        ...(options.probeOptions || {}),
      });
  const coordinator = options.autostartCoordinator || createAutostartCoordinator({ supervisor, bridgeProbes, brokerClient: client });
  const pairingStore = options.browserPairingStore || createBrowserPairingStore({
    pairingDir: options.pairingDir,
    manifestDir: options.manifestDir,
    launcherPath: options.launcherPath,
    inspectProcessFn: options.inspectProcessFn,
    autoMigrateExistingEdge: options.autoMigrateExistingEdge,
  });
  const exitOnQuit = options.exitOnQuit === true;
  const quitIdleWaitMs = Number.isInteger(options.quitIdleWaitMs) && options.quitIdleWaitMs > 0
    ? options.quitIdleWaitMs
    : 3000;
  let quitInProgress = false;

  const tracker = {
    lastSuccessfulAt: null,
    lastHealthAt: null,
    lastErrorAt: null,
    lastError: null,
    lastCachedTasks: null,
    lastCachedEvents: null,
    lastCachedSubscriptions: null,
  };

  function isAllowedHost(req, boundPort) {
    const rawHost = typeof req.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    return rawHost === `127.0.0.1:${boundPort}` || rawHost === `localhost:${boundPort}`;
  }

  function isAllowedOrigin(req, boundPort, requireOrigin = false) {
    const origin = req.headers?.origin;
    if (origin === undefined) return !requireOrigin;
    const norm = String(origin).trim().toLowerCase();
    return norm === `http://127.0.0.1:${boundPort}` || norm === `http://localhost:${boundPort}`;
  }

  function buildBrokerLayerStatus(res) {
    if (!res) {
      return {
        processAlive: 'UNKNOWN',
        serviceResponding: false,
        protocolHandshake: false,
        requestSucceeded: false,
      };
    }
    return {
      processAlive: res.tcpReachable ? 'REACHABLE_LISTENER' : 'UNREACHABLE',
      serviceResponding: Boolean(res.serviceResponding),
      protocolHandshake: Boolean(res.protocolValid),
      requestSucceeded: Boolean(res.ok),
    };
  }

  function computeStaleState(nowMs) {
    if (!tracker.lastSuccessfulAt) {
      return { isStale: false, staleAgeMs: null };
    }
    const age = nowMs - Date.parse(tracker.lastSuccessfulAt);
    return {
      isStale: Number.isFinite(age) && age > staleThresholdMs,
      staleAgeMs: Number.isFinite(age) ? age : null,
    };
  }

  async function fetchOverview({ forceRefresh = false } = {}) {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const healthRes = await client.getHealth();
    const tasksRes = healthRes.ok ? await client.getTasks() : null;
    const subsRes = healthRes.ok ? await client.getSubscriptions() : null;

    if (healthRes.ok) {
      tracker.lastHealthAt = nowIso;
    }
    const allOk = Boolean(healthRes.ok && tasksRes && tasksRes.ok);
    if (allOk) {
      tracker.lastSuccessfulAt = nowIso;
      tracker.lastCachedTasks = Array.isArray(tasksRes.data.tasks) ? tasksRes.data.tasks : [];
    } else {
      tracker.lastErrorAt = nowIso;
      tracker.lastError = redactString((tasksRes && tasksRes.error) || healthRes.error || 'Broker unavailable');
    }

    const warnings = [];
    const credSummary = await supervisor.getCredentialsStatus({ forceRefresh });
    if (!client.hasTokenConfigured() && !credSummary.roles.owner.ok) {
      warnings.push('Owner credential is not provisioned in DPAPI store and BROKER_OWNER_TOKEN is not set; authenticated Broker endpoints will return 401.');
    }
    if (!healthRes.ok) {
      warnings.push(`Broker health check failed: ${redactString(healthRes.error)}`);
    } else if (healthRes.data && healthRes.data.paused) {
      warnings.push('Broker queue is currently PAUSED.');
    }
    if (subsRes && !subsRes.ok && subsRes.statusCode === 403) {
      warnings.push('Current Broker token does not have owner role for /subscriptions.');
    }

    const stale = computeStaleState(nowMs);
    if (stale.isStale && !allOk) {
      warnings.push(`Showing stale cached snapshot from ${tracker.lastSuccessfulAt} (${Math.round(stale.staleAgeMs / 1000)}s old).`);
    }

    const brokerLayers = buildBrokerLayerStatus(tasksRes || healthRes);
    const activeSubs = subsRes && subsRes.ok && Array.isArray(subsRes.data.subscriptions)
      ? subsRes.data.subscriptions.map(sanitizeSubscription)
      : [];

    return {
      checkedAt: nowIso,
      brokerTarget: client.target,
      brokerLayers,
      brokerHealth: healthRes.ok ? {
        ok: Boolean(healthRes.data.ok),
        paused: Boolean(healthRes.data.paused),
        taskCount: Number(healthRes.data.count || 0),
        latencyMs: healthRes.latencyMs,
      } : null,
      agentLoop: {
        status: 'UNKNOWN',
        reason: 'Missing Broker contract: Broker does not expose an AgentLoop daemon health/status endpoint at baseline e5a4a7d.',
      },
      components: [
        {
          name: 'Governance Broker',
          state: brokerLayers.requestSucceeded ? (healthRes.data.paused ? 'PAUSED' : 'VERIFIED_OK') : (brokerLayers.serviceResponding ? 'ERROR' : 'UNREACHABLE'),
          detail: brokerLayers.requestSucceeded ? `${healthRes.latencyMs} ms` : redactString((tasksRes && tasksRes.error) || healthRes.error),
        },
        {
          name: 'AgentLoop Daemon',
          state: 'UNKNOWN',
          detail: 'No Broker-exposed AgentLoop status endpoint.',
        },
        {
          name: 'Webhook Subscriptions',
          state: subsRes && subsRes.ok ? (activeSubs.length > 0 ? 'OBSERVED' : 'NONE_REGISTERED') : 'UNKNOWN',
          detail: subsRes && subsRes.ok ? `${activeSubs.length} subscription(s)` : redactString(subsRes ? subsRes.error : 'Broker unreachable'),
        },
        {
          name: 'Antigravity Desktop',
          state: 'UNKNOWN',
          detail: 'No supported local Broker-to-Desktop control API (per audit).',
        },
      ],
      lastSuccessfulCommunicationAt: tracker.lastSuccessfulAt,
      lastErrorAt: tracker.lastErrorAt,
      lastError: tracker.lastError,
      stale,
      warnings,
      missingInterfaces: [
        'GET /agentloop/health (Broker-mediated AgentLoop daemon observability)',
        'GET /mcp/status (Broker-mediated MCP server/client handshake observability)',
        'GET /diagnostics/summary (Broker-owned aggregate read-only diagnostics)',
      ],
    };
  }

  async function fetchConnections() {
    const nowIso = new Date().toISOString();
    const healthRes = await client.getHealth();
    const subsRes = healthRes.ok ? await client.getSubscriptions() : null;

    if (healthRes.ok) {
      tracker.lastSuccessfulAt = nowIso;
    } else {
      tracker.lastErrorAt = nowIso;
      tracker.lastError = redactString(healthRes.error);
    }

    const subs = subsRes && subsRes.ok && Array.isArray(subsRes.data.subscriptions)
      ? subsRes.data.subscriptions.map(sanitizeSubscription)
      : [];

    const connections = [
      {
        component: 'Governance Broker HTTP API',
        transport: 'HTTP/1.1 (loopback JSON)',
        endpointIdentity: client.target,
        verifiedState: healthRes.ok ? 'VERIFIED_OK' : (healthRes.serviceResponding ? 'AUTH_OR_PROTOCOL_ERROR' : 'UNREACHABLE'),
        layers: buildBrokerLayerStatus(healthRes),
        lastSuccessfulRequestAt: tracker.lastSuccessfulAt,
        lastError: healthRes.ok ? null : redactString(healthRes.error),
        lastErrorAt: healthRes.ok ? tracker.lastErrorAt : nowIso,
      },
      {
        component: 'Broker stdio MCP Server (broker-mcp.js)',
        transport: 'MCP stdio (JSON-RPC 2.0)',
        endpointIdentity: 'implementation/broker/src/broker-mcp.js (not queried directly by Console)',
        verifiedState: 'UNKNOWN',
        layers: { processAlive: 'UNKNOWN', serviceResponding: false, protocolHandshake: false, requestSucceeded: false },
        lastSuccessfulRequestAt: null,
        lastError: 'Missing Broker interface: Broker does not track or expose MCP stdio client state.',
        lastErrorAt: null,
      },
      {
        component: 'AgentLoop Daemon',
        transport: 'Missing Broker bridge',
        endpointIdentity: 'Not directly queried (Console-to-AgentLoop direct control prohibited)',
        verifiedState: 'UNKNOWN',
        layers: { processAlive: 'UNKNOWN', serviceResponding: false, protocolHandshake: false, requestSucceeded: false },
        lastSuccessfulRequestAt: null,
        lastError: 'Missing Broker interface: no /agentloop/health endpoint on Broker.',
        lastErrorAt: null,
      },
      {
        component: 'Antigravity Desktop App',
        transport: 'Unsupported (no push API)',
        endpointIdentity: 'Local Desktop App (no direct Console-to-Antigravity connection)',
        verifiedState: 'UNKNOWN',
        layers: { processAlive: 'UNKNOWN', serviceResponding: false, protocolHandshake: false, requestSucceeded: false },
        lastSuccessfulRequestAt: null,
        lastError: 'No supported local Broker-to-Antigravity control interface.',
        lastErrorAt: null,
      },
    ];

    for (const s of subs) {
      connections.push({
        component: `Webhook Consumer (${s.consumerId})`,
        transport: 'HTTPS Webhook (HMAC-SHA256)',
        endpointIdentity: s.callbackUrl || s.subscriptionId,
        verifiedState: s.deliveryHalted ? 'HALTED' : s.state,
        layers: {
          processAlive: s.state === 'ACTIVE' ? 'ACTIVE_SUBSCRIPTION' : s.state,
          serviceResponding: s.state === 'ACTIVE',
          protocolHandshake: Boolean(s.hasSecret),
          requestSucceeded: Number(s.lastDeliveredSeq) > Number(s.baselineSeq || 0),
        },
        lastSuccessfulRequestAt: s.updatedAt,
        lastError: s.deliveryHaltedReason || (s.retryCount > 0 ? `retryCount=${s.retryCount}` : null),
        lastErrorAt: s.deliveryHaltedReason ? s.updatedAt : null,
      });
    }

    return { checkedAt: nowIso, connections };
  }

  async function fetchTasks() {
    const nowIso = new Date().toISOString();
    const listRes = await client.getTasks();
    if (!listRes.ok) {
      tracker.lastErrorAt = nowIso;
      tracker.lastError = redactString(listRes.error);
      return {
        ok: false,
        checkedAt: nowIso,
        stale: computeStaleState(Date.now()),
        error: redactString(listRes.error),
        tasks: (tracker.lastCachedTasks || []).map(sanitizeTask).filter(Boolean),
      };
    }

    tracker.lastSuccessfulAt = nowIso;
    const summaries = Array.isArray(listRes.data.tasks) ? listRes.data.tasks : [];
    const detailed = [];
    for (const item of summaries) {
      if (!item || !item.id) continue;
      const detailRes = await client.getTask(item.id);
      if (detailRes.ok && detailRes.data && detailRes.data.task) {
        detailed.push(sanitizeTask(detailRes.data.task));
      } else {
        detailed.push(sanitizeTask(item));
      }
    }
    tracker.lastCachedTasks = detailed;

    return {
      ok: true,
      checkedAt: nowIso,
      paused: Boolean(listRes.data.paused),
      count: Number(listRes.data.count || detailed.length),
      stale: { isStale: false, staleAgeMs: 0 },
      error: null,
      tasks: detailed,
    };
  }

  function normalizeEvents(rawEvents) {
    const bySeq = new Map();
    for (const raw of rawEvents) {
      const s = sanitizeEvent(raw);
      if (!s) continue;
      const key = s.seq !== null ? s.seq : s.eventId;
      if (!bySeq.has(key)) bySeq.set(key, s);
    }
    return Array.from(bySeq.values())
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
  }

  async function fetchEvents(sinceSeq = 0, limit = 100) {
    const nowIso = new Date().toISOString();
    const evtRes = await client.getEvents(sinceSeq, limit);
    if (!evtRes.ok) {
      tracker.lastErrorAt = nowIso;
      tracker.lastError = redactString(evtRes.error);
      return {
        ok: false,
        checkedAt: nowIso,
        resyncRequired: false,
        recoveredFromCursorExpired: false,
        cursorRecoveryState: 'ERROR',
        stale: computeStaleState(Date.now()),
        error: redactString(evtRes.error),
        events: tracker.lastCachedEvents || [],
      };
    }

    if (evtRes.data && evtRes.data.resyncRequired === true) {
      const oldest = evtRes.data.oldestAvailableSeq;
      const reason = String(evtRes.data.reason || 'CURSOR_EXPIRED');
      if (Number.isInteger(oldest) && oldest >= 1) {
        const retrySinceSeq = Math.max(0, oldest - 1);
        const retryRes = await client.getEvents(retrySinceSeq, limit);
        if (retryRes.ok && retryRes.data && !retryRes.data.resyncRequired && Array.isArray(retryRes.data.events)) {
          tracker.lastSuccessfulAt = nowIso;
          const sanitized = normalizeEvents(retryRes.data.events);
          tracker.lastCachedEvents = sanitized;
          return {
            ok: true,
            checkedAt: nowIso,
            resyncRequired: false,
            recoveredFromCursorExpired: true,
            recoveredSinceSeq: retrySinceSeq,
            cursorRecoveryState: 'RECOVERED',
            oldestAvailableSeq: retryRes.data.oldestAvailableSeq ?? oldest,
            highWatermarkSeq: retryRes.data.highWatermarkSeq ?? null,
            stale: { isStale: false, staleAgeMs: 0 },
            error: null,
            events: sanitized,
          };
        }
        const failMsg = (retryRes && !retryRes.ok && retryRes.error)
          ? redactString(retryRes.error)
          : `${reason}: cursor recovery from sinceSeq=${retrySinceSeq} failed`;
        tracker.lastErrorAt = nowIso;
        tracker.lastError = failMsg;
        return {
          ok: false,
          checkedAt: nowIso,
          resyncRequired: true,
          recoveredFromCursorExpired: false,
          cursorRecoveryState: 'RECOVERY_FAILED',
          reason,
          oldestAvailableSeq: oldest,
          highWatermarkSeq: evtRes.data.highWatermarkSeq ?? null,
          stale: computeStaleState(Date.now()),
          error: failMsg,
          events: tracker.lastCachedEvents || [],
        };
      }

      const invalidMsg = `${reason}: missing or invalid oldestAvailableSeq`;
      tracker.lastErrorAt = nowIso;
      tracker.lastError = invalidMsg;
      return {
        ok: false,
        checkedAt: nowIso,
        resyncRequired: true,
        recoveredFromCursorExpired: false,
        cursorRecoveryState: 'RECOVERY_FAILED',
        reason,
        oldestAvailableSeq: oldest ?? null,
        highWatermarkSeq: evtRes.data.highWatermarkSeq ?? null,
        stale: computeStaleState(Date.now()),
        error: invalidMsg,
        events: tracker.lastCachedEvents || [],
      };
    }

    tracker.lastSuccessfulAt = nowIso;
    const rawEvents = Array.isArray(evtRes.data.events) ? evtRes.data.events : [];
    const sanitized = normalizeEvents(rawEvents);
    tracker.lastCachedEvents = sanitized;

    return {
      ok: true,
      checkedAt: nowIso,
      resyncRequired: false,
      recoveredFromCursorExpired: false,
      cursorRecoveryState: 'NONE',
      oldestAvailableSeq: evtRes.data.oldestAvailableSeq ?? null,
      highWatermarkSeq: evtRes.data.highWatermarkSeq ?? null,
      stale: { isStale: false, staleAgeMs: 0 },
      error: null,
      events: sanitized,
    };
  }

  async function runReadOnlyDiagnostics() {
    const startedAt = new Date().toISOString();
    const checks = [];

    const healthRes = await client.getHealth();
    checks.push({
      id: 'broker_health',
      name: 'Broker Health Check (GET /health)',
      supported: true,
      status: healthRes.ok ? 'PASS' : 'FAIL',
      latencyMs: healthRes.latencyMs,
      detail: healthRes.ok
        ? `ok=${healthRes.data.ok}, paused=${healthRes.data.paused}, count=${healthRes.data.count}`
        : redactString(healthRes.error),
    });

    const tasksRes = await client.getTasks();
    checks.push({
      id: 'broker_tasks',
      name: 'Read-Only Task State Retrieval (GET /tasks)',
      supported: true,
      status: tasksRes.ok ? 'PASS' : 'FAIL',
      latencyMs: tasksRes.latencyMs,
      detail: tasksRes.ok
        ? `Retrieved ${Array.isArray(tasksRes.data.tasks) ? tasksRes.data.tasks.length : 0} task summary record(s).`
        : redactString(tasksRes.error),
    });

    const subsRes = await client.getSubscriptions();
    checks.push({
      id: 'broker_connections',
      name: 'Connection & Subscription Inspection (GET /subscriptions)',
      supported: true,
      status: subsRes.ok ? 'PASS' : 'FAIL',
      latencyMs: subsRes.latencyMs,
      detail: subsRes.ok
        ? `Observed ${Array.isArray(subsRes.data.subscriptions) ? subsRes.data.subscriptions.length : 0} subscription record(s).`
        : redactString(subsRes.error),
    });

    checks.push({
      id: 'agentloop_health',
      name: 'AgentLoop Daemon Health Check',
      supported: false,
      status: 'UNKNOWN',
      latencyMs: null,
      detail: 'Missing Broker interface: Broker has no GET /agentloop/health endpoint; Console does not bypass Broker.',
    });

    return { executedAt: startedAt, checks };
  }

  function mapTaskStateToCompanionBucket(state) {
    if (state === 'RUNNING' || state === 'CANCELLING' || state === 'QUEUED') return 'RUNNING';
    if (state === 'AWAITING_APPROVAL' || state === 'INTERRUPTED') return 'NEEDS_INPUT';
    if (state === 'COMPLETED') return 'READY';
    if (state === 'FAILED') return 'BLOCKED';
    if (state === 'CANCELLED') return 'ARCHIVED';
    return 'BLOCKED';
  }

  async function fetchCompanionSummary() {
    const generatedAt = new Date(nowFn()).toISOString();
    const snap = typeof supervisor.getCachedStatusSnapshot === 'function'
      ? supervisor.getCachedStatusSnapshot()
      : null;
    const healthRes = await client.getHealth();
    const healthy = Boolean(healthRes && healthRes.ok && healthRes.data && healthRes.data.ok === true);
    const paused = Boolean(healthRes && healthRes.ok && healthRes.data && healthRes.data.paused === true);

    const tasksRes = healthy ? await client.getTasks() : null;
    const rawTasks = tasksRes && tasksRes.ok && Array.isArray(tasksRes.data?.tasks)
      ? tasksRes.data.tasks
      : [];

    const counts = {
      running: 0,
      needsInput: 0,
      ready: 0,
      blocked: 0,
      unreadAttention: 0,
    };

    const mappedTasks = [];
    for (const raw of rawTasks) {
      const s = sanitizeTask(raw);
      if (!s) continue;
      const bucket = mapTaskStateToCompanionBucket(s.state);
      if (bucket === 'RUNNING') counts.running += 1;
      else if (bucket === 'NEEDS_INPUT') counts.needsInput += 1;
      else if (bucket === 'READY') counts.ready += 1;
      else if (bucket === 'BLOCKED') counts.blocked += 1;

      if (mappedTasks.length < 25) {
        mappedTasks.push({
          id: s.id,
          title: s.summary || s.resultSummary || s.id,
          state: s.state,
          companionBucket: bucket,
          updatedAt: s.updatedAt || s.createdAt || null,
        });
      }
    }

    const snapState = snap && snap.state ? snap.state : null;
    const state = healthy
      ? (snapState === 'RUNNING_SUPERVISED' || snapState === 'ATTACHED_EXTERNAL' ? snapState : 'ATTACHED_EXTERNAL')
      : (snapState && snapState !== 'RUNNING_SUPERVISED' && snapState !== 'ATTACHED_EXTERNAL' ? snapState : 'UNREACHABLE');
    const fault = !healthy || paused || ['ERROR', 'PORT_CONFLICT', 'CREDENTIAL_ERROR', 'STALE_LOCK_DETECTED', 'STOPPED'].includes(state);

    const warnings = [];
    if (!healthy) {
      warnings.push(`Broker health check failed: ${redactString((healthRes && healthRes.error) || 'Broker unavailable')}`);
    } else if (paused) {
      warnings.push('Broker queue is currently PAUSED.');
    }
    if (snap && snap.lastError && snap.lastError.message) {
      warnings.push(redactString(snap.lastError.message));
    }

    counts.unreadAttention = counts.needsInput + counts.blocked + (fault ? 1 : 0);

    return {
      generatedAt,
      broker: {
        state,
        healthy,
        paused,
        fault,
      },
      counts,
      tasks: mappedTasks,
      warnings,
    };
  }

  const server = http.createServer(async (req, res) => {
    const boundPort = server.address() ? server.address().port : port;
    const isMutation = req.method !== 'GET' && req.method !== 'HEAD';
    if (!isAllowedHost(req, boundPort) || !isAllowedOrigin(req, boundPort, isMutation)) {
      sendJson(res, 403, { error: 'Forbidden host or origin.' });
      return;
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`);
    const p = url.pathname;

    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        sendStatic(res, path.join(PUBLIC_DIR, 'index.html'), '.html');
        return;
      }
      if (req.method === 'GET' && p === '/styles.css') {
        sendStatic(res, path.join(PUBLIC_DIR, 'styles.css'), '.css');
        return;
      }
      if (req.method === 'GET' && p === '/app.js') {
        sendStatic(res, path.join(PUBLIC_DIR, 'app.js'), '.js');
        return;
      }

      // Unauthenticated session-establishment endpoints under /api/*.
      if (p === '/api/auth/launcher-exchange') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' });
          return;
        }
        if (url.search) {
          sendJson(res, 400, { error: 'Launcher exchange credentials must not be passed in URL query strings.' });
          return;
        }
        const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
        if (secFetchSite !== 'same-origin') {
          sendJson(res, 403, { error: 'Forbidden fetch site.' });
          return;
        }
        try {
          await readJsonBody(req);
        } catch (bodyErr) {
          sendJson(res, bodyErr.statusCode || 400, { error: bodyErr.message || 'Invalid request body.' });
          return;
        }
        const exchange = auth.consumeLaunchArm();
        if (!exchange.ok) {
          sendJson(res, exchange.statusCode, { error: exchange.error });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            csrfToken: exchange.session.csrfToken,
            expiresAt: exchange.session.expiresAt,
          },
          { 'set-cookie': exchange.session.setCookieHeader }
        );
        return;
      }

      if (p === '/api/auth/request-bootstrap-dialog') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' });
          return;
        }
        if (url.search) {
          sendJson(res, 400, { error: 'Bootstrap dialog requests must not use query strings.' });
          return;
        }
        const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
        if (secFetchSite !== 'same-origin') {
          sendJson(res, 403, { error: 'Forbidden fetch site.' });
          return;
        }
        try {
          await readJsonBody(req);
        } catch (bodyErr) {
          sendJson(res, bodyErr.statusCode || 400, { error: bodyErr.message || 'Invalid request body.' });
          return;
        }
        const nowMs = Date.now();
        if (nowMs - lastBootstrapDialogRequestMs < 2000) {
          sendJson(res, 429, { error: 'Bootstrap dialog requested too recently. Wait a moment and retry.' });
          return;
        }
        lastBootstrapDialogRequestMs = nowMs;
        if (onBootstrapDialogRequest) {
          await onBootstrapDialogRequest({ pipePath: auth.bootstrapPipePath, port: boundPort });
        } else {
          process.stdout.write('GOVERNANCE_REQUEST_BOOTSTRAP_DIALOG\n');
        }
        sendJson(res, 200, { ok: true, requested: true });
        return;
      }

      if (p === '/api/auth/bootstrap') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' });
          return;
        }
        if (url.search) {
          sendJson(res, 400, { error: 'Bootstrap credentials must not be passed in URL query strings.' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (bodyErr) {
          sendJson(res, bodyErr.statusCode || 400, { error: bodyErr.message || 'Invalid request body.' });
          return;
        }
        const exchange = auth.exchangeBootstrapCode(body.code);
        if (!exchange.ok) {
          sendJson(res, exchange.statusCode, { error: exchange.error });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            csrfToken: exchange.session.csrfToken,
            expiresAt: exchange.session.expiresAt,
          },
          { 'set-cookie': exchange.session.setCookieHeader }
        );
        return;
      }

      // All other /api/* routes require a valid gov_session cookie.
      if (p.startsWith('/api/')) {
        const session = auth.verifySessionCookie(req.headers?.cookie);
        if (!session) {
          sendJson(res, 401, { error: 'Authentication required.' });
          return;
        }

        if (isMutation && !auth.verifyCsrfToken(session, req.headers?.['x-governance-csrf'])) {
          sendJson(res, 403, { error: 'Invalid or missing CSRF token.' });
          return;
        }

        if (req.method === 'GET' && p === '/api/session') {
          sendJson(res, 200, {
            authenticated: true,
            csrfToken: session.csrfToken,
            expiresAt: session.expiresAt,
          });
          return;
        }
        if (req.method === 'POST' && p === '/api/auth/logout') {
          auth.revokeSession(session);
          sendJson(res, 200, { ok: true }, { 'set-cookie': auth.formatClearSessionCookie() });
          return;
        }
        const forceRefresh = url.searchParams.get('forceRefresh') === '1';

        if (req.method === 'GET' && p === '/api/overview') {
          sendJson(res, 200, await fetchOverview({ forceRefresh }));
          return;
        }
        if (req.method === 'GET' && p === '/api/companion/summary') {
          sendJson(res, 200, await fetchCompanionSummary());
          return;
        }
        if (req.method === 'GET' && p === '/api/connections') {
          sendJson(res, 200, await fetchConnections());
          return;
        }
        if (req.method === 'GET' && p === '/api/tasks') {
          sendJson(res, 200, await fetchTasks());
          return;
        }
        if (req.method === 'GET' && p === '/api/events') {
          const sinceSeq = Number(url.searchParams.get('sinceSeq') || 0);
          const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)));
          sendJson(res, 200, await fetchEvents(sinceSeq, limit));
          return;
        }
        if (req.method === 'POST' && p === '/api/diagnostics/run') {
          sendJson(res, 200, await runReadOnlyDiagnostics());
          return;
        }
        if (req.method === 'GET' && p === '/api/broker/status') {
          sendJson(res, 200, await supervisor.getStatus({ forceRefresh }));
          return;
        }
        if (req.method === 'GET' && p === '/api/credentials/status') {
          sendJson(res, 200, await supervisor.getCredentialsStatus({ forceRefresh }));
          return;
        }
        if (req.method === 'GET' && p === '/api/edge/native-messaging/status') {
          sendJson(res, 200, await getEdgeNativeMessagingStatus({ forceRefresh }));
          return;
        }
        if (req.method === 'GET' && p === '/api/lifecycle/components') {
          sendJson(res, 200, await coordinator.getComponentsStatus({ forceRefresh }));
          return;
        }
        if (req.method === 'POST' && p === '/api/lifecycle/autostart') {
          try {
            await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          const autoRes = await coordinator.runAutostart();
          sendJson(res, autoRes.statusCode || (autoRes.ok ? 200 : 409), autoRes);
          return;
        }
        if (req.method === 'POST' && p === '/api/lifecycle/quit') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required to quit Governance.' });
            return;
          }
          if (quitInProgress) {
            sendJson(res, 200, {
              ok: true,
              quitting: true,
              alreadyInProgress: true,
              brokerStopped: false,
              message: 'Governance Owner Console shutdown already in progress. Governance Broker remains running.',
            });
            return;
          }
          quitInProgress = true;
          auth.revokeSession(session);

          let triggered = false;
          const runTeardown = async () => {
            if (triggered) return;
            triggered = true;
            try {
              if (typeof options.onQuitRequest === 'function') {
                await options.onQuitRequest({ port: boundPort });
              }
              await Promise.race([
                coordinator.waitForIdle(),
                new Promise((r) => setTimeout(r, quitIdleWaitMs)),
              ]);
              await auth.stopBootstrapPipe();
              await new Promise((resClose) => {
                const closeTimer = setTimeout(resClose, 1000);
                server.close(() => {
                  clearTimeout(closeTimer);
                  resClose();
                });
                if (typeof server.closeAllConnections === 'function') {
                  server.closeAllConnections();
                }
              });
            } catch {}
            if (exitOnQuit) {
              try { process.stdout.write('GOVERNANCE_QUIT_REQUESTED\n'); } catch {}
              process.exit(0);
            }
          };

          res.once('finish', () => { setImmediate(runTeardown); });
          setTimeout(runTeardown, 200);
          sendJson(
            res,
            200,
            {
              ok: true,
              quitting: true,
              brokerStopped: false,
              message: 'Governance Owner Console is shutting down. Governance Broker remains running.',
            },
            { 'set-cookie': auth.formatClearSessionCookie() }
          );
          return;
        }
        if (req.method === 'GET' && p === '/api/mcp/status') {
          const comp = await coordinator.getComponentsStatus();
          sendJson(res, 200, comp.components.mcp);
          return;
        }
        if (req.method === 'POST' && p === '/api/mcp/probe') {
          try {
            await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          const mcpRes = await coordinator.probeMcp({ clearPause: true });
          sendJson(res, mcpRes.statusCode || (mcpRes.ok ? 200 : 409), mcpRes);
          return;
        }
        if (req.method === 'POST' && p === '/api/mcp/stop') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required to pause MCP monitoring.' });
            return;
          }
          sendJson(res, 200, coordinator.pauseMcpMonitoring());
          return;
        }
        if (req.method === 'GET' && p === '/api/pet/status') {
          const [comp, creds, edgeNm] = await Promise.all([
            coordinator.getComponentsStatus({ forceRefresh }),
            supervisor.getCredentialsStatus({ forceRefresh }),
            getEdgeNativeMessagingStatus({ forceRefresh }),
          ]);
          const policy = typeof coordinator.getPetPolicySnapshot === 'function'
            ? coordinator.getPetPolicySnapshot()
            : {
                petEnabled: comp.components?.extension?.petEnabled ?? null,
                updatedAt: comp.components?.extension?.petPolicyUpdatedAt ?? null,
                authoritative: Boolean(comp.components?.extension?.petPolicyAuthoritative),
                error: comp.components?.extension?.petPolicyError ?? null,
              };
          sendJson(res, 200, {
            ok: true,
            checkedAt: comp.checkedAt,
            policy,
            credential: creds?.roles?.pet || null,
            nativeMessaging: edgeNm,
            extension: comp.components?.extension || null,
            extensionConnected: null,
          });
          return;
        }
        if (req.method === 'POST' && (p === '/api/pet/enable' || p === '/api/pet/disable')) {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required to change PET access policy.' });
            return;
          }
          const targetEnabled = p === '/api/pet/enable';
          const petRes = typeof coordinator.setPetEnabled === 'function'
            ? await coordinator.setPetEnabled(targetEnabled)
            : { ok: false, statusCode: 501, code: 'PET_POLICY_UNSUPPORTED', error: 'PET policy control unsupported.' };
          sendJson(res, petRes.statusCode || (petRes.ok ? 200 : 409), petRes);
          return;
        }
        if (req.method === 'GET' && p === '/api/browser-extensions/status') {
          const [comp, creds, edgeNm] = await Promise.all([
            coordinator.getComponentsStatus({ forceRefresh }),
            supervisor.getCredentialsStatus({ forceRefresh }),
            getEdgeNativeMessagingStatus({ forceRefresh }),
          ]);
          const policy = typeof coordinator.getExtensionPolicySnapshot === 'function'
            ? coordinator.getExtensionPolicySnapshot()
            : {
                browserExtensionEnabled: comp.components?.extension?.browserExtensionEnabled ?? null,
                updatedAt: comp.components?.extension?.extensionPolicyUpdatedAt ?? null,
                authoritative: Boolean(comp.components?.extension?.extensionPolicyAuthoritative),
                error: comp.components?.extension?.extensionPolicyError ?? null,
              };
          const browsers = await pairingStore.listBrowsersStatus({
            integrationEnabled: policy.browserExtensionEnabled,
          });
          const anyConnected = browsers.some((b) => b.connected === true);
          sendJson(res, 200, {
            ok: true,
            checkedAt: comp.checkedAt,
            policy,
            credential: creds?.roles?.extension || null,
            nativeMessaging: edgeNm,
            extension: comp.components?.extension || null,
            extensionConnected: anyConnected ? true : null,
            browsers,
          });
          return;
        }
        const browserActionMatch = /^\/api\/browser-extensions\/browsers\/([^/]+)\/(pair\/start|pair\/cancel|repair|forget)$/.exec(p);
        if (req.method === 'POST' && browserActionMatch) {
          const browserId = decodeURIComponent(browserActionMatch[1]);
          const action = browserActionMatch[2];
          if (!BROWSER_IDS.includes(browserId)) {
            sendJson(res, 400, { ok: false, code: 'INVALID_BROWSER_ID', error: 'Unsupported browser identifier.' });
            return;
          }
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required for browser pairing actions.' });
            return;
          }
          try {
            let result;
            if (action === 'pair/start') {
              result = await pairingStore.startPairing(browserId);
            } else if (action === 'pair/cancel') {
              result = await pairingStore.cancelPairing(browserId);
            } else if (action === 'repair') {
              result = await pairingStore.repairBrowser(browserId);
            } else {
              result = await pairingStore.forgetBrowser(browserId);
            }
            sendJson(res, 200, result);
          } catch (pairErr) {
            const statusCode = pairErr instanceof BrowserPairingError ? pairErr.statusCode : 500;
            sendJson(res, statusCode, {
              ok: false,
              code: (pairErr && pairErr.code) || 'PAIRING_ERROR',
              error: redactString((pairErr && pairErr.message) || 'Browser pairing action failed.'),
            });
          }
          return;
        }
        if (req.method === 'POST' && (p === '/api/browser-extensions/enable' || p === '/api/browser-extensions/disable')) {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required to change Browser Extension policy.' });
            return;
          }
          const targetEnabled = p === '/api/browser-extensions/enable';
          const extRes = typeof coordinator.setExtensionEnabled === 'function'
            ? await coordinator.setExtensionEnabled(targetEnabled)
            : { ok: false, statusCode: 501, code: 'EXTENSION_POLICY_UNSUPPORTED', error: 'Browser Extension policy control unsupported.' };
          sendJson(res, extRes.statusCode || (extRes.ok ? 200 : 409), extRes);
          return;
        }
        if (req.method === 'GET' && p === '/api/extension/status') {
          const comp = await coordinator.getComponentsStatus();
          sendJson(res, 200, comp.components.extension);
          return;
        }
        if (req.method === 'POST' && p === '/api/extension/probe') {
          try {
            await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          const extRes = await coordinator.probeExtension({ clearPause: true });
          sendJson(res, extRes.statusCode || (extRes.ok ? 200 : 409), extRes);
          return;
        }
        if (req.method === 'POST' && p === '/api/extension/stop') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          if (body.confirm !== true) {
            sendJson(res, 400, { error: 'Explicit confirm=true is required to pause Extension monitoring.' });
            return;
          }
          sendJson(res, 200, coordinator.pauseExtensionMonitoring());
          return;
        }
        if (
          req.method === 'POST' &&
          (
            p === '/api/broker/start' ||
            p === '/api/broker/stop' ||
            p === '/api/broker/restart' ||
            p === '/api/broker/adopt' ||
            p === '/api/broker/recover-stale-lock'
          )
        ) {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (bodyErr) {
            sendJson(res, bodyErr.statusCode || 400, { error: redactString(bodyErr.message || 'Invalid request body.') });
            return;
          }
          let result;
          if (p === '/api/broker/start') {
            result = await coordinator.runBrokerAction('start', () => supervisor.startBrokerProcess({ confirm: body.confirm }));
          } else if (p === '/api/broker/stop') {
            result = await coordinator.runBrokerAction('stop', () => supervisor.stopBrokerProcess({
              confirm: body.confirm,
              allowExternalStop: body.allowExternalStop === true,
              forceAfterTimeout: body.forceAfterTimeout === true,
            }));
          } else if (p === '/api/broker/restart') {
            result = await coordinator.runBrokerAction('restart', () => supervisor.restartBrokerProcess({ confirm: body.confirm }));
          } else if (p === '/api/broker/adopt') {
            result = await supervisor.adoptExternalBroker();
          } else {
            result = await supervisor.recoverStaleLock({ confirm: body.confirm });
          }
          sendJson(res, result.statusCode || (result.ok ? 200 : 400), result);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      sendJson(res, 500, { error: redactString(err ? err.message : 'Internal error') });
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, async () => {
        const actualPort = server.address().port;
        try {
          const bootstrapPipePath = await auth.startBootstrapPipe();
          if (autoStartOnLaunch) {
            // Non-blocking Auto-start All so HTTP readiness and launcher handshake remain immediate.
            void coordinator.runAutostart().catch(() => {});
          }
          resolve({
            host,
            port: actualPort,
            url: `http://${host}:${actualPort}`,
            bootstrapPipePath,
            auth,
            supervisor,
            coordinator,
            close: async () => {
              await coordinator.waitForIdle();
              await auth.stopBootstrapPipe();
              await new Promise((resClose) => server.close(() => resClose()));
            },
          });
        } catch (pipeErr) {
          server.close(() => reject(pipeErr));
        }
      });
    });
  }

  return { server, auth, supervisor, coordinator, start };
}

if (require.main === module) {
  const instance = createOwnerConsoleServer({ exitOnQuit: true });
  instance.start().then((info) => {
    console.log(`Owner Console listening on ${info.url} (Broker target: http://127.0.0.1:${process.env.BROKER_PORT || 5761}; pipe: ${info.bootstrapPipePath})`);
  }).catch((err) => {
    console.error('Failed to start Owner Console:', err.message);
    process.exit(1);
  });
}

module.exports = { createOwnerConsoleServer };

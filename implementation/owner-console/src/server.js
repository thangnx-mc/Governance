// Local-first Owner Console HTTP server + read-only BFF (127.0.0.1:5762).
// Zero external dependencies; preserves Broker origin/auth boundaries.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createBrokerClient } = require('./broker-client');
const { sanitizeTask, sanitizeEvent, sanitizeSubscription, redactString } = require('./sanitize');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
});

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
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
  const port = Number.isInteger(options.port) ? options.port : Number(process.env.OWNER_CONSOLE_PORT || 5762);
  const staleThresholdMs = Number.isInteger(options.staleThresholdMs) ? options.staleThresholdMs : 15000;
  const client = options.brokerClient || createBrokerClient(options);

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

  function isAllowedOrigin(req, boundPort) {
    const origin = req.headers?.origin;
    if (origin === undefined) return true;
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

  async function fetchOverview() {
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
    if (!client.hasTokenConfigured()) {
      warnings.push('BROKER_OWNER_TOKEN is not set in Owner Console environment; authenticated Broker endpoints will return 401.');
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

  const server = http.createServer(async (req, res) => {
    const boundPort = server.address() ? server.address().port : port;
    if (!isAllowedHost(req, boundPort) || !isAllowedOrigin(req, boundPort)) {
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

      if (req.method === 'GET' && p === '/api/overview') {
        sendJson(res, 200, await fetchOverview());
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

      sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      sendJson(res, 500, { error: redactString(err ? err.message : 'Internal error') });
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        const actualPort = server.address().port;
        resolve({
          host,
          port: actualPort,
          url: `http://${host}:${actualPort}`,
          close: () => new Promise((resClose) => server.close(() => resClose())),
        });
      });
    });
  }

  return { server, start };
}

if (require.main === module) {
  const instance = createOwnerConsoleServer();
  instance.start().then((info) => {
    console.log(`Owner Console listening on ${info.url} (Broker target: http://127.0.0.1:${process.env.BROKER_PORT || 5761})`);
  }).catch((err) => {
    console.error('Failed to start Owner Console:', err.message);
    process.exit(1);
  });
}

module.exports = { createOwnerConsoleServer };

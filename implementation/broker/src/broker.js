// Loopback-only authenticated Phase 1 Broker HTTP server (127.0.0.1:5761).
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');

const { createStore, StoreError } = require('./store');
const { createWebhookDispatcher } = require('./webhook');

const MAX_BODY_BYTES = 64 * 1024;

const ROLE_TO_CONSUMER_ID = Object.freeze({
  pet: 'pet',
  worker: 'orch',
  owner: 'owner',
});

function decodePathParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new StoreError(400, 'Invalid URI encoding.');
  }
}

function timingSafeEqual(left, right) {
  if (!left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let text = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      size += Buffer.byteLength(chunk, 'utf8');
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        text = '';
        if (size > MAX_BODY_BYTES * 4) {
          req.destroy();
        }
        return;
      }
      text += chunk;
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new StoreError(413, 'Request body exceeds 64 KB limit.'));
        return;
      }
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new StoreError(400, 'Request body must be a JSON object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new StoreError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', (err) => reject(new StoreError(400, err.message)));
  });
}

function sendJson(res, statusCode, value) {
  const body = JSON.stringify(value);
  res.writeHead(statusCode, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function startBroker(options = {}) {
  const port = Number.isInteger(options.port) ? options.port : Number(process.env.BROKER_PORT || 5761);
  const stateDir = options.stateDir || process.env.BROKER_STATE_DIR || path.resolve(__dirname, '..', 'state');
  const token = typeof options.token === 'string' ? options.token.trim() : (process.env.BROKER_API_TOKEN || '').trim();
  const ownerToken = typeof options.ownerToken === 'string' ? options.ownerToken.trim() : (process.env.BROKER_OWNER_TOKEN || '').trim();
  const petRaw = options.petToken !== undefined ? options.petToken : process.env.BROKER_PET_TOKEN;
  const petToken = typeof petRaw === 'string' ? petRaw.trim() : '';
  const terminationVerifier = typeof options.terminationVerifier === 'function' ? options.terminationVerifier : null;

  if (!token) {
    throw new Error('BROKER_API_TOKEN (worker token) is required.');
  }
  if (!ownerToken) {
    throw new Error('BROKER_OWNER_TOKEN (owner token) is required.');
  }
  if (petRaw !== undefined && !petToken) {
    throw new Error('BROKER_PET_TOKEN cannot be empty when configured.');
  }
  if (timingSafeEqual(ownerToken, token)) {
    throw new Error('BROKER_OWNER_TOKEN must be distinct from BROKER_API_TOKEN.');
  }
  if (petToken && (timingSafeEqual(petToken, token) || timingSafeEqual(petToken, ownerToken))) {
    throw new Error('BROKER_PET_TOKEN must be distinct from BROKER_API_TOKEN and BROKER_OWNER_TOKEN.');
  }

  const store = createStore(stateDir, options);
  const dispatcher = createWebhookDispatcher(store, options);

  function isAllowedHost(req) {
    const host = typeof req.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  // Returns 'owner' | 'worker' | 'pet' | null.
  function authenticateRole(req) {
    const header = req.headers?.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header) : null;
    const presented = match ? match[1].trim() : '';
    if (!presented) return null;
    if (timingSafeEqual(presented, ownerToken)) return 'owner';
    if (timingSafeEqual(presented, token)) return 'worker';
    if (petToken && timingSafeEqual(presented, petToken)) return 'pet';
    return null;
  }

  async function handleRequest(req, res) {
    if (!isAllowedHost(req) || req.headers?.origin !== undefined) {
      sendJson(res, 403, { error: 'Forbidden host or origin.' });
      return;
    }

    const role = authenticateRole(req);
    if (!role) {
      sendJson(res, 401, { error: 'Unauthorized.' });
      return;
    }

    function requireRoles(...allowedRoles) {
      if (!allowedRoles.includes(role)) {
        throw new StoreError(403, 'Forbidden for role.');
      }
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const p = url.pathname;

    try {
      if (req.method === 'GET' && p === '/health') {
        requireRoles('owner', 'worker', 'pet');
        const s = store.getState();
        sendJson(res, 200, { ok: true, paused: s.paused, count: s.count });
        return;
      }

      if (req.method === 'GET' && p === '/tasks/next') {
        requireRoles('worker', 'owner');
        const task = store.pullNextTask();
        sendJson(res, 200, { task });
        return;
      }

      if (req.method === 'GET' && p === '/tasks') {
        requireRoles('owner', 'worker', 'pet');
        sendJson(res, 200, store.getState());
        return;
      }

      if (req.method === 'GET' && p === '/events') {
        requireRoles('owner', 'worker', 'pet');
        const rawSince = url.searchParams.get('sinceSeq');
        const rawLimit = url.searchParams.get('limit');
        const sinceSeq = rawSince === null ? 0 : (/^\d+$/.test(rawSince) ? Number(rawSince) : -1);
        const limit = rawLimit === null ? 100 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : -1);
        sendJson(res, 200, store.getEvents(sinceSeq, limit));
        return;
      }

      if (req.method === 'GET' && p === '/subscriptions') {
        requireRoles('owner');
        sendJson(res, 200, { subscriptions: store.listSubscriptions() });
        return;
      }

      if (req.method === 'GET' && /^\/subscriptions\/[^/]+$/.test(p)) {
        requireRoles('owner');
        const subId = decodePathParam(p.slice('/subscriptions/'.length));
        sendJson(res, 200, { subscription: store.getSubscription(subId) });
        return;
      }

      if (req.method === 'GET' && /^\/tasks\/[^/]+$/.test(p)) {
        requireRoles('owner', 'worker', 'pet');
        const id = decodePathParam(p.slice('/tasks/'.length));
        sendJson(res, 200, { task: store.getState(id) });
        return;
      }

      const body = req.method === 'POST' ? await readBody(req) : {};

      if (req.method === 'POST' && p === '/tasks') {
        requireRoles('owner');
        const task = store.createTask(body);
        sendJson(res, 201, { task });
        return;
      }

      if (req.method === 'POST' && p === '/subscriptions') {
        requireRoles('owner');
        const subscription = store.registerSubscription(body);
        sendJson(res, 201, { subscription });
        return;
      }

      const sm = /^\/subscriptions\/([^/]+)\/transition$/.exec(p);
      if (req.method === 'POST' && sm) {
        requireRoles('owner');
        const subId = decodePathParam(sm[1]);
        const subscription = store.transitionSubscription(subId, body.targetState, body.reason);
        sendJson(res, 200, { subscription });
        return;
      }

      const um = /^\/subscriptions\/([^/]+)\/unpin$/.exec(p);
      if (req.method === 'POST' && um) {
        requireRoles('owner');
        const subId = decodePathParam(um[1]);
        const result = store.unpinSubscription(subId, {
          finalState: body.finalState,
          reason: body.reason,
          actorId: 'owner',
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/pause') {
        requireRoles('owner');
        const paused = store.setPaused(body.paused);
        sendJson(res, 200, { paused });
        return;
      }

      const cm = /^\/consumers\/([^/]+)\/(ack|resync)$/.exec(p);
      if (req.method === 'POST' && cm) {
        requireRoles('owner', 'worker', 'pet');
        const consumerId = decodePathParam(cm[1]);
        const authorizedConsumerId = ROLE_TO_CONSUMER_ID[role];
        // Bind consumer cursor mutation strictly to the server-authenticated role's consumer identity.
        if (!authorizedConsumerId || consumerId !== authorizedConsumerId) {
          throw new StoreError(403, `Consumer identity mismatch: role '${role}' cannot modify '${consumerId}'.`);
        }
        if (cm[2] === 'ack') {
          const out = store.ackConsumer(consumerId, body.ackSeq, body.expectedPrevSeq);
          sendJson(res, 200, { ok: true, ...out });
        } else {
          const out = store.resyncConsumer(consumerId, body.snapshotSeq);
          sendJson(res, 200, { ok: true, ...out });
        }
        return;
      }

      const m = /^\/tasks\/([^/]+)\/(approve|abort|heartbeat|result|cancel|cancel-ack|cancel-confirm|ack-failure)$/.exec(p);
      if (req.method === 'POST' && m) {
        const id = decodePathParam(m[1]);
        const action = m[2];
        let task;
        if (action === 'approve') {
          requireRoles('owner');
          task = store.approveTask(id);
        } else if (action === 'abort') {
          requireRoles('owner');
          task = store.abortTask(id, body.targetState);
        } else if (action === 'heartbeat') {
          requireRoles('worker', 'owner');
          task = store.heartbeat(id, body.executionGen);
        } else if (action === 'result') {
          requireRoles('worker', 'owner');
          task = store.reportResult(id, body.executionGen, body.summary);
        } else if (action === 'cancel') {
          requireRoles('owner');
          task = store.requestCancel(id);
        } else if (action === 'cancel-ack') {
          requireRoles('worker', 'owner');
          task = store.ackCancel(id, body.executionGen);
        } else if (action === 'ack-failure') {
          requireRoles('owner');
          const out = store.ackFailure(id, body.executionGen, 'owner', body.reason);
          sendJson(res, 200, { ok: true, ...out });
          return;
        } else if (action === 'cancel-confirm') {
          requireRoles('worker', 'owner');
          if (!terminationVerifier) {
            throw new StoreError(409, 'Independent termination verifier is unavailable; task remains non-terminal.');
          }
          const preCheck = store.getState(id);
          if (preCheck.state !== store.STATES.CANCELLING || preCheck.executionGen !== body.executionGen) {
            throw new StoreError(409, `Cannot confirm cancel (state=${preCheck.state}, expectedGen=${preCheck.executionGen}).`);
          }
          // Invoke trusted internal verifier; ignore caller-supplied body.evidence completely.
          const verifierResult = await terminationVerifier({
            taskId: preCheck.id,
            executionGen: preCheck.executionGen,
            requestId: preCheck.requestId,
          });
          // Re-check state & executionGen synchronously inside store.confirmCancel before committing.
          task = store.confirmCancel(id, preCheck.executionGen, verifierResult);
        }
        sendJson(res, 200, { task });
        return;
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      if (err instanceof StoreError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: 'Internal error.' });
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => sendJson(res, 500, { error: 'Internal error.' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      store.writeLog('broker_started', `port=${port}`);
      if (options.autoDispatchWebhooks === true) {
        dispatcher.start(options.webhookPollIntervalMs || 250);
      }
      resolve({
        port,
        token,
        store,
        dispatcher,
        close: () => new Promise((resClose) => {
          dispatcher.stop();
          store.writeLog('broker_stopped');
          server.close(() => resClose());
        }),
      });
    });
  });
}

if (require.main === module) {
  startBroker()
    .then((b) => {
      process.stderr.write(`Broker listening on http://127.0.0.1:${b.port}\n`);
      const shutdown = () => b.close().then(() => process.exit(0));
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      process.stderr.write(`Broker failed: ${err.message}\n`);
      process.exit(1);
    });
}

module.exports = { startBroker, MAX_BODY_BYTES };

// Loopback-only authenticated Phase 1 Broker HTTP server (127.0.0.1:5761).
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createStore, StoreError } = require('./store');
const { createWebhookDispatcher } = require('./webhook');

const MAX_BODY_BYTES = 64 * 1024;
const LOCK_FILENAME = '.broker.lock';

function releaseLockIfOwned(lockPath, ownerToken) {
  try {
    if (!fs.existsSync(lockPath)) return false;
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.ownerToken !== 'string' ||
      !timingSafeEqual(parsed.ownerToken, ownerToken)
    ) {
      return false;
    }
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
}

function acquireStateLock(stateDir, options = {}) {
  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, LOCK_FILENAME);
  const ownerToken = crypto.randomBytes(16).toString('hex');
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx');
  } catch {
    throw new Error(`STATE_DIR_LOCKED: ${LOCK_FILENAME} already exists or cannot be acquired exclusively; failing closed.`);
  }
  try {
    if (options.simulateCrashDuringLockWrite === true) {
      fs.closeSync(fd);
      fd = null;
      throw new Error('SIMULATED_CRASH_DURING_LOCK_WRITE');
    }
    const meta = JSON.stringify({
      lockVersion: 1,
      pid: process.pid,
      hostId: os.hostname(),
      startedAt: new Date().toISOString(),
      ownerToken,
    }, null, 2) + '\n';
    fs.writeFileSync(fd, meta, 'utf8');
    fs.closeSync(fd);
    fd = null;
    return { lockPath, ownerToken };
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    releaseLockIfOwned(lockPath, ownerToken);
    throw err;
  }
}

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
  const extensionRaw = options.extensionToken !== undefined ? options.extensionToken : process.env.BROKER_EXTENSION_TOKEN;
  const extensionToken = typeof extensionRaw === 'string' ? extensionRaw.trim() : '';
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
  if (extensionRaw !== undefined && !extensionToken) {
    throw new Error('BROKER_EXTENSION_TOKEN cannot be empty when configured.');
  }
  if (timingSafeEqual(ownerToken, token)) {
    throw new Error('BROKER_OWNER_TOKEN must be distinct from BROKER_API_TOKEN.');
  }
  if (petToken && (timingSafeEqual(petToken, token) || timingSafeEqual(petToken, ownerToken))) {
    throw new Error('BROKER_PET_TOKEN must be distinct from BROKER_API_TOKEN and BROKER_OWNER_TOKEN.');
  }
  if (
    extensionToken &&
    (timingSafeEqual(extensionToken, token) ||
      timingSafeEqual(extensionToken, ownerToken) ||
      (petToken && timingSafeEqual(extensionToken, petToken)))
  ) {
    throw new Error('BROKER_EXTENSION_TOKEN must be distinct from all other role tokens.');
  }

  const lock = acquireStateLock(stateDir, options);
  let store;
  let dispatcher;
  try {
    store = createStore(stateDir, options);
    dispatcher = createWebhookDispatcher(store, options);
  } catch (err) {
    releaseLockIfOwned(lock.lockPath, lock.ownerToken);
    throw err;
  }

  function isAllowedHost(req) {
    const host = typeof req.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  // Returns 'owner' | 'worker' | 'pet' | 'extension' | null.
  function authenticateRole(req) {
    const header = req.headers?.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header) : null;
    const presented = match ? match[1].trim() : '';
    if (!presented) return null;
    if (timingSafeEqual(presented, ownerToken)) return 'owner';
    if (timingSafeEqual(presented, token)) return 'worker';
    if (petToken && timingSafeEqual(presented, petToken)) return 'pet';
    if (extensionToken && timingSafeEqual(presented, extensionToken)) return 'extension';
    return null;
  }

  let isShuttingDown = false;
  let closePromise = null;

  async function shutdownGracefully(reason = 'close', graceTimeoutMs = 3000) {
    if (closePromise) return closePromise;
    isShuttingDown = true;
    closePromise = (async () => {
      await dispatcher.stop();
      await new Promise((resClose) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
          resClose();
        }, graceTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();

        server.close(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resClose();
        });
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
      store.writeLog('broker_stopped', `reason=${reason}`);
      releaseLockIfOwned(lock.lockPath, lock.ownerToken);
    })();
    return closePromise;
  }

  async function handleRequest(req, res) {
    if (!isAllowedHost(req) || req.headers?.origin !== undefined) {
      sendJson(res, 403, { error: 'Forbidden host or origin.' });
      return;
    }

    if (isShuttingDown) {
      sendJson(res, 503, { error: 'Broker is shutting down.' });
      return;
    }

    const role = authenticateRole(req);
    if (!role) {
      sendJson(res, 401, { error: 'Unauthorized.' });
      return;
    }

    if (role === 'pet' && !store.isPetEnabled()) {
      sendJson(res, 403, { error: 'PET access is disabled by Owner policy.', code: 'PET_DISABLED' });
      return;
    }

    if (role === 'extension' && !store.isExtensionEnabled()) {
      sendJson(res, 403, { error: 'Browser Extension integration is disabled by Owner policy.', code: 'EXTENSION_DISABLED' });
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
        requireRoles('owner', 'worker', 'pet', 'extension');
        const s = store.getState();
        sendJson(res, 200, {
          ok: true,
          paused: s.paused,
          count: s.count,
          petEnabled: store.isPetEnabled(),
          browserExtensionEnabled: store.isExtensionEnabled(),
        });
        return;
      }

      function handleClaimNextTask() {
        requireRoles('worker', 'owner');
        const task = store.pullNextTask();
        const paused = Boolean(store.getState().paused);
        sendJson(res, 200, { task, paused });
      }

      // Deprecated alias for state-mutating task claim; POST /tasks/next is canonical.
      if (req.method === 'GET' && p === '/tasks/next') {
        res.setHeader('Deprecation', 'true');
        handleClaimNextTask();
        return;
      }

      if (req.method === 'GET' && p === '/tasks') {
        requireRoles('owner', 'worker', 'pet', 'extension');
        sendJson(res, 200, store.getState());
        return;
      }

      if (req.method === 'GET' && p === '/events') {
        requireRoles('owner', 'worker', 'pet', 'extension');
        const rawSince = url.searchParams.get('sinceSeq');
        const rawLimit = url.searchParams.get('limit');
        const sinceSeq = rawSince === null ? 0 : (/^\d+$/.test(rawSince) ? Number(rawSince) : -1);
        const limit = rawLimit === null ? 100 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : -1);
        sendJson(res, 200, store.getEvents(sinceSeq, limit));
        return;
      }

      if (req.method === 'GET' && p === '/policy/pet') {
        requireRoles('owner');
        sendJson(res, 200, { ok: true, ...store.getPetPolicy() });
        return;
      }

      if (req.method === 'GET' && p === '/policy/extension') {
        requireRoles('owner');
        sendJson(res, 200, { ok: true, ...store.getExtensionPolicy() });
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
        requireRoles('owner', 'worker', 'pet', 'extension');
        const id = decodePathParam(p.slice('/tasks/'.length));
        sendJson(res, 200, { task: store.getState(id) });
        return;
      }

      const body = req.method === 'POST' ? await readBody(req) : {};

      if (req.method === 'POST' && p === '/shutdown') {
        requireRoles('owner');
        if (isShuttingDown) {
          sendJson(res, 409, { error: 'Broker is already shutting down.' });
          return;
        }
        isShuttingDown = true;
        const graceMs = Number.isInteger(options.shutdownGraceMs) && options.shutdownGraceMs > 0
          ? options.shutdownGraceMs
          : 3000;
        res.once('finish', () => {
          shutdownGracefully('http_shutdown', graceMs)
            .then(() => {
              if (typeof options.onShutdown === 'function') {
                options.onShutdown();
              }
            })
            .catch(() => {});
        });
        sendJson(res, 200, {
          ok: true,
          shuttingDown: true,
          pid: process.pid,
          port,
        });
        return;
      }

      if (req.method === 'POST' && p === '/tasks/next') {
        handleClaimNextTask();
        return;
      }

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

      if (req.method === 'POST' && p === '/events/subscribe') {
        requireRoles('owner', 'worker');
        const sub = store.subscribeMcpEvents(body);
        if (options.verifyOnSubscribe === false) {
          sendJson(res, 201, { subscription: sub });
          return;
        }
        const verifyResult = await dispatcher.verifyCallbackSubscription(sub.subscriptionId);
        if (!verifyResult.ok) {
          const status = verifyResult.reason === 'VERIFICATION_SSRF_BLOCKED' ? 400 : 502;
          sendJson(res, status, {
            error: `CallbackEndpointError: ${verifyResult.reason}`,
            rpcCode: -32015,
            data: { reason: verifyResult.reason },
            subscription: verifyResult.subscription,
          });
          return;
        }
        sendJson(res, 201, { subscription: verifyResult.subscription });
        return;
      }

      if (req.method === 'POST' && p === '/events/unsubscribe') {
        requireRoles('owner', 'worker');
        store.unsubscribeMcpEvents(body.subscriptionId);
        sendJson(res, 200, {});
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

      if (req.method === 'POST' && p === '/policy/pet') {
        requireRoles('owner');
        if (typeof body.enabled !== 'boolean') {
          throw new StoreError(400, 'enabled must be a boolean.');
        }
        const policy = store.setPetPolicy(body.enabled, 'owner');
        sendJson(res, 200, { ok: true, ...policy });
        return;
      }

      if (req.method === 'POST' && p === '/policy/extension') {
        requireRoles('owner');
        if (typeof body.enabled !== 'boolean') {
          throw new StoreError(400, 'enabled must be a boolean.');
        }
        const policy = store.setExtensionPolicy(body.enabled, 'owner');
        sendJson(res, 200, { ok: true, ...policy });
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

      const m = /^\/tasks\/([^/]+)\/(approve|abort|heartbeat|result|fail|cancel|cancel-ack|cancel-confirm|ack-failure)$/.exec(p);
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
        } else if (action === 'fail') {
          requireRoles('worker', 'owner');
          task = store.failTask(id, body.executionGen, body.reason, {
            reportedBy: role,
            errorCode: body.errorCode,
            exitCode: body.exitCode,
          });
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
        sendJson(res, err.statusCode, {
          error: err.message,
          ...(err.rpcCode !== undefined ? { rpcCode: err.rpcCode } : {}),
          ...(err.data !== undefined ? { data: err.data } : {}),
        });
        return;
      }
      sendJson(res, 500, { error: 'Internal error.' });
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => sendJson(res, 500, { error: 'Internal error.' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      releaseLockIfOwned(lock.lockPath, lock.ownerToken);
      reject(err);
    });
    server.listen(port, '127.0.0.1', () => {
      try {
        store.writeLog('broker_started', `port=${port}`);
        if (options.autoDispatchWebhooks === true) {
          dispatcher.start(options.webhookPollIntervalMs || 250);
        }
        resolve({
          port,
          token,
          store,
          dispatcher,
          lockPath: lock.lockPath,
          ownerToken: lock.ownerToken,
          close: () => shutdownGracefully('close', Number.isInteger(options.shutdownGraceMs) ? options.shutdownGraceMs : 3000),
        });
      } catch (startErr) {
        server.close(() => {
          releaseLockIfOwned(lock.lockPath, lock.ownerToken);
          reject(startErr);
        });
      }
    });
  });
}

if (require.main === module) {
  startBroker({
    onShutdown: () => process.exit(0),
  })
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

module.exports = { startBroker, MAX_BODY_BYTES, acquireStateLock, releaseLockIfOwned, LOCK_FILENAME };

// Outbound webhook dispatcher (Standard Webhooks HMAC-SHA256) with socket-level SSRF protection.
const crypto = require('node:crypto');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const MAX_RETRIES = 8;
const OFFLINE_EXPIRATION_MS = 72 * 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 60000;

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt, baseStr, maskBits) {
  const base = ipv4ToInt(baseStr);
  if (ipInt === null || base === null) return false;
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (base & mask);
}

function normalizeIp(ip) {
  if (typeof ip !== 'string') return '';
  const trimmed = ip.trim();
  const zoneIdx = trimmed.indexOf('%');
  const noZone = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed;
  if (noZone.toLowerCase().startsWith('::ffff:')) {
    const v4 = noZone.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  return noZone;
}

function isLoopbackIp(ip) {
  const norm = normalizeIp(ip);
  if (net.isIPv4(norm)) {
    return inCidr4(ipv4ToInt(norm), '127.0.0.0', 8);
  }
  if (net.isIPv6(norm)) {
    return norm === '::1' || norm === '0:0:0:0:0:0:0:1';
  }
  return false;
}

function isProhibitedIp(ip) {
  const norm = normalizeIp(ip);
  const kind = net.isIP(norm);
  if (kind === 4) {
    const n = ipv4ToInt(norm);
    return (
      inCidr4(n, '0.0.0.0', 8) ||
      inCidr4(n, '10.0.0.0', 8) ||
      inCidr4(n, '100.64.0.0', 10) ||
      inCidr4(n, '127.0.0.0', 8) ||
      inCidr4(n, '169.254.0.0', 16) ||
      inCidr4(n, '172.16.0.0', 12) ||
      inCidr4(n, '192.0.0.0', 24) ||
      inCidr4(n, '192.0.2.0', 24) ||
      inCidr4(n, '192.168.0.0', 16) ||
      inCidr4(n, '198.18.0.0', 15) ||
      inCidr4(n, '198.51.100.0', 24) ||
      inCidr4(n, '203.0.113.0', 24) ||
      inCidr4(n, '224.0.0.0', 4) ||
      inCidr4(n, '240.0.0.0', 4)
    );
  }
  if (kind === 6) {
    const lower = norm.toLowerCase();
    if (lower === '::' || lower === '::1' || lower === '0:0:0:0:0:0:0:0' || lower === '0:0:0:0:0:0:0:1') {
      return true;
    }
    if (lower.startsWith('fe80:') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) {
      return true; // fc00::/7 ULA
    }
    if (lower.startsWith('ff')) {
      return true; // ff00::/8 multicast
    }
    if (lower.startsWith('100::') || lower.startsWith('2001:db8:')) {
      return true;
    }
    return false;
  }
  return true; // Fail closed on unrecognized IP
}

function isAllowedDestinationIp(ip, allowLoopbackMockCallbacksForTest) {
  if (!ip || net.isIP(normalizeIp(ip)) === 0) return false;
  if (allowLoopbackMockCallbacksForTest && isLoopbackIp(ip)) return true;
  return !isProhibitedIp(ip);
}

function signWebhookPayload(secret, webhookId, timestampSec, bodyString) {
  const key = typeof secret === 'string' && secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(String(secret || ''), 'utf8');
  const signedContent = `${webhookId}.${timestampSec}.${bodyString}`;
  const sig = crypto.createHmac('sha256', key).update(signedContent, 'utf8').digest('base64');
  return `v1,${sig}`;
}

function createWebhookDispatcher(store, options = {}) {
  const allowLoopbackMockCallbacksForTest = options.allowLoopbackMockCallbacksForTest === true;
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 1 ? options.maxRetries : MAX_RETRIES;
  const requestTimeoutMs = Number.isInteger(options.requestTimeoutMs) && options.requestTimeoutMs > 0
    ? options.requestTimeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
  const baseBackoffMs = Number.isInteger(options.baseBackoffMs) && options.baseBackoffMs >= 0
    ? options.baseBackoffMs
    : DEFAULT_BASE_BACKOFF_MS;
  const maxBackoffMs = Number.isInteger(options.maxBackoffMs) && options.maxBackoffMs >= 0
    ? options.maxBackoffMs
    : DEFAULT_MAX_BACKOFF_MS;
  const dnsLookup = typeof options.dnsLookup === 'function'
    ? options.dnsLookup
    : (hostname, opts) => dns.promises.lookup(hostname, opts);
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const customHttpRequest = typeof options.httpRequestFn === 'function' ? options.httpRequestFn : null;

  const retryState = new Map(); // subscriptionId -> { seq, attempts, nextAttemptAt }
  let timer = null;

  async function resolvePinnedAddress(parsedUrl) {
    const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '');
    const isMockLoopbackHost = allowLoopbackMockCallbacksForTest &&
      (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1');

    if (parsedUrl.username || parsedUrl.password) {
      throw new Error('SSRF_BLOCKED: embedded credentials prohibited in callbackUrl');
    }
    if (parsedUrl.protocol !== 'https:' && !(isMockLoopbackHost && parsedUrl.protocol === 'http:')) {
      throw new Error('SSRF_BLOCKED: callbackUrl must use https://');
    }

    if (net.isIP(hostname) !== 0) {
      if (!isAllowedDestinationIp(hostname, isMockLoopbackHost)) {
        throw new Error(`SSRF_BLOCKED: prohibited destination IP ${hostname}`);
      }
      return { ip: normalizeIp(hostname), family: net.isIP(normalizeIp(hostname)) };
    }

    let records;
    try {
      records = await dnsLookup(hostname, { all: true });
    } catch (err) {
      throw new Error(`SSRF_BLOCKED: DNS resolution failed (${err.message})`);
    }
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('SSRF_BLOCKED: DNS returned no addresses');
    }
    for (const rec of records) {
      if (!rec || !rec.address || !isAllowedDestinationIp(rec.address, isMockLoopbackHost)) {
        throw new Error(`SSRF_BLOCKED: DNS resolved to prohibited IP ${rec && rec.address}`);
      }
    }
    const chosen = records[0];
    const norm = normalizeIp(chosen.address);
    return { ip: norm, family: net.isIP(norm) || chosen.family || 4 };
  }

  async function postEvent(sub, evt) {
    const parsedUrl = new URL(sub.callbackUrl);
    const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '');
    const isMockLoopbackHost = allowLoopbackMockCallbacksForTest &&
      (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1');

    const pinned = await resolvePinnedAddress(parsedUrl);
    const bodyString = JSON.stringify(evt);
    const webhookId = evt.eventId;
    const timestampSec = Math.floor(nowFn() / 1000).toString();
    const signature = signWebhookPayload(sub.secret, webhookId, timestampSec, bodyString);

    const headers = {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(bodyString, 'utf8'),
      'webhook-id': webhookId,
      'webhook-timestamp': timestampSec,
      'webhook-signature': signature,
    };

    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const requestFn = customHttpRequest || ((opts, cb) => transport.request(opts, cb));

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, result) => {
        if (settled) return;
        settled = true;
        rejectOrResolve(err, result);
      };
      const rejectOrResolve = (err, result) => {
        if (err) reject(err);
        else resolve(result);
      };

      const reqOpts = {
        protocol: parsedUrl.protocol,
        hostname,
        port: parsedUrl.port ? Number(parsedUrl.port) : (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'POST',
        headers,
        agent: false,
        lookup: (_host, _opts, cb) => cb(null, pinned.ip, pinned.family),
      };

      const req = requestFn(reqOpts, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400) {
            done(Object.assign(new Error(`SSRF_BLOCKED: redirect ${status} prohibited`), { ssrfBlocked: true }));
            return;
          }
          done(null, { statusCode: status, headers: res.headers || {} });
        });
      });

      req.setTimeout(requestTimeoutMs, () => {
        req.destroy(Object.assign(new Error('WEBHOOK_TIMEOUT'), { isTimeout: true }));
      });

      req.on('error', (err) => {
        done(err);
      });

      let bodySent = false;
      const verifySocketAndSend = (socket) => {
        const remote = socket.remoteAddress;
        if (!remote || !isAllowedDestinationIp(remote, isMockLoopbackHost)) {
          const err = Object.assign(
            new Error(`SSRF_BLOCKED: connected socket IP ${remote || 'unknown'} prohibited`),
            { ssrfBlocked: true }
          );
          socket.destroy(err);
          done(err);
          return;
        }
        if (normalizeIp(remote) !== pinned.ip) {
          const err = Object.assign(
            new Error(`SSRF_BLOCKED: connected IP ${remote} does not match pinned IP ${pinned.ip}`),
            { ssrfBlocked: true }
          );
          socket.destroy(err);
          done(err);
          return;
        }
        if (!bodySent) {
          bodySent = true;
          req.end(bodyString);
        }
      };

      req.on('socket', (socket) => {
        if (!socket.connecting && socket.remoteAddress) {
          verifySocketAndSend(socket);
        } else {
          socket.once('connect', () => verifySocketAndSend(socket));
        }
      });
    });
  }

  function computeBackoffMs(attempt, retryAfterHeader) {
    if (retryAfterHeader !== undefined) {
      const secs = Number(retryAfterHeader);
      if (Number.isFinite(secs) && secs >= 0) {
        return Math.min(secs * 1000, maxBackoffMs);
      }
    }
    if (baseBackoffMs === 0) return 0;
    return Math.min(baseBackoffMs * Math.pow(2, attempt - 1), maxBackoffMs);
  }

  function handleRetryableFailure(sub, seq, reason, retryAfterHeader) {
    const prev = retryState.get(sub.subscriptionId);
    const attempts = prev && prev.seq === seq ? prev.attempts + 1 : 1;
    if (attempts >= maxRetries) {
      retryState.delete(sub.subscriptionId);
      if (sub.state === store.SUBSCRIPTION_STATES.ACTIVE) {
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.OFFLINE, reason);
      }
      store.writeLog('webhook_offline', `subscriptionId=${sub.subscriptionId} seq=${seq} attempts=${attempts} reason=${reason}`);
      return { outcome: 'OFFLINE', attempts };
    }
    const delayMs = computeBackoffMs(attempts, retryAfterHeader);
    retryState.set(sub.subscriptionId, { seq, attempts, nextAttemptAt: nowFn() + delayMs });
    store.writeLog('webhook_retry_scheduled', `subscriptionId=${sub.subscriptionId} seq=${seq} attempt=${attempts} delayMs=${delayMs} reason=${reason}`);
    return { outcome: 'RETRY_SCHEDULED', attempts, delayMs };
  }

  async function dispatchSubscription(sub) {
    if (!sub || (sub.state !== store.SUBSCRIPTION_STATES.ACTIVE && sub.state !== store.SUBSCRIPTION_STATES.OFFLINE)) {
      return { outcome: 'SKIPPED' };
    }
    if (sub.state === store.SUBSCRIPTION_STATES.OFFLINE && sub.offlineSince) {
      if (nowFn() - Date.parse(sub.offlineSince) >= OFFLINE_EXPIRATION_MS) {
        retryState.delete(sub.subscriptionId);
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.EXPIRATION_PENDING, 'offline_72h_expired');
        return { outcome: 'EXPIRATION_PENDING' };
      }
    }

    const nextSeq = sub.lastDeliveredSeq + 1;
    const snap = store.getEventFoundationSnapshot();
    if (nextSeq > snap.lastCommittedSeq) {
      return { outcome: 'IDLE' };
    }

    const pendingRetry = retryState.get(sub.subscriptionId);
    if (pendingRetry && pendingRetry.seq === nextSeq && nowFn() < pendingRetry.nextAttemptAt) {
      return { outcome: 'BACKOFF_WAIT' };
    }

    const evt = store.getEventBySeq(nextSeq);
    if (!evt) {
      throw new Error(`Missing event seq=${nextSeq} for subscription ${sub.subscriptionId}; failing closed.`);
    }

    try {
      const { statusCode, headers } = await postEvent(sub, evt);
      if (statusCode >= 200 && statusCode < 300) {
        retryState.delete(sub.subscriptionId);
        store.recordSubscriptionDelivery(sub.subscriptionId, evt.seq);
        return { outcome: 'DELIVERED', seq: evt.seq, statusCode };
      }
      if (statusCode === 410) {
        retryState.delete(sub.subscriptionId);
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.EXPIRATION_PENDING, 'http_410');
        return { outcome: 'EXPIRATION_PENDING', seq: evt.seq, statusCode };
      }
      if (statusCode === 413) {
        retryState.delete(sub.subscriptionId);
        if (sub.state === store.SUBSCRIPTION_STATES.ACTIVE) {
          store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.OFFLINE, 'http_413_payload_too_large');
        }
        store.writeLog('webhook_413_halted', `subscriptionId=${sub.subscriptionId} seq=${evt.seq}`);
        return { outcome: 'OFFLINE_413', seq: evt.seq, statusCode };
      }
      if (statusCode === 429 || statusCode >= 500) {
        return handleRetryableFailure(sub, evt.seq, `http_${statusCode}`, headers['retry-after']);
      }
      // Permanent 4xx (400, 401, 403, 404, etc.): explicit fail-closed policy (halt retries, transition to OFFLINE, preserve pin)
      retryState.delete(sub.subscriptionId);
      if (sub.state === store.SUBSCRIPTION_STATES.ACTIVE) {
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.OFFLINE, `http_${statusCode}_permanent_4xx`);
      }
      store.writeLog('webhook_failed_closed', `subscriptionId=${sub.subscriptionId} seq=${evt.seq} status=${statusCode}`);
      return { outcome: 'FAILED_CLOSED_4XX', seq: evt.seq, statusCode };
    } catch (err) {
      if (err && (err.ssrfBlocked || String(err.message || '').startsWith('SSRF_BLOCKED'))) {
        retryState.delete(sub.subscriptionId);
        if (sub.state === store.SUBSCRIPTION_STATES.ACTIVE) {
          store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.OFFLINE, 'ssrf_or_redirect_blocked');
        }
        store.writeLog('webhook_ssrf_blocked', `subscriptionId=${sub.subscriptionId} seq=${evt.seq}`);
        return { outcome: 'SSRF_BLOCKED', seq: evt.seq };
      }
      const reason = err && err.isTimeout ? 'timeout' : 'network_error';
      return handleRetryableFailure(sub, evt.seq, reason);
    }
  }

  async function dispatchOnce() {
    const results = {};
    const subs = store.getDeliverableSubscriptions ? store.getDeliverableSubscriptions() : [];
    for (const sub of subs) {
      results[sub.subscriptionId] = await dispatchSubscription(sub);
    }
    return results;
  }

  function start(intervalMs = 500) {
    if (timer) return;
    timer = setInterval(() => {
      dispatchOnce().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    MAX_RETRIES,
    OFFLINE_EXPIRATION_MS,
    isProhibitedIp,
    isAllowedDestinationIp,
    signWebhookPayload,
    resolvePinnedAddress,
    dispatchSubscription,
    dispatchOnce,
    start,
    stop,
  };
}

module.exports = {
  MAX_RETRIES,
  OFFLINE_EXPIRATION_MS,
  isProhibitedIp,
  isAllowedDestinationIp,
  signWebhookPayload,
  createWebhookDispatcher,
};

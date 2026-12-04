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
const DEFAULT_OFFLINE_PROBE_INTERVAL_MS = 60000;

function ipv4ToInt(ip) {
  if (typeof ip !== 'string') return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    acc = (acc * 256) + n;
  }
  return acc >>> 0;
}

function inCidr4(ipInt, baseStr, maskBits) {
  const base = ipv4ToInt(baseStr);
  if (ipInt === null || base === null) return false;
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (base & mask);
}

function parseIpv6ToBigInt(rawIp) {
  if (typeof rawIp !== 'string') return null;
  const ip = rawIp.trim();
  // Fail closed on zone IDs or empty/invalid strings
  if (!ip || ip.includes('%') || !net.isIPv6(ip)) return null;

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  function parseGroups(part) {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = ipv4ToInt(tok);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  }

  let groups;
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array(missing).fill(0), ...right];
  } else {
    groups = parseGroups(ip);
    if (!groups || groups.length !== 8) return null;
  }

  let val = 0n;
  for (const g of groups) {
    val = (val << 16n) | BigInt(g);
  }
  return val;
}

function inCidr6(ip128, baseStr, prefixLen) {
  const base = parseIpv6ToBigInt(baseStr);
  if (ip128 === null || base === null) return false;
  const shift = BigInt(128 - prefixLen);
  return (ip128 >> shift) === (base >> shift);
}

function isProhibitedIpv4Int(n) {
  if (n === null) return true;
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

function normalizeIp(ip) {
  if (typeof ip !== 'string') return '';
  const trimmed = ip.trim();
  if (net.isIPv4(trimmed)) return trimmed;
  const v6 = parseIpv6ToBigInt(trimmed);
  if (v6 === null) return '';
  // Canonicalize ::ffff:0:0/96 to dotted IPv4 when comparing pinned socket IP
  if ((v6 >> 32n) === 0xffffn) {
    const low = Number(v6 & 0xffffffffn);
    return `${(low >>> 24) & 255}.${(low >>> 16) & 255}.${(low >>> 8) & 255}.${low & 255}`;
  }
  return trimmed.toLowerCase();
}

function isLoopbackIp(ip) {
  if (typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (net.isIPv4(trimmed)) {
    return inCidr4(ipv4ToInt(trimmed), '127.0.0.0', 8);
  }
  const v6 = parseIpv6ToBigInt(trimmed);
  if (v6 === null) return false;
  if (v6 === 1n) return true; // ::1/128
  if ((v6 >> 32n) === 0xffffn) {
    return inCidr4(Number(v6 & 0xffffffffn), '127.0.0.0', 8);
  }
  return false;
}

function isProhibitedIp(ip) {
  if (typeof ip !== 'string') return true;
  const trimmed = ip.trim();
  if (net.isIPv4(trimmed)) {
    return isProhibitedIpv4Int(ipv4ToInt(trimmed));
  }
  const v6 = parseIpv6ToBigInt(trimmed);
  if (v6 === null) return true; // Fail closed on malformed/ambiguous/zoned IPv6

  // Unspecified (::/128), loopback (::1/128), deprecated IPv4-compatible (::/96)
  if (inCidr6(v6, '::', 96)) return true;
  // IPv4-mapped (::ffff:0:0/96) -> validate embedded IPv4
  if (inCidr6(v6, '::ffff:0:0', 96)) {
    return isProhibitedIpv4Int(Number(v6 & 0xffffffffn));
  }
  // NAT64 well-known (64:ff9b::/96, IANA Globally Reachable=True but intentionally blocked to prevent NAT64 IPv4 SSRF) & local-use (64:ff9b:1::/48, Globally Reachable=False)
  if (inCidr6(v6, '64:ff9b::', 96) || inCidr6(v6, '64:ff9b:1::', 48)) return true;
  // Discard-only (100::/64)
  if (inCidr6(v6, '100::', 64)) return true;
  // Teredo (2001::/32), Benchmarking (2001:2::/48), ORCHID (2001:10::/28, Globally Reachable=False),
  // ORCHIDv2 (2001:20::/28, IANA Globally Reachable=True but intentionally blocked as conservative overlay block), Documentation (2001:db8::/32, 3fff::/20)
  // Note: globally reachable special-purpose prefixes inside 2000::/3 (2001:1::1/128, 2001:3::/32, 2001:4:112::/48, 2001:5::/32, 2001:30::/28, 2620:4f:8000::/48) remain allowed.
  if (
    inCidr6(v6, '2001::', 32) ||
    inCidr6(v6, '2001:2::', 48) ||
    inCidr6(v6, '2001:10::', 28) ||
    inCidr6(v6, '2001:20::', 28) ||
    inCidr6(v6, '2001:db8::', 32) ||
    inCidr6(v6, '3fff::', 20)
  ) {
    return true;
  }
  // 6to4 (2002::/16) and Segment Routing SIDs (5f00::/16, RFC 9602)
  if (inCidr6(v6, '2002::', 16) || inCidr6(v6, '5f00::', 16)) return true;
  // ULA (fc00::/7), Link-local (fe80::/10), Site-local deprecated (fec0::/10), Multicast (ff00::/8)
  if (
    inCidr6(v6, 'fc00::', 7) ||
    inCidr6(v6, 'fe80::', 10) ||
    inCidr6(v6, 'fec0::', 10) ||
    inCidr6(v6, 'ff00::', 8)
  ) {
    return true;
  }
  // Fail closed for any address outside IANA Global Unicast (2000::/3)
  if (!inCidr6(v6, '2000::', 3)) return true;
  return false;
}

function isAllowedDestinationIp(ip, allowLoopbackMockCallbacksForTest) {
  if (typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (trimmed.includes('%') || net.isIP(trimmed) === 0) return false;
  if (allowLoopbackMockCallbacksForTest && isLoopbackIp(trimmed)) return true;
  return !isProhibitedIp(trimmed);
}

function parseRetryAfterMs(headerVal, nowMs, maxBackoffMs) {
  if (headerVal === undefined || headerVal === null) return null;
  const raw = Array.isArray(headerVal) ? headerVal[0] : String(headerVal);
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs) || secs < 0) return null;
    return Math.min(Math.round(secs * 1000), maxBackoffMs);
  }
  if (/^-/.test(trimmed) || !/[a-zA-Z]/.test(trimmed)) return null;

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  const delta = Math.max(0, parsedMs - nowMs);
  return Math.min(delta, maxBackoffMs);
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
  const offlineProbeIntervalMs = Number.isInteger(options.offlineProbeIntervalMs) && options.offlineProbeIntervalMs >= 0
    ? options.offlineProbeIntervalMs
    : DEFAULT_OFFLINE_PROBE_INTERVAL_MS;
  const dnsLookup = typeof options.dnsLookup === 'function'
    ? options.dnsLookup
    : (hostname, opts) => dns.promises.lookup(hostname, opts);
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const customHttpRequest = typeof options.httpRequestFn === 'function' ? options.httpRequestFn : null;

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
      const norm = normalizeIp(hostname);
      return { ip: norm, family: net.isIP(norm), rawIp: hostname };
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
    return { ip: norm, family: net.isIP(norm) || chosen.family || 4, rawIp: chosen.address };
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
        lookup: (_host, _opts, cb) => cb(null, pinned.rawIp, pinned.family),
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
        const normRemote = normalizeIp(remote);
        const remoteV6 = parseIpv6ToBigInt(remote);
        const pinnedV6 = parseIpv6ToBigInt(pinned.rawIp);
        const sameIp = (remoteV6 !== null && pinnedV6 !== null)
          ? remoteV6 === pinnedV6
          : normRemote === pinned.ip;
        if (!sameIp) {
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
    const nowMs = nowFn();
    const parsedRetryAfter = parseRetryAfterMs(retryAfterHeader, nowMs, maxBackoffMs);
    if (parsedRetryAfter !== null) {
      return parsedRetryAfter;
    }
    if (baseBackoffMs === 0) return 0;
    return Math.min(baseBackoffMs * Math.pow(2, attempt - 1), maxBackoffMs);
  }

  function handleRetryableFailure(sub, seq, reason, retryAfterHeader) {
    const nowMs = nowFn();
    const prevAttempts = Number.isInteger(sub.retryCount) ? sub.retryCount : 0;
    const attempts = prevAttempts + 1;

    if (sub.state === store.SUBSCRIPTION_STATES.OFFLINE || attempts >= maxRetries) {
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs, maxBackoffMs) || 0;
      const probeDelayMs = Math.max(offlineProbeIntervalMs, retryAfterMs);
      const nextAttemptAt = new Date(nowMs + probeDelayMs).toISOString();
      store.recordSubscriptionDeliveryFailure(sub.subscriptionId, {
        targetState: store.SUBSCRIPTION_STATES.OFFLINE,
        retryCount: maxRetries,
        nextAttemptAt,
        deliveryHalted: false,
        deliveryHaltedReason: null,
      });
      store.writeLog('webhook_offline', `subscriptionId=${sub.subscriptionId} seq=${seq} attempts=${Math.min(attempts, maxRetries)} probeDelayMs=${probeDelayMs} reason=${reason}`);
      return { outcome: 'OFFLINE', attempts: Math.min(attempts, maxRetries), nextAttemptAt };
    }

    const delayMs = computeBackoffMs(attempts, retryAfterHeader);
    const nextAttemptAt = new Date(nowMs + delayMs).toISOString();
    store.recordSubscriptionDeliveryFailure(sub.subscriptionId, {
      targetState: store.SUBSCRIPTION_STATES.ACTIVE,
      retryCount: attempts,
      nextAttemptAt,
      deliveryHalted: false,
      deliveryHaltedReason: null,
    });
    store.writeLog('webhook_retry_scheduled', `subscriptionId=${sub.subscriptionId} seq=${seq} attempt=${attempts} delayMs=${delayMs} reason=${reason}`);
    return { outcome: 'RETRY_SCHEDULED', attempts, delayMs, nextAttemptAt };
  }

  function haltDeliveryOffline(sub, seq, reason, logType) {
    store.recordSubscriptionDeliveryFailure(sub.subscriptionId, {
      targetState: store.SUBSCRIPTION_STATES.OFFLINE,
      retryCount: Number.isInteger(sub.retryCount) ? sub.retryCount : 0,
      nextAttemptAt: null,
      deliveryHalted: true,
      deliveryHaltedReason: reason,
    });
    store.writeLog(logType, `subscriptionId=${sub.subscriptionId} seq=${seq} reason=${reason}`);
  }

  async function dispatchSubscription(sub) {
    if (!sub || (sub.state !== store.SUBSCRIPTION_STATES.ACTIVE && sub.state !== store.SUBSCRIPTION_STATES.OFFLINE)) {
      return { outcome: 'SKIPPED' };
    }
    const nowMs = nowFn();
    if (sub.state === store.SUBSCRIPTION_STATES.OFFLINE && sub.offlineSince) {
      if (nowMs - Date.parse(sub.offlineSince) >= OFFLINE_EXPIRATION_MS) {
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.EXPIRATION_PENDING, 'offline_72h_expired');
        return { outcome: 'EXPIRATION_PENDING' };
      }
    }

    if (sub.state === store.SUBSCRIPTION_STATES.OFFLINE && sub.deliveryHalted === true) {
      return { outcome: 'HALTED_OFFLINE', reason: sub.deliveryHaltedReason || 'halted' };
    }

    const nextSeq = sub.lastDeliveredSeq + 1;
    const snap = store.getEventFoundationSnapshot();
    if (nextSeq > snap.lastCommittedSeq) {
      return { outcome: 'IDLE' };
    }

    if (sub.nextAttemptAt) {
      const nextMs = Date.parse(sub.nextAttemptAt);
      if (Number.isFinite(nextMs) && nowMs < nextMs) {
        return { outcome: sub.state === store.SUBSCRIPTION_STATES.OFFLINE ? 'OFFLINE_PROBE_WAIT' : 'BACKOFF_WAIT' };
      }
    }

    const evt = store.getEventBySeq(nextSeq);
    if (!evt) {
      throw new Error(`Missing event seq=${nextSeq} for subscription ${sub.subscriptionId}; failing closed.`);
    }

    try {
      const { statusCode, headers } = await postEvent(sub, evt);
      if (statusCode >= 200 && statusCode < 300) {
        store.recordSubscriptionDelivery(sub.subscriptionId, evt.seq);
        return { outcome: 'DELIVERED', seq: evt.seq, statusCode };
      }
      if (statusCode === 410) {
        store.transitionSubscription(sub.subscriptionId, store.SUBSCRIPTION_STATES.EXPIRATION_PENDING, 'http_410');
        return { outcome: 'EXPIRATION_PENDING', seq: evt.seq, statusCode };
      }
      if (statusCode === 413) {
        haltDeliveryOffline(sub, evt.seq, 'http_413_payload_too_large', 'webhook_413_halted');
        return { outcome: 'OFFLINE_413', seq: evt.seq, statusCode };
      }
      if (statusCode === 429 || statusCode >= 500) {
        return handleRetryableFailure(sub, evt.seq, `http_${statusCode}`, headers['retry-after']);
      }
      // Permanent 4xx (400, 401, 403, 404, etc.): explicit fail-closed halt until Owner recovery
      haltDeliveryOffline(sub, evt.seq, `http_${statusCode}_permanent_4xx`, 'webhook_failed_closed');
      return { outcome: 'FAILED_CLOSED_4XX', seq: evt.seq, statusCode };
    } catch (err) {
      if (err && (err.ssrfBlocked || String(err.message || '').startsWith('SSRF_BLOCKED'))) {
        haltDeliveryOffline(sub, evt.seq, 'ssrf_or_redirect_blocked', 'webhook_ssrf_blocked');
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
    DEFAULT_OFFLINE_PROBE_INTERVAL_MS,
    parseIpv6ToBigInt,
    isProhibitedIp,
    isAllowedDestinationIp,
    parseRetryAfterMs,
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
  DEFAULT_OFFLINE_PROBE_INTERVAL_MS,
  parseIpv6ToBigInt,
  isProhibitedIp,
  isAllowedDestinationIp,
  parseRetryAfterMs,
  signWebhookPayload,
  createWebhookDispatcher,
};

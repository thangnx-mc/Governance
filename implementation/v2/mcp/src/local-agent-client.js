'use strict';

// Governance V2 Outbound-Only Windows Local Agent (GOV-MCP-FREE-CLOUD-MIGRATION-01 + REMEDIATION-02)
// Initiates outbound HTTPS requests to the Cloudflare Workers Remote MCP server.
// Zero inbound listening ports. Never approves or dispatches tasks.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createMcpGateway } = require('./mcp-gateway');
const { defaultProtectDpapi, defaultUnprotectDpapi } = require('./oauth-store');
const { writeJsonAtomic } = require('../../core/src/core-store');
const {
  getDefaultWindowsPrincipal,
  applyAndVerifyRestrictiveAcl,
  verifyRestrictiveAcl,
} = require('../../core/src/owner-sid');

const ALLOWED_LOCAL_TOOLS = Object.freeze([
  'read_project_file',
  'list_project_docs',
  'list_reports',
  'get_local_evidence',
  'get_project_context',
]);

const MAX_COMPLETED_CACHE = 500;
const DEFAULT_ACTIVE_POLL_MS = 3_000;
const DEFAULT_MAX_IDLE_POLL_MS = 8_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;
const DEFAULT_METADATA_SYNC_INTERVAL_MS = 300_000; // 5 minutes
const DEFAULT_METADATA_FORCE_REFRESH_MS = 3_600_000; // 1 hour
const DEFAULT_INBOX_SYNC_INTERVAL_MS = 300_000; // 5 minutes (plus immediate on hasPendingInbox)
const DEFAULT_ERROR_BASE_BACKOFF_MS = 5_000;
const DEFAULT_ERROR_MAX_BACKOFF_MS = 300_000;
const DEFAULT_QUOTA_FALLBACK_MS = 300_000; // 5 minutes when Retry-After missing/malformed/<=0
const DEFAULT_MAX_RETRY_AFTER_MS = 86_400_000; // 24 hours safe ceiling
const DEFAULT_QUOTA_STATE_FILE_NAME = 'local-agent-quota-state.json';
const DEFAULT_PERSISTENCE_RECOVERY_BASE_MS = 5_000;
const DEFAULT_PERSISTENCE_RECOVERY_MAX_MS = 300_000;

function parseRetryAfterMs(
  rawHeader,
  { nowMs = Date.now(), fallbackMs = DEFAULT_QUOTA_FALLBACK_MS, maxRetryAfterMs = DEFAULT_MAX_RETRY_AFTER_MS } = {}
) {
  if (typeof rawHeader !== 'string') {
    return { delayMs: fallbackMs, source: 'fallback_missing' };
  }
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return { delayMs: fallbackMs, source: 'fallback_empty' };
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (!Number.isFinite(sec) || sec <= 0) {
      return { delayMs: fallbackMs, source: 'fallback_non_positive' };
    }
    const ms = Math.round(sec * 1000);
    return {
      delayMs: Math.min(maxRetryAfterMs, ms),
      source: ms > maxRetryAfterMs ? 'clamped_seconds' : 'header_seconds',
    };
  }
  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedDateMs)) {
    return { delayMs: fallbackMs, source: 'fallback_malformed' };
  }
  const deltaMs = parsedDateMs - nowMs;
  if (deltaMs <= 0) {
    return { delayMs: fallbackMs, source: 'fallback_past_date' };
  }
  return {
    delayMs: Math.min(maxRetryAfterMs, deltaMs),
    source: deltaMs > maxRetryAfterMs ? 'clamped_http_date' : 'header_http_date',
  };
}

const PERMANENT_STARTUP_ERROR_CODES = new Set([
  'INVALID_CLOUD_URL',
  'INSECURE_CLOUD_URL',
  'AGENT_TOKEN_MISSING',
  'AGENT_TOKEN_ACL_ERROR',
  'AGENT_TOKEN_CORRUPT',
  'AGENT_TOKEN_DECRYPT_FAILED',
  'UNAUTHORIZED_AGENT',
  'LOCAL_AGENT_AUTH_NOT_CONFIGURED',
]);

function validateCloudBaseUrl(rawUrl, { allowInsecureLoopbackForTest = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    const err = new Error('INVALID_CLOUD_URL: cloudBaseUrl is required.');
    err.code = 'INVALID_CLOUD_URL';
    throw err;
  }
  const u = new URL(rawUrl.trim());
  const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol === 'https:') {
    return u.origin;
  }
  if (allowInsecureLoopbackForTest && u.protocol === 'http:' && isLoopback) {
    return u.origin;
  }
  const err = new Error(`INSECURE_CLOUD_URL: cloudBaseUrl must use https:// (got ${u.protocol}).`);
  err.code = 'INSECURE_CLOUD_URL';
  throw err;
}

function saveDpapiAgentToken(tokenFilePath, plainToken, { dpapiOps = null, aclOps = null } = {}) {
  if (typeof plainToken !== 'string' || !plainToken.trim()) {
    throw new Error('INVALID_AGENT_TOKEN: Token must be non-empty.');
  }
  const protect = (dpapiOps && dpapiOps.protect) || defaultProtectDpapi;
  const getPrincipal = (aclOps && aclOps.getPrincipal) || getDefaultWindowsPrincipal;
  const applyAcl = (aclOps && aclOps.applyAndVerify) || applyAndVerifyRestrictiveAcl;

  const ownerSid = getPrincipal().sid;
  const ciphertext = protect(plainToken.trim());
  writeJsonAtomic(tokenFilePath, {
    schemaVersion: 1,
    protection: 'dpapi-currentuser',
    ciphertext,
    updatedAtUtc: new Date().toISOString(),
  });
  const aclCheck = applyAcl(tokenFilePath, ownerSid);
  if (!aclCheck || aclCheck.ok !== true) {
    const err = new Error(`AGENT_TOKEN_ACL_ERROR: ${(aclCheck && aclCheck.reason) || 'ACL check failed.'}`);
    err.code = 'AGENT_TOKEN_ACL_ERROR';
    throw err;
  }
  return { ok: true, tokenFilePath };
}

function loadDpapiAgentToken(tokenFilePath, { dpapiOps = null, aclOps = null } = {}) {
  if (!fs.existsSync(tokenFilePath)) {
    const err = new Error(`AGENT_TOKEN_MISSING: ${tokenFilePath} does not exist.`);
    err.code = 'AGENT_TOKEN_MISSING';
    throw err;
  }
  const unprotect = (dpapiOps && dpapiOps.unprotect) || defaultUnprotectDpapi;
  const getPrincipal = (aclOps && aclOps.getPrincipal) || getDefaultWindowsPrincipal;
  const verifyAcl = (aclOps && aclOps.verify) || verifyRestrictiveAcl;

  const ownerSid = getPrincipal().sid;
  const aclCheck = verifyAcl(tokenFilePath, ownerSid);
  if (!aclCheck || aclCheck.ok !== true) {
    const err = new Error(`AGENT_TOKEN_ACL_ERROR: ${(aclCheck && aclCheck.reason) || 'ACL verification failed.'}`);
    err.code = 'AGENT_TOKEN_ACL_ERROR';
    throw err;
  }
  let envelope;
  try {
    envelope = JSON.parse(fs.readFileSync(tokenFilePath, 'utf8'));
  } catch {
    const err = new Error('AGENT_TOKEN_CORRUPT: Malformed DPAPI token envelope.');
    err.code = 'AGENT_TOKEN_CORRUPT';
    throw err;
  }
  if (!envelope || typeof envelope.ciphertext !== 'string' || !envelope.ciphertext) {
    const err = new Error('AGENT_TOKEN_CORRUPT: Missing DPAPI ciphertext.');
    err.code = 'AGENT_TOKEN_CORRUPT';
    throw err;
  }
  const token = unprotect(envelope.ciphertext);
  if (!token || typeof token !== 'string' || !token.trim()) {
    const err = new Error('AGENT_TOKEN_DECRYPT_FAILED: Empty token.');
    err.code = 'AGENT_TOKEN_DECRYPT_FAILED';
    throw err;
  }
  return token.trim();
}

function computeBackoffMs(
  consecutiveFailures,
  { baseMs = DEFAULT_ERROR_BASE_BACKOFF_MS, maxMs = DEFAULT_ERROR_MAX_BACKOFF_MS, randomFn = Math.random } = {}
) {
  if (consecutiveFailures <= 0) return 0;
  const exp = Math.min(maxMs, baseMs * (2 ** Math.min(consecutiveFailures - 1, 6)));
  const jitter = Math.floor(exp * 0.2 * randomFn());
  return Math.min(maxMs, exp + jitter);
}

function computeAdaptivePollIntervalMs(
  consecutiveIdlePolls,
  { activeMs = DEFAULT_ACTIVE_POLL_MS, maxIdleMs = DEFAULT_MAX_IDLE_POLL_MS } = {}
) {
  if (consecutiveIdlePolls <= 0) return activeMs;
  const exp = activeMs * (2 ** Math.min(consecutiveIdlePolls, 4));
  return Math.min(maxIdleMs, exp);
}

function isPermanentStartupError(err) {
  if (!err) return false;
  if (err.code && PERMANENT_STARTUP_ERROR_CODES.has(err.code)) return true;
  if (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 503) return true;
  return false;
}

function createLocalAgentClient(core, options = {}) {
  if (!core || !core.store || !core.registry || !core.inbox || !core.evidence) {
    throw new Error('INVALID_CORE: createLocalAgentClient requires a Governance Core instance.');
  }

  const cloudOrigin = validateCloudBaseUrl(options.cloudBaseUrl, {
    allowInsecureLoopbackForTest: options.allowInsecureLoopbackForTest === true,
  });
  const agentId = typeof options.agentId === 'string' && options.agentId.trim()
    ? options.agentId.trim().slice(0, 64)
    : `win-local-${process.pid}`;
  const agentVersion = String(options.agentVersion || '1.0.0');
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : globalThis.fetch;
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const randomFn = typeof options.randomFn === 'function' ? options.randomFn : Math.random;

  // Backward-compatible pollIntervalMs override if provided by legacy callers/tests
  const activePollIntervalMs = Number.isInteger(options.activePollIntervalMs)
    ? options.activePollIntervalMs
    : (Number.isInteger(options.pollIntervalMs) ? options.pollIntervalMs : DEFAULT_ACTIVE_POLL_MS);
  const maxIdlePollIntervalMs = Number.isInteger(options.maxIdlePollIntervalMs)
    ? options.maxIdlePollIntervalMs
    : Math.max(activePollIntervalMs, DEFAULT_MAX_IDLE_POLL_MS);
  const heartbeatIntervalMs = Number.isInteger(options.heartbeatIntervalMs)
    ? options.heartbeatIntervalMs
    : DEFAULT_HEARTBEAT_INTERVAL_MS;
  const metadataSyncIntervalMs = Number.isInteger(options.metadataSyncIntervalMs)
    ? options.metadataSyncIntervalMs
    : DEFAULT_METADATA_SYNC_INTERVAL_MS;
  const metadataForceRefreshMs = Number.isInteger(options.metadataForceRefreshMs)
    ? options.metadataForceRefreshMs
    : DEFAULT_METADATA_FORCE_REFRESH_MS;
  const inboxSyncIntervalMs = Number.isInteger(options.inboxSyncIntervalMs)
    ? options.inboxSyncIntervalMs
    : DEFAULT_INBOX_SYNC_INTERVAL_MS;
  const errorBaseBackoffMs = Number.isInteger(options.errorBaseBackoffMs)
    ? options.errorBaseBackoffMs
    : DEFAULT_ERROR_BASE_BACKOFF_MS;
  const errorMaxBackoffMs = Number.isInteger(options.errorMaxBackoffMs)
    ? options.errorMaxBackoffMs
    : DEFAULT_ERROR_MAX_BACKOFF_MS;
  const persistenceRecoveryBaseMs = Number.isInteger(options.persistenceRecoveryBaseMs) && options.persistenceRecoveryBaseMs > 0
    ? options.persistenceRecoveryBaseMs
    : DEFAULT_PERSISTENCE_RECOVERY_BASE_MS;
  const persistenceRecoveryMaxMs = Number.isInteger(options.persistenceRecoveryMaxMs) && options.persistenceRecoveryMaxMs > 0
    ? options.persistenceRecoveryMaxMs
    : DEFAULT_PERSISTENCE_RECOVERY_MAX_MS;
  const setTimeoutFn = typeof options.setTimeoutFn === 'function' ? options.setTimeoutFn : setTimeout;
  const clearTimeoutFn = typeof options.clearTimeoutFn === 'function' ? options.clearTimeoutFn : clearTimeout;

  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;
  const gateway = createMcpGateway(core, { toolTimeoutMs: options.toolTimeoutMs || 15000 });

  const tokenProvider = typeof options.tokenProvider === 'function'
    ? options.tokenProvider
    : () => loadDpapiAgentToken(
        options.tokenFilePath || path.join(core.store.paths.dataDir, 'local-agent-token.dpapi.json'),
        { dpapiOps: options.dpapiOps, aclOps: options.aclOps }
      );

  const completedCache = new Map();
  const quotaStateFilePath = options.quotaStateFilePath
    || path.join(core.store.paths.dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);
  const quotaStorageOps = {
    writeJsonAtomic: (options.quotaStorageOps && options.quotaStorageOps.writeJsonAtomic) || writeJsonAtomic,
    readFileSync: (options.quotaStorageOps && options.quotaStorageOps.readFileSync) || fs.readFileSync,
    existsSync: (options.quotaStorageOps && options.quotaStorageOps.existsSync) || fs.existsSync,
    unlinkSync: (options.quotaStorageOps && options.quotaStorageOps.unlinkSync) || fs.unlinkSync,
  };
  let running = false;
  let stopped = true;
  let timer = null;
  let recoveryTimer = null;
  let inFlightRunPromise = null;
  let inFlightRecoveryPromise = null;
  let pendingRecoveryRetry = false;
  let recoveryActive = false;
  let recoveryAttemptCount = 0;
  let nextRecoveryRetryAtUtc = null;
  let nextRecoveryDelayMs = null;
  let initialBootstrapCompleted = false;
  let state = 'STOPPED'; // STOPPED | STARTING | ONLINE | DEGRADED | QUOTA_DEGRADED | QUOTA_PERSISTENCE_DEGRADED | START_FAILED
  let lastError = null;
  let lastHeartbeatMs = 0;
  let lastHeartbeatUtc = null;
  let lastMetadataCheckMs = 0;
  let lastMetadataUploadMs = 0;
  let lastMetadataSyncUtc = null;
  let lastMetadataHash = null;
  let lastInboxSyncMs = 0;
  let lastInboxSyncUtc = null;
  let consecutiveFailures = 0;
  let consecutiveIdlePolls = 0;
  let nextPollDelayMs = activePollIntervalMs;
  let quotaBlockedUntilMs = 0;
  let quotaRetryAtUtc = null;
  let quotaPersistenceHealthy = true;
  let quotaCooldownDurable = false;
  const maxRetryAfterMs = Number.isInteger(options.maxRetryAfterMs) && options.maxRetryAfterMs > 0
    ? options.maxRetryAfterMs
    : DEFAULT_MAX_RETRY_AFTER_MS;
  const quotaFallbackMs = Number.isInteger(options.quotaFallbackMs) && options.quotaFallbackMs > 0
    ? options.quotaFallbackMs
    : DEFAULT_QUOTA_FALLBACK_MS;

  const counters = {
    totalRequests: 0,
    heartbeatRequests: 0,
    claimRequests: 0,
    resultRequests: 0,
    metadataSyncRequests: 0,
    inboxSyncRequests: 0,
    inboxAckRequests: 0,
    quotaExhaustedCount: 0,
    storageReadinessAttempts: 0,
  };

  function getStatus() {
    return {
      agentId,
      cloudOrigin,
      running,
      state,
      online: running && state === 'ONLINE' && quotaPersistenceHealthy && !(quotaBlockedUntilMs > 0 && nowMsFn() < quotaBlockedUntilMs),
      consecutiveFailures,
      consecutiveIdlePolls,
      nextPollDelayMs,
      lastError,
      lastHeartbeatUtc,
      lastMetadataSyncUtc,
      lastInboxSyncUtc,
      quotaBlockedUntilMs,
      quotaRetryAtUtc,
      quotaPersistenceHealthy,
      quotaCooldownDurable,
      quotaPersistenceRecovery: {
        active: recoveryActive,
        attemptCount: recoveryAttemptCount,
        nextRetryAtUtc: nextRecoveryRetryAtUtc,
        nextDelayMs: nextRecoveryDelayMs,
      },
      counters: { ...counters },
    };
  }

  function transitionState(nextState, errMsg = null) {
    const changed = state !== nextState || lastError !== errMsg;
    state = nextState;
    lastError = errMsg;
    if (changed && onStateChange) {
      try { onStateChange(getStatus()); } catch {}
    }
  }

  function sanitizeStorageError(prefix, err) {
    const code = err && err.code ? String(err.code) : 'IO_ERROR';
    return `${prefix} (${code}) for ${path.basename(quotaStateFilePath)}.`;
  }

  function clearNormalTimer() {
    if (timer) {
      clearTimeoutFn(timer);
      timer = null;
    }
  }

  function clearRecoveryTimer() {
    if (recoveryTimer) {
      clearTimeoutFn(recoveryTimer);
      recoveryTimer = null;
    }
    recoveryActive = false;
    nextRecoveryRetryAtUtc = null;
    nextRecoveryDelayMs = null;
  }

  function schedulePersistenceRecovery() {
    if (stopped || recoveryTimer) return;
    if (inFlightRecoveryPromise) {
      pendingRecoveryRetry = true;
      return;
    }
    pendingRecoveryRetry = false;
    clearNormalTimer();
    const delay = computeBackoffMs(recoveryAttemptCount + 1, {
      baseMs: persistenceRecoveryBaseMs,
      maxMs: persistenceRecoveryMaxMs,
      randomFn,
    });
    recoveryActive = true;
    nextRecoveryDelayMs = delay;
    nextRecoveryRetryAtUtc = new Date(nowMsFn() + delay).toISOString();
    if (onStateChange) {
      try { onStateChange(getStatus()); } catch {}
    }
    recoveryTimer = setTimeoutFn(() => {
      recoveryTimer = null;
      return attemptPersistenceRecovery().catch(() => {});
    }, delay);
    if (recoveryTimer && typeof recoveryTimer.unref === 'function') recoveryTimer.unref();
  }

  function enterPersistenceDegraded(err) {
    running = false;
    quotaPersistenceHealthy = false;
    quotaCooldownDurable = false;
    clearNormalTimer();
    if (stopped) return;
    const msg = err && err.message ? err.message : 'Quota state persistence unavailable.';
    transitionState('QUOTA_PERSISTENCE_DEGRADED', msg);
    schedulePersistenceRecovery();
  }

  function verifyQuotaStorageReady() {
    counters.storageReadinessAttempts += 1;
    const probePath = `${quotaStateFilePath}.probe.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      quotaStorageOps.writeJsonAtomic(probePath, {
        schemaVersion: 1,
        probe: true,
        checkedAtUtc: new Date(nowMsFn()).toISOString(),
      });
      try {
        quotaStorageOps.unlinkSync(probePath);
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') {
          throw unlinkErr;
        }
      }
      quotaPersistenceHealthy = true;
      return { ok: true };
    } catch (rawErr) {
      try {
        if (quotaStorageOps.existsSync(probePath)) {
          quotaStorageOps.unlinkSync(probePath);
        }
      } catch {}
      quotaPersistenceHealthy = false;
      quotaCooldownDurable = false;
      const err = new Error(sanitizeStorageError('QUOTA_STORAGE_UNAVAILABLE', rawErr));
      err.code = 'QUOTA_STORAGE_UNAVAILABLE';
      err.causeCode = rawErr && rawErr.code ? String(rawErr.code) : 'IO_ERROR';
      throw err;
    }
  }

  function persistQuotaState(untilMs, retryAtUtc) {
    try {
      quotaStorageOps.writeJsonAtomic(quotaStateFilePath, {
        schemaVersion: 1,
        quotaBlockedUntilMs: untilMs,
        quotaRetryAtUtc: retryAtUtc,
        updatedAtUtc: new Date(nowMsFn()).toISOString(),
      });
      quotaPersistenceHealthy = true;
      quotaCooldownDurable = true;
      return { ok: true, durable: true, quotaBlockedUntilMs: untilMs, quotaRetryAtUtc: retryAtUtc };
    } catch (rawErr) {
      quotaPersistenceHealthy = false;
      quotaCooldownDurable = false;
      const err = new Error(sanitizeStorageError('QUOTA_STATE_PERSIST_FAILED', rawErr));
      err.code = 'QUOTA_STATE_PERSIST_FAILED';
      err.causeCode = rawErr && rawErr.code ? String(rawErr.code) : 'IO_ERROR';
      throw err;
    }
  }

  function clearPersistedQuotaState() {
    if (!quotaStorageOps.existsSync(quotaStateFilePath)) {
      quotaCooldownDurable = false;
      return { ok: true, cleared: false };
    }
    try {
      quotaStorageOps.unlinkSync(quotaStateFilePath);
      quotaCooldownDurable = false;
      return { ok: true, cleared: true };
    } catch (rawErr) {
      if (rawErr && rawErr.code === 'ENOENT') {
        quotaCooldownDurable = false;
        return { ok: true, cleared: false };
      }
      quotaPersistenceHealthy = false;
      const err = new Error(sanitizeStorageError('QUOTA_STATE_CLEAR_FAILED', rawErr));
      err.code = 'QUOTA_STATE_CLEAR_FAILED';
      err.causeCode = rawErr && rawErr.code ? String(rawErr.code) : 'IO_ERROR';
      throw err;
    }
  }

  function loadPersistedQuotaState(now) {
    if (!quotaStorageOps.existsSync(quotaStateFilePath)) {
      quotaCooldownDurable = false;
      return { active: false, reason: 'missing' };
    }
    let raw;
    try {
      raw = quotaStorageOps.readFileSync(quotaStateFilePath, 'utf8');
    } catch (ioErr) {
      if (ioErr && ioErr.code === 'ENOENT') {
        quotaCooldownDurable = false;
        return { active: false, reason: 'missing' };
      }
      quotaPersistenceHealthy = false;
      quotaCooldownDurable = false;
      const err = new Error(sanitizeStorageError('QUOTA_STATE_READ_FAILED', ioErr));
      err.code = 'QUOTA_STATE_READ_FAILED';
      err.causeCode = ioErr && ioErr.code ? String(ioErr.code) : 'IO_ERROR';
      throw err;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      clearPersistedQuotaState();
      const fallbackUntil = now + quotaFallbackMs;
      const fallbackUtc = new Date(fallbackUntil).toISOString();
      persistQuotaState(fallbackUntil, fallbackUtc);
      return {
        active: true,
        durable: true,
        quotaBlockedUntilMs: fallbackUntil,
        quotaRetryAtUtc: fallbackUtc,
        reason: 'corrupt_fallback',
      };
    }
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      !Number.isFinite(parsed.quotaBlockedUntilMs) ||
      parsed.quotaBlockedUntilMs <= 0
    ) {
      clearPersistedQuotaState();
      const fallbackUntil = now + quotaFallbackMs;
      const fallbackUtc = new Date(fallbackUntil).toISOString();
      persistQuotaState(fallbackUntil, fallbackUtc);
      return {
        active: true,
        durable: true,
        quotaBlockedUntilMs: fallbackUntil,
        quotaRetryAtUtc: fallbackUtc,
        reason: 'corrupt_fallback',
      };
    }
    if (parsed.quotaBlockedUntilMs <= now) {
      clearPersistedQuotaState();
      return { active: false, reason: 'expired' };
    }
    const updatedAtMs = typeof parsed.updatedAtUtc === 'string' ? Date.parse(parsed.updatedAtUtc) : NaN;
    const backwardClockSkew = (parsed.quotaBlockedUntilMs - now > maxRetryAfterMs)
      || (Number.isFinite(updatedAtMs) && updatedAtMs > now);
    if (parsed.quotaBlockedUntilMs - now > maxRetryAfterMs) {
      const clampedUntil = now + maxRetryAfterMs;
      const clampedUtc = new Date(clampedUntil).toISOString();
      persistQuotaState(clampedUntil, clampedUtc);
      return {
        active: true,
        durable: true,
        quotaBlockedUntilMs: clampedUntil,
        quotaRetryAtUtc: clampedUtc,
        reason: 'clamped_clock_skew',
      };
    }
    quotaCooldownDurable = true;
    return {
      active: true,
      durable: true,
      quotaBlockedUntilMs: parsed.quotaBlockedUntilMs,
      quotaRetryAtUtc: new Date(parsed.quotaBlockedUntilMs).toISOString(),
      reason: backwardClockSkew ? 'persisted_active_clock_skew' : 'persisted_active',
    };
  }

  function applyQuotaCooldown(delayMs, message = 'Cloud quota exhausted (429).') {
    const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? Math.min(delayMs, maxRetryAfterMs) : quotaFallbackMs;
    quotaBlockedUntilMs = nowMsFn() + safeDelay;
    quotaRetryAtUtc = new Date(quotaBlockedUntilMs).toISOString();
    try {
      persistQuotaState(quotaBlockedUntilMs, quotaRetryAtUtc);
      if (!stopped) {
        transitionState('QUOTA_DEGRADED', message);
      }
      return { persisted: true, delayMs: safeDelay };
    } catch (persistErr) {
      enterPersistenceDegraded(persistErr);
      return { persisted: false, delayMs: safeDelay, error: persistErr };
    }
  }

  function rememberCompleted(requestId, outcome) {
    if (completedCache.size >= MAX_COMPLETED_CACHE) {
      const oldestKey = completedCache.keys().next().value;
      completedCache.delete(oldestKey);
    }
    completedCache.set(requestId, outcome);
  }

  function trackEndpointCounter(pathname) {
    counters.totalRequests += 1;
    if (pathname === '/agent/heartbeat') counters.heartbeatRequests += 1;
    else if (pathname === '/agent/requests/claim') counters.claimRequests += 1;
    else if (pathname.endsWith('/result')) counters.resultRequests += 1;
    else if (pathname === '/agent/sync-metadata') counters.metadataSyncRequests += 1;
    else if (pathname === '/agent/inbox') counters.inboxSyncRequests += 1;
    else if (pathname === '/agent/inbox/ack') counters.inboxAckRequests += 1;
  }

  async function postCloudJson(pathname, body = {}, method = 'POST') {
    const token = await tokenProvider();
    trackEndpointCounter(pathname);
    const res = await fetchFn(`${cloudOrigin}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Governance-Agent-Id': agentId,
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { ok: false, code: 'INVALID_CLOUD_RESPONSE', raw: text.slice(0, 200) };
    }
    if (!res.ok) {
      const err = new Error(parsed.message || `Cloud HTTP ${res.status}`);
      err.statusCode = res.status;
      err.code = parsed.code || 'CLOUD_HTTP_ERROR';
      if (res.status === 429) {
        counters.quotaExhaustedCount += 1;
        const rawRetryAfter = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
        const parsedRetry = parseRetryAfterMs(rawRetryAfter, {
          nowMs: nowMsFn(),
          fallbackMs: quotaFallbackMs,
          maxRetryAfterMs,
        });
        err.retryAfterMs = parsedRetry.delayMs;
        err.retryAfterSource = parsedRetry.source;
      }
      throw err;
    }
    return parsed;
  }

  async function sendHeartbeat() {
    const res = await postCloudJson('/agent/heartbeat', {
      agentVersion,
      capabilities: [...ALLOWED_LOCAL_TOOLS],
    });
    lastHeartbeatMs = nowMsFn();
    lastHeartbeatUtc = new Date(lastHeartbeatMs).toISOString();
    return res;
  }

  function buildSanitizedMetadataSnapshot() {
    const projects = core.registry.listProjects().map((p) => ({
      projectId: p.projectId,
      name: p.name,
      status: p.status,
      activePhase: p.activePhase || null,
      description: p.description || null,
      // Explicitly omit rootPath, allowedReadRoots, docsRoot, reportsRoot
    }));
    const tasks = core.store.readCollection('tasks').tasks.map((t) => ({
      projectId: t.projectId,
      taskId: t.taskId,
      phase: t.phase || null,
      title: t.title,
      status: t.status,
      scope: t.scope || null,
      dependencies: Array.isArray(t.dependencies) ? t.dependencies : [],
      deliverables: Array.isArray(t.deliverables) ? t.deliverables : [],
      acceptanceCriteria: Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria : [],
    }));
    const hash = crypto.createHash('sha256').update(JSON.stringify({ projects, tasks }), 'utf8').digest('hex');
    return { projects, tasks, hash };
  }

  async function syncPermittedMetadata({ force = false, fullSync = true } = {}) {
    const now = nowMsFn();
    lastMetadataCheckMs = now;
    let snap;
    try {
      snap = buildSanitizedMetadataSnapshot();
    } catch (readErr) {
      const errCode = (readErr && readErr.code) ? String(readErr.code) : 'LOCAL_METADATA_READ_FAILED';
      const errMsg = (readErr && readErr.message) ? String(readErr.message) : 'Failed to read local Core metadata.';
      try {
        await postCloudJson('/agent/sync-metadata', {
          projects: [],
          tasks: [],
          fullSync: false,
          sourceReadVerified: false,
          syncError: { code: errCode, message: errMsg },
        });
      } catch {
        // Ignore secondary failure when reporting read error; throw original read error below
      }
      throw readErr;
    }

    const forceDue = now - lastMetadataUploadMs >= metadataForceRefreshMs;
    if (!force && lastMetadataHash === snap.hash && !forceDue) {
      return { ok: true, skippedUnchanged: true, syncedProjects: snap.projects.length, syncedTasks: snap.tasks.length };
    }
    const res = await postCloudJson('/agent/sync-metadata', {
      projects: snap.projects,
      tasks: snap.tasks,
      fullSync,
      sourceReadVerified: true,
    });
    lastMetadataHash = snap.hash;
    lastMetadataUploadMs = now;
    lastMetadataSyncUtc = new Date(now).toISOString();
    return res;
  }

  async function pollCloudInbox({ onlyUnsynced = true } = {}) {
    const suffix = onlyUnsynced ? '?onlyUnsynced=1' : '';
    return postCloudJson(`/agent/inbox${suffix}`, {}, 'GET');
  }

  async function syncCloudInbox() {
    const now = nowMsFn();
    lastInboxSyncMs = now;
    const resp = await pollCloudInbox({ onlyUnsynced: true });
    const items = Array.isArray(resp.items) ? resp.items : [];
    let imported = 0;
    let idempotentSkipped = 0;
    let rejected = 0;

    for (const item of items) {
      if (!item || item.status !== 'INBOX_PENDING_OWNER_APPROVAL') {
        rejected += 1;
        continue;
      }
      // Strictly construct caller-allowed payload; never pass approval or server-owned fields as caller input
      const callerPayload = {
        taskId: item.taskId,
        projectId: item.projectId,
        phase: item.phase,
        title: item.title,
        scope: item.scope,
        nonGoals: item.nonGoals,
        dependencies: item.dependencies,
        deliverables: item.deliverables,
        acceptanceCriteria: item.acceptanceCriteria,
      };
      const localRes = core.inbox.submitTask(callerPayload, {
        submissionSource: item.submissionSource || 'chatgpt-web-oauth',
        verifiedActor: item.submittedBy || 'owner-oauth-approved',
      });
      if (localRes && localRes.ok === true && localRes.submission && localRes.submission.status === 'INBOX_PENDING_OWNER_APPROVAL') {
        if (localRes.idempotent) idempotentSkipped += 1;
        else imported += 1;
        await postCloudJson('/agent/inbox/ack', {
          projectId: item.projectId,
          taskId: item.taskId,
        });
      } else {
        rejected += 1;
      }
    }

    lastInboxSyncUtc = new Date(now).toISOString();
    return { ok: true, fetched: items.length, imported, idempotentSkipped, rejected };
  }

  async function executeClaimedRequest(claimed) {
    const { requestId, correlationId = null, toolName, args, expiresAtMs } = claimed;

    if (completedCache.has(requestId)) {
      const cached = completedCache.get(requestId);
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, { ...cached, correlationId });
      return { deduplicated: true, ...cached };
    }

    if (typeof expiresAtMs === 'number' && nowMsFn() >= expiresAtMs) {
      const expiredOutcome = {
        ok: false,
        correlationId,
        errorCode: 'TASK_EXPIRED',
        errorMessage: 'Claimed local request is already expired.',
      };
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, expiredOutcome);
      rememberCompleted(requestId, expiredOutcome);
      return expiredOutcome;
    }

    if (!ALLOWED_LOCAL_TOOLS.includes(toolName)) {
      const unauthorizedOutcome = {
        ok: false,
        correlationId,
        errorCode: 'UNAUTHORIZED_LOCAL_TOOL',
        errorMessage: `Local Agent refused non-allowlisted tool '${String(toolName)}'.`,
      };
      await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, unauthorizedOutcome);
      rememberCompleted(requestId, unauthorizedOutcome);
      return unauthorizedOutcome;
    }

    const result = await gateway.callToolWithTimeout(toolName, args || {});
    const outcome = { ok: true, correlationId, result };
    await postCloudJson(`/agent/requests/${encodeURIComponent(requestId)}/result`, outcome);
    rememberCompleted(requestId, outcome);
    return outcome;
  }

  async function executeRunOnce() {
    const now = nowMsFn();
    if (!quotaPersistenceHealthy) {
      try {
        verifyQuotaStorageReady();
        const persisted = loadPersistedQuotaState(now);
        const activeUntilMs = Math.max(
          quotaBlockedUntilMs > now ? quotaBlockedUntilMs : 0,
          persisted.active ? persisted.quotaBlockedUntilMs : 0
        );
        if (activeUntilMs > now) {
          const clampedUntil = Math.min(activeUntilMs, now + maxRetryAfterMs);
          quotaBlockedUntilMs = clampedUntil;
          quotaRetryAtUtc = new Date(clampedUntil).toISOString();
          if (!persisted.active || persisted.quotaBlockedUntilMs < clampedUntil) {
            persistQuotaState(quotaBlockedUntilMs, quotaRetryAtUtc);
          }
          transitionState('QUOTA_DEGRADED', 'Recovered quota storage with active cooldown.');
          const remainingMs = quotaBlockedUntilMs - now;
          nextPollDelayMs = remainingMs;
          return {
            ok: false,
            skippedQuotaWindow: true,
            quotaBlockedUntilMs,
            quotaRetryAtUtc,
            nextPollDelayMs: remainingMs,
          };
        }
      } catch (storageErr) {
        enterPersistenceDegraded(storageErr);
        return {
          ok: false,
          skippedPersistenceUnavailable: true,
          error: lastError,
        };
      }
    }

    if (quotaBlockedUntilMs > 0 && now < quotaBlockedUntilMs) {
      const remainingMs = quotaBlockedUntilMs - now;
      nextPollDelayMs = remainingMs;
      return {
        ok: false,
        skippedQuotaWindow: true,
        quotaBlockedUntilMs,
        quotaRetryAtUtc,
        nextPollDelayMs: remainingMs,
      };
    }
    if (quotaBlockedUntilMs > 0 && now >= quotaBlockedUntilMs) {
      try {
        clearPersistedQuotaState();
        quotaBlockedUntilMs = 0;
        quotaRetryAtUtc = null;
      } catch (clearErr) {
        enterPersistenceDegraded(clearErr);
        return {
          ok: false,
          skippedPersistenceUnavailable: true,
          error: lastError,
        };
      }
    }

    try {
      // 1. Periodic metadata sync (fingerprint-skipped if unchanged)
      if (now - lastMetadataCheckMs >= metadataSyncIntervalMs) {
        await syncPermittedMetadata({ force: false, fullSync: true });
      }

      // 2. Poll/claim next local request (also piggybacks heartbeat on the Worker)
      const claimResp = await postCloudJson('/agent/requests/claim', {});
      lastHeartbeatMs = nowMsFn();
      lastHeartbeatUtc = new Date(lastHeartbeatMs).toISOString();

      // 3. Sync cloud inbox if Worker signaled pending items or fallback interval elapsed
      if ((claimResp && claimResp.hasPendingInbox === true) || now - lastInboxSyncMs >= inboxSyncIntervalMs) {
        await syncCloudInbox();
      }

      // 4. Fallback explicit heartbeat only if interval elapsed without claim refresh
      if (nowMsFn() - lastHeartbeatMs >= heartbeatIntervalMs) {
        await sendHeartbeat();
      }

      consecutiveFailures = 0;
      if (!claimResp || !claimResp.claimed) {
        consecutiveIdlePolls += 1;
        nextPollDelayMs = computeAdaptivePollIntervalMs(consecutiveIdlePolls, {
          activeMs: activePollIntervalMs,
          maxIdleMs: maxIdlePollIntervalMs,
        });
        transitionState('ONLINE', null);
        return { ok: true, processed: false, nextPollDelayMs };
      }

      consecutiveIdlePolls = 0;
      nextPollDelayMs = activePollIntervalMs;
      const outcome = await executeClaimedRequest(claimResp.claimed);
      transitionState('ONLINE', null);
      return { ok: true, processed: true, requestId: claimResp.claimed.requestId, outcome, nextPollDelayMs };
    } catch (err) {
      if (err && err.statusCode === 429) {
        applyQuotaCooldown(err.retryAfterMs, err.message);
      }
      throw err;
    }
  }

  async function runOnce() {
    if (inFlightRunPromise || inFlightRecoveryPromise) {
      return { ok: true, skippedConcurrent: true, nextPollDelayMs };
    }
    inFlightRunPromise = executeRunOnce().finally(() => {
      inFlightRunPromise = null;
    });
    return inFlightRunPromise;
  }

  function scheduleNext(delayMs) {
    if (!running || stopped || !quotaPersistenceHealthy || recoveryActive) return;
    clearNormalTimer();
    nextPollDelayMs = delayMs;
    timer = setTimeoutFn(async () => {
      timer = null;
      if (!running || stopped || !quotaPersistenceHealthy || recoveryActive) return;
      try {
        const res = await runOnce();
        if (!running || stopped || !quotaPersistenceHealthy || recoveryActive) return;
        scheduleNext(res.nextPollDelayMs || activePollIntervalMs);
      } catch (err) {
        consecutiveFailures += 1;
        if (err && err.statusCode === 429) {
          if (!quotaPersistenceHealthy || state === 'QUOTA_PERSISTENCE_DEGRADED' || stopped) {
            return;
          }
          const now = nowMsFn();
          if (quotaBlockedUntilMs > now) {
            scheduleNext(quotaBlockedUntilMs - now);
            return;
          }
          const res = applyQuotaCooldown(err.retryAfterMs, err.message);
          if (res.persisted && !stopped) {
            scheduleNext(res.delayMs);
          }
          return;
        }
        if (isPermanentStartupError(err)) {
          stopped = true;
          running = false;
          clearNormalTimer();
          clearRecoveryTimer();
          transitionState('START_FAILED', err.message);
          return;
        }
        transitionState('DEGRADED', err && err.message ? err.message : 'Network or cloud error');
        scheduleNext(computeBackoffMs(consecutiveFailures, {
          baseMs: errorBaseBackoffMs,
          maxMs: errorMaxBackoffMs,
          randomFn,
        }));
      }
    }, delayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function runBootstrapSequence() {
    transitionState('STARTING', null);
    try {
      await sendHeartbeat();
      await syncPermittedMetadata({ force: true, fullSync: true });
      await syncCloudInbox();
      initialBootstrapCompleted = true;
      if (stopped) return getStatus();
      transitionState('ONLINE', null);
      scheduleNext(activePollIntervalMs);
      return getStatus();
    } catch (err) {
      if (isPermanentStartupError(err)) {
        stopped = true;
        running = false;
        clearNormalTimer();
        clearRecoveryTimer();
        transitionState('START_FAILED', err && err.message ? err.message : 'Local Agent startup failed.');
        throw err;
      }
      consecutiveFailures += 1;
      if (err && err.statusCode === 429) {
        const res = applyQuotaCooldown(err.retryAfterMs, err.message);
        if (res.persisted && !stopped) {
          scheduleNext(res.delayMs);
        }
      } else if (!stopped) {
        transitionState('DEGRADED', err && err.message ? err.message : 'Transient startup failure');
        scheduleNext(computeBackoffMs(consecutiveFailures, {
          baseMs: errorBaseBackoffMs,
          maxMs: errorMaxBackoffMs,
          randomFn,
        }));
      }
      return getStatus();
    }
  }

  async function attemptPersistenceRecovery() {
    if (stopped) {
      clearRecoveryTimer();
      return { ok: false, stopped: true };
    }
    if (inFlightRecoveryPromise) {
      return { ok: true, skippedConcurrentRecovery: true };
    }
    if (inFlightRunPromise) {
      schedulePersistenceRecovery();
      return { ok: true, deferredForInFlightRun: true };
    }

    inFlightRecoveryPromise = (async () => {
      recoveryAttemptCount += 1;
      const now = nowMsFn();
      let persisted;
      try {
        verifyQuotaStorageReady();
        persisted = loadPersistedQuotaState(now);
        const activeUntilMs = Math.max(
          quotaBlockedUntilMs > now ? quotaBlockedUntilMs : 0,
          persisted.active ? persisted.quotaBlockedUntilMs : 0
        );
        if (activeUntilMs > now) {
          const clampedUntil = Math.min(activeUntilMs, now + maxRetryAfterMs);
          quotaBlockedUntilMs = clampedUntil;
          quotaRetryAtUtc = new Date(clampedUntil).toISOString();
          if (!persisted.active || persisted.quotaBlockedUntilMs < clampedUntil) {
            persistQuotaState(quotaBlockedUntilMs, quotaRetryAtUtc);
          }
          clearRecoveryTimer();
          recoveryAttemptCount = 0;
          if (stopped) return { ok: false, stopped: true };
          running = true;
          transitionState('QUOTA_DEGRADED', 'Quota storage recovered; active cooldown enforced.');
          scheduleNext(clampedUntil - now);
          return { ok: true, recovered: true, state: 'QUOTA_DEGRADED' };
        }
      } catch (storageErr) {
        enterPersistenceDegraded(storageErr);
        return { ok: false, recovered: false, error: lastError };
      }

      quotaBlockedUntilMs = 0;
      quotaRetryAtUtc = null;
      quotaCooldownDurable = false;
      clearRecoveryTimer();
      recoveryAttemptCount = 0;
      if (stopped) return { ok: false, stopped: true };

      running = true;
      if (!initialBootstrapCompleted) {
        try {
          await runBootstrapSequence();
          return { ok: true, recovered: true, state };
        } catch (err) {
          return { ok: false, recovered: false, error: err && err.message ? err.message : 'Startup recovery failed.' };
        }
      }

      try {
        const res = await executeRunOnce();
        if (!stopped && running && quotaPersistenceHealthy && !recoveryActive) {
          scheduleNext(res.nextPollDelayMs || activePollIntervalMs);
        }
        return { ok: true, recovered: true, state, runResult: res };
      } catch (err) {
        consecutiveFailures += 1;
        if (err && err.statusCode === 429) {
          if (quotaPersistenceHealthy && state !== 'QUOTA_PERSISTENCE_DEGRADED' && !stopped) {
            const nowAfter = nowMsFn();
            if (quotaBlockedUntilMs > nowAfter) {
              scheduleNext(quotaBlockedUntilMs - nowAfter);
            }
          }
        } else if (isPermanentStartupError(err)) {
          stopped = true;
          running = false;
          clearNormalTimer();
          clearRecoveryTimer();
          transitionState('START_FAILED', err.message);
        } else if (!stopped) {
          transitionState('DEGRADED', err && err.message ? err.message : 'Network or cloud error');
          scheduleNext(computeBackoffMs(consecutiveFailures, {
            baseMs: errorBaseBackoffMs,
            maxMs: errorMaxBackoffMs,
            randomFn,
          }));
        }
        return { ok: false, recovered: false, error: err && err.message ? err.message : 'Recovery run failed.' };
      }
    })().finally(() => {
      inFlightRecoveryPromise = null;
      const shouldRetry = pendingRecoveryRetry || (!stopped && (!quotaPersistenceHealthy || state === 'QUOTA_PERSISTENCE_DEGRADED'));
      pendingRecoveryRetry = false;
      if (shouldRetry && !stopped && !recoveryTimer) {
        schedulePersistenceRecovery();
      }
    });

    return inFlightRecoveryPromise;
  }

  async function start() {
    if (running) return getStatus();
    stopped = false;
    pendingRecoveryRetry = false;
    clearRecoveryTimer();
    recoveryAttemptCount = 0;
    running = true;
    consecutiveFailures = 0;
    consecutiveIdlePolls = 0;

    const now = nowMsFn();
    let persisted;
    try {
      verifyQuotaStorageReady();
      persisted = loadPersistedQuotaState(now);
      let activeUntilMs = Math.max(
        quotaBlockedUntilMs > now ? quotaBlockedUntilMs : 0,
        persisted.active ? persisted.quotaBlockedUntilMs : 0
      );
      if (activeUntilMs > now) {
        activeUntilMs = Math.min(activeUntilMs, now + maxRetryAfterMs);
        quotaBlockedUntilMs = activeUntilMs;
        quotaRetryAtUtc = new Date(activeUntilMs).toISOString();
        if (!persisted.active || persisted.quotaBlockedUntilMs < activeUntilMs) {
          persistQuotaState(quotaBlockedUntilMs, quotaRetryAtUtc);
        }
        const reasonMsg = persisted.reason === 'corrupt_fallback'
          ? 'Persisted quota cooldown state was malformed; applying safe fallback cooldown.'
          : 'Persisted cloud quota cooldown active.';
        transitionState('QUOTA_DEGRADED', reasonMsg);
        scheduleNext(activeUntilMs - now);
        return getStatus();
      }
    } catch (storageErr) {
      enterPersistenceDegraded(storageErr);
      return getStatus();
    }

    quotaBlockedUntilMs = 0;
    quotaRetryAtUtc = null;
    quotaCooldownDurable = false;
    return runBootstrapSequence();
  }

  function stop() {
    stopped = true;
    pendingRecoveryRetry = false;
    running = false;
    clearNormalTimer();
    clearRecoveryTimer();
    recoveryAttemptCount = 0;
    if (state !== 'START_FAILED') {
      transitionState('STOPPED', null);
    }
  }

  return {
    agentId,
    cloudOrigin,
    sendHeartbeat,
    syncPermittedMetadata,
    pollCloudInbox,
    syncCloudInbox,
    executeClaimedRequest,
    runOnce,
    start,
    stop,
    getStatus,
    get consecutiveFailures() {
      return consecutiveFailures;
    },
    get isRunning() {
      return running;
    },
  };
}

module.exports = {
  ALLOWED_LOCAL_TOOLS,
  DEFAULT_ACTIVE_POLL_MS,
  DEFAULT_MAX_IDLE_POLL_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_METADATA_SYNC_INTERVAL_MS,
  DEFAULT_INBOX_SYNC_INTERVAL_MS,
  DEFAULT_ERROR_BASE_BACKOFF_MS,
  DEFAULT_ERROR_MAX_BACKOFF_MS,
  DEFAULT_QUOTA_FALLBACK_MS,
  DEFAULT_MAX_RETRY_AFTER_MS,
  DEFAULT_QUOTA_STATE_FILE_NAME,
  DEFAULT_PERSISTENCE_RECOVERY_BASE_MS,
  DEFAULT_PERSISTENCE_RECOVERY_MAX_MS,
  parseRetryAfterMs,
  validateCloudBaseUrl,
  saveDpapiAgentToken,
  loadDpapiAgentToken,
  computeBackoffMs,
  computeAdaptivePollIntervalMs,
  isPermanentStartupError,
  createLocalAgentClient,
};

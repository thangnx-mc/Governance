// Owner Console local session authentication, Named Pipe bootstrap, CSRF, and rate limiting.
// Implements GOV-P2-3.0 (C1 & C1-R1) without exposing secrets in URLs, CLI args, or logs.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const SESSION_COOKIE_NAME = 'gov_session';
const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;
const DEFAULT_BOOTSTRAP_TTL_MS = 60 * 1000;
const DEFAULT_MAX_BOOTSTRAP_ATTEMPTS = 3;
const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function createAuthManager(options = {}) {
  const sessionSecret = crypto.randomBytes(32);
  const sessionTtlMs = Number.isInteger(options.sessionTtlMs) && options.sessionTtlMs > 0
    ? options.sessionTtlMs
    : DEFAULT_SESSION_TTL_MS;
  const bootstrapTtlMs = Number.isInteger(options.bootstrapTtlMs) && options.bootstrapTtlMs > 0
    ? options.bootstrapTtlMs
    : DEFAULT_BOOTSTRAP_TTL_MS;
  const maxBootstrapAttempts = Number.isInteger(options.maxBootstrapAttempts) && options.maxBootstrapAttempts > 0
    ? options.maxBootstrapAttempts
    : DEFAULT_MAX_BOOTSTRAP_ATTEMPTS;
  const rateLimitMax = Number.isInteger(options.rateLimitMax) && options.rateLimitMax > 0
    ? options.rateLimitMax
    : DEFAULT_RATE_LIMIT_MAX;
  const rateLimitWindowMs = Number.isInteger(options.rateLimitWindowMs) && options.rateLimitWindowMs > 0
    ? options.rateLimitWindowMs
    : DEFAULT_RATE_LIMIT_WINDOW_MS;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();

  const defaultPipePath = process.platform === 'win32'
    ? `\\\\.\\pipe\\governance-console-bootstrap-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    : path.join(os.tmpdir(), `governance-console-bootstrap-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`);
  const bootstrapPipePath = typeof options.bootstrapPipePath === 'string' && options.bootstrapPipePath.trim()
    ? options.bootstrapPipePath.trim()
    : defaultPipePath;

  const sessions = new Map();
  let activeBootstrap = null;
  let rateWindowStart = nowFn();
  let rateWindowCount = 0;
  let pipeServer = null;

  function signSessionId(sessionId) {
    return crypto.createHmac('sha256', sessionSecret).update(sessionId, 'utf8').digest('hex');
  }

  function issueBootstrapCode() {
    const now = nowFn();
    const code = crypto.randomBytes(16).toString('base64url');
    const expiresAt = now + bootstrapTtlMs;
    activeBootstrap = {
      digest: sha256Digest(code),
      expiresAt,
      attemptsRemaining: maxBootstrapAttempts,
    };
    return { code, expiresAt };
  }

  function createSession() {
    const now = nowFn();
    const sessionId = crypto.randomBytes(24).toString('base64url');
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = now + sessionTtlMs;
    const entry = {
      sessionId,
      csrfToken,
      createdAt: now,
      expiresAt,
    };
    sessions.set(sessionId, entry);
    const cookieValue = `${sessionId}.${signSessionId(sessionId)}`;
    return {
      ...entry,
      setCookieHeader: `${SESSION_COOKIE_NAME}=${cookieValue}; HttpOnly; SameSite=Strict; Path=/`,
    };
  }

  function formatClearSessionCookie() {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }

  function checkBootstrapRateLimit() {
    const now = nowFn();
    if (now - rateWindowStart >= rateLimitWindowMs) {
      rateWindowStart = now;
      rateWindowCount = 0;
    }
    rateWindowCount += 1;
    return rateWindowCount <= rateLimitMax;
  }

  function exchangeBootstrapCode(submittedCode) {
    if (!checkBootstrapRateLimit()) {
      return { ok: false, statusCode: 429, error: 'Too many authentication attempts. Try again later.' };
    }

    const now = nowFn();
    const candidate = typeof submittedCode === 'string' ? submittedCode.trim() : '';

    if (!activeBootstrap || now >= activeBootstrap.expiresAt || activeBootstrap.attemptsRemaining <= 0) {
      activeBootstrap = null;
      // Perform constant-time dummy comparison to avoid timing side channels.
      crypto.timingSafeEqual(sha256Digest(candidate), sha256Digest('dummy-bootstrap-code'));
      return { ok: false, statusCode: 401, error: 'Invalid or expired bootstrap code.' };
    }

    const candidateDigest = sha256Digest(candidate);
    const matches = crypto.timingSafeEqual(candidateDigest, activeBootstrap.digest);

    if (!matches) {
      activeBootstrap.attemptsRemaining -= 1;
      if (activeBootstrap.attemptsRemaining <= 0) {
        activeBootstrap = null;
      }
      return { ok: false, statusCode: 401, error: 'Invalid or expired bootstrap code.' };
    }

    // Single-use: purge bootstrap secret from memory immediately upon successful exchange.
    activeBootstrap = null;
    const session = createSession();
    return { ok: true, session };
  }

  function verifySessionCookie(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const raw = cookies[SESSION_COOKIE_NAME];
    if (typeof raw !== 'string') return null;

    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0 || dotIdx >= raw.length - 1) return null;

    const sessionId = raw.slice(0, dotIdx);
    const sigHex = raw.slice(dotIdx + 1);
    const expectedHex = signSessionId(sessionId);

    const sigBuf = Buffer.from(sigHex, 'utf8');
    const expBuf = Buffer.from(expectedHex, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const entry = sessions.get(sessionId);
    if (!entry) return null;
    if (nowFn() >= entry.expiresAt) {
      sessions.delete(sessionId);
      return null;
    }
    return entry;
  }

  function verifyCsrfToken(session, submittedHeader) {
    if (!session || typeof submittedHeader !== 'string' || !submittedHeader.trim()) {
      return false;
    }
    return crypto.timingSafeEqual(sha256Digest(submittedHeader.trim()), sha256Digest(session.csrfToken));
  }

  function revokeSession(session) {
    if (session && session.sessionId) {
      sessions.delete(session.sessionId);
    }
  }

  function startBootstrapPipe() {
    if (pipeServer) return Promise.resolve(bootstrapPipePath);
    if (process.platform !== 'win32' && fs.existsSync(bootstrapPipePath)) {
      try { fs.unlinkSync(bootstrapPipePath); } catch {}
    }
    pipeServer = net.createServer((socket) => {
      try {
        const issued = issueBootstrapCode();
        socket.end(JSON.stringify({ code: issued.code, expiresAt: issued.expiresAt }) + '\n');
      } catch {
        try { socket.destroy(); } catch {}
      }
    });
    return new Promise((resolve, reject) => {
      pipeServer.once('error', reject);
      pipeServer.listen(bootstrapPipePath, () => resolve(bootstrapPipePath));
    });
  }

  function stopBootstrapPipe() {
    if (!pipeServer) return Promise.resolve();
    const active = pipeServer;
    pipeServer = null;
    return new Promise((resolve) => {
      active.close(() => {
        if (process.platform !== 'win32' && fs.existsSync(bootstrapPipePath)) {
          try { fs.unlinkSync(bootstrapPipePath); } catch {}
        }
        resolve();
      });
    });
  }

  return {
    bootstrapPipePath,
    issueBootstrapCode,
    exchangeBootstrapCode,
    verifySessionCookie,
    verifyCsrfToken,
    revokeSession,
    formatClearSessionCookie,
    startBootstrapPipe,
    stopBootstrapPipe,
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_BOOTSTRAP_TTL_MS,
  DEFAULT_MAX_BOOTSTRAP_ATTEMPTS,
  createAuthManager,
};

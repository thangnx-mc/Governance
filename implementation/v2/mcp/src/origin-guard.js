'use strict';

const DEFAULT_TRUSTED_ORIGINS = Object.freeze([
  'https://chatgpt.com',
  'https://chat.openai.com',
]);

// Fetch Metadata contract for requests missing an Origin header:
// - Definite browser headers (`Sec-Fetch-Site`, `Sec-Fetch-Dest`, `Sec-Fetch-User`): ALWAYS browser-originated.
//   Only permitted on explicit top-level GET navigation (e.g., GET /oauth/authorize); rejected fail-closed (403) elsewhere.
// - `Sec-Fetch-Mode` alone (without `Sec-Fetch-Site`/`Sec-Fetch-Dest`/`Sec-Fetch-User`):
//   - Non-`cors` modes (`navigate`, `no-cors`, `same-origin`, `websocket`): browser-originated (403 unless top-level GET nav).
//   - `Sec-Fetch-Mode: cors` alone: signature of Node.js Undici fetch() / official @modelcontextprotocol/sdk.
//     Rejected fail-closed (403) if unauthenticated; permitted ONLY when authenticated with valid Host + Bearer token.
const DEFINITE_BROWSER_HEADERS = Object.freeze([
  'sec-fetch-site',
  'sec-fetch-dest',
  'sec-fetch-user',
]);

function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null' || trimmed === '*') return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return null;
  }
  return parsed.origin.toLowerCase();
}

function isLoopbackHostname(hostname) {
  if (typeof hostname !== 'string') return false;
  const h = hostname.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost';
}

function parseHostHeader(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  if (!trimmed || /[\s/\\@?#]/.test(trimmed)) return null;
  try {
    const u = new URL(`http://${trimmed}`);
    if (!u.hostname) return null;
    return {
      host: trimmed.toLowerCase(),
      hostname: u.hostname.toLowerCase(),
      port: u.port ? Number(u.port) : null,
    };
  } catch {
    return null;
  }
}

function validateHostHeader(rawHost, { expectedPort = null, publicHost = null } = {}) {
  const parsed = parseHostHeader(rawHost);
  if (!parsed) {
    return { ok: false, statusCode: 403, code: 'FORBIDDEN_HOST', message: 'Missing or malformed Host header.' };
  }

  if (isLoopbackHostname(parsed.hostname)) {
    if (expectedPort !== null && parsed.port !== null && parsed.port !== Number(expectedPort)) {
      return { ok: false, statusCode: 403, code: 'FORBIDDEN_HOST', message: 'Host port does not match listener port.' };
    }
    return { ok: true, hostType: 'loopback', host: parsed.host };
  }

  if (typeof publicHost === 'string' && publicHost.trim()) {
    const expectedPublic = publicHost.trim().toLowerCase();
    if (parsed.hostname === expectedPublic || parsed.host === expectedPublic) {
      return { ok: true, hostType: 'public_tunnel', host: parsed.host };
    }
  }

  return { ok: false, statusCode: 403, code: 'FORBIDDEN_HOST', message: 'Host header is not an allowed loopback or configured tunnel host.' };
}

function buildTrustedOriginSet({ trustedOrigins = [], publicOrigin = null } = {}) {
  const set = new Set(DEFAULT_TRUSTED_ORIGINS);
  if (typeof publicOrigin === 'string' && publicOrigin.trim()) {
    const norm = normalizeOrigin(publicOrigin);
    if (norm) set.add(norm);
  }
  if (Array.isArray(trustedOrigins)) {
    for (const candidate of trustedOrigins) {
      if (candidate === '*') {
        throw new Error('WILDCARD_ORIGIN_FORBIDDEN: Wildcard * is prohibited in trustedOrigins.');
      }
      const norm = normalizeOrigin(candidate);
      if (norm) set.add(norm);
    }
  }
  return set;
}

function classifyMissingOriginRequest(req, { isAuthenticated = false, allowTopLevelNavigationGet = false } = {}) {
  const headers = (req && req.headers) || {};
  const method = req && typeof req.method === 'string' ? req.method.toUpperCase() : '';
  const fetchMode = typeof headers['sec-fetch-mode'] === 'string' ? headers['sec-fetch-mode'].trim().toLowerCase() : '';
  const fetchDest = typeof headers['sec-fetch-dest'] === 'string' ? headers['sec-fetch-dest'].trim().toLowerCase() : '';
  const hasDefiniteBrowserHeader = DEFINITE_BROWSER_HEADERS.some(
    (h) => typeof headers[h] === 'string' && headers[h].trim().length > 0
  );

  const isTopLevelNavigation =
    allowTopLevelNavigationGet === true &&
    method === 'GET' &&
    (!fetchMode || fetchMode === 'navigate') &&
    (!fetchDest || fetchDest === 'document');

  if (hasDefiniteBrowserHeader) {
    if (isTopLevelNavigation) {
      return { ok: true, kind: 'browser_navigation_get', navigationGetWithoutOrigin: true };
    }
    return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Browser-originated request missing Origin header rejected.' };
  }

  if (fetchMode) {
    if (fetchMode === 'cors') {
      if (!isAuthenticated) {
        return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Unauthenticated request with Sec-Fetch-Mode: cors and missing Origin rejected.' };
      }
      return { ok: true, kind: 'authenticated_server_fetch_cors', authenticatedServerFetchWithoutOrigin: true };
    }
    if (fetchMode === 'navigate' && isTopLevelNavigation) {
      return { ok: true, kind: 'browser_navigation_get', navigationGetWithoutOrigin: true };
    }
    return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Browser-originated Sec-Fetch-Mode request missing Origin header rejected.' };
  }

  if (!isAuthenticated) {
    return { ok: false, statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthenticated request missing Origin header.' };
  }

  return { ok: true, kind: 'authenticated_non_browser' };
}

function validateOriginAndHost(req, { expectedPort = null, publicOrigin = null, publicHost = null, trustedOrigins = [], isAuthenticated = false, allowTopLevelNavigationGet = false } = {}) {
  const headers = (req && req.headers) || {};
  const hostResult = validateHostHeader(headers.host, { expectedPort, publicHost });
  if (!hostResult.ok) {
    return hostResult;
  }

  const allowSet = buildTrustedOriginSet({ trustedOrigins, publicOrigin });
  const rawOrigin = headers.origin;

  if (rawOrigin !== undefined) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized) {
      return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Malformed or null Origin header rejected.' };
    }
    if (!allowSet.has(normalized)) {
      return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Untrusted Origin header rejected.' };
    }
    return { ok: true, origin: normalized, host: hostResult.host, hostType: hostResult.hostType };
  }

  const missingOriginCheck = classifyMissingOriginRequest(req, { isAuthenticated, allowTopLevelNavigationGet });
  if (!missingOriginCheck.ok) {
    return {
      ok: false,
      statusCode: missingOriginCheck.statusCode,
      code: missingOriginCheck.code,
      message: missingOriginCheck.message,
    };
  }

  return {
    ok: true,
    origin: null,
    host: hostResult.host,
    hostType: hostResult.hostType,
    ...(missingOriginCheck.navigationGetWithoutOrigin ? { navigationGetWithoutOrigin: true } : {}),
    ...(missingOriginCheck.authenticatedServerFetchWithoutOrigin ? { authenticatedServerFetchWithoutOrigin: true } : {}),
  };
}

module.exports = {
  DEFAULT_TRUSTED_ORIGINS,
  DEFINITE_BROWSER_HEADERS,
  normalizeOrigin,
  isLoopbackHostname,
  parseHostHeader,
  validateHostHeader,
  buildTrustedOriginSet,
  classifyMissingOriginRequest,
  validateOriginAndHost,
};

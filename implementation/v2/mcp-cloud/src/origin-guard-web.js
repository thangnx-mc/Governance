// Web-Standard Origin, Host & Fetch Metadata Guard for Cloudflare Workers.
// Preserves the exact security contract of implementation/v2/mcp/src/origin-guard.js.

export const DEFAULT_TRUSTED_ORIGINS = Object.freeze([
  'https://chatgpt.com',
  'https://chat.openai.com',
]);

export const DEFINITE_BROWSER_HEADERS = Object.freeze([
  'sec-fetch-site',
  'sec-fetch-dest',
  'sec-fetch-user',
]);

export function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null' || trimmed === '*') return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return null;
  }
  return parsed.origin.toLowerCase();
}

export function isLoopbackHostname(hostname) {
  if (typeof hostname !== 'string') return false;
  const h = hostname.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost';
}

export function parseHostHeader(rawHost) {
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

export function validateHostHeader(rawHost, { publicHost = null, allowLoopback = false } = {}) {
  const parsed = parseHostHeader(rawHost);
  if (!parsed) {
    return { ok: false, statusCode: 403, code: 'FORBIDDEN_HOST', message: 'Missing or malformed Host header.' };
  }
  if (allowLoopback && isLoopbackHostname(parsed.hostname)) {
    return { ok: true, hostType: 'loopback', host: parsed.host };
  }
  if (typeof publicHost === 'string' && publicHost.trim()) {
    const expected = publicHost.trim().toLowerCase();
    if (parsed.hostname === expected || parsed.host === expected) {
      return { ok: true, hostType: 'public_worker', host: parsed.host };
    }
  }
  return { ok: false, statusCode: 403, code: 'FORBIDDEN_HOST', message: 'Host header is not an allowed Governance Worker host.' };
}

export function buildTrustedOriginSet({ trustedOrigins = [], publicOrigin = null } = {}) {
  const set = new Set(DEFAULT_TRUSTED_ORIGINS);
  if (typeof publicOrigin === 'string' && publicOrigin.trim()) {
    const norm = normalizeOrigin(publicOrigin);
    if (norm) set.add(norm);
  }
  for (const candidate of trustedOrigins || []) {
    if (candidate === '*') {
      throw new Error('WILDCARD_ORIGIN_FORBIDDEN: Wildcard * is prohibited in trustedOrigins.');
    }
    const norm = normalizeOrigin(candidate);
    if (norm) set.add(norm);
  }
  return set;
}

export function classifyMissingOriginRequest(request, { isAuthenticated = false, allowTopLevelNavigationGet = false } = {}) {
  const headers = request.headers;
  const method = String(request.method || '').toUpperCase();
  const fetchMode = (headers.get('sec-fetch-mode') || '').trim().toLowerCase();
  const fetchDest = (headers.get('sec-fetch-dest') || '').trim().toLowerCase();
  const hasDefiniteBrowserHeader = DEFINITE_BROWSER_HEADERS.some((h) => {
    const v = headers.get(h);
    return typeof v === 'string' && v.trim().length > 0;
  });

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

export function validateOriginAndHost(
  request,
  { publicOrigin = null, publicHost = null, trustedOrigins = [], allowLoopback = false, isAuthenticated = false, allowTopLevelNavigationGet = false } = {}
) {
  const rawHost = request.headers.get('host') || new URL(request.url).host;
  const hostResult = validateHostHeader(rawHost, { publicHost, allowLoopback });
  if (!hostResult.ok) return hostResult;

  const allowSet = buildTrustedOriginSet({ trustedOrigins, publicOrigin });
  const rawOrigin = request.headers.get('origin');

  if (rawOrigin !== null) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized) {
      return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Malformed or null Origin header rejected.' };
    }
    if (!allowSet.has(normalized)) {
      return { ok: false, statusCode: 403, code: 'FORBIDDEN_ORIGIN', message: 'Untrusted Origin header rejected.' };
    }
    return { ok: true, origin: normalized, host: hostResult.host, hostType: hostResult.hostType };
  }

  const missingCheck = classifyMissingOriginRequest(request, { isAuthenticated, allowTopLevelNavigationGet });
  if (!missingCheck.ok) {
    return {
      ok: false,
      statusCode: missingCheck.statusCode,
      code: missingCheck.code,
      message: missingCheck.message,
    };
  }
  return {
    ok: true,
    origin: null,
    host: hostResult.host,
    hostType: hostResult.hostType,
    ...(missingCheck.navigationGetWithoutOrigin ? { navigationGetWithoutOrigin: true } : {}),
    ...(missingCheck.authenticatedServerFetchWithoutOrigin ? { authenticatedServerFetchWithoutOrigin: true } : {}),
  };
}

'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { writeJsonAtomic } = require('../../core/src/core-store');
const {
  getDefaultWindowsPrincipal,
  applyAndVerifyRestrictiveAcl,
  verifyRestrictiveAcl,
} = require('../../core/src/owner-sid');

const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const VALID_SCOPES = Object.freeze(['mcp:read', 'mcp:inbox:write']);

class OAuthStoreError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'OAuthStoreError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function defaultProtectDpapi(plainText) {
  if (process.platform !== 'win32') {
    throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'DPAPI protection requires Windows.', 500);
  }
  const b64Plain = Buffer.from(plainText, 'utf8').toString('base64');
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $b64 = [Console]::In.ReadToEnd().Trim()
    $bytes = [Convert]::FromBase64String($b64)
    $enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Convert]::ToBase64String($enc)
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: b64Plain,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (res.status !== 0 || !res.stdout || !res.stdout.trim()) {
    throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'Failed to protect OAuth state with Windows DPAPI.', 500);
  }
  return res.stdout.trim();
}

function defaultUnprotectDpapi(cipherB64) {
  if (process.platform !== 'win32') {
    throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'DPAPI unprotection requires Windows.', 500);
  }
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $b64 = [Console]::In.ReadToEnd().Trim()
    $enc = [Convert]::FromBase64String($b64)
    $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [System.Text.Encoding]::UTF8.GetString($dec)
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: String(cipherB64 || ''),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (res.status !== 0 || !res.stdout) {
    throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'Failed to unprotect OAuth state with Windows DPAPI.', 500);
  }
  return res.stdout.trim();
}

function isAllowedRedirectUri(rawUri) {
  if (typeof rawUri !== 'string') return false;
  let u;
  try {
    u = new URL(rawUri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
  return false;
}

function computeS256Challenge(verifier) {
  return crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

function createOAuthStore(dataDir, options = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'dataDir is required for OAuthStore.', 500);
  }

  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const dpapiOps = options.dpapiOps || { protect: defaultProtectDpapi, unprotect: defaultUnprotectDpapi };
  const aclOps = options.aclOps || {
    getPrincipal: getDefaultWindowsPrincipal,
    applyAndVerify: applyAndVerifyRestrictiveAcl,
    verify: verifyRestrictiveAcl,
  };
  const statePath = path.join(dataDir, 'mcp-oauth-state.dpapi.json');

  let cachedOwnerSid = null;
  function getOwnerSid() {
    if (!cachedOwnerSid) {
      cachedOwnerSid = aclOps.getPrincipal().sid;
    }
    return cachedOwnerSid;
  }

  function createEmptyState() {
    return {
      schemaVersion: 1,
      signingSecretB64: crypto.randomBytes(32).toString('base64'),
      clients: {},
      authSessions: {},
      authCodes: {},
      refreshTokens: {},
      revokedAccessJtis: {},
    };
  }

  function saveState(state) {
    const ownerSid = getOwnerSid();
    const cipherB64 = dpapiOps.protect(JSON.stringify(state));
    writeJsonAtomic(statePath, {
      schemaVersion: 1,
      protection: 'dpapi-currentuser',
      ciphertext: cipherB64,
      updatedAtUtc: new Date(nowMsFn()).toISOString(),
    });
    const aclCheck = aclOps.applyAndVerify(statePath, ownerSid);
    if (!aclCheck || aclCheck.ok !== true) {
      throw new OAuthStoreError('AUTH_STORAGE_ERROR', (aclCheck && aclCheck.reason) || 'Failed to enforce restrictive ACL on OAuth store.', 500);
    }
  }

  function loadState() {
    if (!fs.existsSync(statePath)) {
      const fresh = createEmptyState();
      saveState(fresh);
      return fresh;
    }
    const ownerSid = getOwnerSid();
    const aclCheck = aclOps.verify(statePath, ownerSid);
    if (!aclCheck || aclCheck.ok !== true) {
      throw new OAuthStoreError('AUTH_STORAGE_ERROR', (aclCheck && aclCheck.reason) || 'OAuth state ACL verification failed.', 500);
    }
    let envelope;
    try {
      envelope = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'Corrupt OAuth state envelope.', 500);
    }
    if (!envelope || typeof envelope.ciphertext !== 'string' || !envelope.ciphertext) {
      throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'Missing DPAPI ciphertext in OAuth state.', 500);
    }
    let decoded;
    try {
      decoded = JSON.parse(dpapiOps.unprotect(envelope.ciphertext));
    } catch (err) {
      if (err instanceof OAuthStoreError) throw err;
      throw new OAuthStoreError('AUTH_STORAGE_ERROR', 'Failed to decode OAuth state.', 500);
    }
    if (!decoded.authSessions || typeof decoded.authSessions !== 'object') {
      decoded.authSessions = {};
    }
    return decoded;
  }

  function normalizeScopes(rawScope) {
    const requested = typeof rawScope === 'string' && rawScope.trim()
      ? rawScope.trim().split(/\s+/)
      : ['mcp:read'];
    const filtered = requested.filter((s) => VALID_SCOPES.includes(s));
    if (filtered.length !== requested.length || filtered.length === 0) {
      throw new OAuthStoreError('invalid_scope', 'Requested scope is invalid or unsupported.', 400);
    }
    return [...new Set(filtered)];
  }

  function signJwt(payload, signingSecretB64) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto
      .createHmac('sha256', Buffer.from(signingSecretB64, 'base64'))
      .update(`${header}.${body}`)
      .digest('base64url');
    return `${header}.${body}.${sig}`;
  }

  function verifyJwt(token, signingSecretB64) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', Buffer.from(signingSecretB64, 'base64'))
      .update(`${header}.${body}`)
      .digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
  }

  function registerClient({ client_name, redirect_uris, scope } = {}) {
    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
      throw new OAuthStoreError('invalid_client_metadata', 'redirect_uris must be a non-empty array.', 400);
    }
    for (const uri of redirect_uris) {
      if (!isAllowedRedirectUri(uri)) {
        throw new OAuthStoreError('invalid_redirect_uri', `Redirect URI rejected: ${String(uri)}`, 400);
      }
    }
    const scopes = scope ? normalizeScopes(scope) : [...VALID_SCOPES];
    const state = loadState();
    const clientId = `gov_mcp_${crypto.randomBytes(12).toString('hex')}`;
    const record = {
      client_id: clientId,
      client_name: typeof client_name === 'string' && client_name.trim() ? client_name.trim().slice(0, 120) : 'MCP Client',
      redirect_uris: [...redirect_uris],
      scope: scopes.join(' '),
      createdAtUtc: new Date(nowMsFn()).toISOString(),
    };
    state.clients[clientId] = record;
    saveState(state);
    return record;
  }

  function getClient(clientId) {
    if (typeof clientId !== 'string' || !clientId.trim()) return null;
    const state = loadState();
    return state.clients[clientId.trim()] || null;
  }

  function createAuthSession({
    clientId,
    redirectUri,
    state = '',
    scope,
    codeChallenge,
    codeChallengeMethod,
    resource = null,
  }) {
    if (codeChallengeMethod !== 'S256' || typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw new OAuthStoreError('invalid_request', 'PKCE S256 code_challenge is mandatory.', 400);
    }
    const data = loadState();
    const client = data.clients[clientId];
    if (!client || !client.redirect_uris.includes(redirectUri)) {
      throw new OAuthStoreError('invalid_request', 'Unknown client_id or mismatched redirect_uri.', 400);
    }
    const scopes = normalizeScopes(scope);
    const now = nowMsFn();
    for (const [k, v] of Object.entries(data.authSessions)) {
      if (!v || now > v.expiresAtMs || v.used) {
        delete data.authSessions[k];
      }
    }
    const sessionId = crypto.randomBytes(24).toString('hex');
    const expiresAtMs = now + AUTH_CODE_TTL_MS;
    data.authSessions[sessionId] = {
      clientId,
      redirectUri,
      state: typeof state === 'string' ? state : '',
      scope: scopes.join(' '),
      codeChallenge,
      codeChallengeMethod: 'S256',
      resource: typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null,
      expiresAtMs,
      used: false,
    };
    saveState(data);
    return { sessionId, expiresAtMs };
  }

  function consumeAuthSession({ sessionId, clientId, redirectUri, state } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new OAuthStoreError('invalid_request', 'Invalid or expired authorization session.', 400);
    }
    const data = loadState();
    const rec = data.authSessions[sessionId.trim()];
    const now = nowMsFn();
    if (!rec || rec.used === true || now > rec.expiresAtMs) {
      if (rec) {
        delete data.authSessions[sessionId.trim()];
        saveState(data);
      }
      throw new OAuthStoreError('invalid_request', 'Invalid or expired authorization session.', 400);
    }
    if (
      (typeof clientId === 'string' && clientId !== rec.clientId) ||
      (typeof redirectUri === 'string' && redirectUri !== rec.redirectUri) ||
      (typeof state === 'string' && state !== rec.state)
    ) {
      throw new OAuthStoreError('invalid_request', 'Authorization session binding mismatch.', 400);
    }
    rec.used = true;
    saveState(data);
    return { ...rec };
  }

  function createAuthorizationCode({
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    scope,
    ownerConfirmed,
    sub = 'owner-oauth-approved',
    resource = null,
  }) {
    if (ownerConfirmed !== true) {
      throw new OAuthStoreError('access_denied', 'Explicit Owner confirmation is required.', 403);
    }
    if (codeChallengeMethod !== 'S256' || typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw new OAuthStoreError('invalid_request', 'PKCE S256 code_challenge is mandatory.', 400);
    }
    const state = loadState();
    const client = state.clients[clientId];
    if (!client || !client.redirect_uris.includes(redirectUri)) {
      throw new OAuthStoreError('invalid_request', 'Unknown client_id or mismatched redirect_uri.', 400);
    }
    const scopes = normalizeScopes(scope);
    const code = crypto.randomBytes(24).toString('base64url');
    const now = nowMsFn();
    state.authCodes[code] = {
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scopes,
      sub,
      resource: typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null,
      expiresAtMs: now + AUTH_CODE_TTL_MS,
      used: false,
    };
    saveState(state);
    return code;
  }

  function issueTokenPair(state, { clientId, scopes, sub, resource = null, familyId = null }) {
    const now = nowMsFn();
    const jti = crypto.randomBytes(16).toString('hex');
    const accessToken = signJwt({
      iss: 'governance-v2-core',
      sub,
      client_id: clientId,
      ...(resource ? { aud: resource } : {}),
      scope: scopes.join(' '),
      jti,
      iat: Math.floor(now / 1000),
      exp: Math.floor((now + ACCESS_TOKEN_TTL_MS) / 1000),
    }, state.signingSecretB64);

    const refreshToken = `govrt_${crypto.randomBytes(24).toString('base64url')}`;
    const fam = familyId || crypto.randomBytes(12).toString('hex');
    state.refreshTokens[refreshToken] = {
      clientId,
      scopes,
      sub,
      resource: resource || null,
      familyId: fam,
      expiresAtMs: now + REFRESH_TOKEN_TTL_MS,
      rotated: false,
      revoked: false,
    };

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }

  function exchangeAuthorizationCode({ code, clientId, redirectUri, codeVerifier, resource = null, defaultResource = null }) {
    if (typeof code !== 'string' || typeof codeVerifier !== 'string' || !codeVerifier) {
      throw new OAuthStoreError('invalid_request', 'code and code_verifier are required.', 400);
    }
    const state = loadState();
    const rec = state.authCodes[code];
    if (!rec) {
      throw new OAuthStoreError('invalid_grant', 'Unknown authorization code.', 400);
    }
    if (rec.used) {
      // Replay detected: fail closed
      throw new OAuthStoreError('invalid_grant', 'Authorization code has already been used.', 400);
    }
    const now = nowMsFn();
    rec.used = true;
    const normReqRes = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;
    if (now > rec.expiresAtMs || rec.clientId !== clientId || rec.redirectUri !== redirectUri) {
      saveState(state);
      throw new OAuthStoreError('invalid_grant', 'Authorization code expired or client/redirect_uri mismatch.', 400);
    }
    if (rec.resource && normReqRes && rec.resource !== normReqRes) {
      saveState(state);
      throw new OAuthStoreError('invalid_target', 'Requested resource does not match authorization grant.', 400);
    }
    if (computeS256Challenge(codeVerifier) !== rec.codeChallenge) {
      saveState(state);
      throw new OAuthStoreError('invalid_grant', 'PKCE code_verifier verification failed.', 400);
    }
    const normDefaultRes = typeof defaultResource === 'string' && defaultResource.trim() ? defaultResource.trim().replace(/\/+$/, '') : null;
    const effectiveResource = rec.resource || normReqRes || normDefaultRes || null;
    const tokens = issueTokenPair(state, { clientId: rec.clientId, scopes: rec.scopes, sub: rec.sub, resource: effectiveResource });
    saveState(state);
    return tokens;
  }

  function exchangeRefreshToken({ refreshToken, clientId, resource = null, defaultResource = null }) {
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new OAuthStoreError('invalid_request', 'refresh_token is required.', 400);
    }
    const state = loadState();
    const rec = state.refreshTokens[refreshToken];
    if (!rec || rec.clientId !== clientId) {
      throw new OAuthStoreError('invalid_grant', 'Unknown refresh token.', 400);
    }
    if (rec.revoked || rec.rotated) {
      // Refresh token reuse: revoke entire token family fail-closed
      for (const rt of Object.values(state.refreshTokens)) {
        if (rt.familyId === rec.familyId) rt.revoked = true;
      }
      saveState(state);
      throw new OAuthStoreError('invalid_grant', 'Refresh token has been rotated or revoked.', 400);
    }
    const now = nowMsFn();
    if (now > rec.expiresAtMs) {
      rec.revoked = true;
      saveState(state);
      throw new OAuthStoreError('invalid_grant', 'Refresh token expired.', 400);
    }
    const normReqRes = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;
    const normDefaultRes = typeof defaultResource === 'string' && defaultResource.trim() ? defaultResource.trim().replace(/\/+$/, '') : null;
    if (rec.resource && normReqRes && rec.resource !== normReqRes) {
      throw new OAuthStoreError('invalid_target', 'Requested resource does not match refresh grant.', 400);
    }
    rec.rotated = true;
    const tokens = issueTokenPair(state, {
      clientId: rec.clientId,
      scopes: rec.scopes,
      sub: rec.sub,
      resource: rec.resource || normReqRes || normDefaultRes || null,
      familyId: rec.familyId,
    });
    saveState(state);
    return tokens;
  }

  function revokeToken(token) {
    if (typeof token !== 'string' || !token) return { ok: true };
    const state = loadState();
    if (state.refreshTokens[token]) {
      const fam = state.refreshTokens[token].familyId;
      for (const rt of Object.values(state.refreshTokens)) {
        if (rt.familyId === fam) rt.revoked = true;
      }
      saveState(state);
      return { ok: true };
    }
    const claims = verifyJwt(token, state.signingSecretB64);
    if (claims && claims.jti) {
      state.revokedAccessJtis[claims.jti] = claims.exp || Math.floor(nowMsFn() / 1000);
      saveState(state);
    }
    return { ok: true };
  }

  function revokeAll() {
    const state = createEmptyState();
    saveState(state);
    return { ok: true };
  }

  function verifyAccessToken(token, { expectedAudience = null } = {}) {
    const state = loadState();
    const claims = verifyJwt(token, state.signingSecretB64);
    if (!claims || typeof claims.sub !== 'string' || typeof claims.scope !== 'string') {
      return { ok: false, code: 'INVALID_TOKEN', message: 'Bearer token is invalid.' };
    }
    const nowSec = Math.floor(nowMsFn() / 1000);
    if (typeof claims.exp !== 'number' || nowSec >= claims.exp) {
      return { ok: false, code: 'TOKEN_EXPIRED', message: 'Bearer token expired.' };
    }
    if (claims.jti && state.revokedAccessJtis[claims.jti]) {
      return { ok: false, code: 'TOKEN_REVOKED', message: 'Bearer token has been revoked.' };
    }
    if (expectedAudience) {
      const normExpected = String(expectedAudience).trim().replace(/\/+$/, '');
      const normAud = typeof claims.aud === 'string' ? claims.aud.trim().replace(/\/+$/, '') : '';
      if (!normAud || normExpected !== normAud) {
        return { ok: false, code: 'INVALID_AUDIENCE', message: 'Bearer token audience is missing or does not match MCP resource.' };
      }
    }
    return {
      ok: true,
      sub: claims.sub,
      clientId: claims.client_id,
      aud: claims.aud || null,
      scopes: claims.scope.split(/\s+/).filter(Boolean),
    };
  }

  return {
    statePath,
    registerClient,
    getClient,
    createAuthSession,
    consumeAuthSession,
    createAuthorizationCode,
    exchangeAuthorizationCode,
    exchangeRefreshToken,
    revokeToken,
    revokeAll,
    verifyAccessToken,
  };
}

module.exports = {
  ACCESS_TOKEN_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  AUTH_CODE_TTL_MS,
  VALID_SCOPES,
  OAuthStoreError,
  defaultProtectDpapi,
  defaultUnprotectDpapi,
  isAllowedRedirectUri,
  computeS256Challenge,
  createOAuthStore,
};

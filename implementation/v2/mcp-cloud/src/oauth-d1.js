// D1-backed OAuth 2.1 + PKCE (S256) + RFC 8707 Audience Enforcement for Cloudflare Workers.

import {
  randomBase64Url,
  randomHex,
  sha256Base64Url,
  sha256Hex,
  signHs256Jwt,
  timingSafeEqualStr,
  verifyHs256Jwt,
} from './crypto-web.js';

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
export const VALID_SCOPES = Object.freeze(['mcp:read', 'mcp:inbox:write']);

export class OAuthD1Error extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'OAuthD1Error';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function isAllowedRedirectUri(rawUri) {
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

export function normalizeScopes(rawScope) {
  const requested = typeof rawScope === 'string' && rawScope.trim()
    ? rawScope.trim().split(/\s+/)
    : ['mcp:read'];
  const filtered = requested.filter((s) => VALID_SCOPES.includes(s));
  if (filtered.length !== requested.length || filtered.length === 0) {
    throw new OAuthD1Error('invalid_scope', 'Requested scope is invalid or unsupported.', 400);
  }
  return [...new Set(filtered)];
}

export function createOAuthD1Store(db, { signingSecretB64, nowMsFn = () => Date.now() } = {}) {
  if (!db) throw new OAuthD1Error('AUTH_STORAGE_ERROR', 'D1 database binding is required.', 500);
  if (typeof signingSecretB64 !== 'string' || !signingSecretB64.trim()) {
    throw new OAuthD1Error('AUTH_CONFIG_ERROR', 'OAUTH_SIGNING_SECRET is not configured.', 500);
  }

  async function registerClient({ client_name, redirect_uris, scope } = {}) {
    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
      throw new OAuthD1Error('invalid_client_metadata', 'redirect_uris must be a non-empty array.', 400);
    }
    for (const uri of redirect_uris) {
      if (!isAllowedRedirectUri(uri)) {
        throw new OAuthD1Error('invalid_redirect_uri', `Redirect URI rejected: ${String(uri)}`, 400);
      }
    }
    const scopes = scope ? normalizeScopes(scope) : [...VALID_SCOPES];
    const clientId = `gov_mcp_${randomHex(12)}`;
    const record = {
      client_id: clientId,
      client_name: typeof client_name === 'string' && client_name.trim() ? client_name.trim().slice(0, 120) : 'MCP Client',
      redirect_uris: [...redirect_uris],
      scope: scopes.join(' '),
      createdAtUtc: new Date(nowMsFn()).toISOString(),
    };
    await db
      .prepare('INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, scope, created_at_utc) VALUES (?, ?, ?, ?, ?)')
      .bind(record.client_id, record.client_name, JSON.stringify(record.redirect_uris), record.scope, record.createdAtUtc)
      .run();
    return record;
  }

  async function getClient(clientId) {
    if (typeof clientId !== 'string' || !clientId.trim()) return null;
    const row = await db
      .prepare('SELECT client_id, client_name, redirect_uris_json, scope, created_at_utc FROM oauth_clients WHERE client_id = ?')
      .bind(clientId.trim())
      .first();
    if (!row) return null;
    return {
      client_id: row.client_id,
      client_name: row.client_name,
      redirect_uris: JSON.parse(row.redirect_uris_json),
      scope: row.scope,
      createdAtUtc: row.created_at_utc,
    };
  }

  async function createAuthSession({
    clientId,
    redirectUri,
    state = '',
    scope,
    codeChallenge,
    codeChallengeMethod,
    resource = null,
  }) {
    if (codeChallengeMethod !== 'S256' || typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw new OAuthD1Error('invalid_request', 'PKCE S256 code_challenge is mandatory.', 400);
    }
    const client = await getClient(clientId);
    if (!client || !client.redirect_uris.includes(redirectUri)) {
      throw new OAuthD1Error('invalid_request', 'Unknown client_id or mismatched redirect_uri.', 400);
    }
    const scopes = normalizeScopes(scope);
    const now = nowMsFn();
    // Opportunistic cleanup of expired sessions
    await db.prepare('DELETE FROM oauth_auth_sessions WHERE expires_at_ms < ? OR used = 1').bind(now).run();

    const sessionId = randomHex(24);
    const expiresAtMs = now + AUTH_CODE_TTL_MS;
    const normResource = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;

    await db
      .prepare(
        `INSERT INTO oauth_auth_sessions
         (session_id, client_id, redirect_uri, state, scope, code_challenge, code_challenge_method, resource, expires_at_ms, used)
         VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, 0)`
      )
      .bind(sessionId, clientId, redirectUri, typeof state === 'string' ? state : '', scopes.join(' '), codeChallenge, normResource, expiresAtMs)
      .run();

    return { sessionId, expiresAtMs };
  }

  async function consumeAuthSession({ sessionId, clientId, redirectUri, state } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new OAuthD1Error('invalid_request', 'Invalid or expired authorization session.', 400);
    }
    const sid = sessionId.trim();
    const rec = await db
      .prepare('SELECT * FROM oauth_auth_sessions WHERE session_id = ?')
      .bind(sid)
      .first();
    const now = nowMsFn();
    if (!rec || rec.used === 1 || now > rec.expires_at_ms) {
      if (rec) {
        await db.prepare('DELETE FROM oauth_auth_sessions WHERE session_id = ?').bind(sid).run();
      }
      throw new OAuthD1Error('invalid_request', 'Invalid or expired authorization session.', 400);
    }
    if (
      (typeof clientId === 'string' && clientId !== rec.client_id) ||
      (typeof redirectUri === 'string' && redirectUri !== rec.redirect_uri) ||
      (typeof state === 'string' && state !== rec.state)
    ) {
      throw new OAuthD1Error('invalid_request', 'Authorization session binding mismatch.', 400);
    }

    const upd = await db
      .prepare('UPDATE oauth_auth_sessions SET used = 1 WHERE session_id = ? AND used = 0 AND expires_at_ms >= ?')
      .bind(sid, now)
      .run();
    if (!upd.meta || upd.meta.changes !== 1) {
      throw new OAuthD1Error('invalid_request', 'Authorization session already consumed.', 400);
    }

    return {
      clientId: rec.client_id,
      redirectUri: rec.redirect_uri,
      state: rec.state,
      scope: rec.scope,
      codeChallenge: rec.code_challenge,
      codeChallengeMethod: rec.code_challenge_method,
      resource: rec.resource,
      expiresAtMs: rec.expires_at_ms,
    };
  }

  async function createAuthorizationCode({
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
      throw new OAuthD1Error('access_denied', 'Explicit Owner confirmation is required.', 403);
    }
    if (codeChallengeMethod !== 'S256' || typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw new OAuthD1Error('invalid_request', 'PKCE S256 code_challenge is mandatory.', 400);
    }
    const client = await getClient(clientId);
    if (!client || !client.redirect_uris.includes(redirectUri)) {
      throw new OAuthD1Error('invalid_request', 'Unknown client_id or mismatched redirect_uri.', 400);
    }
    const scopes = normalizeScopes(scope);
    const code = randomBase64Url(24);
    const now = nowMsFn();
    const normResource = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;

    await db
      .prepare(
        `INSERT INTO oauth_auth_codes
         (code, client_id, redirect_uri, code_challenge, code_challenge_method, scopes_json, sub, resource, expires_at_ms, used)
         VALUES (?, ?, ?, ?, 'S256', ?, ?, ?, ?, 0)`
      )
      .bind(code, clientId, redirectUri, codeChallenge, JSON.stringify(scopes), sub, normResource, now + AUTH_CODE_TTL_MS)
      .run();

    return code;
  }

  async function issueTokenPair({ clientId, scopes, sub, resource = null, familyId = null }) {
    const now = nowMsFn();
    const jti = randomHex(16);
    const accessToken = await signHs256Jwt(
      {
        iss: 'governance-v2-cloud',
        sub,
        client_id: clientId,
        ...(resource ? { aud: resource } : {}),
        scope: scopes.join(' '),
        jti,
        iat: Math.floor(now / 1000),
        exp: Math.floor((now + ACCESS_TOKEN_TTL_MS) / 1000),
      },
      signingSecretB64
    );

    const refreshToken = `govrt_${randomBase64Url(24)}`;
    const tokenHash = await sha256Hex(refreshToken);
    const fam = familyId || randomHex(12);

    await db
      .prepare(
        `INSERT INTO oauth_refresh_tokens
         (token_hash, client_id, scopes_json, sub, resource, family_id, expires_at_ms, rotated, revoked)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)`
      )
      .bind(tokenHash, clientId, JSON.stringify(scopes), sub, resource || null, fam, now + REFRESH_TOKEN_TTL_MS)
      .run();

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }

  async function exchangeAuthorizationCode({ code, clientId, redirectUri, codeVerifier, resource = null, defaultResource = null }) {
    if (typeof code !== 'string' || typeof codeVerifier !== 'string' || !codeVerifier) {
      throw new OAuthD1Error('invalid_request', 'code and code_verifier are required.', 400);
    }
    const rec = await db.prepare('SELECT * FROM oauth_auth_codes WHERE code = ?').bind(code).first();
    if (!rec) {
      throw new OAuthD1Error('invalid_grant', 'Unknown authorization code.', 400);
    }
    if (rec.used === 1) {
      throw new OAuthD1Error('invalid_grant', 'Authorization code has already been used.', 400);
    }
    const upd = await db.prepare('UPDATE oauth_auth_codes SET used = 1 WHERE code = ? AND used = 0').bind(code).run();
    if (!upd.meta || upd.meta.changes !== 1) {
      throw new OAuthD1Error('invalid_grant', 'Authorization code has already been used.', 400);
    }

    const now = nowMsFn();
    const normReqRes = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;
    if (now > rec.expires_at_ms || rec.client_id !== clientId || rec.redirect_uri !== redirectUri) {
      throw new OAuthD1Error('invalid_grant', 'Authorization code expired or client/redirect_uri mismatch.', 400);
    }
    if (rec.resource && normReqRes && rec.resource !== normReqRes) {
      throw new OAuthD1Error('invalid_target', 'Requested resource does not match authorization grant.', 400);
    }
    const computedChallenge = await sha256Base64Url(codeVerifier);
    if (!timingSafeEqualStr(computedChallenge, rec.code_challenge)) {
      throw new OAuthD1Error('invalid_grant', 'PKCE code_verifier verification failed.', 400);
    }

    const normDefaultRes = typeof defaultResource === 'string' && defaultResource.trim() ? defaultResource.trim().replace(/\/+$/, '') : null;
    const effectiveResource = rec.resource || normReqRes || normDefaultRes || null;
    return issueTokenPair({
      clientId: rec.client_id,
      scopes: JSON.parse(rec.scopes_json),
      sub: rec.sub,
      resource: effectiveResource,
    });
  }

  async function exchangeRefreshToken({ refreshToken, clientId, resource = null, defaultResource = null }) {
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new OAuthD1Error('invalid_request', 'refresh_token is required.', 400);
    }
    const tokenHash = await sha256Hex(refreshToken);
    const rec = await db.prepare('SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?').bind(tokenHash).first();
    if (!rec || rec.client_id !== clientId) {
      throw new OAuthD1Error('invalid_grant', 'Unknown refresh token.', 400);
    }
    if (rec.revoked === 1 || rec.rotated === 1) {
      await db.prepare('UPDATE oauth_refresh_tokens SET revoked = 1 WHERE family_id = ?').bind(rec.family_id).run();
      throw new OAuthD1Error('invalid_grant', 'Refresh token has been rotated or revoked.', 400);
    }
    const now = nowMsFn();
    if (now > rec.expires_at_ms) {
      await db.prepare('UPDATE oauth_refresh_tokens SET revoked = 1 WHERE token_hash = ?').bind(tokenHash).run();
      throw new OAuthD1Error('invalid_grant', 'Refresh token expired.', 400);
    }
    const normReqRes = typeof resource === 'string' && resource.trim() ? resource.trim().replace(/\/+$/, '') : null;
    const normDefaultRes = typeof defaultResource === 'string' && defaultResource.trim() ? defaultResource.trim().replace(/\/+$/, '') : null;
    if (rec.resource && normReqRes && rec.resource !== normReqRes) {
      throw new OAuthD1Error('invalid_target', 'Requested resource does not match refresh grant.', 400);
    }

    const upd = await db
      .prepare('UPDATE oauth_refresh_tokens SET rotated = 1 WHERE token_hash = ? AND rotated = 0 AND revoked = 0')
      .bind(tokenHash)
      .run();
    if (!upd.meta || upd.meta.changes !== 1) {
      await db.prepare('UPDATE oauth_refresh_tokens SET revoked = 1 WHERE family_id = ?').bind(rec.family_id).run();
      throw new OAuthD1Error('invalid_grant', 'Refresh token has already been rotated.', 400);
    }

    return issueTokenPair({
      clientId: rec.client_id,
      scopes: JSON.parse(rec.scopes_json),
      sub: rec.sub,
      resource: rec.resource || normReqRes || normDefaultRes || null,
      familyId: rec.family_id,
    });
  }

  async function revokeToken(token) {
    if (typeof token !== 'string' || !token) return { ok: true };
    const tokenHash = await sha256Hex(token);
    const rt = await db.prepare('SELECT family_id FROM oauth_refresh_tokens WHERE token_hash = ?').bind(tokenHash).first();
    if (rt) {
      await db.prepare('UPDATE oauth_refresh_tokens SET revoked = 1 WHERE family_id = ?').bind(rt.family_id).run();
      return { ok: true };
    }
    const claims = await verifyHs256Jwt(token, signingSecretB64);
    if (claims && claims.jti) {
      const expSec = typeof claims.exp === 'number' ? claims.exp : Math.floor(nowMsFn() / 1000);
      await db
        .prepare('INSERT OR REPLACE INTO oauth_revoked_jtis (jti, exp_sec) VALUES (?, ?)')
        .bind(claims.jti, expSec)
        .run();
    }
    return { ok: true };
  }

  async function verifyAccessToken(token, { expectedAudience = null } = {}) {
    const claims = await verifyHs256Jwt(token, signingSecretB64);
    if (!claims || typeof claims.sub !== 'string' || typeof claims.scope !== 'string') {
      return { ok: false, code: 'INVALID_TOKEN', message: 'Bearer token is invalid.' };
    }
    const nowSec = Math.floor(nowMsFn() / 1000);
    if (typeof claims.exp !== 'number' || nowSec >= claims.exp) {
      return { ok: false, code: 'TOKEN_EXPIRED', message: 'Bearer token expired.' };
    }
    if (claims.jti) {
      const revoked = await db.prepare('SELECT jti FROM oauth_revoked_jtis WHERE jti = ?').bind(claims.jti).first();
      if (revoked) {
        return { ok: false, code: 'TOKEN_REVOKED', message: 'Bearer token has been revoked.' };
      }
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
    registerClient,
    getClient,
    createAuthSession,
    consumeAuthSession,
    createAuthorizationCode,
    exchangeAuthorizationCode,
    exchangeRefreshToken,
    revokeToken,
    verifyAccessToken,
  };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readSecretDpapiFile, sha256Hex, writeFileAtomic, writeSecretDpapiFile } from '@governance/core';
import { loadVerifiedOAuthPairingGrants } from '@governance/owner-cli/loader';

export const DEFAULT_ALLOWED_REDIRECT_URIS = [
  'https://chatgpt.com/connector_platform_oauth_redirect',
] as const;

export const DEFAULT_MAX_REGISTERED_CLIENTS = 16;

export const SUPPORTED_SCOPES = [
  'mcp:read',
  'mcp:docs:write',
  'mcp:validate',
  'mcp:app:write',
] as const;

export type McpScope = (typeof SUPPORTED_SCOPES)[number];

export class OAuthHttpError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;

  constructor(statusCode: number, errorCode: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAtMs: number;
  approvedByOwner: boolean;
}

interface AuthCodeRecord {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scopes: string[];
  resource: string;
  expiresAtMs: number;
  consumed: boolean;
}

interface RefreshTokenRecord {
  tokenHashHex: string;
  clientId: string;
  scopes: string[];
  resource: string;
  expiresAtMs: number;
  consumed: boolean;
}

interface PersistedOAuthState {
  version: 1;
  approvedClients: RegisteredClient[];
  revokedClients: string[];
  refreshTokens: RefreshTokenRecord[];
}

export interface VerifiedAccessToken {
  sub: string;
  aud: string;
  iss: string;
  scope: string;
  scopes: ReadonlySet<string>;
  jti: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function computeS256Challenge(codeVerifier: string): string {
  return base64UrlEncode(crypto.createHash('sha256').update(codeVerifier, 'ascii').digest());
}

export class GovernanceOAuthProvider {
  readonly #signingKey: Buffer;
  readonly #issuer: string;
  readonly #resourceOrigin: string;
  readonly #dataDir?: string;
  readonly #allowedRedirectUris: ReadonlySet<string>;
  readonly #maxRegisteredClients: number;
  readonly #clients = new Map<string, RegisteredClient>();
  readonly #revokedClients = new Set<string>();
  readonly #authCodes = new Map<string, AuthCodeRecord>();
  readonly #refreshTokens = new Map<string, RefreshTokenRecord>();
  readonly #nowFn: () => number;

  constructor(options: {
    issuer: string;
    resourceOrigin: string;
    dataDir?: string;
    allowedRedirectUris?: readonly string[];
    maxRegisteredClients?: number;
    signingKey?: Buffer;
    nowFn?: () => number;
  }) {
    this.#issuer = options.issuer;
    this.#resourceOrigin = options.resourceOrigin;
    this.#dataDir = options.dataDir;
    this.#allowedRedirectUris = new Set(
      options.allowedRedirectUris ?? DEFAULT_ALLOWED_REDIRECT_URIS,
    );
    this.#maxRegisteredClients = options.maxRegisteredClients ?? DEFAULT_MAX_REGISTERED_CLIENTS;
    this.#nowFn = options.nowFn ?? (() => Date.now());
    this.#signingKey = this.#loadOrCreateSigningKey(options.signingKey);
    this.#loadPersistedState();
  }

  #signingKeyPath(): string {
    return path.join(path.resolve(this.#dataDir!), 'secrets', 'oauth-signing-key.dpapi.json');
  }

  #statePath(): string {
    return path.join(path.resolve(this.#dataDir!), 'secrets', 'oauth-state.dpapi.json');
  }

  #loadOrCreateSigningKey(explicitKey?: Buffer): Buffer {
    if (explicitKey) {
      return explicitKey;
    }
    if (!this.#dataDir) {
      return crypto.randomBytes(32);
    }
    const keyPath = this.#signingKeyPath();
    if (fs.existsSync(keyPath)) {
      const hex = readSecretDpapiFile(keyPath).trim();
      if (!/^[a-f0-9]{64}$/i.test(hex)) {
        throw new Error('CORRUPTED_OAUTH_SIGNING_KEY');
      }
      return Buffer.from(hex, 'hex');
    }
    const generated = crypto.randomBytes(32);
    writeSecretDpapiFile(keyPath, generated.toString('hex'));
    return generated;
  }

  #loadPersistedState(): void {
    if (!this.#dataDir) return;
    const stPath = this.#statePath();
    if (!fs.existsSync(stPath)) return;
    const raw = readSecretDpapiFile(stPath);
    const parsed = JSON.parse(raw) as Partial<PersistedOAuthState> | null;
    if (!parsed || parsed.version !== 1) {
      throw new Error('CORRUPTED_OAUTH_STATE');
    }
    if (Array.isArray(parsed.revokedClients)) {
      for (const id of parsed.revokedClients) {
        if (typeof id === 'string' && id) {
          this.#revokedClients.add(id);
        }
      }
    }
    if (Array.isArray(parsed.approvedClients)) {
      for (const c of parsed.approvedClients) {
        if (
          c &&
          typeof c.clientId === 'string' &&
          c.approvedByOwner === true &&
          !this.#revokedClients.has(c.clientId) &&
          Array.isArray(c.redirectUris)
        ) {
          this.#clients.set(c.clientId, {
            clientId: c.clientId,
            clientName: typeof c.clientName === 'string' ? c.clientName : 'MCP Client',
            redirectUris: [...c.redirectUris],
            createdAtMs: typeof c.createdAtMs === 'number' ? c.createdAtMs : this.#nowFn(),
            approvedByOwner: true,
          });
        }
      }
    }
    if (Array.isArray(parsed.refreshTokens)) {
      const now = this.#nowFn();
      for (const rt of parsed.refreshTokens) {
        if (
          rt &&
          typeof rt.tokenHashHex === 'string' &&
          /^[a-f0-9]{64}$/i.test(rt.tokenHashHex) &&
          typeof rt.clientId === 'string' &&
          !this.#revokedClients.has(rt.clientId) &&
          Array.isArray(rt.scopes) &&
          typeof rt.resource === 'string' &&
          typeof rt.expiresAtMs === 'number' &&
          rt.expiresAtMs > now
        ) {
          this.#refreshTokens.set(rt.tokenHashHex, {
            tokenHashHex: rt.tokenHashHex,
            clientId: rt.clientId,
            scopes: [...rt.scopes],
            resource: rt.resource,
            expiresAtMs: rt.expiresAtMs,
            consumed: Boolean(rt.consumed),
          });
        }
      }
    }
  }

  #persistState(): void {
    if (!this.#dataDir) return;
    const now = this.#nowFn();
    const approvedClients = Array.from(this.#clients.values())
      .filter((c) => c.approvedByOwner && !this.#revokedClients.has(c.clientId))
      .map((c) => ({ ...c, redirectUris: [...c.redirectUris] }));
    const refreshTokens = Array.from(this.#refreshTokens.values())
      .filter((rt) => !this.#revokedClients.has(rt.clientId) && rt.expiresAtMs > now)
      .map((rt) => ({
        tokenHashHex: rt.tokenHashHex,
        clientId: rt.clientId,
        scopes: [...rt.scopes],
        resource: rt.resource,
        expiresAtMs: rt.expiresAtMs,
        consumed: rt.consumed,
      }));
    const payload: PersistedOAuthState = {
      version: 1,
      approvedClients,
      revokedClients: Array.from(this.#revokedClients),
      refreshTokens,
    };
    writeSecretDpapiFile(this.#statePath(), JSON.stringify(payload));
  }

  getProtectedResourceMetadata() {
    return {
      resource: this.#resourceOrigin,
      authorization_servers: [this.#issuer],
      scopes_supported: [...SUPPORTED_SCOPES],
      bearer_methods_supported: ['header'],
    };
  }

  getAuthorizationServerMetadata() {
    return {
      issuer: this.#issuer,
      authorization_endpoint: `${this.#issuer}/oauth/authorize`,
      token_endpoint: `${this.#issuer}/oauth/token`,
      registration_endpoint: `${this.#issuer}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [...SUPPORTED_SCOPES],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  registerClient(body: { client_name?: unknown; redirect_uris?: unknown }): RegisteredClient {
    if (this.#clients.size >= this.#maxRegisteredClients) {
      let oldestUnapprovedId: string | null = null;
      for (const client of this.#clients.values()) {
        if (!client.approvedByOwner) {
          oldestUnapprovedId = client.clientId;
          break;
        }
      }
      if (oldestUnapprovedId !== null) {
        this.#clients.delete(oldestUnapprovedId);
      } else {
        throw new OAuthHttpError(
          429,
          'too_many_clients',
          `Client registration limit (${this.#maxRegisteredClients}) reached`,
        );
      }
    }
    if (!body || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
      throw new OAuthHttpError(400, 'invalid_client_metadata', 'redirect_uris must be a non-empty array');
    }
    const redirectUris: string[] = [];
    for (const u of body.redirect_uris) {
      if (typeof u !== 'string') {
        throw new OAuthHttpError(400, 'invalid_redirect_uri', 'redirect_uri must be a string');
      }
      const parsed = new URL(u);
      if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        throw new OAuthHttpError(400, 'invalid_redirect_uri', 'redirect_uri must use https or loopback');
      }
      if (!this.#allowedRedirectUris.has(u)) {
        throw new OAuthHttpError(
          400,
          'invalid_redirect_uri',
          'redirect_uri is not in the configured allowlist',
        );
      }
      redirectUris.push(u);
    }
    const clientId = `gov_cli_${crypto.randomUUID()}`;
    const record: RegisteredClient = {
      clientId,
      clientName: typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim() : 'MCP Client',
      redirectUris,
      createdAtMs: this.#nowFn(),
      approvedByOwner: false,
    };
    this.#clients.set(clientId, record);
    return record;
  }

  validateAuthorizationRequest(params: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    scope: string;
    resource?: string;
  }): {
    client: RegisteredClient;
    redirectUri: string;
    codeChallenge: string;
    scopes: string[];
    resource: string;
  } {
    const client = this.#clients.get(params.clientId);
    if (!client) {
      throw new OAuthHttpError(400, 'invalid_client', 'Unknown client_id');
    }
    if (!client.redirectUris.includes(params.redirectUri)) {
      throw new OAuthHttpError(400, 'invalid_request', 'redirect_uri not registered for client');
    }
    if (params.codeChallengeMethod !== 'S256' || !params.codeChallenge || params.codeChallenge.length < 32) {
      throw new OAuthHttpError(400, 'invalid_request', 'PKCE S256 code_challenge is required');
    }
    const resource = params.resource ?? this.#resourceOrigin;
    if (resource !== this.#resourceOrigin) {
      throw new OAuthHttpError(400, 'invalid_target', 'Invalid resource/audience');
    }
    const requestedScopes = params.scope.split(/\s+/).filter(Boolean);
    if (requestedScopes.length === 0) {
      throw new OAuthHttpError(400, 'invalid_scope', 'At least one scope is required');
    }
    for (const s of requestedScopes) {
      if (!(SUPPORTED_SCOPES as readonly string[]).includes(s)) {
        throw new OAuthHttpError(400, 'invalid_scope', `Unsupported scope: ${s}`);
      }
    }
    return {
      client,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scopes: requestedScopes,
      resource,
    };
  }

  #readPairingState(): Record<string, { consumed: boolean; failedAttempts: number }> {
    if (!this.#dataDir) return {};
    const statePath = path.join(path.resolve(this.#dataDir), 'oauth-pairing-state.json');
    if (!fs.existsSync(statePath)) return {};
    return JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<
      string,
      { consumed: boolean; failedAttempts: number }
    >;
  }

  #writePairingState(state: Record<string, { consumed: boolean; failedAttempts: number }>): void {
    if (!this.#dataDir) return;
    const statePath = path.join(path.resolve(this.#dataDir), 'oauth-pairing-state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileAtomic(statePath, JSON.stringify(state, null, 2));
  }

  approveAuthorizationWithPairingCode(params: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    scope: string;
    resource?: string;
    pairingCode: string;
  }): { code: string; redirectUri: string; issuer: string } {
    const validated = this.validateAuthorizationRequest(params);
    if (!this.#dataDir) {
      throw new OAuthHttpError(403, 'access_denied', 'Pairing code store not configured');
    }
    const providedCode = params.pairingCode?.trim() ?? '';
    if (!providedCode) {
      throw new OAuthHttpError(403, 'access_denied', 'Owner pairing code is required');
    }

    const grants = loadVerifiedOAuthPairingGrants(this.#dataDir);
    const now = this.#nowFn();
    const state = this.#readPairingState();
    const providedHashBuf = Buffer.from(sha256Hex(providedCode), 'hex');

    let matchedGrantId: string | null = null;
    for (const grant of grants) {
      const st = state[grant.pairingId] ?? { consumed: false, failedAttempts: 0 };
      if (st.consumed || st.failedAttempts >= grant.maxAttempts || now >= grant.expiresAtMs) {
        continue;
      }
      const expectedBuf = Buffer.from(grant.codeHashHex, 'hex');
      if (
        expectedBuf.length === providedHashBuf.length &&
        crypto.timingSafeEqual(expectedBuf, providedHashBuf)
      ) {
        matchedGrantId = grant.pairingId;
        break;
      }
    }

    if (!matchedGrantId) {
      let stateChanged = false;
      for (const grant of grants) {
        const st = state[grant.pairingId] ?? { consumed: false, failedAttempts: 0 };
        if (!st.consumed && st.failedAttempts < grant.maxAttempts && now < grant.expiresAtMs) {
          st.failedAttempts += 1;
          state[grant.pairingId] = st;
          stateChanged = true;
        }
      }
      if (stateChanged) {
        this.#writePairingState(state);
      }
      throw new OAuthHttpError(403, 'access_denied', 'Invalid, expired, or locked-out pairing code');
    }

    const matchedState = state[matchedGrantId] ?? { consumed: false, failedAttempts: 0 };
    matchedState.consumed = true;
    state[matchedGrantId] = matchedState;
    this.#writePairingState(state);

    validated.client.approvedByOwner = true;
    this.#persistState();

    const code = `ac_${base64UrlEncode(crypto.randomBytes(24))}`;
    this.#authCodes.set(code, {
      code,
      clientId: validated.client.clientId,
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
      codeChallengeMethod: 'S256',
      scopes: validated.scopes,
      resource: validated.resource,
      expiresAtMs: now + 5 * 60_000,
      consumed: false,
    });
    return { code, redirectUri: validated.redirectUri, issuer: this.#issuer };
  }

  exchangeToken(params: Record<string, string | undefined>): {
    access_token: string;
    token_type: 'Bearer';
    expires_in: number;
    scope: string;
    refresh_token: string;
  } {
    const grantType = params.grant_type;
    const now = this.#nowFn();

    if (grantType === 'authorization_code') {
      const code = params.code ?? '';
      const record = this.#authCodes.get(code);
      if (!record || record.consumed || record.expiresAtMs <= now) {
        if (record) record.consumed = true;
        throw new OAuthHttpError(400, 'invalid_grant', 'Invalid, expired, or replayed authorization code');
      }
      record.consumed = true;

      if (params.client_id !== record.clientId || params.redirect_uri !== record.redirectUri) {
        throw new OAuthHttpError(400, 'invalid_grant', 'client_id or redirect_uri mismatch');
      }
      if (params.resource && params.resource !== record.resource) {
        throw new OAuthHttpError(400, 'invalid_target', 'resource mismatch');
      }
      const verifier = params.code_verifier ?? '';
      if (!verifier || verifier.length < 43 || verifier.length > 128) {
        throw new OAuthHttpError(400, 'invalid_grant', 'Invalid PKCE code_verifier');
      }
      const computed = Buffer.from(computeS256Challenge(verifier), 'utf8');
      const expected = Buffer.from(record.codeChallenge, 'utf8');
      if (computed.length !== expected.length || !crypto.timingSafeEqual(computed, expected)) {
        throw new OAuthHttpError(400, 'invalid_grant', 'PKCE verification failed');
      }
      return this.#mintTokenPair(record.clientId, record.scopes, record.resource);
    }

    if (grantType === 'refresh_token') {
      const rt = params.refresh_token ?? '';
      const tokenHashHex = rt ? sha256Hex(rt) : '';
      const record = tokenHashHex ? this.#refreshTokens.get(tokenHashHex) : undefined;
      if (
        !record ||
        record.consumed ||
        record.expiresAtMs <= now ||
        this.#revokedClients.has(record.clientId)
      ) {
        if (record) {
          record.consumed = true;
          this.#persistState();
        }
        throw new OAuthHttpError(400, 'invalid_grant', 'Invalid, expired, or replayed refresh_token');
      }
      record.consumed = true;
      if (params.client_id && params.client_id !== record.clientId) {
        this.#persistState();
        throw new OAuthHttpError(400, 'invalid_grant', 'client_id mismatch');
      }
      return this.#mintTokenPair(record.clientId, record.scopes, record.resource);
    }

    throw new OAuthHttpError(400, 'unsupported_grant_type', `Unsupported grant_type: ${String(grantType)}`);
  }

  #mintTokenPair(clientId: string, scopes: string[], resource: string) {
    const nowSec = Math.floor(this.#nowFn() / 1000);
    const expiresIn = 3600;
    const header = base64UrlEncode(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8'));
    const payload = base64UrlEncode(
      Buffer.from(
        JSON.stringify({
          iss: this.#issuer,
          sub: clientId,
          aud: resource,
          scope: scopes.join(' '),
          jti: crypto.randomUUID(),
          iat: nowSec,
          exp: nowSec + expiresIn,
        }),
        'utf8',
      ),
    );
    const signingInput = `${header}.${payload}`;
    const sig = base64UrlEncode(crypto.createHmac('sha256', this.#signingKey).update(signingInput).digest());
    const accessToken = `${signingInput}.${sig}`;

    const refreshToken = `rt_${base64UrlEncode(crypto.randomBytes(24))}`;
    const tokenHashHex = sha256Hex(refreshToken);
    this.#refreshTokens.set(tokenHashHex, {
      tokenHashHex,
      clientId,
      scopes,
      resource,
      expiresAtMs: this.#nowFn() + 24 * 3600_000,
      consumed: false,
    });
    this.#persistState();

    return {
      access_token: accessToken,
      token_type: 'Bearer' as const,
      expires_in: expiresIn,
      scope: scopes.join(' '),
      refresh_token: refreshToken,
    };
  }

  verifyBearerToken(authHeader: string | undefined, requiredScope?: McpScope): VerifiedAccessToken {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new OAuthHttpError(401, 'invalid_token', 'Missing Bearer token');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new OAuthHttpError(401, 'invalid_token', 'Malformed JWT');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(crypto.createHmac('sha256', this.#signingKey).update(signingInput).digest());
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    const actualBuf = Buffer.from(sigB64, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      throw new OAuthHttpError(401, 'invalid_token', 'Invalid JWT signature');
    }

    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new OAuthHttpError(401, 'invalid_token', 'Invalid JWT payload');
    }

    const nowSec = Math.floor(this.#nowFn() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
      throw new OAuthHttpError(401, 'invalid_token', 'Access token expired');
    }
    if (typeof claims.aud !== 'string' || claims.aud !== this.#resourceOrigin) {
      throw new OAuthHttpError(401, 'invalid_token', 'Invalid or missing token audience');
    }
    if (typeof claims.iss !== 'string' || claims.iss !== this.#issuer) {
      throw new OAuthHttpError(401, 'invalid_token', 'Invalid token issuer');
    }
    const sub = String(claims.sub ?? '');
    if (this.#revokedClients.has(sub) || (sub && !this.#clients.has(sub))) {
      throw new OAuthHttpError(401, 'invalid_token', 'Client has been revoked or is not registered');
    }
    const scopeStr = typeof claims.scope === 'string' ? claims.scope : '';
    const scopes = new Set(scopeStr.split(/\s+/).filter(Boolean));
    if (requiredScope && !scopes.has(requiredScope)) {
      throw new OAuthHttpError(403, 'insufficient_scope', `Missing required scope: ${requiredScope}`);
    }

    return {
      sub: String(claims.sub ?? ''),
      aud: claims.aud,
      iss: claims.iss,
      scope: scopeStr,
      scopes,
      jti: String(claims.jti ?? ''),
      iat: Number(claims.iat ?? 0),
      exp: claims.exp,
    };
  }

  listRegisteredClients(): RegisteredClient[] {
    return Array.from(this.#clients.values())
      .map((c) => ({ ...c, redirectUris: [...c.redirectUris] }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  revokeClient(clientId: string): boolean {
    const existed = this.#clients.delete(clientId);
    this.#revokedClients.add(clientId);
    for (const ac of this.#authCodes.values()) {
      if (ac.clientId === clientId) {
        ac.consumed = true;
      }
    }
    for (const rt of this.#refreshTokens.values()) {
      if (rt.clientId === clientId) {
        rt.consumed = true;
      }
    }
    this.#persistState();
    return existed;
  }
}

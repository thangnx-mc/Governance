'use strict';

const crypto = require('node:crypto');
const http = require('node:http');

const { createMcpGateway, TOOL_DEFINITIONS, MAX_RPC_LINE_BYTES, SERVER_NAME, SERVER_VERSION } = require('./mcp-gateway');
const { validateOriginAndHost, isLoopbackHostname } = require('./origin-guard');
const { createOAuthStore, OAuthStoreError } = require('./oauth-store');

// Streamable HTTP was introduced in MCP 2025-03-26; legacy 2024-11-05 HTTP+SSE is excluded.
const STREAMABLE_HTTP_PROTOCOL_VERSIONS = Object.freeze(['2025-03-26', '2025-06-18', '2025-11-25']);
const LATEST_STREAMABLE_HTTP_VERSION = '2025-11-25';
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

const READ_ONLY_TOOLS = Object.freeze(
  TOOL_DEFINITIONS.filter((t) => t.annotations && t.annotations.readOnlyHint === true).map((t) => t.name)
);
const WRITE_TOOLS = Object.freeze(['submit_task_inbox']);

function sendJson(res, statusCode, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendHtml(res, statusCode, html, extraHeaders = {}, { formActionOrigins = [] } = {}) {
  const safeOrigins = [];
  for (const origin of formActionOrigins) {
    if (typeof origin === 'string' && /^https?:\/\/[A-Za-z0-9.:-]+$/.test(origin)) {
      safeOrigins.push(origin);
    }
  }
  const formAction = ["'self'", ...safeOrigins].join(' ');
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}`,
    ...extraHeaders,
  });
  res.end(html);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function readRequestBody(req, maxBytes = MAX_RPC_LINE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`Request body exceeds ${maxBytes} bytes.`);
        err.code = 'PAYLOAD_TOO_LARGE';
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (err) => reject(err));
  });
}

function normalizeHttpToolPayload(toolName, payload) {
  if (!payload || typeof payload !== 'object' || payload.ok !== true) {
    return payload;
  }
  if (toolName === 'read_project_file' && typeof payload.content === 'string') {
    const { content, ...rest } = payload;
    return { ...rest, fileText: content };
  }
  if (toolName === 'get_project_context') {
    const out = { ...payload };
    if (out.docsReadme && typeof out.docsReadme === 'object' && typeof out.docsReadme.content === 'string') {
      const { content, ...rest } = out.docsReadme;
      out.docsReadme = { ...rest, fileText: content };
    }
    if (out.phasePlan && typeof out.phasePlan === 'object' && typeof out.phasePlan.content === 'string') {
      const { content, ...rest } = out.phasePlan;
      out.phasePlan = { ...rest, fileText: content };
    }
    return out;
  }
  return payload;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createMcpHttpServer(core, options = {}) {
  if (!core || !core.store || !core.registry || !core.inbox || !core.evidence) {
    throw new Error('INVALID_CORE: createMcpHttpServer requires a Governance Core instance.');
  }

  const host = options.host || '127.0.0.1';
  if (host !== '127.0.0.1') {
    const err = new Error(`NON_LOOPBACK_BIND_FORBIDDEN: Host '${host}' is prohibited; bind strictly to 127.0.0.1.`);
    err.code = 'NON_LOOPBACK_BIND_FORBIDDEN';
    throw err;
  }

  const requestedPort = Number.isInteger(options.port) ? options.port : 0;
  let boundPort = requestedPort;
  let publicOrigin = options.publicOrigin || null;
  let publicHost = options.publicHost || (publicOrigin ? new URL(publicOrigin).host : null);
  const trustedOrigins = Array.isArray(options.trustedOrigins) ? options.trustedOrigins : [];

  const oauthStore = options.oauthStore || createOAuthStore(core.store.paths.dataDir, options.oauthOptions || {});
  const onAuditEvent = typeof options.onAuditEvent === 'function' ? options.onAuditEvent : null;
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const sessions = new Map();
  const gateway = createMcpGateway(core, {
    toolTimeoutMs: options.toolTimeoutMs,
    submissionSource: 'chatgpt-web-oauth',
    _testToolOverrides: options._testToolOverrides,
  });

  function emitAuditEvent(eventType, details = {}) {
    if (!onAuditEvent) return;
    try {
      onAuditEvent({ timestampUtc: new Date().toISOString(), eventType, ...details });
    } catch {}
  }

  function sendMcpResponse(req, res, statusCode, body, extraHeaders = {}) {
    const accept = String((req.headers && req.headers.accept) || '').toLowerCase();
    const wantsSse = accept.includes('text/event-stream') && !accept.includes('application/json') && !accept.includes('*/*');
    if (wantsSse) {
      const ssePayload = `event: message\ndata: ${JSON.stringify(body)}\n\n`;
      res.writeHead(statusCode, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
      });
      res.end(ssePayload);
      return 'text/event-stream; charset=utf-8';
    }
    sendJson(res, statusCode, body, extraHeaders);
    return 'application/json; charset=utf-8';
  }

  function validateSessionHeader(req, clientId) {
    const rawSid = req.headers && req.headers['mcp-session-id'];
    if (typeof rawSid !== 'string' || !rawSid.trim()) {
      return { ok: true, session: null };
    }
    const sid = rawSid.trim();
    const sess = sessions.get(sid);
    const now = nowMsFn();
    if (!sess || now > sess.expiresAtMs || (clientId && sess.clientId !== clientId)) {
      if (sess && now > sess.expiresAtMs) sessions.delete(sid);
      return { ok: false, statusCode: 404, code: 'SESSION_NOT_FOUND', message: 'Invalid or expired Mcp-Session-Id.' };
    }
    sess.expiresAtMs = now + SESSION_TTL_MS;
    return { ok: true, session: sess };
  }

  function getIssuerBase(req) {
    if (publicOrigin) return publicOrigin.replace(/\/+$/, '');
    const reqHost = (req.headers && req.headers.host) || `127.0.0.1:${boundPort}`;
    return `http://${reqHost}`;
  }

  function extractBearerToken(req) {
    const auth = req.headers && req.headers.authorization;
    if (typeof auth !== 'string') return null;
    const m = auth.match(/^Bearer\s+(.+)$/i);
    return m ? m[1].trim() : null;
  }

  async function handleMcpPost(req, res) {
    const correlationId = crypto.randomUUID();
    const reqContentType = String((req.headers && req.headers['content-type']) || '');
    const reqAccept = String((req.headers && req.headers.accept) || '');
    const reqSessionId = req.headers && req.headers['mcp-session-id'];
    const issuer = getIssuerBase(req);
    const expectedAudience = `${issuer}/mcp`;
    const corrHeaders = { 'X-Correlation-Id': correlationId };

    const logMcpTrace = (details) => {
      emitAuditEvent('mcp_http_request', {
        correlationId,
        httpMethod: req.method,
        contentType: reqContentType || null,
        accept: reqAccept || null,
        hasSessionId: typeof reqSessionId === 'string' && reqSessionId.trim().length > 0,
        ...details,
      });
    };

    // 1. Authenticate bearer token (including optional RFC 8707 audience check)
    const tokenStr = extractBearerToken(req);
    const tokenResult = tokenStr
      ? oauthStore.verifyAccessToken(tokenStr, { expectedAudience })
      : { ok: false, code: 'UNAUTHORIZED', message: 'Missing bearer token.' };
    const isAuthenticated = tokenResult.ok === true;

    // 2. Server-side Origin & Host validation (DNS rebinding + cross-origin defense)
    const originCheck = validateOriginAndHost(req, {
      expectedPort: boundPort,
      publicOrigin,
      publicHost,
      trustedOrigins,
      isAuthenticated,
    });
    if (!originCheck.ok) {
      if (originCheck.statusCode === 401) {
        logMcpTrace({ statusCode: 401, errorCode: tokenResult.code || 'UNAUTHORIZED' });
        return sendJson(res, 401, { ok: false, code: tokenResult.code || 'UNAUTHORIZED', message: tokenResult.message || originCheck.message }, {
          ...corrHeaders,
          'WWW-Authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
        });
      }
      logMcpTrace({ statusCode: originCheck.statusCode, errorCode: originCheck.code });
      return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message }, corrHeaders);
    }

    if (!isAuthenticated) {
      logMcpTrace({ statusCode: 401, errorCode: tokenResult.code });
      return sendJson(res, 401, { ok: false, code: tokenResult.code, message: tokenResult.message }, {
        ...corrHeaders,
        'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
      });
    }

    // 3. Validate Content-Type & Accept headers per Streamable HTTP
    if (!reqContentType.toLowerCase().includes('application/json')) {
      logMcpTrace({ statusCode: 415, errorCode: 'UNSUPPORTED_MEDIA_TYPE' });
      return sendJson(res, 415, { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must include application/json.' }, corrHeaders);
    }
    if (reqAccept.trim()) {
      const lowerAccept = reqAccept.toLowerCase();
      if (!lowerAccept.includes('application/json') && !lowerAccept.includes('text/event-stream') && !lowerAccept.includes('*/*')) {
        logMcpTrace({ statusCode: 406, errorCode: 'NOT_ACCEPTABLE' });
        return sendJson(res, 406, { ok: false, code: 'NOT_ACCEPTABLE', message: 'Accept header must include application/json, text/event-stream, or */*.' }, corrHeaders);
      }
    }

    let rawBody;
    try {
      rawBody = await readRequestBody(req, MAX_RPC_LINE_BYTES);
    } catch (err) {
      logMcpTrace({ statusCode: err.statusCode || 400, errorCode: -32600 });
      return sendJson(res, err.statusCode || 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: err.message },
      }, corrHeaders);
    }

    let msg;
    try {
      msg = JSON.parse(rawBody);
    } catch {
      logMcpTrace({ statusCode: 400, errorCode: -32700 });
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, corrHeaders);
    }

    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      logMcpTrace({ statusCode: 400, errorCode: -32600 });
      return sendJson(res, 400, {
        jsonrpc: '2.0',
        id: msg && !Array.isArray(msg) && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: 'Invalid Request' },
      }, corrHeaders);
    }

    const { id, method, params } = msg;

    // 4. Validate MCP-Protocol-Version header on non-initialize requests (matches official SDK WebStandardStreamableHTTPServerTransport)
    const headerVersion = req.headers['mcp-protocol-version'];
    if (method !== 'initialize' && typeof headerVersion === 'string' && headerVersion.trim()) {
      if (!STREAMABLE_HTTP_PROTOCOL_VERSIONS.includes(headerVersion.trim())) {
        logMcpTrace({ rpcMethod: method, statusCode: 400, requestedProtocolVersion: headerVersion.trim(), errorCode: -32602 });
        return sendJson(res, 400, {
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          error: {
            code: -32602,
            message: `Unsupported Streamable HTTP MCP-Protocol-Version '${headerVersion.trim()}'. Supported: ${STREAMABLE_HTTP_PROTOCOL_VERSIONS.join(', ')}.`,
          },
        }, corrHeaders);
      }
    }

    // 5. Validate Mcp-Session-Id for non-initialize requests when provided
    let activeSession = null;
    if (method !== 'initialize') {
      const sessCheck = validateSessionHeader(req, tokenResult.clientId);
      if (!sessCheck.ok) {
        logMcpTrace({ rpcMethod: method, statusCode: sessCheck.statusCode, errorCode: sessCheck.code });
        return sendJson(res, sessCheck.statusCode, { ok: false, code: sessCheck.code, message: sessCheck.message });
      }
      activeSession = sessCheck.session;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      const extraHdrs = activeSession ? { 'Mcp-Session-Id': activeSession.sessionId, 'MCP-Protocol-Version': activeSession.protocolVersion } : {};
      res.writeHead(202, { 'Cache-Control': 'no-store', ...extraHdrs });
      res.end();
      logMcpTrace({ rpcMethod: method, statusCode: 202, negotiatedProtocolVersion: activeSession ? activeSession.protocolVersion : null });
      return;
    }

    // 6. Streamable HTTP initialize version negotiation & Mcp-Session-Id minting
    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion.trim() : LATEST_STREAMABLE_HTTP_VERSION;
      if (requested === '2024-11-05') {
        logMcpTrace({ rpcMethod: method, requestedProtocolVersion: requested, statusCode: 400, errorCode: -32602 });
        return sendJson(res, 400, {
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          error: {
            code: -32602,
            message: `Unsupported Streamable HTTP protocolVersion '${requested}'. Legacy 2024-11-05 HTTP+SSE is not supported on /mcp; supported versions: ${STREAMABLE_HTTP_PROTOCOL_VERSIONS.join(', ')}.`,
          },
        });
      }
      const negotiatedVersion = STREAMABLE_HTTP_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_STREAMABLE_HTTP_VERSION;
      const newSessionId = crypto.randomUUID();
      sessions.set(newSessionId, {
        sessionId: newSessionId,
        protocolVersion: negotiatedVersion,
        clientId: tokenResult.clientId || null,
        sub: tokenResult.sub,
        expiresAtMs: nowMsFn() + SESSION_TTL_MS,
      });
      const resp = {
        jsonrpc: '2.0',
        id: id !== undefined ? id : null,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      };
      const respCt = sendMcpResponse(req, res, 200, resp, {
        ...corrHeaders,
        'Mcp-Session-Id': newSessionId,
        'MCP-Protocol-Version': negotiatedVersion,
      });
      logMcpTrace({
        rpcMethod: method,
        requestedProtocolVersion: requested,
        negotiatedProtocolVersion: negotiatedVersion,
        statusCode: 200,
        responseContentType: respCt,
      });
      return;
    }

    const sessionHeaders = activeSession
      ? { ...corrHeaders, 'Mcp-Session-Id': activeSession.sessionId, 'MCP-Protocol-Version': activeSession.protocolVersion }
      : { ...corrHeaders, 'MCP-Protocol-Version': (typeof headerVersion === 'string' && headerVersion.trim()) || LATEST_STREAMABLE_HTTP_VERSION };

    // 7. Scope enforcement on tools/call (read-only vs write-only submit_task_inbox)
    if (method === 'tools/call') {
      const toolName = params && typeof params.name === 'string' ? params.name : '';
      const isReadTool = READ_ONLY_TOOLS.includes(toolName);
      const isWriteTool = WRITE_TOOLS.includes(toolName);

      if (!isReadTool && !isWriteTool) {
        const respCt = sendMcpResponse(req, res, 200, {
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'TOOL_NOT_FOUND', message: `Unknown or unauthorized tool: ${String(toolName)}` }) }],
            isError: true,
          },
        }, sessionHeaders);
        logMcpTrace({ rpcMethod: method, toolName, statusCode: 200, responseContentType: respCt, errorCode: 'TOOL_NOT_FOUND' });
        return;
      }

      const requiredScope = isWriteTool ? 'mcp:inbox:write' : 'mcp:read';
      if (!tokenResult.scopes.includes(requiredScope)) {
        logMcpTrace({ rpcMethod: method, toolName, statusCode: 403, errorCode: 'INSUFFICIENT_SCOPE' });
        return sendJson(res, 403, {
          jsonrpc: '2.0',
          id: id !== undefined ? id : null,
          error: {
            code: -32003,
            message: `INSUFFICIENT_SCOPE: Tool '${toolName}' requires scope '${requiredScope}'.`,
          },
        }, {
          ...sessionHeaders,
          'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${requiredScope}", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
        });
      }

      const payload = await gateway.callToolWithTimeout(toolName, params ? params.arguments : undefined, {
        submissionSource: 'chatgpt-web-oauth',
        verifiedActor: tokenResult.sub,
      });
      emitAuditEvent('mcp_http_tool_call', {
        toolName,
        ok: Boolean(payload && payload.ok),
        code: payload && payload.code ? payload.code : null,
      });
      const httpPayload = normalizeHttpToolPayload(toolName, payload);
      const serializedText = JSON.stringify(httpPayload);
      const respCt = sendMcpResponse(req, res, 200, {
        jsonrpc: '2.0',
        id: id !== undefined ? id : null,
        result: {
          content: [{ type: 'text', text: serializedText }],
          isError: payload && payload.ok === false,
        },
      }, sessionHeaders);
      logMcpTrace({
        rpcMethod: method,
        toolName,
        statusCode: 200,
        responseContentType: respCt,
        responseBytes: Buffer.byteLength(serializedText, 'utf8'),
        isError: Boolean(payload && payload.ok === false),
      });
      return;
    }

    // 8. Delegate ping / tools/list / unknown methods to existing gateway
    const resp = await gateway.handleJsonRpcMessage(msg);
    if (!resp) {
      res.writeHead(202, { 'Cache-Control': 'no-store', ...sessionHeaders });
      res.end();
      logMcpTrace({ rpcMethod: method, statusCode: 202 });
      return;
    }
    const respCt = sendMcpResponse(req, res, 200, resp, sessionHeaders);
    logMcpTrace({ rpcMethod: method, statusCode: 200, responseContentType: respCt });
  }

  async function handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);
    const pathname = reqUrl.pathname;

    try {
      // Discovery metadata (no auth required per RFC 9728 / RFC 8414, but Host validated)
      if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const issuer = getIssuerBase(req);
        return sendJson(res, 200, {
          resource: `${issuer}/mcp`,
          authorization_servers: [issuer],
          scopes_supported: ['mcp:read', 'mcp:inbox:write'],
          bearer_methods_supported: ['header'],
        });
      }

      if (req.method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const issuer = getIssuerBase(req);
        return sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/oauth/authorize`,
          token_endpoint: `${issuer}/oauth/token`,
          revocation_endpoint: `${issuer}/oauth/revoke`,
          registration_endpoint: `${issuer}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: ['mcp:read', 'mcp:inbox:write'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      }

      if (req.method === 'POST' && pathname === '/oauth/register') {
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const body = JSON.parse((await readRequestBody(req, 16 * 1024)) || '{}');
        const client = oauthStore.registerClient(body);
        return sendJson(res, 201, client);
      }

      if (req.method === 'GET' && pathname === '/oauth/authorize') {
        const originCheck = validateOriginAndHost(req, {
          expectedPort: boundPort,
          publicOrigin,
          publicHost,
          trustedOrigins,
          isAuthenticated: true,
          allowTopLevelNavigationGet: true,
        });
        if (!originCheck.ok) {
          emitAuditEvent('http_origin_rejected', { method: req.method, pathname, code: originCheck.code, statusCode: originCheck.statusCode });
          return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        }
        const clientId = reqUrl.searchParams.get('client_id') || '';
        const redirectUri = reqUrl.searchParams.get('redirect_uri') || '';
        const state = reqUrl.searchParams.get('state') || '';
        const scope = reqUrl.searchParams.get('scope') || 'mcp:read mcp:inbox:write';
        const resource = reqUrl.searchParams.get('resource') || `${getIssuerBase(req)}/mcp`;
        const codeChallenge = reqUrl.searchParams.get('code_challenge') || '';
        const codeChallengeMethod = reqUrl.searchParams.get('code_challenge_method') || '';
        const client = oauthStore.getClient(clientId);
        if (!client || !client.redirect_uris.includes(redirectUri) || codeChallengeMethod !== 'S256' || !codeChallenge) {
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid client_id, redirect_uri, or missing PKCE S256.' });
        }
        emitAuditEvent('oauth_authorize_rendered', { clientId, scope });
        const { sessionId } = oauthStore.createAuthSession({
          clientId,
          redirectUri,
          state,
          scope,
          codeChallenge,
          codeChallengeMethod,
          resource: resource || null,
        });
        const redirectOrigin = new URL(redirectUri).origin;
        const isHttps = typeof publicOrigin === 'string' && publicOrigin.startsWith('https://');
        const cookieFlags = [
          `gov_oauth_sid=${sessionId}`,
          'HttpOnly',
          'SameSite=Lax',
          'Path=/oauth/authorize',
          'Max-Age=300',
          ...(isHttps ? ['Secure'] : []),
        ].join('; ');
        return sendHtml(
          res,
          200,
          `<!doctype html><html><body>
          <h2>Governance MCP Authorization</h2>
          <p>Client: <strong>${escapeHtml(client.client_name)}</strong></p>
          <p>Scopes: <code>${escapeHtml(scope)}</code></p>
          <form method="POST" action="/oauth/authorize">
            <input type="hidden" name="csrf" value="${escapeHtml(sessionId)}" />
            <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
            <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
            <input type="hidden" name="state" value="${escapeHtml(state)}" />
            <button type="submit" name="decision" value="approve">Approve</button>
            <button type="submit" name="decision" value="deny">Deny</button>
          </form></body></html>`,
          { 'Set-Cookie': cookieFlags },
          { formActionOrigins: [redirectOrigin] }
        );
      }

      if (req.method === 'POST' && pathname === '/oauth/authorize') {
        const localOrigins = [`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`, ...trustedOrigins];
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins: localOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const raw = await readRequestBody(req, 16 * 1024);
        const contentType = String(req.headers['content-type'] || '');
        const params = contentType.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        const cookies = parseCookies(req.headers.cookie);
        const cookieSid = typeof cookies.gov_oauth_sid === 'string' ? cookies.gov_oauth_sid : '';
        const formCsrf = typeof params.csrf === 'string' ? params.csrf : '';
        if (!cookieSid) {
          emitAuditEvent('oauth_session_invalid', { reason: 'cookie_missing' });
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing or invalid authorization session cookie.' });
        }
        const cookieBuf = Buffer.from(cookieSid, 'utf8');
        const csrfBuf = Buffer.from(formCsrf, 'utf8');
        if (!formCsrf || cookieBuf.length !== csrfBuf.length || !crypto.timingSafeEqual(cookieBuf, csrfBuf)) {
          emitAuditEvent('oauth_session_invalid', { reason: 'cookie_mismatch' });
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid or expired authorization session.' });
        }
        let pending;
        try {
          pending = oauthStore.consumeAuthSession({
            sessionId: params.csrf,
            clientId: params.client_id,
            redirectUri: params.redirect_uri,
            state: params.state,
          });
        } catch (err) {
          emitAuditEvent('oauth_session_invalid', { reason: err && err.message ? err.message : 'session_error' });
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid or expired authorization session.' });
        }
        const isHttps = typeof publicOrigin === 'string' && publicOrigin.startsWith('https://');
        const clearCookie = ['gov_oauth_sid=', 'HttpOnly', 'SameSite=Lax', 'Path=/oauth/authorize', 'Max-Age=0', ...(isHttps ? ['Secure'] : [])].join('; ');
        const target = new URL(pending.redirectUri);
        if (params.decision !== 'approve') {
          emitAuditEvent('oauth_authorize_denied', { clientId: pending.clientId });
          target.searchParams.set('error', 'access_denied');
          if (pending.state) target.searchParams.set('state', pending.state);
          res.writeHead(302, { Location: target.toString(), 'Set-Cookie': clearCookie });
          return res.end();
        }
        const code = oauthStore.createAuthorizationCode({
          clientId: pending.clientId,
          redirectUri: pending.redirectUri,
          codeChallenge: pending.codeChallenge,
          codeChallengeMethod: pending.codeChallengeMethod,
          scope: pending.scope,
          ownerConfirmed: true,
          resource: pending.resource || null,
        });
        emitAuditEvent('oauth_authorize_approved', { clientId: pending.clientId });
        target.searchParams.set('code', code);
        if (pending.state) target.searchParams.set('state', pending.state);
        res.writeHead(302, { Location: target.toString(), 'Set-Cookie': clearCookie });
        return res.end();
      }

      if (req.method === 'POST' && pathname === '/oauth/token') {
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const raw = await readRequestBody(req, 16 * 1024);
        const contentType = String(req.headers['content-type'] || '');
        const params = contentType.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        let tokenClientId = params.client_id;
        if (!tokenClientId && typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Basic ')) {
          try {
            const decoded = Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8');
            const colonIdx = decoded.indexOf(':');
            tokenClientId = colonIdx >= 0 ? decodeURIComponent(decoded.slice(0, colonIdx)) : decodeURIComponent(decoded);
          } catch {}
        }
        if (params.grant_type === 'authorization_code') {
          const defaultResource = `${getIssuerBase(req)}/mcp`;
          const tokens = oauthStore.exchangeAuthorizationCode({
            code: params.code,
            clientId: tokenClientId,
            redirectUri: params.redirect_uri,
            codeVerifier: params.code_verifier,
            resource: params.resource || null,
            defaultResource,
          });
          emitAuditEvent('oauth_token_issued', { grantType: 'authorization_code' });
          return sendJson(res, 200, tokens);
        }
        if (params.grant_type === 'refresh_token') {
          const defaultResource = `${getIssuerBase(req)}/mcp`;
          const tokens = oauthStore.exchangeRefreshToken({
            refreshToken: params.refresh_token,
            clientId: tokenClientId,
            resource: params.resource || null,
            defaultResource,
          });
          emitAuditEvent('oauth_token_refreshed', { grantType: 'refresh_token' });
          return sendJson(res, 200, tokens);
        }
        return sendJson(res, 400, { error: 'unsupported_grant_type' });
      }

      if (req.method === 'POST' && pathname === '/oauth/revoke') {
        const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: true });
        if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
        const raw = await readRequestBody(req, 16 * 1024);
        const contentType = String(req.headers['content-type'] || '');
        const params = contentType.includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
        oauthStore.revokeToken(params.token);
        return sendJson(res, 200, { revoked: true });
      }

      if (pathname === '/mcp') {
        if (req.method === 'POST') return await handleMcpPost(req, res);
        if (req.method === 'GET') {
          const tokenStr = extractBearerToken(req);
          const issuer = getIssuerBase(req);
          const tokenResult = tokenStr ? oauthStore.verifyAccessToken(tokenStr, { expectedAudience: `${issuer}/mcp` }) : { ok: false };
          const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: tokenResult.ok === true });
          if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
          if (!tokenResult.ok) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', message: 'Bearer token required.' });
          return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Use POST /mcp for Streamable HTTP JSON-RPC requests.' }, { Allow: 'POST, DELETE' });
        }
        if (req.method === 'DELETE') {
          const tokenStr = extractBearerToken(req);
          const issuer = getIssuerBase(req);
          const tokenResult = tokenStr ? oauthStore.verifyAccessToken(tokenStr, { expectedAudience: `${issuer}/mcp` }) : { ok: false };
          const originCheck = validateOriginAndHost(req, { expectedPort: boundPort, publicOrigin, publicHost, trustedOrigins, isAuthenticated: tokenResult.ok === true });
          if (!originCheck.ok) return sendJson(res, originCheck.statusCode, { ok: false, code: originCheck.code, message: originCheck.message });
          if (!tokenResult.ok) return sendJson(res, 401, { ok: false, code: tokenResult.code || 'UNAUTHORIZED', message: 'Bearer token required.' });
          const rawSid = req.headers && req.headers['mcp-session-id'];
          if (typeof rawSid === 'string' && rawSid.trim()) {
            sessions.delete(rawSid.trim());
          }
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          return res.end();
        }
      }

      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' });
    } catch (err) {
      if (err instanceof OAuthStoreError) {
        return sendJson(res, err.statusCode || 400, { error: err.code, error_description: err.message });
      }
      return sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', message: 'Internal server error.' });
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', message: 'Unhandled error.' });
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedPort, host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        boundPort = addr && typeof addr === 'object' ? addr.port : requestedPort;
        if (!isLoopbackHostname(addr.address)) {
          server.close(() => reject(new Error('NON_LOOPBACK_BIND_FORBIDDEN')));
          return;
        }
        resolve({ host, port: boundPort, url: `http://127.0.0.1:${boundPort}/mcp` });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  }

  function setPublicOrigin(url) {
    publicOrigin = url || null;
    publicHost = url ? new URL(url).host : null;
  }

  return {
    server,
    oauthStore,
    gateway,
    start,
    stop,
    setPublicOrigin,
    get port() {
      return boundPort;
    },
  };
}

module.exports = {
  STREAMABLE_HTTP_PROTOCOL_VERSIONS,
  LATEST_STREAMABLE_HTTP_VERSION,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
  createMcpHttpServer,
};

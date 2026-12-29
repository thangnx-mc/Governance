import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { GovernanceCoreHost } from '@governance/core';
import { GovernanceOAuthProvider, OAuthHttpError, type McpScope } from './oauth.ts';
import { ModeABroker } from './broker.ts';
import { resolveBridgeDir } from './broker-auth.ts';
import { createGovernanceMcpServer } from './server.ts';

export const TOOL_REQUIRED_SCOPE: Readonly<Record<string, McpScope>> = {
  list_workspaces: 'mcp:read',
  list_project_docs: 'mcp:read',
  read_project_file: 'mcp:read',
  search_project_docs: 'mcp:read',
  inspect_git_state: 'mcp:read',
  get_evidence: 'mcp:read',
  get_execution_status: 'mcp:read',
  create_doc_file: 'mcp:docs:write',
  update_doc_file: 'mcp:docs:write',
  patch_doc_file: 'mcp:docs:write',
  run_validation_profile: 'mcp:validate',
  submit_work_request: 'mcp:app:write',
  apply_app_code_change: 'mcp:app:write',
};

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown, extraHeaders?: Record<string, string>) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readBodyText(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new OAuthHttpError(413, 'payload_too_large', 'Request body too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderConsentPage(params: {
  clientName: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  resource: string;
  state: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Governance MCP Authorization</title></head>
<body>
  <h1>Governance MCP Authorization</h1>
  <p><strong>Client:</strong> ${escapeHtml(params.clientName)} (${escapeHtml(params.clientId)})</p>
  <p><strong>Redirect URI:</strong> ${escapeHtml(params.redirectUri)}</p>
  <p><strong>Requested Scopes:</strong> ${escapeHtml(params.scope)}</p>
  <form method="POST" action="/oauth/authorize">
    <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
    <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
    <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
    <input type="hidden" name="scope" value="${escapeHtml(params.scope)}" />
    <input type="hidden" name="resource" value="${escapeHtml(params.resource)}" />
    <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
    <label for="pairing_code">Owner Pairing Code:</label>
    <input id="pairing_code" name="pairing_code" type="password" required autocomplete="off" />
    <button type="submit">Approve</button>
  </form>
</body>
</html>`;
}

export async function createGovernanceHttpMcpServer(options: {
  dataDir: string;
  port?: number;
  publicBaseUrl?: string;
  allowedOrigins?: string[];
  allowedRedirectUris?: readonly string[];
  maxRegisteredClients?: number;
  signingKey?: Buffer;
  nowFn?: () => number;
  host?: GovernanceCoreHost;
  broker?: ModeABroker;
}): Promise<{
  baseUrl: string;
  publicBaseUrl: string;
  port: number;
  oauth: GovernanceOAuthProvider;
  host: GovernanceCoreHost;
  broker: ModeABroker;
  close: () => Promise<void>;
}> {
  const ownsHost = !options.host;
  const host = options.host ?? new GovernanceCoreHost(options.dataDir);
  const ownsBroker = !options.broker;
  const broker = options.broker ?? new ModeABroker({ dataDir: options.dataDir, nowFn: options.nowFn });
  if (ownsBroker) {
    broker.enableAuthenticatedLocalBridge(resolveBridgeDir(options.dataDir));
  }

  const normalizedPublicBaseUrl = options.publicBaseUrl
    ? options.publicBaseUrl.trim().replace(/\/+$/, '')
    : undefined;
  const publicHost = normalizedPublicBaseUrl ? new URL(normalizedPublicBaseUrl).host : undefined;

  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  let oauth!: GovernanceOAuthProvider;
  let boundPort = 0;

  const httpServer = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host ?? '';
      const validHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
      if (publicHost) {
        validHosts.add(publicHost);
      }
      if (!validHosts.has(hostHeader)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_HOST', message: 'Invalid Host header' });
        return;
      }

      const originHeader = req.headers.origin;
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);

      if (originHeader !== undefined && !allowedOrigins.has(originHeader)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
        sendJson(res, 200, oauth.getProtectedResourceMetadata());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
        sendJson(res, 200, oauth.getAuthorizationServerMetadata());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/oauth/register') {
        const raw = await readBodyText(req);
        const body = raw ? (JSON.parse(raw) as { client_name?: unknown; redirect_uris?: unknown }) : {};
        const client = oauth.registerClient(body);
        sendJson(res, 201, {
          client_id: client.clientId,
          client_name: client.clientName,
          redirect_uris: client.redirectUris,
          token_endpoint_auth_method: 'none',
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/oauth/authorize') {
        const clientId = url.searchParams.get('client_id') ?? '';
        const redirectUri = url.searchParams.get('redirect_uri') ?? '';
        const codeChallenge = url.searchParams.get('code_challenge') ?? '';
        const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? '';
        const scope = url.searchParams.get('scope') ?? '';
        const resource = url.searchParams.get('resource') ?? undefined;
        const state = url.searchParams.get('state') ?? '';
        const validated = oauth.validateAuthorizationRequest({
          clientId,
          redirectUri,
          codeChallenge,
          codeChallengeMethod,
          scope,
          resource,
        });
        const html = renderConsentPage({
          clientName: validated.client.clientName,
          clientId: validated.client.clientId,
          redirectUri: validated.redirectUri,
          codeChallenge: validated.codeChallenge,
          codeChallengeMethod,
          scope: validated.scopes.join(' '),
          resource: validated.resource,
          state,
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/oauth/authorize') {
        const raw = await readBodyText(req);
        const contentType = req.headers['content-type'] ?? '';
        let params: Record<string, string | undefined>;
        if (contentType.includes('application/x-www-form-urlencoded')) {
          params = Object.fromEntries(new URLSearchParams(raw).entries());
        } else {
          params = (raw ? JSON.parse(raw) : {}) as Record<string, string | undefined>;
        }
        const issued = oauth.approveAuthorizationWithPairingCode({
          clientId: params.client_id ?? '',
          redirectUri: params.redirect_uri ?? '',
          codeChallenge: params.code_challenge ?? '',
          codeChallengeMethod: params.code_challenge_method ?? '',
          scope: params.scope ?? '',
          resource: params.resource || undefined,
          pairingCode: params.pairing_code ?? '',
        });
        const redirectTarget = new URL(issued.redirectUri);
        redirectTarget.searchParams.set('code', issued.code);
        redirectTarget.searchParams.set('iss', issued.issuer);
        if (params.state) redirectTarget.searchParams.set('state', params.state);
        res.writeHead(302, { Location: redirectTarget.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (req.method === 'POST' && url.pathname === '/oauth/token') {
        const raw = await readBodyText(req);
        const contentType = req.headers['content-type'] ?? '';
        let params: Record<string, string | undefined>;
        if (contentType.includes('application/x-www-form-urlencoded')) {
          const sp = new URLSearchParams(raw);
          params = Object.fromEntries(sp.entries());
        } else {
          params = (raw ? JSON.parse(raw) : {}) as Record<string, string | undefined>;
        }
        const tokenResponse = oauth.exchangeToken(params);
        sendJson(res, 200, tokenResponse);
        return;
      }

      if (url.pathname === '/mcp') {
        let verified;
        try {
          verified = oauth.verifyBearerToken(req.headers.authorization);
        } catch (err) {
          if (err instanceof OAuthHttpError) {
            sendJson(
              res,
              err.statusCode,
              { error: err.errorCode, error_description: err.message },
              { 'WWW-Authenticate': `Bearer resource_metadata="${oauth.getProtectedResourceMetadata().resource}/.well-known/oauth-protected-resource"` },
            );
            return;
          }
          throw err;
        }

        if (req.method === 'POST') {
          const raw = await readBodyText(req);
          const parsedBody = raw ? (JSON.parse(raw) as { method?: string; params?: { name?: string } }) : {};
          if (parsedBody.method === 'tools/call') {
            const toolName = parsedBody.params?.name ?? '';
            const requiredScope = TOOL_REQUIRED_SCOPE[toolName];
            if (!requiredScope) {
              sendJson(res, 403, { error: 'unknown_tool', error_description: `Unknown or unauthorized tool: ${toolName}` });
              return;
            }
            if (!verified.scopes.has(requiredScope)) {
              sendJson(res, 403, {
                error: 'insufficient_scope',
                error_description: `Missing required scope ${requiredScope} for tool ${toolName}`,
              });
              return;
            }
          } else if (parsedBody.method === 'tools/list' && !verified.scopes.has('mcp:read')) {
            sendJson(res, 403, { error: 'insufficient_scope', error_description: 'Missing required scope mcp:read' });
            return;
          }

          const perRequestMcp = createGovernanceMcpServer({
            dataDir: options.dataDir,
            host,
            broker,
            nowFn: options.nowFn,
          });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
          });
          const cleanupRequest = () => {
            void transport.close();
            void perRequestMcp.close();
          };
          res.on('close', cleanupRequest);
          try {
            await perRequestMcp.server.connect(transport);
            await transport.handleRequest(req, res, parsedBody);
          } catch (err) {
            cleanupRequest();
            throw err;
          }
          return;
        }

        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
        return;
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
    } catch (err) {
      if (err instanceof OAuthHttpError) {
        sendJson(res, err.statusCode, { error: err.errorCode, error_description: err.message });
        return;
      }
      sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.keepAliveTimeout = 60_000;
    httpServer.headersTimeout = 65_000;
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 0, '127.0.0.1', () => {
      const addr = httpServer.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('FAILED_TO_BIND_LOOPBACK'));
        return;
      }
      boundPort = addr.port;
      const baseUrl = `http://127.0.0.1:${boundPort}`;
      allowedOrigins.add(baseUrl);
      allowedOrigins.add(`http://localhost:${boundPort}`);
      if (normalizedPublicBaseUrl) {
        allowedOrigins.add(new URL(normalizedPublicBaseUrl).origin);
      }
      const effectivePublicUrl = normalizedPublicBaseUrl ?? baseUrl;
      oauth = new GovernanceOAuthProvider({
        issuer: effectivePublicUrl,
        resourceOrigin: effectivePublicUrl,
        dataDir: options.dataDir,
        allowedRedirectUris: options.allowedRedirectUris,
        maxRegisteredClients: options.maxRegisteredClients,
        signingKey: options.signingKey,
        nowFn: options.nowFn,
      });
      resolve();
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${boundPort}`,
    publicBaseUrl: normalizedPublicBaseUrl ?? `http://127.0.0.1:${boundPort}`,
    port: boundPort,
    oauth,
    host,
    broker,
    close: async () => {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
      if (ownsBroker) {
        broker.close();
      }
      if (ownsHost) {
        host.shutdown();
      }
    },
  };
}

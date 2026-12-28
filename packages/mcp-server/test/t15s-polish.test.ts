import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createOAuthPairingCode } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import {
  computeS256Challenge,
  createGovernanceHttpMcpServer,
  parseHttpCliArgs,
} from '../src/index.ts';

const TTY = { stdinIsTty: true, stdoutIsTty: true };

async function registerClient(baseUrl: string, name = 'T15S Client') {
  return fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    }),
  });
}

test('T15S-1: Origin of publicBaseUrl and bindUrl are always allowed on POST /oauth/authorize while unknown Origin gets 403', async (t) => {
  const dir = createIsolatedTestDir(t, 't15s-1-origin');
  const dataDir = path.join(dir, 'data');

  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    publicBaseUrl: 'https://mcp.example.test',
  });

  try {
    const reg = (await (await registerClient(srv.baseUrl)).json()) as { client_id: string };
    const challenge = computeS256Challenge(crypto.randomBytes(32).toString('base64url'));

    const postAuthorize = (origin: string, pairingCode: string) =>
      fetch(`${srv.baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: origin,
        },
        redirect: 'manual',
        body: new URLSearchParams({
          client_id: reg.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'mcp:read',
          resource: 'https://mcp.example.test',
          pairing_code: pairingCode,
        }),
      });

    // 1. Origin matching publicBaseUrl -> 302
    const p1 = createOAuthPairingCode({ dataDir }, TTY);
    const rPublic = await postAuthorize('https://mcp.example.test', p1.pairingCode);
    assert.equal(rPublic.status, 302);

    // 2. Origin matching bindUrl (127.0.0.1:<port>) -> 302
    const p2 = createOAuthPairingCode({ dataDir }, TTY);
    const rBind = await postAuthorize(srv.baseUrl, p2.pairingCode);
    assert.equal(rBind.status, 302);

    // 3. Unknown Origin -> 403 FORBIDDEN_ORIGIN
    const p3 = createOAuthPairingCode({ dataDir }, TTY);
    const rEvil = await postAuthorize('https://evil.example.test', p3.pairingCode);
    assert.equal(rEvil.status, 403);
    const evilJson = (await rEvil.json()) as { code: string };
    assert.equal(evilJson.code, 'FORBIDDEN_ORIGIN');
  } finally {
    await srv.close();
  }
});

test('T15S-2: RFC 9207 authorization_response_iss_parameter_supported metadata and iss in authorize redirect, preserving --allowed-redirect-uris', async (t) => {
  const dir = createIsolatedTestDir(t, 't15s-2-rfc9207');
  const dataDir = path.join(dir, 'data');

  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    publicBaseUrl: 'https://mcp.example.test',
  });

  try {
    const asMeta = (await (
      await fetch(`${srv.baseUrl}/.well-known/oauth-authorization-server`)
    ).json()) as {
      issuer: string;
      authorization_response_iss_parameter_supported?: boolean;
    };
    assert.equal(asMeta.issuer, 'https://mcp.example.test');
    assert.equal(asMeta.authorization_response_iss_parameter_supported, true);

    const reg = (await (await registerClient(srv.baseUrl)).json()) as { client_id: string };
    const challenge = computeS256Challenge(crypto.randomBytes(32).toString('base64url'));
    const pairing = createOAuthPairingCode({ dataDir }, TTY);

    const authRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://mcp.example.test',
      },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: 'https://mcp.example.test',
        state: 'st-9207',
        pairing_code: pairing.pairingCode,
      }),
    });
    assert.equal(authRes.status, 302);
    const redirectUrl = new URL(authRes.headers.get('location') ?? '');
    assert.equal(redirectUrl.searchParams.get('iss'), 'https://mcp.example.test');
    assert.equal(redirectUrl.searchParams.get('state'), 'st-9207');
    assert.ok((redirectUrl.searchParams.get('code') ?? '').startsWith('ac_'));

    const parsed = parseHttpCliArgs([
      '--data-dir',
      dataDir,
      '--public-base-url',
      'https://mcp.example.test',
      '--allowed-redirect-uris',
      'https://chatgpt.com/connector_platform_oauth_redirect,https://claude.ai/api/mcp/auth_callback',
    ]);
    assert.deepEqual(parsed.allowedRedirectUris, [
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'https://claude.ai/api/mcp/auth_callback',
    ]);
  } finally {
    await srv.close();
  }
});

test('T15S-3: Client registration evicts oldest unapproved client when full, but returns 429 when all slots are Owner-approved', async (t) => {
  const dir = createIsolatedTestDir(t, 't15s-3-evict-unapproved');
  const dataDir = path.join(dir, 'data');

  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    maxRegisteredClients: 2,
  });

  try {
    const r1 = await registerClient(srv.baseUrl, 'Unapproved-1');
    assert.equal(r1.status, 201);
    const c1 = ((await r1.json()) as { client_id: string }).client_id;

    const r2 = await registerClient(srv.baseUrl, 'Unapproved-2');
    assert.equal(r2.status, 201);
    const c2 = ((await r2.json()) as { client_id: string }).client_id;

    // Register c3 when full -> evicts oldest unapproved c1
    const r3 = await registerClient(srv.baseUrl, 'Client-3');
    assert.equal(r3.status, 201);
    const c3 = ((await r3.json()) as { client_id: string }).client_id;

    // c1 was evicted -> GET /oauth/authorize rejects invalid_client
    const challenge = computeS256Challenge(crypto.randomBytes(32).toString('base64url'));
    const checkC1 = new URL(`${srv.baseUrl}/oauth/authorize`);
    checkC1.searchParams.set('client_id', c1);
    checkC1.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    checkC1.searchParams.set('code_challenge', challenge);
    checkC1.searchParams.set('code_challenge_method', 'S256');
    checkC1.searchParams.set('scope', 'mcp:read');
    const c1Res = await fetch(checkC1.toString());
    assert.equal(c1Res.status, 400);

    // Approve c2 and c3 via valid Owner CLI pairing codes
    for (const cid of [c2, c3]) {
      const pairing = createOAuthPairingCode({ dataDir }, TTY);
      const approveRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirect: 'manual',
        body: new URLSearchParams({
          client_id: cid,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'mcp:read',
          resource: srv.baseUrl,
          pairing_code: pairing.pairingCode,
        }),
      });
      assert.equal(approveRes.status, 302);
    }

    // Now all 2 slots are Owner-approved -> c4 gets 429 too_many_clients
    const r4 = await registerClient(srv.baseUrl, 'Client-4');
    assert.equal(r4.status, 429);
    const r4Json = (await r4.json()) as { error: string };
    assert.equal(r4Json.error, 'too_many_clients');
  } finally {
    await srv.close();
  }
});

test('T15S-4: tools/list returns accurate MCP annotations for all 13 tools', async (t) => {
  const dir = createIsolatedTestDir(t, 't15s-4-tool-annotations');
  const dataDir = path.join(dir, 'data');

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    const reg = (await (await registerClient(srv.baseUrl, 'Annotations Client')).json()) as {
      client_id: string;
    };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const pairing = createOAuthPairingCode({ dataDir }, TTY);

    const authRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: computeS256Challenge(verifier),
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: srv.baseUrl,
        pairing_code: pairing.pairingCode,
      }),
    });
    const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tok = (await (
      await fetch(`${srv.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: reg.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: verifier,
          resource: srv.baseUrl,
        }),
      })
    ).json()) as { access_token: string };

    const listRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          annotations?: {
            title?: string;
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
            openWorldHint?: boolean;
          };
        }>;
      };
    };

    const byName = new Map(listJson.result.tools.map((tool) => [tool.name, tool.annotations]));
    const expected: Record<
      string,
      {
        title: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      }
    > = {
      list_workspaces: {
        title: 'List Workspaces',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      list_project_docs: {
        title: 'List Project Docs',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      read_project_file: {
        title: 'Read Project File',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      search_project_docs: {
        title: 'Search Project Docs',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inspect_git_state: {
        title: 'Inspect Git State',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      get_evidence: {
        title: 'Get Evidence',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      get_execution_status: {
        title: 'Get Execution Status',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      create_doc_file: {
        title: 'Create Doc File',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      update_doc_file: {
        title: 'Update Doc File',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      patch_doc_file: {
        title: 'Patch Doc File',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      run_validation_profile: {
        title: 'Run Validation Profile',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      submit_work_request: {
        title: 'Submit Work Request',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      apply_app_code_change: {
        title: 'Apply App Code Change',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    };

    assert.equal(listJson.result.tools.length, Object.keys(expected).length);
    for (const [name, exp] of Object.entries(expected)) {
      assert.deepEqual(byName.get(name), exp, `Annotation mismatch for ${name}`);
    }
  } finally {
    await srv.close();
  }
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');
const { createGovernanceCore } = require('../../core/src');
const { createDesktopBridgeDispatcher } = require('../../desktop/bridge/core-desktop-bridge');
const { createMcpGateway } = require('../src/mcp-gateway');
const { createMcpHttpServer } = require('../src/mcp-http-server');
const { computeS256Challenge } = require('../src/oauth-store');
const { writeMcpHealth, readMcpHealth } = require('../src/mcp-health');
const { createHttpsTunnelSupervisor } = require('../src/https-tunnel-supervisor');
const { createMcpWatchdog } = require('../src/mcp-watchdog');
const {
  createMcpServiceRunner,
  saveProtectedTunnelToken,
  SERVICE_LOCK_FILE_NAME,
  SERVICE_STOP_FILE_NAME,
} = require('../src/mcp-service-runner');

const workspace = createWorkspaceTracker();
test.afterEach(() => workspace.cleanupAll());

function mockSecurityOps() {
  return {
    dpapiOps: {
      protect: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
      unprotect: (cipher) => Buffer.from(cipher, 'base64').toString('utf8'),
    },
    aclOps: {
      getPrincipal: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  };
}

function makeCore(t) {
  const dir = workspace.makeTmpDir('mcp-always-on-', t);
  const dataDir = path.join(dir, 'v2-data');
  const core = createGovernanceCore({
    dataDir,
    getCurrentPrincipalFn: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
    applyAclFn: () => ({ ok: true }),
    verifyAclFn: () => ({ ok: true }),
  });
  core.owner.enrollOwnerSid({ confirm: true, expectedSid: 'S-1-5-21-1000-2000-3000-1001' });
  return { dir, dataDir, core };
}

function createMockChildFactory(onSpawn) {
  const children = [];
  const spawnFn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 51000 + children.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {
      setImmediate(() => child.emit('exit', 0, 'SIGTERM'));
    };
    children.push({ cmd, args, opts, child });
    if (typeof onSpawn === 'function') onSpawn(child, children.length, { cmd, args, opts });
    return child;
  };
  return { children, spawnFn };
}

function httpReq(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('Always-On 1–5: Persistent supervisor recovers from >3 crashes, non-zero exits, and transient spawn errors with bounded backoff', async (t) => {
  const { dataDir } = makeCore(t);
  let readyCount = 0;
  const { children, spawnFn } = createMockChildFactory((child, idx) => {
    if (idx <= 4) {
      // Simulate 1 transient spawn error + 3 non-zero exits (> default maxRetries=3)
      setImmediate(() => {
        if (idx === 1) {
          const err = new Error('ECONNRESET transient');
          err.code = 'ECONNRESET';
          child.emit('error', err);
        } else {
          child.emit('exit', 1, null);
        }
      });
    } else {
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from('INF Registered tunnel connection\n'));
      });
    }
  });

  const sup = createHttpsTunnelSupervisor({
    dataDir,
    spawnFn,
    persistent: true,
    baseBackoffMs: 10,
    maxBackoffMs: 40,
    jitterRatio: 0.1,
  });
  sup.on('error', () => {});
  sup.on('ready', () => { readyCount += 1; });

  await sup.start({
    localPort: 58110,
    provider: 'cloudflared',
    tunnelMode: 'named',
    tunnelToken: 'mock-named-token',
    publicUrl: 'https://mcp.example.com',
  });

  await new Promise((r) => setTimeout(r, 350));
  assert.equal(children.length, 5, 'Should survive >3 failures and spawn 5th healthy tunnel');
  assert.equal(readyCount, 1);
  assert.equal(sup.getStatus().state, 'CONNECTED');
  assert.equal(sup.getStatus().lastRecoveryResult, 'RECOVERED');
  await sup.stop();
});

test('Always-On 6–8: Watchdog detects transient network outage, local origin unavailability, and zombie tunnel restart', async (t) => {
  const { dataDir } = makeCore(t);
  const { children, spawnFn } = createMockChildFactory((child) => {
    setImmediate(() => child.stdout.emit('data', Buffer.from('INF Registered tunnel connection\n')));
  });

  const sup = createHttpsTunnelSupervisor({ dataDir, spawnFn, persistent: true, baseBackoffMs: 10 });
  await sup.start({
    localPort: 58110,
    provider: 'cloudflared',
    tunnelMode: 'named',
    tunnelToken: 'mock-named-token',
    publicUrl: 'https://mcp.example.com',
  });
  await new Promise((r) => setTimeout(r, 40));

  let localUp = true;
  let publicUp = false; // Zombie: tunnel process alive, local healthy, public unreachable
  let zombieRestarts = 0;

  const wd = createMcpWatchdog({
    localBaseUrl: 'http://127.0.0.1:58110',
    publicBaseUrl: 'https://mcp.example.com',
    zombieFailureThreshold: 2,
    isTunnelAliveFn: () => sup.getStatus().state === 'CONNECTED',
    probeFn: async (url) => {
      if (url.startsWith('http://127.0.0.1')) {
        return localUp ? { ok: true, status: 200 } : { ok: false, status: 503 };
      }
      return publicUp ? { ok: true, status: 200 } : { ok: false, status: 530 };
    },
    onZombieTunnel: async () => {
      zombieRestarts += 1;
      await sup.restart('zombie_tunnel_detected');
    },
  });

  const s1 = await wd.probeOnce();
  assert.equal(s1.localMcpHealthy, true);
  assert.equal(s1.publicEndpointHealthy, false);
  assert.equal(zombieRestarts, 0);

  // 2nd consecutive public failure triggers zombie tunnel restart
  await wd.probeOnce();
  assert.equal(zombieRestarts, 1);
  assert.equal(children.length, 2);

  // Public recovers -> healthy
  publicUp = true;
  const s3 = await wd.probeOnce();
  assert.equal(s3.publicEndpointHealthy, true);
  assert.equal(s3.consecutivePublicFailures, 0);

  // Local origin down -> localMcpHealthy false
  localUp = false;
  const s4 = await wd.probeOnce();
  assert.equal(s4.localMcpHealthy, false);
  await sup.stop();
});

test('Always-On 12–15: Stale and corrupt mcp-health.json fail closed, and invalid/missing Named Tunnel credential halts without retry storm', async (t) => {
  const { dataDir, core } = makeCore(t);
  const gateway = createMcpGateway(core);
  const dispatcher = createDesktopBridgeDispatcher(core, gateway);

  // Stale schema v2 health file -> STALE, never HEALTHY
  const staleTime = new Date(Date.now() - 180_000).toISOString();
  writeMcpHealth(dataDir, {
    tunnelState: 'CONNECTED',
    connectionHealth: 'HEALTHY',
    lastHeartbeatUtc: staleTime,
    heartbeatTtlMs: 90_000,
    chatGptWebVerified: true,
    dimensions: {
      SERVICE_RUNNING: true,
      LOCAL_MCP_HEALTHY: true,
      TUNNEL_CONNECTED: true,
      PUBLIC_ENDPOINT_HEALTHY: true,
      CHATGPT_WEB_VERIFIED: true,
    },
  });
  const staleCheck = readMcpHealth(dataDir);
  assert.equal(staleCheck.stale, true);
  const staleDash = await dispatcher.dispatch('dashboard.summary', {});
  assert.equal(staleDash.systemHealth, 'UNKNOWN');
  assert.equal(staleDash.mcpStatus.stale, true);
  assert.equal(staleDash.mcpStatus.tunnelState, 'STALE');
  assert.equal(staleDash.mcpStatus.dimensions.SERVICE_RUNNING, false);

  // Corrupt health file -> DEGRADED / ERROR
  fs.writeFileSync(path.join(dataDir, 'mcp-health.json'), '{broken-json', 'utf8');
  const corruptCheck = readMcpHealth(dataDir);
  assert.equal(corruptCheck.corrupt, true);
  const corruptDash = await dispatcher.dispatch('dashboard.summary', {});
  assert.equal(corruptDash.systemHealth, 'DEGRADED');

  // Missing Named Tunnel token -> PERMANENT_CONFIG_ERROR, no tunnel spawned
  const secOps = mockSecurityOps();
  const runnerMissing = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'named',
    publicOrigin: 'https://mcp.example.com',
    oauthOptions: secOps,
    securityOps: secOps,
  });
  await assert.rejects(() => runnerMissing.start(), /PERMANENT_CONFIG_ERROR/);

  // Permanent invalid token stderr from cloudflared -> halts retries cleanly
  const { children, spawnFn } = createMockChildFactory((child) => {
    setImmediate(() => {
      child.stderr.emit('data', Buffer.from('ERR Provided tunnel token is not valid\n'));
      child.emit('exit', 1, null);
    });
  });
  const supPerm = createHttpsTunnelSupervisor({ dataDir, spawnFn, persistent: true, baseBackoffMs: 10 });
  let permErrCount = 0;
  supPerm.on('permanent_error', () => { permErrCount += 1; });
  await supPerm.start({
    localPort: 58110,
    provider: 'cloudflared',
    tunnelMode: 'named',
    tunnelToken: 'bad-token-xyz',
    publicUrl: 'https://mcp.example.com',
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(children.length, 1, 'Permanent config error must not retry');
  assert.equal(permErrCount, 1);
  assert.equal(supPerm.getStatus().errorClass, 'PERMANENT_CONFIG_ERROR');
  await supPerm.stop();
});

test('Always-On 16–17: OAuth refresh token and stable endpoint aud validation survive service restart on same port', async (t) => {
  const { dataDir } = makeCore(t);
  const secOps = mockSecurityOps();
  const stableOrigin = 'https://mcp-stable.example.com';

  // Start #1
  const r1 = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    publicOrigin: stableOrigin,
    oauthOptions: secOps,
  });
  const st1 = await r1.start();
  const baseUrl = `http://127.0.0.1:${st1.port}`;
  const fixedPort = st1.port;

  // Issue OAuth token with refresh_token via HTTP
  const reg = await httpReq(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { Host: 'mcp-stable.example.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Restart Client', redirect_uris: ['https://chatgpt.com/connector/oauth/cb'] }),
  });
  assert.equal(reg.status, 201);
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = computeS256Challenge(verifier);
  const getAuth = await httpReq(
    `${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/cb')}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=mcp:read&state=r1`,
    { method: 'GET', headers: { Host: 'mcp-stable.example.com', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }
  );
  const csrf = getAuth.text.match(/name="csrf" value="([a-f0-9]+)"/)[1];
  const postAuth = await httpReq(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: 'mcp-stable.example.com', Origin: stableOrigin, Cookie: `gov_oauth_sid=${csrf}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `csrf=${csrf}&client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/cb')}&state=r1&decision=approve`,
  });
  const code = new URL(postAuth.headers.location).searchParams.get('code');
  const tok1 = await httpReq(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { Host: 'mcp-stable.example.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(reg.json.client_id)}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/oauth/cb')}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(tok1.status, 200);
  await r1.stop('simulated_crash_restart');

  // Start #2 on same fixed port & DPAPI oauth state
  const r2 = createMcpServiceRunner({
    dataDir,
    port: fixedPort,
    tunnelMode: 'none',
    publicOrigin: stableOrigin,
    oauthOptions: secOps,
  });
  await r2.start();
  t.after(() => r2.stop('test_cleanup'));

  const tok2 = await httpReq(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { Host: 'mcp-stable.example.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(tok1.json.refresh_token)}&client_id=${encodeURIComponent(reg.json.client_id)}`,
  });
  assert.equal(tok2.status, 200);

  const listAfterRestart = await httpReq(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Host: 'mcp-stable.example.com', Authorization: `Bearer ${tok2.json.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(listAfterRestart.status, 200);
  assert.equal(listAfterRestart.json.result.tools.length, 9);
});

test('Always-On Real Windows Lifecycle: detached service survives parent PowerShell exit, blocks duplicate launch, and cleans lock on graceful stop', async (t) => {
  const { dataDir } = makeCore(t);
  const runnerPath = path.resolve(__dirname, '../src/mcp-service-runner.js');

  // Probe an ephemeral free port first
  const probeSrv = http.createServer();
  await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
  const port = probeSrv.address().port;
  await new Promise((r) => probeSrv.close(r));

  // Spawn detached service from a PowerShell child process, then PowerShell exits immediately!
  const psCmd = `$p = Start-Process -FilePath '${process.execPath}' -ArgumentList '"${runnerPath}"','--data-dir','"${dataDir}"','--port','${port}','--tunnel-mode','none','--start-reason','ps_detached_test' -WindowStyle Hidden -PassThru; Write-Output $p.Id`;
  const psRes = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  assert.equal(psRes.status, 0, psRes.stderr);
  const detachedPid = Number(psRes.stdout.trim());
  assert.ok(Number.isInteger(detachedPid) && detachedPid > 0, `Expected detached PID, got: ${psRes.stdout}`);

  t.after(() => {
    try { process.kill(detachedPid, 'SIGTERM'); } catch {}
  });

  // Wait until loopback endpoint is ready after PowerShell parent has already exited
  let prm = null;
  for (let i = 0; i < 20; i++) {
    try {
      prm = await httpReq(`http://127.0.0.1:${port}/.well-known/oauth-protected-resource`);
      if (prm.status === 200) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(prm && prm.status === 200, 'Detached MCP service must stay alive and respond 200 after parent PowerShell exit');

  // Duplicate startup attempt must fail closed with DUPLICATE_SERVICE_INSTANCE
  const dup = spawnSync(process.execPath, [runnerPath, '--data-dir', dataDir, '--port', String(port), '--tunnel-mode', 'none'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /DUPLICATE_SERVICE_INSTANCE/);

  // Graceful stop via stop signal file removes lockfile and marks DISCONNECTED
  fs.writeFileSync(path.join(dataDir, SERVICE_STOP_FILE_NAME), 'stop', 'utf8');
  for (let i = 0; i < 25; i++) {
    if (!fs.existsSync(path.join(dataDir, SERVICE_LOCK_FILE_NAME))) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(fs.existsSync(path.join(dataDir, SERVICE_LOCK_FILE_NAME)), false);
  const finalHealth = readMcpHealth(dataDir);
  assert.equal(finalHealth.payload.tunnelState, 'DISCONNECTED');
  assert.equal(finalHealth.payload.stopReason, 'graceful_stop_file');
});

test('Always-On DPAPI Tunnel Token & Real Windows Scheduled Task Install/Status/Uninstall', async (t) => {
  const { dataDir } = makeCore(t);
  const secOps = mockSecurityOps();
  saveProtectedTunnelToken(dataDir, { token: 'dpapi-secret-token-value', publicOrigin: 'https://mcp.example.com' }, secOps);

  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'named',
    oauthOptions: secOps,
    securityOps: secOps,
    spawnFn: createMockChildFactory((child) => {
      setImmediate(() => child.stdout.emit('data', Buffer.from('INF Registered tunnel connection\n')));
    }).spawnFn,
  });
  const st = await runner.start();
  assert.equal(st.publicOrigin, 'https://mcp.example.com');
  await runner.stop('test_done');

  // Real Windows Scheduled Task registration check using isolated test task name
  const psScript = path.resolve(__dirname, '../packaging/install-mcp-service.ps1');
  const testTaskName = 'GovernanceV2McpServiceTest';
  t.after(() => {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-Action', 'Uninstall', '-TaskName', testTaskName], {
      encoding: 'utf8',
      windowsHide: true,
    });
  });

  const installRes = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-Action', 'Install', '-TaskName', testTaskName, '-DataDir', dataDir, '-Port', '58119', '-TunnelMode', 'none'],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }
  );
  assert.equal(installRes.status, 0, `Scheduled task Install failed: ${installRes.stderr}`);
  assert.match(installRes.stdout, /SCHEDULED_TASK_REGISTERED=GovernanceV2McpServiceTest/);

  const statusRes = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-Action', 'Status', '-TaskName', testTaskName, '-DataDir', dataDir, '-Port', '58119'],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  );
  assert.equal(statusRes.status, 0, statusRes.stderr);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.equal(statusJson.taskRegistered, true);

  const uninstallRes = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-Action', 'Uninstall', '-TaskName', testTaskName],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  );
  assert.equal(uninstallRes.status, 0, uninstallRes.stderr);
});

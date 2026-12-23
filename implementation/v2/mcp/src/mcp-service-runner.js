'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { createGovernanceCore } = require('../../core/src');
const { getDefaultWindowsPrincipal, applyOwnerAndSystemOnlyAcl, verifyOwnerAndSystemOnlyAcl } = require('../../core/src/owner-sid');
const { writeJsonAtomic } = require('../../core/src/core-store');
const { createMcpHttpServer } = require('./mcp-http-server');
const { createHttpsTunnelSupervisor } = require('./https-tunnel-supervisor');
const { writeMcpHealth } = require('./mcp-health');
const { createMcpWatchdog } = require('./mcp-watchdog');
const { createLocalAgentClient } = require('./local-agent-client');
const { defaultProtectDpapi, defaultUnprotectDpapi } = require('./oauth-store');

const DEFAULT_SERVICE_PORT = 58110;
const TUNNEL_TOKEN_FILE_NAME = 'mcp-tunnel-token.dpapi.json';
const SERVICE_LOCK_FILE_NAME = 'mcp-service.lock';
const SERVICE_STOP_FILE_NAME = 'mcp-service.stop';
const SERVICE_EVENTS_FILE_NAME = 'mcp-service-events.jsonl';

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function acquireServiceLock(dataDir, port) {
  const lockPath = path.join(dataDir, SERVICE_LOCK_FILE_NAME);
  fs.mkdirSync(dataDir, { recursive: true });
  const payload = {
    pid: process.pid,
    port,
    startedAtUtc: new Date().toISOString(),
  };
  try {
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, lockPath };
  } catch (err) {
    if (!err || err.code !== 'EEXIST') throw err;
    let existing = null;
    try {
      existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      existing = null;
    }
    if (existing && Number.isInteger(existing.pid) && isPidAlive(existing.pid)) {
      const dupErr = new Error(`DUPLICATE_SERVICE_INSTANCE: Governance MCP service is already running (pid=${existing.pid}).`);
      dupErr.code = 'DUPLICATE_SERVICE_INSTANCE';
      throw dupErr;
    }
    // Stale lock from a crashed process: remove and re-acquire atomically.
    try { fs.unlinkSync(lockPath); } catch {}
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, lockPath, reclaimedStaleLock: true };
  }
}

function releaseServiceLock(dataDir) {
  const lockPath = path.join(dataDir, SERVICE_LOCK_FILE_NAME);
  try {
    if (fs.existsSync(lockPath)) {
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (!cur || cur.pid === process.pid) {
        fs.unlinkSync(lockPath);
      }
    }
  } catch {}
}

function saveProtectedTunnelToken(dataDir, { token, publicOrigin = null } = {}, securityOps = {}) {
  if (!token || typeof token !== 'string' || !token.trim()) {
    throw new Error('INVALID_TUNNEL_TOKEN: Non-empty tunnel token is required.');
  }
  const dpapiProtect = (securityOps.dpapiOps && securityOps.dpapiOps.protect) || defaultProtectDpapi;
  const aclApply = (securityOps.aclOps && securityOps.aclOps.applyAndVerify)
    || ((p, sid) => applyOwnerAndSystemOnlyAcl(p, sid));
  const principal = (securityOps.aclOps && securityOps.aclOps.getPrincipal)
    ? securityOps.aclOps.getPrincipal()
    : getDefaultWindowsPrincipal();

  const tokenPath = path.join(dataDir, TUNNEL_TOKEN_FILE_NAME);
  const cipher = dpapiProtect(JSON.stringify({
    token: token.trim(),
    publicOrigin: publicOrigin ? String(publicOrigin).trim().replace(/\/+$/, '') : null,
    updatedAtUtc: new Date().toISOString(),
  }));
  writeJsonAtomic(tokenPath, { schemaVersion: 1, dpapiScope: 'CurrentUser', ciphertextB64: cipher });
  const aclRes = aclApply(tokenPath, principal.sid);
  if (aclRes && aclRes.ok === false) {
    throw new Error(`TUNNEL_TOKEN_ACL_FAILED: ${aclRes.message || 'ACL enforcement failed.'}`);
  }
  return { ok: true, tokenPath };
}

function loadProtectedTunnelToken(dataDir, securityOps = {}) {
  const tokenPath = path.join(dataDir, TUNNEL_TOKEN_FILE_NAME);
  if (!fs.existsSync(tokenPath)) {
    return { exists: false, token: null, publicOrigin: null };
  }
  const dpapiUnprotect = (securityOps.dpapiOps && securityOps.dpapiOps.unprotect) || defaultUnprotectDpapi;
  const aclVerify = (securityOps.aclOps && securityOps.aclOps.verify)
    || ((p, sid) => verifyOwnerAndSystemOnlyAcl(p, sid));
  const principal = (securityOps.aclOps && securityOps.aclOps.getPrincipal)
    ? securityOps.aclOps.getPrincipal()
    : getDefaultWindowsPrincipal();

  const aclRes = aclVerify(tokenPath, principal.sid);
  if (aclRes && aclRes.ok === false) {
    const err = new Error(`PERMANENT_CONFIG_ERROR: Tunnel token ACL verification failed: ${aclRes.message || 'UNTRUSTED_ACL'}`);
    err.code = 'PERMANENT_CONFIG_ERROR';
    throw err;
  }
  const wrapper = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  const plain = JSON.parse(dpapiUnprotect(wrapper.ciphertextB64));
  if (!plain || typeof plain.token !== 'string' || !plain.token.trim()) {
    const err = new Error('PERMANENT_CONFIG_ERROR: Protected tunnel token payload is invalid.');
    err.code = 'PERMANENT_CONFIG_ERROR';
    throw err;
  }
  return {
    exists: true,
    token: plain.token.trim(),
    publicOrigin: plain.publicOrigin || null,
  };
}

function createMcpServiceRunner(options = {}) {
  const localAppData = process.env.LOCALAPPDATA;
  const defaultDataDir = localAppData ? path.join(localAppData, 'Governance', 'v2') : null;
  const dataDir = options.dataDir || defaultDataDir;
  if (!dataDir || typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
    throw new Error('INVALID_DATA_DIR: Absolute dataDir or LOCALAPPDATA is required.');
  }

  const port = Number.isInteger(options.port) && options.port >= 0 && options.port <= 65535
    ? options.port
    : DEFAULT_SERVICE_PORT;
  const tunnelMode = options.tunnelMode || 'none'; // 'named' | 'quick' | 'none'
  const startReason = options.startReason || 'manual_start';
  const watchdogIntervalMs = Number.isInteger(options.watchdogIntervalMs) && options.watchdogIntervalMs > 0
    ? options.watchdogIntervalMs
    : 15_000;
  const heartbeatTtlMs = Number.isInteger(options.heartbeatTtlMs) && options.heartbeatTtlMs > 0
    ? options.heartbeatTtlMs
    : 90_000;
  const eventsPath = path.join(dataDir, SERVICE_EVENTS_FILE_NAME);

  let core = options.core || null;
  let server = null;
  let supervisor = null;
  let watchdog = null;
  let localAgent = null;
  let localAgentStartupError = null;
  let stopWatchTimer = null;
  let started = false;
  let stopping = false;
  let boundPort = null;
  let publicOrigin = options.publicOrigin ? String(options.publicOrigin).trim().replace(/\/+$/, '') : null;
  let chatGptWebVerified = options.chatGptWebVerified === true;
  let lastChatGptVerifiedUtc = options.lastChatGptVerifiedUtc || null;
  let lastLocalProbeUtc = null;
  let lastPublicProbeUtc = null;
  let lastMcpProtocolProbeUtc = null;
  let localMcpHealthy = false;
  let publicEndpointHealthy = false;

  function appendServiceEvent(eventType, details = {}) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(
        eventsPath,
        `${JSON.stringify({ timestampUtc: new Date().toISOString(), servicePid: process.pid, eventType, ...details })}\n`,
        'utf8'
      );
    } catch {}
  }

  function syncHealth({ tunnelState, connectionHealth, errorClass = null, error = null, stopReason = null, lastRecoveryResult = null, retryCount = 0, tunnelPid = null } = {}) {
    const tState = tunnelState || (supervisor ? supervisor.getStatus().state : (tunnelMode === 'none' ? 'LOCAL_ONLY' : 'NOT_CONFIGURED'));
    const cHealth = connectionHealth || (localMcpHealthy ? 'HEALTHY' : 'UNKNOWN');
    const tunnelConnected = tunnelMode === 'none' ? false : (tState === 'CONNECTED' && cHealth === 'HEALTHY');
    const agentStatus = localAgent ? localAgent.getStatus() : null;
    const localAgentOnline = Boolean(agentStatus && agentStatus.online === true);
    const localAgentSummary = options.cloudBaseUrl
      ? {
          enabled: true,
          state: agentStatus ? agentStatus.state : (localAgentStartupError ? 'START_FAILED' : 'STOPPED'),
          agentId: agentStatus ? agentStatus.agentId : (options.cloudAgentId || null),
          cloudOrigin: agentStatus ? agentStatus.cloudOrigin : options.cloudBaseUrl,
          lastHeartbeatUtc: agentStatus ? agentStatus.lastHeartbeatUtc : null,
          lastMetadataSyncUtc: agentStatus ? agentStatus.lastMetadataSyncUtc : null,
          lastInboxSyncUtc: agentStatus ? agentStatus.lastInboxSyncUtc : null,
          quotaRetryAtUtc: agentStatus ? agentStatus.quotaRetryAtUtc : null,
          quotaPersistenceHealthy: agentStatus ? agentStatus.quotaPersistenceHealthy : false,
          quotaCooldownDurable: agentStatus ? agentStatus.quotaCooldownDurable : false,
          quotaPersistenceRecovery: agentStatus ? agentStatus.quotaPersistenceRecovery : null,
          error: (agentStatus && agentStatus.lastError) || localAgentStartupError || null,
        }
      : { enabled: false, state: 'DISABLED' };

    return writeMcpHealth(dataDir, {
      tunnelState: tState,
      connectionHealth: cHealth,
      lastHeartbeatUtc: new Date().toISOString(),
      heartbeatTtlMs,
      chatGptWebVerified,
      transportMode: tunnelMode === 'none' ? 'loopback_http_only' : 'https_custom_mcp',
      tunnelMode,
      stableEndpointUrl: publicOrigin ? `${publicOrigin}/mcp` : null,
      pid: tunnelPid !== null ? tunnelPid : (supervisor ? supervisor.getStatus().pid : null),
      servicePid: process.pid,
      startReason,
      stopReason,
      retryCount,
      lastRecoveryResult,
      lastLocalProbeUtc,
      lastPublicProbeUtc,
      lastMcpProtocolProbeUtc,
      lastChatGptVerifiedUtc,
      errorClass,
      dimensions: {
        SERVICE_RUNNING: started && !stopping,
        LOCAL_MCP_HEALTHY: localMcpHealthy,
        TUNNEL_CONNECTED: tunnelConnected,
        PUBLIC_ENDPOINT_HEALTHY: publicEndpointHealthy,
        LOCAL_AGENT_ONLINE: localAgentOnline,
        CHATGPT_WEB_VERIFIED: chatGptWebVerified,
      },
      localAgent: localAgentSummary,
      error,
    });
  }

  async function start() {
    if (started) return getStatus();
    acquireServiceLock(dataDir, port);
    try {
      if (!core) {
        core = createGovernanceCore({ dataDir });
      }
      server = createMcpHttpServer(core, {
        host: '127.0.0.1',
        port,
        publicOrigin,
        oauthOptions: options.oauthOptions || {},
        onAuditEvent: (ev) => appendServiceEvent(ev.eventType, ev),
      });
      const info = await server.start();
      boundPort = info.port;
      started = true;
      stopping = false;
      localMcpHealthy = true;
      lastLocalProbeUtc = new Date().toISOString();

      if (tunnelMode !== 'none') {
        let tunnelToken = options.tunnelToken || null;
        if (tunnelMode === 'named' && !tunnelToken && !options.tunnelTokenFile) {
          const loaded = loadProtectedTunnelToken(dataDir, options.securityOps || {});
          if (!loaded.exists) {
            const cfgErr = new Error('PERMANENT_CONFIG_ERROR: Named tunnel token is not provisioned in DPAPI store.');
            cfgErr.code = 'PERMANENT_CONFIG_ERROR';
            syncHealth({ tunnelState: 'ERROR', connectionHealth: 'ERROR', errorClass: 'PERMANENT_CONFIG_ERROR', error: cfgErr.message });
            throw cfgErr;
          }
          tunnelToken = loaded.token;
          if (!publicOrigin && loaded.publicOrigin) {
            publicOrigin = loaded.publicOrigin;
            server.setPublicOrigin(publicOrigin);
          }
        }
        if (tunnelMode === 'named' && !publicOrigin) {
          const cfgErr = new Error('PERMANENT_CONFIG_ERROR: Named tunnel requires publicOrigin (e.g., https://mcp.example.com).');
          cfgErr.code = 'PERMANENT_CONFIG_ERROR';
          syncHealth({ tunnelState: 'ERROR', connectionHealth: 'ERROR', errorClass: 'PERMANENT_CONFIG_ERROR', error: cfgErr.message });
          throw cfgErr;
        }

        supervisor = createHttpsTunnelSupervisor({
          dataDir,
          persistent: true,
          manageHealthFile: false,
          spawnFn: options.spawnFn,
          baseBackoffMs: options.baseBackoffMs || 500,
          maxBackoffMs: options.maxBackoffMs || 60_000,
        });
        supervisor.on('ready', ({ publicUrl: readyUrl, pid, recovered }) => {
          if (!publicOrigin && readyUrl) {
            publicOrigin = readyUrl.replace(/\/+$/, '');
            server.setPublicOrigin(publicOrigin);
          }
          appendServiceEvent('tunnel_ready', { publicOrigin, pid, recovered: Boolean(recovered) });
          syncHealth({
            tunnelState: 'CONNECTED',
            connectionHealth: 'HEALTHY',
            tunnelPid: pid,
            lastRecoveryResult: recovered ? 'RECOVERED' : 'STARTED',
          });
        });
        supervisor.on('disconnected', ({ code, signal }) => {
          publicEndpointHealthy = false;
          appendServiceEvent('tunnel_disconnected', { code, signal });
          syncHealth({
            tunnelState: 'TUNNEL_DISCONNECTED',
            connectionHealth: 'ERROR',
            errorClass: 'TRANSIENT_EXIT',
            retryCount: supervisor.getStatus().retryCount,
            error: `Tunnel exited unexpectedly (code=${code}, signal=${signal}).`,
          });
        });
        supervisor.on('permanent_error', (err) => {
          publicEndpointHealthy = false;
          appendServiceEvent('tunnel_permanent_error', { message: err.message });
          syncHealth({
            tunnelState: 'ERROR',
            connectionHealth: 'ERROR',
            errorClass: 'PERMANENT_CONFIG_ERROR',
            lastRecoveryResult: 'HALTED_PERMANENT_CONFIG_ERROR',
            error: err.message,
          });
        });

        await supervisor.start({
          localPort: boundPort,
          provider: options.provider || 'cloudflared',
          executable: options.cloudflaredExe || 'cloudflared',
          tunnelMode,
          tunnelToken,
          tunnelTokenFile: options.tunnelTokenFile || null,
          publicUrl: publicOrigin,
        });
      }

      watchdog = createMcpWatchdog({
        localBaseUrl: `http://127.0.0.1:${boundPort}`,
        publicBaseUrl: publicOrigin,
        probeFn: options.probeFn,
        protocolProbeFn: options.protocolProbeFn,
        intervalMs: watchdogIntervalMs,
        zombieFailureThreshold: options.zombieFailureThreshold || 2,
        isTunnelAliveFn: () => Boolean(supervisor && supervisor.getStatus().state === 'CONNECTED'),
        onProbeResult: async (snap) => {
          localMcpHealthy = snap.localMcpHealthy;
          publicEndpointHealthy = snap.publicEndpointHealthy;
          lastLocalProbeUtc = snap.lastLocalProbeUtc;
          lastPublicProbeUtc = snap.lastPublicProbeUtc;
          lastMcpProtocolProbeUtc = snap.lastMcpProtocolProbeUtc;
          const supStatus = supervisor ? supervisor.getStatus() : null;
          syncHealth({
            tunnelState: supStatus ? supStatus.state : (tunnelMode === 'none' ? 'LOCAL_ONLY' : 'NOT_CONFIGURED'),
            connectionHealth: snap.localMcpHealthy && (!publicOrigin || tunnelMode === 'none' || snap.publicEndpointHealthy)
              ? 'HEALTHY'
              : (snap.localMcpHealthy ? 'DEGRADED' : 'ERROR'),
            retryCount: supStatus ? supStatus.retryCount : 0,
            lastRecoveryResult: supStatus ? supStatus.lastRecoveryResult : null,
            errorClass: snap.localError ? 'LOCAL_ORIGIN_UNAVAILABLE' : (snap.publicError ? 'PUBLIC_ENDPOINT_UNAVAILABLE' : (supStatus ? supStatus.errorClass : null)),
            error: snap.localError || snap.publicError || null,
          });
        },
        onZombieTunnel: async ({ consecutivePublicFailures, lastError }) => {
          appendServiceEvent('watchdog_zombie_tunnel_restart', { consecutivePublicFailures, lastError });
          if (supervisor) {
            await supervisor.restart('zombie_tunnel_detected');
          }
        },
      });
      await watchdog.probeOnce();
      watchdog.start();

      // Start outbound-only Windows Local Agent only after Core and local service are initialized
      if (options.cloudBaseUrl) {
        localAgentStartupError = null;
        const agentOpts = {
          cloudBaseUrl: options.cloudBaseUrl,
          agentId: options.cloudAgentId,
          tokenFilePath: options.cloudTokenFilePath,
          tokenProvider: options.cloudTokenProvider,
          quotaStateFilePath: options.cloudQuotaStateFilePath,
          quotaStorageOps: options.cloudQuotaStorageOps,
          fetchFn: options.cloudFetchFn,
          nowMsFn: options.nowMsFn,
          allowInsecureLoopbackForTest: options.allowInsecureLoopbackForTest === true,
          dpapiOps: options.securityOps && options.securityOps.dpapiOps,
          aclOps: options.securityOps && options.securityOps.aclOps,
          ...(options.cloudAgentOptions || {}),
          onStateChange: (agentSt) => {
            appendServiceEvent('local_agent_state', { state: agentSt.state, online: agentSt.online, error: agentSt.lastError });
            if (!stopping) syncHealth();
          },
        };
        try {
          localAgent = createLocalAgentClient(core, agentOpts);
          await localAgent.start();
          syncHealth();
        } catch (agentErr) {
          localAgentStartupError = agentErr && agentErr.message ? agentErr.message : 'Local Agent startup failed.';
          appendServiceEvent('local_agent_start_failed', { code: agentErr && agentErr.code, error: localAgentStartupError });
          syncHealth();
          if (options.requireLocalAgent === true) {
            throw agentErr;
          }
        }
      }

      const stopFilePath = path.join(dataDir, SERVICE_STOP_FILE_NAME);
      try { if (fs.existsSync(stopFilePath)) fs.unlinkSync(stopFilePath); } catch {}
      stopWatchTimer = setInterval(() => {
        if (!stopping && fs.existsSync(stopFilePath)) {
          try { fs.unlinkSync(stopFilePath); } catch {}
          stop('graceful_stop_file').then(() => {
            if (typeof options.onGracefulStopExit === 'function') options.onGracefulStopExit();
          }).catch(() => {});
        }
      }, 250);
      if (typeof stopWatchTimer.unref === 'function') stopWatchTimer.unref();
      appendServiceEvent('service_started', { port: boundPort, tunnelMode, startReason, publicOrigin });
      return getStatus();
    } catch (err) {
      await stop(err && err.code ? err.code : 'START_FAILED').catch(() => {});
      throw err;
    }
  }

  async function stop(stopReason = 'graceful_shutdown') {
    if (stopping) return;
    stopping = true;
    try {
      if (stopWatchTimer) {
        clearInterval(stopWatchTimer);
        stopWatchTimer = null;
      }
      if (localAgent) {
        localAgent.stop();
      }
      if (watchdog) watchdog.stop();
      if (supervisor) await supervisor.stop();
      if (server) await server.stop();
      localMcpHealthy = false;
      publicEndpointHealthy = false;
      started = false;
      syncHealth({
        tunnelState: 'DISCONNECTED',
        connectionHealth: 'UNKNOWN',
        stopReason,
      });
      appendServiceEvent('service_stopped', { stopReason });
    } finally {
      releaseServiceLock(dataDir);
    }
  }

  function getStatus() {
    return {
      started,
      stopping,
      servicePid: process.pid,
      port: boundPort,
      dataDir,
      tunnelMode,
      publicOrigin,
      localMcpHealthy,
      publicEndpointHealthy,
      chatGptWebVerified,
      tunnel: supervisor ? supervisor.getStatus() : null,
      localAgent: localAgent ? localAgent.getStatus() : null,
      localAgentStartupError,
    };
  }

  return {
    start,
    stop,
    getStatus,
    probeOnce: () => (watchdog ? watchdog.probeOnce() : null),
    syncLocalAgentNow: () => (localAgent ? localAgent.runOnce() : null),
  };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--data-dir' && argv[i + 1]) out.dataDir = argv[++i];
    else if (a === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (a === '--tunnel-mode' && argv[i + 1]) out.tunnelMode = argv[++i];
    else if (a === '--public-origin' && argv[i + 1]) out.publicOrigin = argv[++i];
    else if (a === '--cloudflared-exe' && argv[i + 1]) out.cloudflaredExe = argv[++i];
    else if (a === '--start-reason' && argv[i + 1]) out.startReason = argv[++i];
    else if (a === '--cloud-base-url' && argv[i + 1]) out.cloudBaseUrl = argv[++i];
    else if (a === '--cloud-token-file' && argv[i + 1]) out.cloudTokenFilePath = argv[++i];
    else if (a === '--cloud-agent-id' && argv[i + 1]) out.cloudAgentId = argv[++i];
  }
  return out;
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  const localAppData = process.env.LOCALAPPDATA || '';
  const defaultCloudflared = localAppData
    ? path.join(localAppData, 'Governance', 'v2', 'tools', 'cloudflared', 'cloudflared.exe')
    : 'cloudflared';
  const runner = createMcpServiceRunner({
    ...cli,
    cloudflaredExe: cli.cloudflaredExe || (fs.existsSync(defaultCloudflared) ? defaultCloudflared : 'cloudflared'),
    onGracefulStopExit: () => process.exit(0),
  });
  const shutdown = async (sig) => {
    await runner.stop(`signal:${sig}`);
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  runner.start().then((st) => {
    console.log(`MCP_SERVICE_STARTED pid=${st.servicePid} port=${st.port} tunnelMode=${st.tunnelMode}`);
  }).catch((err) => {
    console.error(`MCP_SERVICE_START_FAILED: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_SERVICE_PORT,
  TUNNEL_TOKEN_FILE_NAME,
  SERVICE_LOCK_FILE_NAME,
  SERVICE_STOP_FILE_NAME,
  SERVICE_EVENTS_FILE_NAME,
  isPidAlive,
  saveProtectedTunnelToken,
  loadProtectedTunnelToken,
  createMcpServiceRunner,
};

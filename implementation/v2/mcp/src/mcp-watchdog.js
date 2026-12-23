'use strict';

async function defaultHttpProbe(url, { timeoutMs = 4000, headers = {} } = {}) {
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { ok: res.ok, status: res.status };
}

function createMcpWatchdog({
  localBaseUrl,
  publicBaseUrl = null,
  probeFn = defaultHttpProbe,
  protocolProbeFn = null,
  intervalMs = 15_000,
  probeTimeoutMs = 4000,
  zombieFailureThreshold = 2,
  isTunnelAliveFn = () => false,
  onProbeResult = null,
  onZombieTunnel = null,
  onLocalUnhealthy = null,
} = {}) {
  if (!localBaseUrl || typeof localBaseUrl !== 'string') {
    throw new Error('INVALID_LOCAL_BASE_URL: localBaseUrl is required for MCP watchdog.');
  }

  const normLocal = localBaseUrl.replace(/\/+$/, '');
  const normPublic = typeof publicBaseUrl === 'string' && publicBaseUrl.trim()
    ? publicBaseUrl.trim().replace(/\/+$/, '')
    : null;

  let timer = null;
  let running = false;
  let probing = false;
  let consecutivePublicFailures = 0;
  let lastSnapshot = null;

  async function probeOnce() {
    if (probing) return lastSnapshot;
    probing = true;
    const nowIso = new Date().toISOString();
    try {
      let localMcpHealthy = false;
      let localError = null;
      let lastLocalProbeUtc = nowIso;
      try {
        const prm = await probeFn(`${normLocal}/.well-known/oauth-protected-resource`, { timeoutMs: probeTimeoutMs });
        const asm = await probeFn(`${normLocal}/.well-known/oauth-authorization-server`, { timeoutMs: probeTimeoutMs });
        localMcpHealthy = Boolean(prm && prm.ok && asm && asm.ok);
        if (!localMcpHealthy) {
          localError = `Local discovery probe failed (prm=${prm && prm.status}, asm=${asm && asm.status}).`;
        }
      } catch (err) {
        localMcpHealthy = false;
        localError = err && err.message ? err.message : 'Local probe error.';
      }

      let mcpProtocolHealthy = null;
      let lastMcpProtocolProbeUtc = null;
      if (localMcpHealthy && typeof protocolProbeFn === 'function') {
        lastMcpProtocolProbeUtc = new Date().toISOString();
        try {
          const proto = await protocolProbeFn({ timeoutMs: probeTimeoutMs });
          mcpProtocolHealthy = Boolean(proto && proto.ok);
          if (!mcpProtocolHealthy) {
            localMcpHealthy = false;
            localError = (proto && proto.error) || 'MCP protocol probe failed.';
          }
        } catch (err) {
          mcpProtocolHealthy = false;
          localMcpHealthy = false;
          localError = err && err.message ? err.message : 'MCP protocol probe error.';
        }
      }

      const tunnelConnected = Boolean(isTunnelAliveFn());

      let publicEndpointHealthy = false;
      let publicError = null;
      let lastPublicProbeUtc = null;
      if (normPublic) {
        lastPublicProbeUtc = new Date().toISOString();
        try {
          const pubPrm = await probeFn(`${normPublic}/.well-known/oauth-protected-resource`, { timeoutMs: probeTimeoutMs });
          const pubAsm = await probeFn(`${normPublic}/.well-known/oauth-authorization-server`, { timeoutMs: probeTimeoutMs });
          publicEndpointHealthy = Boolean(pubPrm && pubPrm.ok && pubAsm && pubAsm.ok);
          if (!publicEndpointHealthy) {
            publicError = `Public discovery probe failed (prm=${pubPrm && pubPrm.status}, asm=${pubAsm && pubAsm.status}).`;
          }
        } catch (err) {
          publicEndpointHealthy = false;
          publicError = err && err.message ? err.message : 'Public probe error.';
        }
      }

      if (normPublic && tunnelConnected && localMcpHealthy && !publicEndpointHealthy) {
        consecutivePublicFailures += 1;
      } else {
        consecutivePublicFailures = 0;
      }

      const snapshot = {
        timestampUtc: nowIso,
        localMcpHealthy,
        mcpProtocolHealthy,
        tunnelConnected,
        publicEndpointHealthy,
        consecutivePublicFailures,
        lastLocalProbeUtc,
        lastPublicProbeUtc,
        lastMcpProtocolProbeUtc,
        localError,
        publicError,
      };
      lastSnapshot = snapshot;

      if (typeof onProbeResult === 'function') {
        await onProbeResult(snapshot);
      }

      if (!localMcpHealthy && typeof onLocalUnhealthy === 'function') {
        await onLocalUnhealthy(snapshot);
      }

      if (
        normPublic &&
        tunnelConnected &&
        localMcpHealthy &&
        consecutivePublicFailures >= zombieFailureThreshold &&
        typeof onZombieTunnel === 'function'
      ) {
        const count = consecutivePublicFailures;
        consecutivePublicFailures = 0;
        await onZombieTunnel({ consecutivePublicFailures: count, lastError: publicError, snapshot });
      }

      return snapshot;
    } finally {
      probing = false;
    }
  }

  function start() {
    if (running) return;
    running = true;
    timer = setInterval(() => {
      probeOnce().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    probeOnce,
    start,
    stop,
    getLastSnapshot: () => lastSnapshot,
  };
}

module.exports = {
  defaultHttpProbe,
  createMcpWatchdog,
};

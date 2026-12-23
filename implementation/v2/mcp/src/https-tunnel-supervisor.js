'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { writeMcpHealth } = require('./mcp-health');

const CLOUDFLARED_URL_RE = /(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/i;
const GENERIC_HTTPS_URL_RE = /(https:\/\/[^\s"'<>]+)/i;

function createHttpsTunnelSupervisor(options = {}) {
  const dataDir = options.dataDir;
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('INVALID_DATA_DIR: dataDir is required for tunnel supervisor.');
  }
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;
  const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 3;
  const baseBackoffMs = Number.isInteger(options.baseBackoffMs) ? options.baseBackoffMs : 250;
  const emitter = new EventEmitter();

  let activeChild = null;
  let activePort = null;
  let activeProvider = 'cloudflared';
  let publicUrl = null;
  let intentionalStop = false;
  let retryCount = 0;
  let retryTimer = null;
  let state = 'NOT_CONFIGURED';

  function updateHealth(tunnelState, connectionHealth, extra = {}) {
    state = tunnelState;
    return writeMcpHealth(dataDir, {
      tunnelState,
      connectionHealth,
      chatGptWebVerified: extra.chatGptWebVerified === true,
      transportMode: 'https_custom_mcp',
      pid: activeChild && activeChild.pid ? activeChild.pid : null,
      error: extra.error || null,
    });
  }

  function killChild(child) {
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
      const forceTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done();
      }, 1500);
      if (typeof forceTimer.unref === 'function') forceTimer.unref();
    });
  }

  function sanitizeSecret(msg, secret) {
    const str = msg ? String(msg) : '';
    if (!secret || typeof secret !== 'string') return str;
    return str.split(secret).join('[REDACTED]');
  }

  function buildArgs(provider, localPort, providerOptions = {}) {
    if (provider === 'cloudflared') {
      if (providerOptions.tunnelToken) {
        return {
          cmd: providerOptions.executable || 'cloudflared',
          args: ['tunnel', '--no-autoupdate', 'run'],
          env: { ...process.env, TUNNEL_TOKEN: providerOptions.tunnelToken },
        };
      }
      if (providerOptions.tunnelTokenFile) {
        return {
          cmd: providerOptions.executable || 'cloudflared',
          args: ['tunnel', '--no-autoupdate', 'run', '--token-file', providerOptions.tunnelTokenFile],
          env: process.env,
        };
      }
      return {
        cmd: providerOptions.executable || 'cloudflared',
        args: ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`],
        env: process.env,
      };
    }
    if (provider === 'tailscale') {
      return { cmd: providerOptions.executable || 'tailscale', args: ['funnel', '--bg=false', `${localPort}`], env: process.env };
    }
    throw new Error(`UNSUPPORTED_TUNNEL_PROVIDER: ${String(provider)}`);
  }

  function spawnChild(provider, localPort, providerOptions = {}) {
    const { cmd, args, env } = buildArgs(provider, localPort, providerOptions);
    const child = spawnFn(cmd, args, {
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    const handleOutput = (chunk) => {
      const text = chunk.toString('utf8');
      const m = (provider === 'cloudflared' && !providerOptions.tunnelToken && !providerOptions.tunnelTokenFile)
        ? text.match(CLOUDFLARED_URL_RE)
        : (text.match(CLOUDFLARED_URL_RE) || text.match(GENERIC_HTTPS_URL_RE));
      if (m && m[1] && !publicUrl) {
        publicUrl = m[1];
        retryCount = 0;
        updateHealth('CONNECTED', 'HEALTHY', { chatGptWebVerified: providerOptions.chatGptWebVerified === true });
        emitter.emit('ready', { publicUrl, pid: child.pid || null });
      }
    };

    if (child.stdout) child.stdout.on('data', handleOutput);
    if (child.stderr) child.stderr.on('data', handleOutput);

    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      publicUrl = null;
      const safeErrMsg = sanitizeSecret(err && err.message ? err.message : 'Tunnel spawn error.', providerOptions.tunnelToken);
      updateHealth('ERROR', 'ERROR', { error: safeErrMsg });
      emitter.emit('error', new Error(safeErrMsg));
    });

    child.on('exit', (code, signal) => {
      if (activeChild === child) activeChild = null;
      publicUrl = null;
      if (intentionalStop) {
        updateHealth('DISCONNECTED', 'UNKNOWN', { error: null });
        emitter.emit('stopped', { code, signal });
        return;
      }
      updateHealth('TUNNEL_DISCONNECTED', 'ERROR', { error: `Tunnel exited unexpectedly (code=${code}, signal=${signal}).` });
      emitter.emit('disconnected', { code, signal });
      if (retryCount < maxRetries) {
        retryCount += 1;
        const delay = baseBackoffMs * Math.pow(2, retryCount - 1);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!intentionalStop && activePort !== null) {
            spawnChild(activeProvider, activePort, providerOptions);
          }
        }, delay);
        if (typeof retryTimer.unref === 'function') retryTimer.unref();
      }
    });
  }

  async function start({ localPort, provider = 'cloudflared', ...providerOptions }) {
    if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) {
      throw new Error('INVALID_LOCAL_PORT: Valid loopback port is required.');
    }
    // Single-instance Recreate semantics: stop any prior instance before starting.
    await stop();
    intentionalStop = false;
    retryCount = 0;
    activePort = localPort;
    activeProvider = provider;
    publicUrl = providerOptions.publicUrl || null;
    updateHealth('CONNECTING', 'UNKNOWN', { error: null });
    spawnChild(provider, localPort, providerOptions);
    if (publicUrl) {
      updateHealth('CONNECTED', 'HEALTHY', { chatGptWebVerified: providerOptions.chatGptWebVerified === true });
    }
    return { ok: true, provider: activeProvider, localPort: activePort };
  }

  async function stop() {
    intentionalStop = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const child = activeChild;
    activeChild = null;
    publicUrl = null;
    if (child) {
      await killChild(child);
    }
    updateHealth('DISCONNECTED', 'UNKNOWN', { error: null });
    return { ok: true };
  }

  function getStatus() {
    return {
      state,
      provider: activeProvider,
      localPort: activePort,
      publicUrl,
      pid: activeChild && activeChild.pid ? activeChild.pid : null,
      retryCount,
    };
  }

  return {
    start,
    stop,
    getStatus,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}

module.exports = {
  createHttpsTunnelSupervisor,
};

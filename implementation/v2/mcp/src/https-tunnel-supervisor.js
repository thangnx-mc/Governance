'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { writeMcpHealth } = require('./mcp-health');

const CLOUDFLARED_URL_RE = /(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/i;
const GENERIC_HTTPS_URL_RE = /(https:\/\/[^\s"'<>]+)/i;

const PERMANENT_ERROR_PATTERNS = [
  /provided tunnel token is not valid/i,
  /invalid tunnel token/i,
  /unauthorized/i,
  /err_tunnel_token/i,
  /failed to parse tunnel token/i,
];

function isPermanentConfigError(errOrText) {
  if (!errOrText) return false;
  if (typeof errOrText === 'object' && (errOrText.code === 'ENOENT' || errOrText.code === 'EACCES' || errOrText.code === 'PERMANENT_CONFIG_ERROR')) {
    return true;
  }
  const msg = typeof errOrText === 'string' ? errOrText : (errOrText.message || String(errOrText));
  return PERMANENT_ERROR_PATTERNS.some((re) => re.test(msg));
}

function createHttpsTunnelSupervisor(options = {}) {
  const dataDir = options.dataDir;
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('INVALID_DATA_DIR: dataDir is required for tunnel supervisor.');
  }
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;
  const persistent = options.persistent === true;
  const maxRetries = Number.isInteger(options.maxRetries)
    ? options.maxRetries
    : (options.maxRetries === Infinity || persistent ? Infinity : 3);
  const baseBackoffMs = Number.isInteger(options.baseBackoffMs) && options.baseBackoffMs > 0 ? options.baseBackoffMs : 250;
  const maxBackoffMs = Number.isInteger(options.maxBackoffMs) && options.maxBackoffMs > 0 ? options.maxBackoffMs : 60_000;
  const jitterRatio = typeof options.jitterRatio === 'number' && options.jitterRatio >= 0 && options.jitterRatio <= 1 ? options.jitterRatio : 0.2;
  const manageHealthFile = options.manageHealthFile !== false;
  const emitter = new EventEmitter();

  let activeChild = null;
  let activePort = null;
  let activeProvider = 'cloudflared';
  let activeProviderOptions = {};
  let publicUrl = null;
  let intentionalStop = false;
  let permanentHalted = false;
  let retryCount = 0;
  let retryTimer = null;
  let state = 'NOT_CONFIGURED';
  let errorClass = null;
  let lastRecoveryResult = null;
  let recentStderr = '';

  function updateHealth(tunnelState, connectionHealth, extra = {}) {
    state = tunnelState;
    if (!manageHealthFile) return null;
    return writeMcpHealth(dataDir, {
      tunnelState,
      connectionHealth,
      chatGptWebVerified: extra.chatGptWebVerified === true,
      transportMode: 'https_custom_mcp',
      tunnelMode: extra.tunnelMode || (activeProviderOptions.tunnelToken || activeProviderOptions.tunnelTokenFile ? 'named' : 'quick'),
      stableEndpointUrl: publicUrl,
      pid: activeChild && activeChild.pid ? activeChild.pid : null,
      retryCount,
      lastRecoveryResult,
      errorClass: extra.errorClass !== undefined ? extra.errorClass : errorClass,
      error: extra.error || null,
    });
  }

  function computeBackoffMs(attempt) {
    const exp = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1)));
    const jitter = Math.floor(exp * jitterRatio * Math.random());
    return Math.min(maxBackoffMs, exp + jitter);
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
      if (providerOptions.tunnelMode === 'named' && !providerOptions.tunnelToken && !providerOptions.tunnelTokenFile) {
        const err = new Error('PERMANENT_CONFIG_ERROR: Named tunnel requires tunnelToken or tunnelTokenFile.');
        err.code = 'PERMANENT_CONFIG_ERROR';
        throw err;
      }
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

  function scheduleRetry(provider, localPort, providerOptions) {
    if (intentionalStop || permanentHalted) return;
    if (retryCount >= maxRetries) return;
    retryCount += 1;
    const delay = computeBackoffMs(retryCount);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!intentionalStop && !permanentHalted && activePort !== null) {
        lastRecoveryResult = `RETRYING_ATTEMPT_${retryCount}`;
        spawnChild(provider, localPort, providerOptions);
      }
    }, delay);
    if (typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  function spawnChild(provider, localPort, providerOptions = {}) {
    let built;
    try {
      built = buildArgs(provider, localPort, providerOptions);
    } catch (err) {
      if (isPermanentConfigError(err)) {
        permanentHalted = true;
        errorClass = 'PERMANENT_CONFIG_ERROR';
        lastRecoveryResult = 'HALTED_PERMANENT_CONFIG_ERROR';
        updateHealth('ERROR', 'ERROR', { error: err.message, errorClass });
        emitter.emit('permanent_error', err);
      }
      throw err;
    }

    const { cmd, args, env } = built;
    recentStderr = '';
    const child = spawnFn(cmd, args, {
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    const markReady = (resolvedUrl) => {
      const wasRecovery = retryCount > 0;
      publicUrl = resolvedUrl;
      retryCount = 0;
      errorClass = null;
      if (wasRecovery) lastRecoveryResult = 'RECOVERED';
      updateHealth('CONNECTED', 'HEALTHY', { chatGptWebVerified: providerOptions.chatGptWebVerified === true });
      emitter.emit('ready', { publicUrl, pid: child.pid || null, recovered: wasRecovery });
    };

    const handleOutput = (chunk, isStderr) => {
      const text = chunk.toString('utf8');
      if (isStderr) {
        recentStderr = (recentStderr + text).slice(-2048);
        if (isPermanentConfigError(recentStderr)) {
          permanentHalted = true;
          errorClass = 'PERMANENT_CONFIG_ERROR';
          lastRecoveryResult = 'HALTED_PERMANENT_CONFIG_ERROR';
        }
      }
      const isNamed = Boolean(providerOptions.tunnelToken || providerOptions.tunnelTokenFile);
      if (isNamed && providerOptions.publicUrl && /Registered tunnel connection/i.test(text) && !publicUrl) {
        markReady(providerOptions.publicUrl);
        return;
      }
      const m = (provider === 'cloudflared' && !isNamed)
        ? text.match(CLOUDFLARED_URL_RE)
        : (text.match(CLOUDFLARED_URL_RE) || text.match(GENERIC_HTTPS_URL_RE));
      if (m && m[1] && !publicUrl) {
        markReady(m[1]);
      }
    };

    if (child.stdout) child.stdout.on('data', (c) => handleOutput(c, false));
    if (child.stderr) child.stderr.on('data', (c) => handleOutput(c, true));

    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      publicUrl = null;
      const safeErrMsg = sanitizeSecret(err && err.message ? err.message : 'Tunnel spawn error.', providerOptions.tunnelToken);
      if (isPermanentConfigError(err)) {
        permanentHalted = true;
        errorClass = 'PERMANENT_CONFIG_ERROR';
        lastRecoveryResult = 'HALTED_PERMANENT_CONFIG_ERROR';
        updateHealth('ERROR', 'ERROR', { error: safeErrMsg, errorClass });
        emitter.emit('permanent_error', new Error(safeErrMsg));
        emitter.emit('error', new Error(safeErrMsg));
        return;
      }
      errorClass = 'TRANSIENT_SPAWN_ERROR';
      updateHealth('ERROR', 'ERROR', { error: safeErrMsg, errorClass });
      emitter.emit('error', new Error(safeErrMsg));
      scheduleRetry(activeProvider, activePort, providerOptions);
    });

    child.on('exit', (code, signal) => {
      if (activeChild === child) activeChild = null;
      publicUrl = null;
      if (intentionalStop) {
        errorClass = null;
        updateHealth('DISCONNECTED', 'UNKNOWN', { error: null });
        emitter.emit('stopped', { code, signal });
        return;
      }
      if (permanentHalted || isPermanentConfigError(recentStderr)) {
        permanentHalted = true;
        errorClass = 'PERMANENT_CONFIG_ERROR';
        lastRecoveryResult = 'HALTED_PERMANENT_CONFIG_ERROR';
        const safeMsg = sanitizeSecret(`Tunnel exited with permanent configuration error (code=${code}).`, providerOptions.tunnelToken);
        updateHealth('ERROR', 'ERROR', { error: safeMsg, errorClass });
        emitter.emit('permanent_error', new Error(safeMsg));
        return;
      }
      errorClass = 'TRANSIENT_EXIT';
      updateHealth('TUNNEL_DISCONNECTED', 'ERROR', { error: `Tunnel exited unexpectedly (code=${code}, signal=${signal}).`, errorClass });
      emitter.emit('disconnected', { code, signal });
      scheduleRetry(activeProvider, activePort, providerOptions);
    });
  }

  async function start({ localPort, provider = 'cloudflared', ...providerOptions }) {
    if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) {
      throw new Error('INVALID_LOCAL_PORT: Valid loopback port is required.');
    }
    // Single-instance Recreate semantics: stop any prior instance before starting.
    await stop();
    intentionalStop = false;
    permanentHalted = false;
    retryCount = 0;
    errorClass = null;
    lastRecoveryResult = null;
    activePort = localPort;
    activeProvider = provider;
    activeProviderOptions = providerOptions;
    publicUrl = providerOptions.publicUrl || null;
    updateHealth('CONNECTING', 'UNKNOWN', { error: null });
    spawnChild(provider, localPort, providerOptions);
    if (publicUrl) {
      updateHealth('CONNECTED', 'HEALTHY', { chatGptWebVerified: providerOptions.chatGptWebVerified === true });
    }
    return { ok: true, provider: activeProvider, localPort: activePort };
  }

  async function restart(reason = 'watchdog_restart') {
    if (activePort === null) {
      throw new Error('TUNNEL_NOT_STARTED: Cannot restart before start().');
    }
    lastRecoveryResult = `RESTARTING:${reason}`;
    const port = activePort;
    const provider = activeProvider;
    const opts = { ...activeProviderOptions };
    await stop();
    return start({ localPort: port, provider, ...opts });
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
      errorClass,
      lastRecoveryResult,
      permanentHalted,
    };
  }

  return {
    start,
    restart,
    stop,
    getStatus,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}

module.exports = {
  isPermanentConfigError,
  createHttpsTunnelSupervisor,
};

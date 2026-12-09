// Bounded, short-lived, read-only stdio readiness probes for Broker MCP Server (worker DPAPI)
// and Extension Native Messaging Host (pet DPAPI) — GOV-P2-4.3.
// Never persists processes, never exposes secrets, and never claims external client/extension attachment.

const { spawn } = require('node:child_process');
const path = require('node:path');

const {
  getDefaultCredentialDir,
  getRoleCredentialPath,
  dpapiUnprotect,
  readAndDecryptRoleFile,
  inspectRoleCredential,
} = require('../../extension-host/src/dpapi');
const { encodeMessage, createFrameDecoder } = require('../../extension-host/src/framing');
const { redactString } = require('./sanitize');
const winInspect = require('./windows-inspect');

const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const DEFAULT_MAX_CAPTURE_BYTES = 64 * 1024;
const ALLOWED_CHILD_ENV_KEYS = ['SystemRoot', 'ComSpec', 'PATH', 'Path'];

function buildBaseChildEnv(brokerPort) {
  const env = {};
  for (const key of ALLOWED_CHILD_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  env.BROKER_PORT = String(brokerPort);
  return env;
}

function resolveHostLocalAppData(credentialDir) {
  if (typeof credentialDir !== 'string' || !credentialDir.trim()) {
    return process.env.LOCALAPPDATA || '';
  }
  const resolved = path.resolve(credentialDir);
  const parent = path.dirname(resolved);
  if (path.basename(resolved).toLowerCase() === 'credentials' && path.basename(parent).toLowerCase() === 'governance') {
    return path.dirname(parent);
  }
  return process.env.LOCALAPPDATA || '';
}

function isBrokerHealthy(brokerStatus) {
  return Boolean(
    brokerStatus &&
    (brokerStatus.state === 'RUNNING_SUPERVISED' || brokerStatus.state === 'ATTACHED_EXTERNAL') &&
    brokerStatus.health &&
    brokerStatus.health.ok === true
  );
}

async function cleanupProbeChild(child, terminatePidFn) {
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    await terminatePidFn(child.pid);
  } catch {
    try { child.kill('SIGKILL'); } catch {}
  }
}

function createBridgeProbes(options = {}) {
  const brokerPort = Number.isInteger(options.brokerPort)
    ? options.brokerPort
    : Number(process.env.BROKER_PORT || 5761);
  const credentialDir = options.credentialDir
    ? path.resolve(options.credentialDir)
    : getDefaultCredentialDir();
  const nodeExecutable = path.resolve(options.nodeExecutable || process.execPath);
  const mcpEntryScript = path.resolve(
    options.mcpEntryScript || path.join(__dirname, '..', '..', 'broker', 'src', 'broker-mcp.js')
  );
  const hostEntryScript = path.resolve(
    options.hostEntryScript || path.join(__dirname, '..', '..', 'extension-host', 'src', 'host.js')
  );
  const probeTimeoutMs = Number.isInteger(options.probeTimeoutMs) && options.probeTimeoutMs > 0
    ? options.probeTimeoutMs
    : DEFAULT_PROBE_TIMEOUT_MS;
  const maxCaptureBytes = Number.isInteger(options.maxCaptureBytes) && options.maxCaptureBytes > 0
    ? options.maxCaptureBytes
    : DEFAULT_MAX_CAPTURE_BYTES;

  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;
  const inspectRoleFn = typeof options.inspectRoleCredentialFn === 'function'
    ? options.inspectRoleCredentialFn
    : inspectRoleCredential;
  const readRoleFn = typeof options.readRoleFn === 'function'
    ? options.readRoleFn
    : readAndDecryptRoleFile;
  const inspectEdgeNmFn = typeof options.inspectEdgeNativeMessagingFn === 'function'
    ? options.inspectEdgeNativeMessagingFn
    : () => winInspect.inspectEdgeNativeMessaging(options.edgeInspectOptions);
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;
  const terminatePidFn = typeof options.terminatePidFn === 'function'
    ? options.terminatePidFn
    : winInspect.terminateProcessByPid;

  async function loadValidatedRoleToken(role) {
    const filePath = getRoleCredentialPath(role, credentialDir);
    const meta = await inspectRoleFn(role, { dir: credentialDir, filePath });
    if (!meta || !meta.ok) {
      return {
        ok: false,
        code: (meta && meta.code) || 'CREDENTIAL_ERROR',
        error: redactString((meta && meta.error) || `DPAPI ${role} credential check failed.`),
      };
    }
    try {
      const token = await readRoleFn(role, filePath, unprotectFn);
      if (typeof token !== 'string' || !token.trim()) {
        return {
          ok: false,
          code: 'CREDENTIAL_EMPTY',
          error: `DPAPI ${role} credential decrypted to an empty value.`,
        };
      }
      return { ok: true, token: token.trim(), filePath };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'CREDENTIAL_ERROR',
        error: redactString((err && err.message) || `Failed to decrypt ${role} DPAPI credential.`),
      };
    }
  }

  async function runDefaultMcpStdioProbe(workerToken) {
    const env = buildBaseChildEnv(brokerPort);
    env.BROKER_API_TOKEN = workerToken;

    const child = spawnFn(nodeExecutable, [mcpEntryScript], {
      cwd: path.dirname(mcpEntryScript),
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let capturedBytes = 0;
    const pending = new Map();
    let settled = false;

    const finish = (resolve, result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const probeResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve, {
          ok: false,
          state: 'ERROR',
          code: 'MCP_PROBE_TIMEOUT',
          error: `MCP stdio probe timed out after ${probeTimeoutMs} ms.`,
        });
      }, probeTimeoutMs);

      const fail = (code, msg) => {
        clearTimeout(timer);
        finish(resolve, { ok: false, state: 'ERROR', code, error: redactString(msg) });
      };

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (stderrBuf.length < maxCaptureBytes) {
            stderrBuf += text.slice(0, maxCaptureBytes - stderrBuf.length);
          }
        });
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          capturedBytes += chunk.length;
          if (capturedBytes > maxCaptureBytes) {
            fail('MCP_OUTPUT_OVERFLOW', 'MCP probe stdout exceeded bounded capture limit.');
            return;
          }
          stdoutBuf += chunk.toString('utf8');
          let idx;
          while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
            const line = stdoutBuf.slice(0, idx).trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (!line) continue;
            let parsed;
            try {
              parsed = JSON.parse(line);
            } catch {
              fail('MCP_MALFORMED_RESPONSE', 'MCP probe received invalid JSON-RPC line.');
              return;
            }
            if (!parsed || parsed.jsonrpc !== '2.0' || !Object.hasOwn(parsed, 'id')) {
              fail('MCP_MALFORMED_RESPONSE', 'MCP probe received non-JSON-RPC 2.0 response.');
              return;
            }
            const waiter = pending.get(parsed.id);
            if (waiter) {
              pending.delete(parsed.id);
              waiter(parsed);
            }
          }
        });
      }

      child.on('error', (err) => {
        fail('MCP_SPAWN_ERROR', err.message || 'Failed to spawn broker-mcp.js.');
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          fail(
            'MCP_EARLY_EXIT',
            `broker-mcp.js exited before probe completed (code=${code}, signal=${signal})${stderrBuf ? `: ${stderrBuf}` : ''}`
          );
        }
      });

      const sendRpc = (id, method, params) => new Promise((resRpc) => {
        pending.set(id, resRpc);
        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        } catch (writeErr) {
          pending.delete(id);
          fail('MCP_WRITE_ERROR', writeErr.message || 'Failed to write to broker-mcp.js stdin.');
        }
      });

      (async () => {
        const initRes = await sendRpc(1, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'governance-mcp-probe', version: '1.0.0' },
        });
        if (settled) return;
        if (!initRes || initRes.error || !initRes.result || initRes.result.serverInfo?.name !== 'broker-mcp') {
          fail('MCP_INIT_FAILED', initRes?.error?.message || 'MCP initialize handshake failed.');
          return;
        }

        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
        } catch {}

        const listRes = await sendRpc(2, 'tools/list', {});
        if (settled) return;
        const tools = listRes?.result?.tools;
        if (!Array.isArray(tools) || !tools.some((t) => t && t.name === 'broker_task_state')) {
          fail('MCP_TOOLS_LIST_FAILED', listRes?.error?.message || 'MCP tools/list did not expose broker_task_state.');
          return;
        }

        const callRes = await sendRpc(3, 'tools/call', { name: 'broker_task_state', arguments: {} });
        if (settled) return;
        if (!callRes || callRes.error || !callRes.result || callRes.result.isError === true) {
          fail('MCP_TOOL_CALL_FAILED', callRes?.error?.message || 'MCP broker_task_state call failed.');
          return;
        }

        clearTimeout(timer);
        try { child.stdin.end(); } catch {}
        finish(resolve, {
          ok: true,
          state: 'READY',
          code: null,
          error: null,
          details: {
            protocolVersion: initRes.result.protocolVersion,
            serverName: initRes.result.serverInfo.name,
            toolCount: tools.length,
            brokerTaskStateOk: true,
          },
        });
      })();
    });

    await cleanupProbeChild(child, terminatePidFn);
    return probeResult;
  }

  async function runDefaultHostStdioProbe() {
    const env = buildBaseChildEnv(brokerPort);
    env.LOCALAPPDATA = resolveHostLocalAppData(credentialDir);

    const child = spawnFn(nodeExecutable, [hostEntryScript], {
      cwd: path.dirname(hostEntryScript),
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const decoder = createFrameDecoder({ maxInboundBytes: maxCaptureBytes });
    let stderrBuf = '';
    let capturedBytes = 0;
    let settled = false;

    const finish = (resolve, result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const probeResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve, {
          ok: false,
          state: 'ERROR',
          code: 'HOST_PROBE_TIMEOUT',
          error: `Extension Host stdio probe timed out after ${probeTimeoutMs} ms.`,
        });
      }, probeTimeoutMs);

      const fail = (code, msg) => {
        clearTimeout(timer);
        finish(resolve, { ok: false, state: 'ERROR', code, error: redactString(msg) });
      };

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (stderrBuf.length < maxCaptureBytes) {
            stderrBuf += text.slice(0, maxCaptureBytes - stderrBuf.length);
          }
        });
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          capturedBytes += chunk.length;
          if (capturedBytes > maxCaptureBytes) {
            fail('HOST_OUTPUT_OVERFLOW', 'Host probe stdout exceeded bounded capture limit.');
            return;
          }
          const frames = decoder.push(chunk);
          for (const item of frames) {
            if (!item.ok) {
              fail(item.error?.code || 'HOST_MALFORMED_FRAME', item.error?.message || 'Malformed Native Messaging frame.');
              return;
            }
            const msg = item.value;
            if (!msg || typeof msg !== 'object' || msg.id !== 1 || msg.op !== 'health') {
              fail('HOST_MALFORMED_RESPONSE', 'Host probe received unexpected Native Messaging response.');
              return;
            }
            if (msg.ok !== true || !msg.data || msg.data.ok !== true) {
              fail(
                msg.error?.code || 'HOST_HEALTH_FAILED',
                msg.error?.message || 'Extension Host health operation failed.'
              );
              return;
            }
            clearTimeout(timer);
            try { child.stdin.end(); } catch {}
            finish(resolve, {
              ok: true,
              state: 'READY',
              code: null,
              error: null,
              details: {
                op: 'health',
                brokerOk: msg.data.ok === true,
                paused: Boolean(msg.data.paused),
              },
            });
            return;
          }
        });
      }

      child.on('error', (err) => {
        fail('HOST_SPAWN_ERROR', err.message || 'Failed to spawn host.js.');
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          fail(
            'HOST_EARLY_EXIT',
            `host.js exited before probe completed (code=${code}, signal=${signal})${stderrBuf ? `: ${stderrBuf}` : ''}`
          );
        }
      });

      try {
        const frame = encodeMessage({ id: 1, op: 'health' });
        child.stdin.write(frame);
      } catch (writeErr) {
        fail('HOST_WRITE_ERROR', writeErr.message || 'Failed to write framed health request to host.js.');
      }
    });

    await cleanupProbeChild(child, terminatePidFn);
    return probeResult;
  }

  async function probeMcpBridge({ brokerStatus } = {}) {
    if (!isBrokerHealthy(brokerStatus)) {
      return {
        ok: false,
        state: 'DEGRADED',
        code: 'BROKER_UNAVAILABLE',
        error: 'Broker is not running and healthy; MCP bridge probe aborted fail-closed.',
        details: null,
      };
    }

    const cred = typeof options.loadWorkerTokenFn === 'function'
      ? await options.loadWorkerTokenFn()
      : await loadValidatedRoleToken('worker');
    if (!cred || !cred.ok) {
      return {
        ok: false,
        state: 'ERROR',
        code: (cred && cred.code) || 'CREDENTIAL_ERROR',
        error: redactString((cred && cred.error) || 'Worker DPAPI credential unavailable.'),
        details: null,
      };
    }

    if (typeof options.runMcpProbeFn === 'function') {
      return options.runMcpProbeFn({ brokerPort, workerToken: cred.token, brokerStatus });
    }
    return runDefaultMcpStdioProbe(cred.token);
  }

  async function probeExtensionBridge({ brokerStatus } = {}) {
    let nm;
    try {
      nm = await inspectEdgeNmFn();
    } catch (err) {
      return {
        ok: false,
        state: 'UNKNOWN',
        code: 'EDGE_REGISTRY_UNREADABLE',
        error: redactString((err && err.message) || 'Edge Native Messaging inspection failed.'),
        details: null,
      };
    }

    if (!nm || nm.status === 'UNKNOWN') {
      return {
        ok: false,
        state: 'UNKNOWN',
        code: 'EDGE_REGISTRY_UNREADABLE',
        error: redactString((nm && nm.detail) || 'Edge Native Messaging registry inspection unavailable.'),
        details: { registryStatus: nm ? nm.registryStatus : 'UNKNOWN' },
      };
    }

    if (nm.status !== 'REGISTERED_VALID') {
      return {
        ok: false,
        state: 'DEGRADED',
        code: nm.status,
        error: redactString(nm.detail || `Edge Native Messaging invalid (${nm.status}).`),
        details: {
          registryStatus: nm.registryStatus,
          manifestExists: nm.manifestExists,
          extensionIdConsistent: nm.extensionIdConsistent,
          launcherExists: nm.launcherExists,
        },
      };
    }

    if (!isBrokerHealthy(brokerStatus)) {
      return {
        ok: false,
        state: 'DEGRADED',
        code: 'BROKER_UNAVAILABLE',
        error: 'Broker is not running and healthy; Extension Host probe aborted fail-closed.',
        details: { registryStatus: nm.status },
      };
    }

    const cred = typeof options.loadPetTokenFn === 'function'
      ? await options.loadPetTokenFn()
      : await loadValidatedRoleToken('pet');
    if (!cred || !cred.ok) {
      return {
        ok: false,
        state: 'ERROR',
        code: (cred && cred.code) || 'CREDENTIAL_ERROR',
        error: redactString((cred && cred.error) || 'Pet DPAPI credential unavailable.'),
        details: null,
      };
    }

    if (typeof options.runHostProbeFn === 'function') {
      return options.runHostProbeFn({ brokerPort, petToken: cred.token, brokerStatus, nm });
    }
    return runDefaultHostStdioProbe();
  }

  return {
    probeMcpBridge,
    probeExtensionBridge,
  };
}

module.exports = { createBridgeProbes };

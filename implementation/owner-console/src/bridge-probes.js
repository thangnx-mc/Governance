// Bounded, short-lived, read-only stdio readiness probes for Broker MCP Server (worker DPAPI)
// and Extension Native Messaging Host (pet DPAPI) — GOV-P2-4.3 & GOV-P2-4.3-C1.
// Never persists processes, never exposes secrets, never terminates unverified/mismatched PIDs,
// and never claims external Antigravity/Edge attachment.

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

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

const execFileAsync = promisify(execFile);

const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const DEFAULT_CLEANUP_TIMEOUT_MS = 2500;
const DEFAULT_MAX_CAPTURE_BYTES = 64 * 1024;
const DEFAULT_CREATION_TOLERANCE_MS = 10000;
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

function canonicalizePath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return '';
  let resolved = path.resolve(targetPath.trim());
  try {
    resolved = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch {}
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function commandLineMatchesScript(commandLine, expectedScriptPath) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) return false;
  if (typeof expectedScriptPath !== 'string' || !expectedScriptPath.trim()) return false;
  const cmdNorm = process.platform === 'win32' ? commandLine.toLowerCase() : commandLine;
  const scriptNorm = canonicalizePath(expectedScriptPath);
  const resolvedNorm = process.platform === 'win32'
    ? path.resolve(expectedScriptPath).toLowerCase()
    : path.resolve(expectedScriptPath);
  return cmdNorm.includes(scriptNorm) || cmdNorm.includes(resolvedNorm);
}

function verifyProbeProcessIdentity(proc, identityRecord) {
  if (!proc || proc.status !== 'FOUND' || proc.exists !== true) {
    return {
      ok: false,
      code: 'PROCESS_INSPECTION_FAILED',
      reason: 'Process existence could not be confirmed for probe cleanup.',
    };
  }
  if (!Number.isInteger(proc.pid) || proc.pid !== identityRecord.pid) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: `Inspected PID (${proc.pid}) did not match expected probe PID (${identityRecord.pid}).`,
    };
  }

  const actualExe = canonicalizePath(proc.executablePath);
  const expectedExe = canonicalizePath(identityRecord.expectedExecutablePath);
  if (!actualExe || !expectedExe || actualExe !== expectedExe) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe executablePath is missing or does not match expected Node binary.',
    };
  }

  if (!commandLineMatchesScript(proc.commandLine, identityRecord.expectedScriptPath)) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe commandLine is missing or does not match expected probe script.',
    };
  }

  if (identityRecord.expectedOwnerSid) {
    if (!proc.ownerSid || proc.ownerSid !== identityRecord.expectedOwnerSid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: 'Probe ownerSid is missing or does not match current user SID.',
      };
    }
  }

  const creationMs = typeof proc.creationDate === 'string' ? Date.parse(proc.creationDate) : NaN;
  if (!Number.isFinite(creationMs)) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_UNVERIFIED',
      reason: 'Probe process creationDate is missing or invalid.',
    };
  }

  if (identityRecord.initialCreationDate && proc.creationDate !== identityRecord.initialCreationDate) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe creationDate changed between spawn and cleanup (possible PID reuse).',
    };
  }

  const toleranceMs = Number.isInteger(identityRecord.creationToleranceMs)
    ? identityRecord.creationToleranceMs
    : DEFAULT_CREATION_TOLERANCE_MS;
  if (Math.abs(creationMs - identityRecord.spawnedAtMs) > toleranceMs) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe creationDate falls outside expected spawn window (possible PID reuse).',
    };
  }

  return { ok: true };
}

async function defaultTerminateSingleProbePid(pid, timeoutMs = DEFAULT_CLEANUP_TIMEOUT_MS) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    throw new Error('Invalid PID for probe termination.');
  }
  if (process.platform !== 'win32') {
    process.kill(numericPid, 'SIGKILL');
    return true;
  }
  const boundedTimeout = Math.min(8000, Math.max(500, timeoutMs));
  try {
    // Terminate ONLY the exact probe PID (no /T arbitrary process tree kill).
    await execFileAsync('taskkill.exe', ['/PID', String(numericPid), '/F'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: boundedTimeout,
    });
  } catch (err) {
    const check = await winInspect.inspectWindowsProcess(numericPid);
    if (check.status !== 'NOT_FOUND') {
      throw err;
    }
  }
  return true;
}

async function drainChildStreams(child, maxWaitMs = 250) {
  if (!child) return;
  const streams = [child.stdout, child.stderr].filter(Boolean);
  if (streams.length === 0) return;

  await Promise.race([
    Promise.all(streams.map((s) => new Promise((resolve) => {
      if (s.destroyed || s.readableEnded) {
        resolve();
        return;
      }
      const done = () => resolve();
      s.once('end', done);
      s.once('close', done);
      s.once('error', done);
      try { s.resume(); } catch { resolve(); }
    }))),
    new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);

  for (const s of streams) {
    try {
      if (!s.destroyed) s.destroy();
    } catch {}
  }
}

async function waitForNaturalExit(child, waitMs = 150) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(child.exitCode !== null || child.signalCode !== null);
    }, waitMs);
    function onExit() {
      clearTimeout(t);
      resolve(true);
    }
    child.once('exit', onExit);
  });
}

async function waitForConfirmedExit(child, pid, inspectProcessFn, timeoutMs = DEFAULT_CLEANUP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;

  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    return { ok: true };
  }

  let exitFired = false;
  const onExit = () => { exitFired = true; };
  if (child && typeof child.once === 'function') {
    child.once('exit', onExit);
  }

  try {
    while (Date.now() < deadline) {
      if (exitFired || (child && (child.exitCode !== null || child.signalCode !== null))) {
        return { ok: true };
      }
      const check = await inspectProcessFn(pid);
      if (check && check.status === 'NOT_FOUND') {
        return { ok: true };
      }
      await new Promise((r) => setTimeout(r, 60));
    }

    if (exitFired || (child && (child.exitCode !== null || child.signalCode !== null))) {
      return { ok: true };
    }
    const finalCheck = await inspectProcessFn(pid);
    if (finalCheck && finalCheck.status === 'NOT_FOUND') {
      return { ok: true };
    }
    return {
      ok: false,
      code: 'PROBE_CLEANUP_TIMEOUT',
      error: `Probe PID ${pid} did not exit within ${timeoutMs} ms cleanup deadline.`,
    };
  } finally {
    if (child && typeof child.removeListener === 'function') {
      child.removeListener('exit', onExit);
    }
  }
}

async function cleanupProbeChild(child, identityRecord, deps = {}) {
  const inspectProcessFn = typeof deps.inspectProcessFn === 'function'
    ? deps.inspectProcessFn
    : winInspect.inspectWindowsProcess;
  const terminatePidFn = typeof deps.terminatePidFn === 'function'
    ? deps.terminatePidFn
    : defaultTerminateSingleProbePid;
  const cleanupTimeoutMs = Number.isInteger(deps.cleanupTimeoutMs) && deps.cleanupTimeoutMs > 0
    ? deps.cleanupTimeoutMs
    : DEFAULT_CLEANUP_TIMEOUT_MS;

  if (!child || !identityRecord || !Number.isInteger(identityRecord.pid) || identityRecord.pid <= 0) {
    await drainChildStreams(child, 100);
    return { ok: true, status: 'NO_PID' };
  }

  // If ChildProcess handle already reported exit, never call OS-level PID termination (prevents PID reuse targeting).
  if (child.exitCode !== null || child.signalCode !== null) {
    await drainChildStreams(child, 150);
    return { ok: true, status: 'EXITED_NATURALLY' };
  }

  // Independently inspect live process identity before any OS-level termination.
  let proc;
  try {
    proc = await inspectProcessFn(identityRecord.pid);
  } catch (err) {
    await drainChildStreams(child, 100);
    return {
      ok: false,
      status: 'UNVERIFIED',
      code: 'PROCESS_INSPECTION_FAILED',
      error: redactString((err && err.message) || 'Probe process inspection threw unexpectedly.'),
    };
  }

  if (proc && proc.status === 'NOT_FOUND') {
    await drainChildStreams(child, 150);
    return { ok: true, status: 'NOT_FOUND' };
  }

  if (!proc || proc.status !== 'FOUND') {
    await drainChildStreams(child, 100);
    return {
      ok: false,
      status: 'UNVERIFIED',
      code: 'PROCESS_INSPECTION_FAILED',
      error: redactString((proc && proc.error) || 'Probe process inspection failed; refusing PID-only termination.'),
    };
  }

  const verified = verifyProbeProcessIdentity(proc, identityRecord);
  if (!verified.ok) {
    await drainChildStreams(child, 100);
    return {
      ok: false,
      status: 'IDENTITY_MISMATCH',
      code: verified.code,
      error: verified.reason,
    };
  }

  try {
    await terminatePidFn(identityRecord.pid, cleanupTimeoutMs);
  } catch (err) {
    await drainChildStreams(child, 100);
    return {
      ok: false,
      status: 'TERMINATE_FAILED',
      code: 'PROBE_TERMINATE_FAILED',
      error: redactString((err && err.message) || `Failed to terminate verified probe PID ${identityRecord.pid}.`),
    };
  }

  const exitWait = await waitForConfirmedExit(child, identityRecord.pid, inspectProcessFn, cleanupTimeoutMs);
  await drainChildStreams(child, 200);
  if (!exitWait.ok) {
    return {
      ok: false,
      status: 'CLEANUP_TIMEOUT',
      code: exitWait.code,
      error: exitWait.error,
    };
  }

  return { ok: true, status: 'TERMINATED_VERIFIED' };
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
  const cleanupTimeoutMs = Number.isInteger(options.cleanupTimeoutMs) && options.cleanupTimeoutMs > 0
    ? options.cleanupTimeoutMs
    : DEFAULT_CLEANUP_TIMEOUT_MS;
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
  const inspectProcessFn = typeof options.inspectProcessFn === 'function'
    ? options.inspectProcessFn
    : winInspect.inspectWindowsProcess;
  const getCurrentUserSidFn = typeof options.getCurrentUserSidFn === 'function'
    ? options.getCurrentUserSidFn
    : winInspect.getCurrentUserSid;
  const terminatePidFn = typeof options.terminatePidFn === 'function'
    ? options.terminatePidFn
    : defaultTerminateSingleProbePid;

  let cachedOwnerSid = null;
  async function resolveOwnerSid() {
    if (cachedOwnerSid !== null) return cachedOwnerSid;
    try {
      const sid = await getCurrentUserSidFn();
      cachedOwnerSid = typeof sid === 'string' && sid.trim() ? sid.trim() : '';
    } catch {
      cachedOwnerSid = '';
    }
    return cachedOwnerSid;
  }

  async function captureInitialIdentity(identityRecord) {
    if (!identityRecord || !Number.isInteger(identityRecord.pid) || identityRecord.pid <= 0) return;
    try {
      const proc = await inspectProcessFn(identityRecord.pid);
      if (proc && proc.status === 'FOUND' && proc.exists === true && typeof proc.creationDate === 'string' && proc.creationDate) {
        const verified = verifyProbeProcessIdentity(proc, identityRecord);
        if (verified.ok) {
          identityRecord.initialCreationDate = proc.creationDate;
        }
      }
    } catch {}
  }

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
    const expectedOwnerSid = await resolveOwnerSid();
    const env = buildBaseChildEnv(brokerPort);
    env.BROKER_API_TOKEN = workerToken;

    const child = spawnFn(nodeExecutable, [mcpEntryScript], {
      cwd: path.dirname(mcpEntryScript),
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const identityRecord = {
      pid: child.pid,
      expectedExecutablePath: nodeExecutable,
      expectedScriptPath: mcpEntryScript,
      expectedOwnerSid: expectedOwnerSid || null,
      spawnedAtMs: Date.now(),
      initialCreationDate: null,
    };
    const initialInspectPromise = captureInitialIdentity(identityRecord);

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
        try { child.stdin.end(); } catch {}
      })();
    });

    await initialInspectPromise;
    if (probeResult.ok) {
      await waitForNaturalExit(child, 200);
    }
    const cleanup = await cleanupProbeChild(child, identityRecord, {
      inspectProcessFn,
      terminatePidFn,
      cleanupTimeoutMs,
    });
    if (!cleanup.ok) {
      if (probeResult.ok) {
        return {
          ok: false,
          state: 'ERROR',
          code: cleanup.code || 'PROBE_CLEANUP_FAILED',
          error: redactString(cleanup.error || 'MCP probe cleanup verification failed.'),
          cleanup,
        };
      }
      return { ...probeResult, cleanup };
    }
    return probeResult;
  }

  async function runDefaultHostStdioProbe() {
    const expectedOwnerSid = await resolveOwnerSid();
    const env = buildBaseChildEnv(brokerPort);
    env.LOCALAPPDATA = resolveHostLocalAppData(credentialDir);

    const child = spawnFn(nodeExecutable, [hostEntryScript], {
      cwd: path.dirname(hostEntryScript),
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const identityRecord = {
      pid: child.pid,
      expectedExecutablePath: nodeExecutable,
      expectedScriptPath: hostEntryScript,
      expectedOwnerSid: expectedOwnerSid || null,
      spawnedAtMs: Date.now(),
      initialCreationDate: null,
    };
    const initialInspectPromise = captureInitialIdentity(identityRecord);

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
            try { child.stdin.end(); } catch {}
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

    await initialInspectPromise;
    if (probeResult.ok) {
      await waitForNaturalExit(child, 200);
    }
    const cleanup = await cleanupProbeChild(child, identityRecord, {
      inspectProcessFn,
      terminatePidFn,
      cleanupTimeoutMs,
    });
    if (!cleanup.ok) {
      if (probeResult.ok) {
        return {
          ok: false,
          state: 'ERROR',
          code: cleanup.code || 'PROBE_CLEANUP_FAILED',
          error: redactString(cleanup.error || 'Extension Host probe cleanup verification failed.'),
          cleanup,
        };
      }
      return { ...probeResult, cleanup };
    }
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

module.exports = {
  createBridgeProbes,
  cleanupProbeChild,
  verifyProbeProcessIdentity,
};

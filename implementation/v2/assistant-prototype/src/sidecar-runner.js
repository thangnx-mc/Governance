'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync } = require('node:child_process');

const {
  createRuntimeSupervisor,
} = require('./runtime-supervisor');

const ISOLATION_STATUS = Object.freeze({
  PASS: 'PASS',
  INCOMPLETE: 'INCOMPLETE',
  UNKNOWN: 'UNKNOWN',
  FAIL: 'FAIL',
  INCOMPATIBLE: 'INCOMPATIBLE',
});

const ACL_STATUS = Object.freeze({
  VERIFIED: 'VERIFIED',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
});

function attachPostHandshakeLineReader(socket, remainder, onLine) {
  let partialPrefix = '';
  const initialCompleteLines = [];

  if (Buffer.isBuffer(remainder) && remainder.length > 0) {
    let start = 0;
    while (start < remainder.length) {
      const nl = remainder.indexOf(0x0a, start);
      if (nl === -1) {
        partialPrefix = remainder.subarray(start).toString('utf8');
        break;
      }
      let line = remainder.subarray(start, nl).toString('utf8');
      if (line.endsWith('\r')) {
        line = line.slice(0, -1);
      }
      initialCompleteLines.push(line);
      start = nl + 1;
    }
  }

  const rl = readline.createInterface({ input: socket, crlfDelay: Infinity });
  rl.on('error', () => {});
  rl.on('line', (line) => {
    let fullLine = line;
    if (partialPrefix) {
      fullLine = `${partialPrefix}${line}`;
      partialPrefix = '';
    }
    onLine(fullLine);
  });

  if (initialCompleteLines.length > 0) {
    setImmediate(() => {
      for (const line of initialCompleteLines) {
        onLine(line);
      }
      if (!socket.destroyed) {
        socket.resume();
      }
    });
  } else if (!socket.destroyed) {
    socket.resume();
  }

  return rl;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function createAuthenticatedRpcServer({
  authToken,
  sessionId,
  handshakeTimeoutMs = 3000,
  maxHandshakeBytes = 4096,
  isArmedFn = () => true,
  onAuthenticated = () => {},
} = {}) {
  if (!authToken || !sessionId) {
    throw new Error('authToken and sessionId are required');
  }

  let authConsumed = false;
  let authenticated = false;
  let boundSocket = null;
  let port = null;
  const authLog = [];

  function logEvent(event, extra = {}) {
    authLog.push({
      timestampUtc: new Date().toISOString(),
      event,
      ...extra,
    });
  }

  const server = net.createServer((socket) => {
    socket.on('error', () => {});

    function rejectAndClose(payload) {
      try {
        socket.end(`${JSON.stringify(payload)}\n`);
      } catch {
        socket.destroy();
      }
      const destroyTimer = setTimeout(() => {
        if (!socket.destroyed) socket.destroy();
      }, 100);
      if (typeof destroyTimer.unref === 'function') destroyTimer.unref();
    }

    if (!isArmedFn()) {
      logEvent('RPC_AUTH_REJECTED_PREMATURE');
      rejectAndClose({ ok: false, error: 'RPC_NOT_ARMED' });
      return;
    }

    if (authConsumed) {
      logEvent('RPC_AUTH_REJECTED_REPLAY_OR_DUPLICATE');
      rejectAndClose({ ok: false, error: 'RPC_AUTH_ALREADY_CONSUMED' });
      return;
    }

    let settled = false;
    let buf = Buffer.alloc(0);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.removeListener('data', onData);
      logEvent('RPC_AUTH_TIMEOUT');
      rejectAndClose({ ok: false, error: 'RPC_AUTH_TIMEOUT' });
    }, handshakeTimeoutMs);

    function rejectSocket(event, errorCode) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      logEvent(event, { errorCode });
      rejectAndClose({ ok: false, error: errorCode });
    }

    function onData(chunk) {
      if (settled) return;
      buf = Buffer.concat([buf, chunk]);
      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) {
        if (buf.length > maxHandshakeBytes) {
          rejectSocket('RPC_AUTH_REJECTED_INVALID', 'HANDSHAKE_TOO_LARGE');
        }
        return;
      }

      const lineBuf = buf.subarray(0, nlIdx);
      if (lineBuf.length > maxHandshakeBytes) {
        rejectSocket('RPC_AUTH_REJECTED_INVALID', 'HANDSHAKE_TOO_LARGE');
        return;
      }

      const remainder = buf.subarray(nlIdx + 1);
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);

      let msg;
      try {
        msg = JSON.parse(lineBuf.toString('utf8').trim());
      } catch {
        logEvent('RPC_AUTH_REJECTED_INVALID', { errorCode: 'INVALID_JSON' });
        rejectAndClose({ ok: false, error: 'RPC_AUTH_INVALID_JSON' });
        return;
      }

      if (authConsumed) {
        logEvent('RPC_AUTH_REJECTED_REPLAY_OR_DUPLICATE');
        rejectAndClose({ ok: false, error: 'RPC_AUTH_ALREADY_CONSUMED' });
        return;
      }

      const validMethod = msg && typeof msg === 'object' && msg.method === 'hello';
      const validSession = validMethod && timingSafeEqualStr(msg.sessionId, sessionId);
      const validToken = validMethod && timingSafeEqualStr(msg.authToken, authToken);

      if (!validMethod || !validSession || !validToken) {
        logEvent('RPC_AUTH_REJECTED_INVALID', { errorCode: 'INVALID_CREDENTIALS' });
        rejectAndClose({ ok: false, error: 'RPC_AUTH_INVALID_CREDENTIALS' });
        return;
      }

      authConsumed = true;
      authenticated = true;
      boundSocket = socket;
      socket.pause();
      logEvent('RPC_AUTHENTICATED', { pid: Number.isInteger(msg.pid) ? msg.pid : null });
      socket.write(`${JSON.stringify({ ok: true, authenticated: true })}\n`);
      onAuthenticated(socket, msg, remainder);
    }

    socket.on('data', onData);
  });

  async function listen() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    port = server.address().port;
    return port;
  }

  function close() {
    if (boundSocket) {
      try { boundSocket.destroy(); } catch { /* ignore */ }
      boundSocket = null;
    }
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
      server.unref();
    } catch { /* ignore */ }
  }

  return {
    server,
    listen,
    close,
    isAuthenticated: () => authenticated,
    getPort: () => port,
    getAuthLog: () => authLog.map((e) => ({ ...e })),
  };
}

function getCurrentWindowsUserSid() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }
    ).trim();
    return /^S-1-5-\d+(?:-\d+)+$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

const SYSTEM_SID = 'S-1-5-18';
const NTFS_FULL_CONTROL_MASK = 0x1f01ff;

function isFullControlAllowRule(rule) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.type !== 'Allow' || rule.inherited !== false) return false;
  const hasMask = typeof rule.rightsMask === 'number' && Number.isInteger(rule.rightsMask);
  if (hasMask) {
    return (rule.rightsMask & NTFS_FULL_CONTROL_MASK) === NTFS_FULL_CONTROL_MASK;
  }
  return rule.rights === 'FullControl';
}

function evaluateWindowsAclPayload(parsed, expectedOwnerSid, targetPath = null) {
  if (!expectedOwnerSid || typeof expectedOwnerSid !== 'string') {
    return { status: ACL_STATUS.UNKNOWN, targetPath, reason: 'OWNER_SID_UNAVAILABLE' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: ACL_STATUS.UNKNOWN, targetPath, ownerSid: expectedOwnerSid, reason: 'MALFORMED_ACL_PAYLOAD' };
  }
  if (typeof parsed.protected !== 'boolean' || typeof parsed.ownerSid !== 'string' || !parsed.ownerSid) {
    return { status: ACL_STATUS.UNKNOWN, targetPath, ownerSid: expectedOwnerSid, reason: 'MISSING_ACL_METADATA' };
  }
  if (parsed.rules === undefined || parsed.rules === null) {
    return { status: ACL_STATUS.UNKNOWN, targetPath, ownerSid: expectedOwnerSid, reason: 'MISSING_ACL_RULES' };
  }

  const rules = Array.isArray(parsed.rules) ? parsed.rules : [parsed.rules];
  for (const r of rules) {
    if (
      !r ||
      typeof r !== 'object' ||
      typeof r.sid !== 'string' ||
      !r.sid ||
      typeof r.type !== 'string' ||
      typeof r.inherited !== 'boolean' ||
      (typeof r.rights !== 'string' && typeof r.rightsMask !== 'number')
    ) {
      return { status: ACL_STATUS.UNKNOWN, targetPath, ownerSid: expectedOwnerSid, reason: 'MALFORMED_ACE_ENTRY' };
    }
  }

  const allowedSids = new Set([expectedOwnerSid, SYSTEM_SID]);
  const failedChecks = [];

  if (parsed.protected !== true) {
    failedChecks.push('INHERITANCE_NOT_PROTECTED');
  }
  if (parsed.ownerSid !== expectedOwnerSid) {
    failedChecks.push('OWNER_SID_MISMATCH');
  }

  const denyRules = rules.filter((r) => r.type !== 'Allow');
  if (denyRules.length > 0) {
    failedChecks.push('DENY_ACE_PRESENT');
  }

  const inheritedRules = rules.filter((r) => r.inherited === true);
  if (inheritedRules.length > 0) {
    failedChecks.push('INHERITED_ACE_PRESENT');
  }

  const unexpectedSidRules = rules.filter((r) => !allowedSids.has(r.sid));
  if (unexpectedSidRules.length > 0) {
    failedChecks.push('UNEXPECTED_SID');
  }

  const insufficientRules = rules.filter(
    (r) => allowedSids.has(r.sid) && r.type === 'Allow' && r.inherited === false && !isFullControlAllowRule(r)
  );
  if (insufficientRules.length > 0) {
    failedChecks.push('INSUFFICIENT_RIGHTS');
  }

  const hasOwnerFullControl = rules.some((r) => r.sid === expectedOwnerSid && isFullControlAllowRule(r));
  if (!hasOwnerFullControl) {
    failedChecks.push('MISSING_OWNER_FULL_CONTROL');
  }

  const hasSystemFullControl = rules.some((r) => r.sid === SYSTEM_SID && isFullControlAllowRule(r));
  if (!hasSystemFullControl) {
    failedChecks.push('MISSING_SYSTEM_FULL_CONTROL');
  }

  if (failedChecks.length > 0) {
    return {
      status: ACL_STATUS.FAILED,
      targetPath,
      ownerSid: expectedOwnerSid,
      observedOwnerSid: parsed.ownerSid,
      protected: parsed.protected,
      failedChecks,
      unexpectedRules: [...denyRules, ...inheritedRules, ...unexpectedSidRules, ...insufficientRules],
    };
  }

  return {
    status: ACL_STATUS.VERIFIED,
    targetPath,
    ownerSid: expectedOwnerSid,
    allowedSids: [expectedOwnerSid, SYSTEM_SID],
    protected: true,
    ruleCount: rules.length,
  };
}

function verifyWindowsOwnerOnlyAcl(targetPath, expectedOwnerSid = null) {
  if (process.platform !== 'win32') {
    return { status: ACL_STATUS.UNKNOWN, targetPath, reason: 'Non-Windows platform' };
  }
  if (!targetPath || !fs.existsSync(targetPath)) {
    return { status: ACL_STATUS.UNKNOWN, targetPath, reason: 'TARGET_MISSING' };
  }
  const ownerSid = expectedOwnerSid || getCurrentWindowsUserSid();
  if (!ownerSid) {
    return { status: ACL_STATUS.UNKNOWN, targetPath, reason: 'OWNER_SID_UNAVAILABLE' };
  }
  const pathB64 = Buffer.from(String(targetPath), 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop';
$p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${pathB64}'));
$acl = Get-Acl -LiteralPath $p;
$ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
  @{
    sid = $_.IdentityReference.Value;
    type = $_.AccessControlType.ToString();
    rights = $_.FileSystemRights.ToString();
    rightsMask = [int]$_.FileSystemRights;
    inherited = [bool]$_.IsInherited;
  }
});
@{
  protected = [bool]$acl.AreAccessRulesProtected;
  ownerSid = $ownerSid;
  rules = $rules;
} | ConvertTo-Json -Depth 4 -Compress;
`;
  try {
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 }
    ).trim();
    if (!raw) {
      return { status: ACL_STATUS.UNKNOWN, targetPath, ownerSid, reason: 'EMPTY_ACL_OUTPUT' };
    }
    const parsed = JSON.parse(raw);
    return evaluateWindowsAclPayload(parsed, ownerSid, targetPath);
  } catch (err) {
    return {
      status: ACL_STATUS.UNKNOWN,
      targetPath,
      ownerSid,
      reason: err ? err.message : 'ACL_INSPECTION_FAILED',
    };
  }
}

function restrictAndVerifyAuthDirAcl(authDir, expectedOwnerSid = null) {
  if (process.platform !== 'win32') {
    return { status: ACL_STATUS.UNKNOWN, targetPath: authDir, reason: 'Non-Windows platform' };
  }
  const ownerSid = expectedOwnerSid || getCurrentWindowsUserSid();
  if (!ownerSid) {
    return { status: ACL_STATUS.UNKNOWN, targetPath: authDir, reason: 'OWNER_SID_UNAVAILABLE' };
  }
  try {
    execFileSync(
      'icacls.exe',
      [authDir, '/inheritance:r', '/grant:r', `*${ownerSid}:(OI)(CI)(F)`, `*${SYSTEM_SID}:(OI)(CI)(F)`],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }
    );
  } catch (err) {
    return {
      status: ACL_STATUS.FAILED,
      targetPath: authDir,
      ownerSid,
      reason: err ? err.message : 'ICACLS_DIR_FAILED',
    };
  }
  return verifyWindowsOwnerOnlyAcl(authDir, ownerSid);
}

function restrictAndVerifyAuthFileOnlyAcl(authFilePath, expectedOwnerSid = null) {
  if (process.platform !== 'win32') {
    return { status: ACL_STATUS.UNKNOWN, targetPath: authFilePath, reason: 'Non-Windows platform' };
  }
  const ownerSid = expectedOwnerSid || getCurrentWindowsUserSid();
  if (!ownerSid) {
    return { status: ACL_STATUS.UNKNOWN, targetPath: authFilePath, reason: 'OWNER_SID_UNAVAILABLE' };
  }
  try {
    execFileSync(
      'icacls.exe',
      [authFilePath, '/inheritance:r', '/grant:r', `*${ownerSid}:(F)`, `*${SYSTEM_SID}:(F)`],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }
    );
  } catch (err) {
    return {
      status: ACL_STATUS.FAILED,
      targetPath: authFilePath,
      ownerSid,
      reason: err ? err.message : 'ICACLS_FILE_FAILED',
    };
  }
  return verifyWindowsOwnerOnlyAcl(authFilePath, ownerSid);
}

function restrictAndVerifyAuthFileAcl({ authDir, authFilePath } = {}) {
  if (process.platform !== 'win32') {
    return { status: ACL_STATUS.UNKNOWN, dirVerified: false, fileVerified: false, reason: 'Non-Windows platform' };
  }
  const ownerSid = getCurrentWindowsUserSid();
  if (!ownerSid) {
    return { status: ACL_STATUS.UNKNOWN, dirVerified: false, fileVerified: false, reason: 'OWNER_SID_UNAVAILABLE' };
  }

  const dirCheck = restrictAndVerifyAuthDirAcl(authDir, ownerSid);
  const fileCheck = restrictAndVerifyAuthFileOnlyAcl(authFilePath, ownerSid);

  if (dirCheck.status === ACL_STATUS.FAILED || fileCheck.status === ACL_STATUS.FAILED) {
    return {
      status: ACL_STATUS.FAILED,
      ownerSid,
      dirVerified: dirCheck.status === ACL_STATUS.VERIFIED,
      fileVerified: fileCheck.status === ACL_STATUS.VERIFIED,
      dirCheck,
      fileCheck,
    };
  }
  if (dirCheck.status !== ACL_STATUS.VERIFIED || fileCheck.status !== ACL_STATUS.VERIFIED) {
    return {
      status: ACL_STATUS.UNKNOWN,
      ownerSid,
      dirVerified: dirCheck.status === ACL_STATUS.VERIFIED,
      fileVerified: fileCheck.status === ACL_STATUS.VERIFIED,
      dirCheck,
      fileCheck,
    };
  }

  return {
    status: ACL_STATUS.VERIFIED,
    ownerSid,
    dirVerified: true,
    fileVerified: true,
    dirCheck,
    fileCheck,
  };
}

function createSidecarRunner({
  pythonPath,
  sidecarScriptPath = path.join(__dirname, 'governance_hermes_sidecar.py'),
  hermesSrc,
  hermesHome,
  baseUrl,
  model = 'qwen3-1.7b',
  nodeExe = process.execPath,
  bridgeScriptPath = path.join(__dirname, 'mock-core-bridge.js'),
  projectRoot = process.cwd(),
  allowedRoots = [process.cwd()],
  auditLogPath = '',
  admissionController,
  supervisor = null,
  aclDirRestrictVerifyFn = restrictAndVerifyAuthDirAcl,
  aclFileRestrictVerifyFn = restrictAndVerifyAuthFileOnlyAcl,
  writeAuthFileFn = fs.writeFileSync,
} = {}) {
  if (!pythonPath) throw new Error('pythonPath is required');
  if (!hermesSrc) throw new Error('hermesSrc is required');
  if (!hermesHome) throw new Error('hermesHome is required');
  if (!baseUrl) throw new Error('baseUrl is required');
  if (!admissionController) throw new Error('admissionController is required');

  const rtSupervisor = supervisor || createRuntimeSupervisor({
    admissionController,
  });

  let rpcHandle = null;
  let rpcSocket = null;
  let rpcRl = null;
  let authFilePath = null;
  let seq = 0;
  const pending = new Map();

  function cleanupAuthFile() {
    if (authFilePath) {
      try { fs.unlinkSync(authFilePath); } catch { /* ignore */ }
      authFilePath = null;
    }
  }

  function closeRpc() {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('SIDECAR_RPC_CLOSED'));
    }
    pending.clear();
    if (rpcRl) {
      try { rpcRl.close(); } catch { /* ignore */ }
      rpcRl = null;
    }
    if (rpcSocket) {
      try { rpcSocket.destroy(); } catch { /* ignore */ }
      rpcSocket = null;
    }
    if (rpcHandle) {
      rpcHandle.close();
      rpcHandle = null;
    }
    cleanupAuthFile();
  }

  function callRpc(method, params = {}, timeoutMs = 20000) {
    if (!rpcSocket || rpcSocket.destroyed || !rpcHandle || !rpcHandle.isAuthenticated()) {
      return Promise.reject(new Error('SIDECAR_RPC_NOT_CONNECTED'));
    }
    seq += 1;
    const id = seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`SIDECAR_RPC_TIMEOUT:${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      rpcSocket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async function start({
    profile = 'GPU_Q4',
    timeoutMs = 30000,
    signal = null,
  } = {}) {
    if (rtSupervisor.getOwnedChild()) {
      throw new Error('Owned runtime child is already active');
    }

    const sessionId = crypto.randomBytes(16).toString('hex');
    const authToken = crypto.randomBytes(32).toString('hex');
    let armed = false;

    const authDir = path.join(hermesHome, 'rpc-auth');
    fs.mkdirSync(authDir, { recursive: true });

    // R3-C: Restrict and verify the directory ACL BEFORE creating/writing the auth file.
    const dirCheck = aclDirRestrictVerifyFn(authDir);
    if (!dirCheck || dirCheck.status !== ACL_STATUS.VERIFIED) {
      const status = (dirCheck && dirCheck.status) ? dirCheck.status : ACL_STATUS.UNKNOWN;
      return {
        ok: false,
        reason: status === ACL_STATUS.UNKNOWN ? 'RPC_AUTH_DIR_ACL_UNKNOWN' : 'RPC_AUTH_DIR_ACL_FAILED',
        authFileAcl: {
          status,
          dirVerified: false,
          fileVerified: false,
          dirCheck: dirCheck || null,
          fileCheck: null,
        },
      };
    }

    authFilePath = path.join(authDir, `.sidecar-rpc-auth-${sessionId}.json`);
    try {
      writeAuthFileFn(authFilePath, JSON.stringify({ sessionId, authToken }), { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      cleanupAuthFile();
      return {
        ok: false,
        reason: 'RPC_AUTH_FILE_WRITE_FAILED',
        errorCode: (err && err.code) ? String(err.code) : 'WRITE_FAILED',
        error: err && err.message ? err.message : 'Auth file write failed',
        authFileAcl: {
          status: ACL_STATUS.FAILED,
          dirVerified: true,
          fileVerified: false,
          dirCheck,
          fileCheck: null,
        },
      };
    }

    const fileCheck = aclFileRestrictVerifyFn(authFilePath, dirCheck.ownerSid || null);
    if (!fileCheck || fileCheck.status !== ACL_STATUS.VERIFIED) {
      cleanupAuthFile();
      const status = (fileCheck && fileCheck.status) ? fileCheck.status : ACL_STATUS.UNKNOWN;
      return {
        ok: false,
        reason: status === ACL_STATUS.UNKNOWN ? 'RPC_AUTH_FILE_ACL_UNKNOWN' : 'RPC_AUTH_FILE_ACL_FAILED',
        authFileAcl: {
          status,
          dirVerified: true,
          fileVerified: false,
          dirCheck,
          fileCheck: fileCheck || null,
        },
      };
    }

    const authFileAcl = {
      status: ACL_STATUS.VERIFIED,
      ownerSid: fileCheck.ownerSid || dirCheck.ownerSid || null,
      dirVerified: true,
      fileVerified: true,
      dirCheck,
      fileCheck,
    };

    const effectiveAuditLog = (typeof auditLogPath === 'string' && auditLogPath.trim())
      ? auditLogPath.trim()
      : path.join(hermesHome, 'mock-bridge-audit.jsonl');

    rpcHandle = createAuthenticatedRpcServer({
      authToken,
      sessionId,
      isArmedFn: () => armed,
      onAuthenticated: (socket, _msg, remainder) => {
        rpcSocket = socket;
        rpcRl = attachPostHandshakeLineReader(socket, remainder, (line) => {
          if (!line || !line.trim()) return;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            return;
          }
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        });
      },
    });

    const port = await rpcHandle.listen();

    const args = [
      sidecarScriptPath,
      '--hermes-src', hermesSrc,
      '--hermes-home', hermesHome,
      '--base-url', baseUrl,
      '--model', model,
      '--node-exe', nodeExe,
      '--bridge-script', bridgeScriptPath,
      '--project-root', projectRoot,
      '--allowed-roots', Array.isArray(allowedRoots) ? allowedRoots.join(';') : String(allowedRoots),
      '--audit-log', effectiveAuditLog,
      '--rpc-port', String(port),
      '--rpc-auth-file', authFilePath,
    ];

    armed = true;
    let pingResult = null;
    const res = await rtSupervisor.start({
      profile,
      command: pythonPath,
      args,
      timeoutMs,
      signal,
      readyProbeFn: async () => {
        if (!rpcHandle || !rpcHandle.isAuthenticated() || !rpcSocket) {
          return false;
        }
        const pong = await callRpc('ping', {}, 5000);
        if (pong && pong.ok && pong.result && pong.result.status === 'READY') {
          pingResult = pong.result;
          return true;
        }
        return false;
      },
    });

    cleanupAuthFile();
    if (!res.ok) {
      closeRpc();
      return res;
    }

    return {
      ...res,
      sidecarReady: pingResult,
      rpcAuthenticated: true,
      authFileAcl,
    };
  }

  async function stop(reason = 'requested_stop') {
    const t0 = Date.now();
    try {
      const cleanup = await rtSupervisor.stop(reason);
      return {
        ...cleanup,
        totalStopMs: Date.now() - t0,
      };
    } finally {
      closeRpc();
    }
  }

  return {
    start,
    stop,
    callRpc,
    beforeWorkUnit: (opts) => rtSupervisor.beforeWorkUnit(opts),
    getState: () => rtSupervisor.getState(),
    getOwnedChild: () => rtSupervisor.getOwnedChild(),
    getAuditLog: () => rtSupervisor.getAuditLog(),
    getRpcAuthLog: () => (rpcHandle ? rpcHandle.getAuthLog() : []),
    getRpcPort: () => (rpcHandle ? rpcHandle.getPort() : null),
  };
}

const OS_ISOLATION_PROBE_CS = `
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class GovIsolationProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct SECURITY_ATTRIBUTES {
    public uint nLength;
    public IntPtr lpSecurityDescriptor;
    public bool bInheritHandle;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFOW {
    public uint cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public uint dwX;
    public uint dwY;
    public uint dwXSize;
    public uint dwYSize;
    public uint dwXCountChars;
    public uint dwYCountChars;
    public uint dwFillAttribute;
    public uint dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public uint dwProcessId;
    public uint dwThreadId;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct SID_AND_ATTRIBUTES {
    public IntPtr Sid;
    public uint Attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct TOKEN_MANDATORY_LABEL {
    public SID_AND_ATTRIBUTES Label;
  }

  [DllImport("kernel32.dll")]
  public static extern IntPtr GetCurrentProcess();

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool CreateRestrictedToken(IntPtr ExistingTokenHandle, uint Flags, uint DisableSidCount, IntPtr SidsToDisable, uint DeletePrivilegeCount, IntPtr PrivilegesToDelete, uint RestrictedSidCount, IntPtr SidsToRestrict, out IntPtr NewTokenHandle);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool ConvertStringSidToSidW(string StringSid, out IntPtr Sid);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, ref TOKEN_MANDATORY_LABEL TokenInformation, uint TokenInformationLength);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CreateProcessAsUserW(IntPtr hToken, string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOW lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool ReadFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToRead, out uint lpNumberOfBytesRead, IntPtr lpOverlapped);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll")]
  public static extern IntPtr LocalFree(IntPtr hMem);

  public static string ProbeLowIntegrity(string cmdLine) {
    IntPtr hToken = IntPtr.Zero;
    IntPtr hRestricted = IntPtr.Zero;
    IntPtr pLowSid = IntPtr.Zero;
    IntPtr hRead = IntPtr.Zero;
    IntPtr hWrite = IntPtr.Zero;
    try {
      if (!OpenProcessToken(GetCurrentProcess(), 0x0002 | 0x0008 | 0x0001 | 0x0080, out hToken)) {
        return "ERROR|OpenProcessToken|" + Marshal.GetLastWin32Error();
      }
      if (!CreateRestrictedToken(hToken, 0x1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out hRestricted)) {
        return "ERROR|CreateRestrictedToken|" + Marshal.GetLastWin32Error();
      }
      if (!ConvertStringSidToSidW("S-1-16-4096", out pLowSid)) {
        return "ERROR|ConvertStringSidToSidW|" + Marshal.GetLastWin32Error();
      }
      var tml = new TOKEN_MANDATORY_LABEL();
      tml.Label.Sid = pLowSid;
      tml.Label.Attributes = 0x00000020; // SE_GROUP_INTEGRITY
      if (!SetTokenInformation(hRestricted, 25, ref tml, (uint)Marshal.SizeOf(tml))) {
        return "ERROR|SetTokenInformation|" + Marshal.GetLastWin32Error();
      }
      var sa = new SECURITY_ATTRIBUTES();
      sa.nLength = (uint)Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
      sa.bInheritHandle = true;
      if (!CreatePipe(out hRead, out hWrite, ref sa, 0)) {
        return "ERROR|CreatePipe|" + Marshal.GetLastWin32Error();
      }
      SetHandleInformation(hRead, 0x00000001, 0);

      var si = new STARTUPINFOW();
      si.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFOW));
      si.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
      si.hStdOutput = hWrite;
      si.hStdError = hWrite;
      si.hStdInput = IntPtr.Zero;

      var pi = new PROCESS_INFORMATION();
      var sb = new StringBuilder(cmdLine);
      if (!CreateProcessAsUserW(hRestricted, null, sb, IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, null, ref si, out pi)) {
        return "ERROR|CreateProcessAsUserW|" + Marshal.GetLastWin32Error();
      }
      CloseHandle(hWrite);
      hWrite = IntPtr.Zero;

      var ms = new MemoryStream();
      var buf = new byte[4096];
      uint bytesRead = 0;
      while (ReadFile(hRead, buf, (uint)buf.Length, out bytesRead, IntPtr.Zero) && bytesRead > 0) {
        ms.Write(buf, 0, (int)bytesRead);
      }

      WaitForSingleObject(pi.hProcess, 5000);
      uint ex = 999;
      GetExitCodeProcess(pi.hProcess, out ex);
      if (ex == 259) { TerminateProcess(pi.hProcess, 1); }
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
      string b64Out = Convert.ToBase64String(ms.ToArray());
      return "LAUNCHED|" + ex + "|" + b64Out;
    } finally {
      if (hRead != IntPtr.Zero) CloseHandle(hRead);
      if (hWrite != IntPtr.Zero) CloseHandle(hWrite);
      if (pLowSid != IntPtr.Zero) LocalFree(pLowSid);
      if (hRestricted != IntPtr.Zero) CloseHandle(hRestricted);
      if (hToken != IntPtr.Zero) CloseHandle(hToken);
    }
  }
}
`;

function normalizeIsolationProbeResult({
  processCreated = false,
  win32Error = null,
  exitCode = null,
  childPayload = null,
  sentinelUnmodified = false,
  detail = '',
} = {}) {
  const base = {
    mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
    processCreated: Boolean(processCreated),
    win32Error: win32Error ?? null,
    exitCode: exitCode ?? null,
    detail,
  };

  if (!processCreated) {
    return {
      ...base,
      status: ISOLATION_STATUS.INCOMPATIBLE,
      restrictionVerified: false,
      integrityLevelVerified: false,
      writeUpBlockedVerified: false,
      note: 'Restricted-token process could not be created.',
    };
  }

  if (!childPayload || typeof childPayload !== 'object') {
    return {
      ...base,
      status: ISOLATION_STATUS.UNKNOWN,
      restrictionVerified: false,
      integrityLevelVerified: false,
      writeUpBlockedVerified: false,
      note: 'Restricted-token process launched, but child verification output was missing or malformed.',
    };
  }

  const exitCodeOk = exitCode === 0;
  const integrityLevelVerified = childPayload.integrityRid === 0x1000 && childPayload.integrityLevel === 'LOW';
  const writeUpBlockedVerified = childPayload.writeBlocked === true && sentinelUnmodified === true;

  if (!exitCodeOk || !integrityLevelVerified || !writeUpBlockedVerified) {
    return {
      ...base,
      status: ISOLATION_STATUS.INCOMPLETE,
      restrictionVerified: false,
      exitCodeVerified: exitCodeOk,
      integrityLevelVerified,
      observedIntegrityRid: childPayload.integrityRid ?? null,
      observedIntegrityLevel: childPayload.integrityLevel ?? 'UNKNOWN',
      writeUpBlockedVerified,
      writeErrorCode: childPayload.writeErrorCode ?? null,
      sentinelUnmodified: Boolean(sentinelUnmodified),
      note: exitCodeOk
        ? 'Process created, but expected Low-Integrity or NO_WRITE_UP access restriction was not verified.'
        : `Restricted-token probe exited nonzero (${exitCode}); cannot verify isolation PASS.`,
    };
  }

  return {
    ...base,
    status: ISOLATION_STATUS.PASS,
    restrictionVerified: true,
    exitCodeVerified: true,
    integrityLevelVerified: true,
    observedIntegrityRid: 0x1000,
    observedIntegrityLevel: 'LOW',
    writeUpBlockedVerified: true,
    writeErrorCode: childPayload.writeErrorCode ?? null,
    sentinelUnmodified: true,
    note: 'Verified Low-Integrity (S-1-16-4096) token, exitCode 0, and NO_WRITE_UP denial against Medium-Integrity sentinel file; does NOT provide network egress isolation.',
  };
}

function evaluateWindowsOsIsolation({ pythonPath } = {}) {
  if (process.platform !== 'win32') {
    return {
      mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
      status: ISOLATION_STATUS.INCOMPATIBLE,
      restrictionVerified: false,
      reason: 'Non-Windows platform',
    };
  }
  if (!pythonPath) {
    throw new Error('pythonPath is required');
  }

  const sentinelPath = path.join(os.tmpdir(), `gov-iso-sentinel-${crypto.randomBytes(8).toString('hex')}.txt`);
  fs.writeFileSync(sentinelPath, 'MEDIUM_IL_SENTINEL', 'utf8');

  const pyProbe = [
    'import ctypes, json, os, sys',
    'from ctypes import wintypes',
    'adv = ctypes.WinDLL("advapi32", use_last_error=True)',
    'k32 = ctypes.WinDLL("kernel32", use_last_error=True)',
    'k32.GetCurrentProcess.restype = wintypes.HANDLE',
    'adv.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]',
    'adv.OpenProcessToken.restype = wintypes.BOOL',
    'adv.GetSidSubAuthorityCount.argtypes = [ctypes.c_void_p]',
    'adv.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)',
    'adv.GetSidSubAuthority.argtypes = [ctypes.c_void_p, wintypes.DWORD]',
    'adv.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)',
    'hTok = wintypes.HANDLE()',
    'rid = None',
    'if adv.OpenProcessToken(k32.GetCurrentProcess(), 0x0008, ctypes.byref(hTok)):',
    '    sz = wintypes.DWORD(0)',
    '    adv.GetTokenInformation(hTok, 25, None, 0, ctypes.byref(sz))',
    '    if sz.value > 0:',
    '        buf = (ctypes.c_ubyte * sz.value)()',
    '        if adv.GetTokenInformation(hTok, 25, buf, sz.value, ctypes.byref(sz)):',
    '            pSid = ctypes.cast(buf, ctypes.POINTER(ctypes.c_void_p))[0]',
    '            cnt = ctypes.cast(adv.GetSidSubAuthorityCount(pSid), ctypes.POINTER(ctypes.c_ubyte))[0]',
    '            rid = ctypes.cast(adv.GetSidSubAuthority(pSid, cnt - 1), ctypes.POINTER(wintypes.DWORD))[0]',
    '    k32.CloseHandle(hTok)',
    'write_blocked = False',
    'write_err = None',
    'try:',
    `    with open(${JSON.stringify(sentinelPath)}, "a", encoding="utf-8") as f:`,
    '        f.write("BYPASS")',
    'except PermissionError as exc:',
    '    write_blocked = True',
    '    write_err = getattr(exc, "winerror", None) or getattr(exc, "errno", None)',
    'except OSError as exc:',
    '    write_err = getattr(exc, "winerror", None) or getattr(exc, "errno", None)',
    'print(json.dumps({"integrityRid": rid, "integrityLevel": "LOW" if rid == 0x1000 else "OTHER", "writeBlocked": write_blocked, "writeErrorCode": write_err}))',
  ].join('\n');

  const pyB64 = Buffer.from(pyProbe, 'utf8').toString('base64');
  const cmdLine = `"${pythonPath}" -c "import base64; exec(base64.b64decode('${pyB64}').decode('utf-8'))"`;
  const cmdB64 = Buffer.from(cmdLine, 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop';
Add-Type -TypeDefinition @"
${OS_ISOLATION_PROBE_CS}
"@;
$cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cmdB64}'));
$res = [GovIsolationProbe]::ProbeLowIntegrity($cmd);
Write-Output $res;
`;

  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    ).trim();
    const parts = out.split('|');
    if (parts[0] === 'ERROR') {
      return normalizeIsolationProbeResult({
        processCreated: false,
        win32Error: Number(parts[2]),
        detail: out,
      });
    }
    if (parts[0] === 'LAUNCHED') {
      const exitCode = Number(parts[1]);
      const rawChild = Buffer.from(parts[2] || '', 'base64').toString('utf8').trim();
      let childPayload = null;
      try {
        const lines = rawChild.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        childPayload = lines.length > 0 ? JSON.parse(lines[lines.length - 1]) : null;
      } catch {
        childPayload = null;
      }
      const sentinelUnmodified = fs.existsSync(sentinelPath) && fs.readFileSync(sentinelPath, 'utf8') === 'MEDIUM_IL_SENTINEL';
      return normalizeIsolationProbeResult({
        processCreated: true,
        exitCode,
        childPayload,
        sentinelUnmodified,
        detail: rawChild,
      });
    }
    return normalizeIsolationProbeResult({
      processCreated: false,
      detail: out,
    });
  } catch (err) {
    return {
      mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
      status: ISOLATION_STATUS.FAIL,
      restrictionVerified: false,
      detail: err.message,
      win32Error: null,
    };
  } finally {
    try { fs.unlinkSync(sentinelPath); } catch { /* ignore */ }
  }
}

module.exports = {
  ISOLATION_STATUS,
  ACL_STATUS,
  attachPostHandshakeLineReader,
  evaluateWindowsAclPayload,
  verifyWindowsOwnerOnlyAcl,
  restrictAndVerifyAuthDirAcl,
  restrictAndVerifyAuthFileOnlyAcl,
  restrictAndVerifyAuthFileAcl,
  createAuthenticatedRpcServer,
  createSidecarRunner,
  normalizeIsolationProbeResult,
  evaluateWindowsOsIsolation,
};

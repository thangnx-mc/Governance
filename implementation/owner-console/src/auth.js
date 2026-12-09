// Owner Console local session authentication, Windows-ACL-hardened Named Pipe bootstrap, CSRF, and rate limiting.
// Implements GOV-P2-3.0 (C1 & C1-R1) and GOV-P2-3.1-C1 without exposing secrets in URLs, CLI args, or logs.
// Note: Even with CurrentUser-restricted Named Pipe ACLs, DPAPI/pipe ACLs do not isolate against
// malicious processes running under the same Windows CurrentUser account.

const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const SESSION_COOKIE_NAME = 'gov_session';
const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;
const DEFAULT_BOOTSTRAP_TTL_MS = 60 * 1000;
const DEFAULT_LAUNCH_ARM_TTL_MS = 15 * 1000;
const DEFAULT_PIPE_COMMAND_WAIT_MS = 750;
const DEFAULT_MAX_BOOTSTRAP_ATTEMPTS = 3;
const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_MAX_PIPE_ISSUANCES = 10;

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function inspectWindowsPipeSddl(pipePath) {
  const ps = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using Microsoft.Win32.SafeHandles;',
    'public class GovPipeSddl {',
    '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
    '  static extern SafeFileHandle CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);',
    '  [DllImport("advapi32.dll", SetLastError=true)]',
    '  static extern uint GetSecurityInfo(SafeFileHandle handle, int ObjectType, uint SecurityInfo, out IntPtr pSidOwner, out IntPtr pSidGroup, out IntPtr pDacl, out IntPtr pSacl, out IntPtr pSecurityDescriptor);',
    '  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
    '  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(IntPtr SecurityDescriptor, uint RequestedStringSDRevision, uint SecurityInformation, out IntPtr StringSecurityDescriptor, out uint StringSecurityDescriptorLen);',
    '  [DllImport("kernel32.dll")]',
    '  static extern IntPtr LocalFree(IntPtr hMem);',
    '  public static string GetSddl(string pipePath) {',
    '    using (var h = CreateFile(pipePath, 0x00020000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {',
    '      if (h.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());',
    '      IntPtr o, g, d, s, sd;',
    '      uint rc = GetSecurityInfo(h, 6, 7, out o, out g, out d, out s, out sd);',
    '      if (rc != 0) throw new System.ComponentModel.Win32Exception((int)rc);',
    '      try {',
    '        IntPtr strPtr; uint len;',
    '        if (!ConvertSecurityDescriptorToStringSecurityDescriptor(sd, 1, 7, out strPtr, out len))',
    '          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());',
    '        try { return Marshal.PtrToStringUni(strPtr); }',
    '        finally { LocalFree(strPtr); }',
    '      } finally { LocalFree(sd); }',
    '    }',
    '  }',
    '}',
    '"@',
    `$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value`,
    `$sddl = [GovPipeSddl]::GetSddl('${pipePath.replace(/'/g, "''")}')`,
    '@{ userSid = $userSid; sddl = $sddl } | ConvertTo-Json -Compress',
  ].join('\n');

  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  const parsed = JSON.parse(raw);
  const daclMatch = /D:([^(]*)(.*)$/.exec(parsed.sddl || '');
  const daclFlags = daclMatch ? daclMatch[1] : '';
  const aceMatches = daclMatch ? [...daclMatch[2].matchAll(/\(([^)]+)\)/g)].map((m) => m[1]) : [];
  const hasProtectedDacl = daclFlags.includes('P');
  const allowedExact = new Set([
    'A;;0x1f019f;;;SY',
    'A;;FA;;;SY',
    `A;;0x1f019f;;;${parsed.userSid}`,
    `A;;FA;;;${parsed.userSid}`,
  ]);
  const unexpectedAces = aceMatches.filter((ace) => !allowedExact.has(ace));
  const ok =
    hasProtectedDacl &&
    aceMatches.length === 2 &&
    unexpectedAces.length === 0 &&
    (aceMatches.includes('A;;0x1f019f;;;SY') || aceMatches.includes('A;;FA;;;SY')) &&
    (aceMatches.includes(`A;;0x1f019f;;;${parsed.userSid}`) || aceMatches.includes(`A;;FA;;;${parsed.userSid}`));
  return { ok, userSid: parsed.userSid, sddl: parsed.sddl, aceMatches, unexpectedAces };
}

function createAuthManager(options = {}) {
  const sessionSecret = crypto.randomBytes(32);
  const sessionTtlMs = Number.isInteger(options.sessionTtlMs) && options.sessionTtlMs > 0
    ? options.sessionTtlMs
    : DEFAULT_SESSION_TTL_MS;
  const bootstrapTtlMs = Number.isInteger(options.bootstrapTtlMs) && options.bootstrapTtlMs > 0
    ? options.bootstrapTtlMs
    : DEFAULT_BOOTSTRAP_TTL_MS;
  const launchArmTtlMs = Number.isInteger(options.launchArmTtlMs) && options.launchArmTtlMs > 0
    ? options.launchArmTtlMs
    : DEFAULT_LAUNCH_ARM_TTL_MS;
  const pipeCommandWaitMs = Number.isInteger(options.pipeCommandWaitMs) && options.pipeCommandWaitMs >= 100 && options.pipeCommandWaitMs <= 2500
    ? options.pipeCommandWaitMs
    : DEFAULT_PIPE_COMMAND_WAIT_MS;
  const maxBootstrapAttempts = Number.isInteger(options.maxBootstrapAttempts) && options.maxBootstrapAttempts > 0
    ? options.maxBootstrapAttempts
    : DEFAULT_MAX_BOOTSTRAP_ATTEMPTS;
  const rateLimitMax = Number.isInteger(options.rateLimitMax) && options.rateLimitMax > 0
    ? options.rateLimitMax
    : DEFAULT_RATE_LIMIT_MAX;
  const rateLimitWindowMs = Number.isInteger(options.rateLimitWindowMs) && options.rateLimitWindowMs > 0
    ? options.rateLimitWindowMs
    : DEFAULT_RATE_LIMIT_WINDOW_MS;
  const maxPipeIssuances = Number.isInteger(options.maxPipeIssuances) && options.maxPipeIssuances > 0
    ? options.maxPipeIssuances
    : DEFAULT_MAX_PIPE_ISSUANCES;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();

  const pipeName = `governance-console-bootstrap-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const defaultPipePath = process.platform === 'win32'
    ? `\\\\.\\pipe\\${pipeName}`
    : path.join(os.tmpdir(), `${pipeName}.sock`);
  const bootstrapPipePath = typeof options.bootstrapPipePath === 'string' && options.bootstrapPipePath.trim()
    ? options.bootstrapPipePath.trim()
    : defaultPipePath;

  const sessions = new Map();
  let activeBootstrap = null;
  let activeLaunchArm = null;
  let rateWindowStart = nowFn();
  let rateWindowCount = 0;
  let pipeIssueWindowStart = nowFn();
  let pipeIssueCount = 0;
  let pipeServer = null;
  let winPipeChild = null;

  function signSessionId(sessionId) {
    return crypto.createHmac('sha256', sessionSecret).update(sessionId, 'utf8').digest('hex');
  }

  function hasActiveBootstrap(now = nowFn()) {
    if (!activeBootstrap) return false;
    if (now >= activeBootstrap.expiresAt || activeBootstrap.attemptsRemaining <= 0) {
      activeBootstrap = null;
      return false;
    }
    return true;
  }

  // Deterministic, bounded issuance: never overwrites or invalidates an existing active bootstrap code.
  function issueBootstrapCode() {
    const now = nowFn();
    if (hasActiveBootstrap(now)) {
      return { ok: false, error: 'BOOTSTRAP_ALREADY_ACTIVE' };
    }
    if (now - pipeIssueWindowStart >= rateLimitWindowMs) {
      pipeIssueWindowStart = now;
      pipeIssueCount = 0;
    }
    if (pipeIssueCount >= maxPipeIssuances) {
      return { ok: false, error: 'BOOTSTRAP_ISSUANCE_RATE_LIMITED' };
    }
    pipeIssueCount += 1;

    const code = crypto.randomBytes(16).toString('base64url');
    const expiresAt = now + bootstrapTtlMs;
    activeBootstrap = {
      digest: sha256Digest(code),
      expiresAt,
      attemptsRemaining: maxBootstrapAttempts,
    };
    return { ok: true, code, expiresAt };
  }

  function armLaunchUnlock() {
    const now = nowFn();
    if (now - pipeIssueWindowStart >= rateLimitWindowMs) {
      pipeIssueWindowStart = now;
      pipeIssueCount = 0;
    }
    if (pipeIssueCount >= maxPipeIssuances) {
      return { ok: false, error: 'LAUNCH_ARM_RATE_LIMITED' };
    }
    pipeIssueCount += 1;

    const expiresAt = now + launchArmTtlMs;
    activeLaunchArm = { expiresAt };
    return { ok: true, armed: true, expiresAt };
  }

  function consumeLaunchArm() {
    if (!checkBootstrapRateLimit()) {
      return { ok: false, statusCode: 429, error: 'Too many authentication attempts. Try again later.' };
    }
    const now = nowFn();
    const arm = activeLaunchArm;
    // Atomic single-use consumption: clear before checking expiry or creating a session.
    activeLaunchArm = null;
    if (!arm || now >= arm.expiresAt) {
      return { ok: false, statusCode: 401, error: 'Launcher unlock window is missing or expired.' };
    }
    const session = createSession();
    return { ok: true, statusCode: 200, session };
  }

  function handlePipeCommand(rawLine) {
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return { ok: false, error: 'INVALID_PIPE_COMMAND' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'INVALID_PIPE_COMMAND' };
    }
    if (parsed.action === 'arm_launch_unlock') {
      return armLaunchUnlock();
    }
    if (parsed.action === 'issue_bootstrap') {
      return issueBootstrapCode();
    }
    return { ok: false, error: 'UNKNOWN_PIPE_ACTION' };
  }

  function createSession() {
    const now = nowFn();
    const sessionId = crypto.randomBytes(24).toString('base64url');
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = now + sessionTtlMs;
    const entry = {
      sessionId,
      csrfToken,
      createdAt: now,
      expiresAt,
    };
    sessions.set(sessionId, entry);
    const cookieValue = `${sessionId}.${signSessionId(sessionId)}`;
    return {
      ...entry,
      setCookieHeader: `${SESSION_COOKIE_NAME}=${cookieValue}; HttpOnly; SameSite=Strict; Path=/`,
    };
  }

  function formatClearSessionCookie() {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }

  function checkBootstrapRateLimit() {
    const now = nowFn();
    if (now - rateWindowStart >= rateLimitWindowMs) {
      rateWindowStart = now;
      rateWindowCount = 0;
    }
    rateWindowCount += 1;
    return rateWindowCount <= rateLimitMax;
  }

  function exchangeBootstrapCode(submittedCode) {
    if (!checkBootstrapRateLimit()) {
      return { ok: false, statusCode: 429, error: 'Too many authentication attempts. Try again later.' };
    }

    const now = nowFn();
    const candidate = typeof submittedCode === 'string' ? submittedCode.trim() : '';

    if (!hasActiveBootstrap(now)) {
      crypto.timingSafeEqual(sha256Digest(candidate), sha256Digest('dummy-bootstrap-code'));
      return { ok: false, statusCode: 401, error: 'Invalid or expired bootstrap code.' };
    }

    const candidateDigest = sha256Digest(candidate);
    const matches = crypto.timingSafeEqual(candidateDigest, activeBootstrap.digest);

    if (!matches) {
      activeBootstrap.attemptsRemaining -= 1;
      if (activeBootstrap.attemptsRemaining <= 0) {
        activeBootstrap = null;
      }
      return { ok: false, statusCode: 401, error: 'Invalid or expired bootstrap code.' };
    }

    activeBootstrap = null;
    const session = createSession();
    return { ok: true, session };
  }

  function verifySessionCookie(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const raw = cookies[SESSION_COOKIE_NAME];
    if (typeof raw !== 'string') return null;

    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0 || dotIdx >= raw.length - 1) return null;

    const sessionId = raw.slice(0, dotIdx);
    const sigHex = raw.slice(dotIdx + 1);
    const expectedHex = signSessionId(sessionId);

    const sigBuf = Buffer.from(sigHex, 'utf8');
    const expBuf = Buffer.from(expectedHex, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const entry = sessions.get(sessionId);
    if (!entry) return null;
    if (nowFn() >= entry.expiresAt) {
      sessions.delete(sessionId);
      return null;
    }
    return entry;
  }

  function verifyCsrfToken(session, submittedHeader) {
    if (!session || typeof submittedHeader !== 'string' || !submittedHeader.trim()) {
      return false;
    }
    return crypto.timingSafeEqual(sha256Digest(submittedHeader.trim()), sha256Digest(session.csrfToken));
  }

  function revokeSession(session) {
    if (session && session.sessionId) {
      sessions.delete(session.sessionId);
    }
  }

  function startWindowsHardenedPipe() {
    if (winPipeChild) return Promise.resolve(bootstrapPipePath);
    const shortName = bootstrapPipePath.replace(/^\\\\\.\\pipe\\/, '');
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      `$pipeShort = '${shortName.replace(/'/g, "''")}'`,
      '$psSec = New-Object System.IO.Pipes.PipeSecurity',
      '$psSec.SetAccessRuleProtection($true, $false)',
      '$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$sysSid = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")',
      '$psSec.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($userSid, [System.IO.Pipes.PipeAccessRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)))',
      '$psSec.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($sysSid, [System.IO.Pipes.PipeAccessRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)))',
      '$srv = New-Object System.IO.Pipes.NamedPipeServerStream($pipeShort, [System.IO.Pipes.PipeDirection]::InOut, 1, [System.IO.Pipes.PipeTransmissionMode]::Byte, [System.IO.Pipes.PipeOptions]::Asynchronous, 4096, 4096, $psSec)',
      '[Console]::Out.WriteLine("PIPE_READY")',
      '[Console]::Out.Flush()',
      'try {',
      '  while ($true) {',
      '    $srv.WaitForConnection()',
      '    $buf = New-Object byte[] 4096',
      '    $rt = $srv.ReadAsync($buf, 0, $buf.Length)',
      `    if ($rt.Wait(${pipeCommandWaitMs}) -and $rt.Result -gt 0) {`,
      '      $rawCmd = [System.Text.Encoding]::UTF8.GetString($buf, 0, $rt.Result)',
      '      $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rawCmd))',
      '      [Console]::Out.WriteLine("PIPE_CMD:" + $b64)',
      '    } else {',
      '      [Console]::Out.WriteLine("PIPE_CLIENT")',
      '    }',
      '    [Console]::Out.Flush()',
      '    $resp = [Console]::In.ReadLine()',
      '    if ($null -eq $resp) { break }',
      '    $bytes = [System.Text.Encoding]::UTF8.GetBytes($resp + "`n")',
      '    $srv.Write($bytes, 0, $bytes.Length)',
      '    $srv.Flush()',
      '    if ($rt.IsCompleted) {',
      '      try { while ($srv.ReadByte() -ne -1) {} } catch {}',
      '    } else {',
      '      try { $null = $rt.Wait(500) } catch {}',
      '    }',
      '    $srv.Disconnect()',
      '  }',
      '} finally { $srv.Dispose() }',
    ].join('\n');

    return new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      winPipeChild = child;
      let stdoutBuf = '';
      let stderrBuf = '';
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) {
          try { child.kill(); } catch {}
          reject(new Error(`Windows Named Pipe startup timeout: ${stderrBuf}`));
        }
      }, 10000);

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (line === 'PIPE_READY' && !ready) {
            ready = true;
            clearTimeout(timer);
            resolve(bootstrapPipePath);
          } else if (line.startsWith('PIPE_CMD:')) {
            const rawCmd = Buffer.from(line.slice('PIPE_CMD:'.length), 'base64').toString('utf8').trim();
            const handled = handlePipeCommand(rawCmd);
            try {
              child.stdin.write(JSON.stringify(handled) + '\n');
            } catch {}
          } else if (line === 'PIPE_CLIENT') {
            const issued = issueBootstrapCode();
            try {
              child.stdin.write(JSON.stringify(issued) + '\n');
            } catch {}
          }
        }
      });
      child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });
      child.on('error', (err) => {
        clearTimeout(timer);
        if (!ready) reject(err);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (winPipeChild === child) winPipeChild = null;
        if (!ready) reject(new Error(`Windows Named Pipe exited early (${code}): ${stderrBuf}`));
      });
    });
  }

  function startBootstrapPipe() {
    if (process.platform === 'win32' && options.useLegacyNodePipeForTest !== true) {
      return startWindowsHardenedPipe();
    }
    if (pipeServer) return Promise.resolve(bootstrapPipePath);
    if (process.platform !== 'win32' && fs.existsSync(bootstrapPipePath)) {
      try { fs.unlinkSync(bootstrapPipePath); } catch {}
    }
    pipeServer = net.createServer((socket) => {
      let handled = false;
      let buf = '';
      const timer = setTimeout(() => {
        if (handled) return;
        handled = true;
        socket.removeListener('data', onData);
        try {
          const issued = issueBootstrapCode();
          socket.end(JSON.stringify(issued) + '\n');
        } catch {
          try { socket.destroy(); } catch {}
        }
      }, pipeCommandWaitMs);
      function onData(chunk) {
        if (handled) return;
        buf += chunk.toString('utf8');
        const nlIdx = buf.indexOf('\n');
        if (nlIdx === -1 && buf.length < 4096) return;
        handled = true;
        clearTimeout(timer);
        socket.removeListener('data', onData);
        try {
          const line = (nlIdx !== -1 ? buf.slice(0, nlIdx) : buf).trim();
          const resp = handlePipeCommand(line);
          socket.end(JSON.stringify(resp) + '\n');
        } catch {
          try { socket.destroy(); } catch {}
        }
      }
      socket.on('data', onData);
      socket.on('error', () => { clearTimeout(timer); });
    });
    return new Promise((resolve, reject) => {
      pipeServer.once('error', reject);
      pipeServer.listen(bootstrapPipePath, () => resolve(bootstrapPipePath));
    });
  }

  function stopBootstrapPipe() {
    if (winPipeChild) {
      const proc = winPipeChild;
      winPipeChild = null;
      return new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        proc.once('exit', () => { clearTimeout(t); resolve(); });
        try { proc.kill(); } catch { clearTimeout(t); resolve(); }
      });
    }
    if (!pipeServer) return Promise.resolve();
    const active = pipeServer;
    pipeServer = null;
    return new Promise((resolve) => {
      active.close(() => {
        if (process.platform !== 'win32' && fs.existsSync(bootstrapPipePath)) {
          try { fs.unlinkSync(bootstrapPipePath); } catch {}
        }
        resolve();
      });
    });
  }

  return {
    bootstrapPipePath,
    issueBootstrapCode,
    armLaunchUnlock,
    consumeLaunchArm,
    exchangeBootstrapCode,
    verifySessionCookie,
    verifyCsrfToken,
    revokeSession,
    formatClearSessionCookie,
    startBootstrapPipe,
    stopBootstrapPipe,
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_BOOTSTRAP_TTL_MS,
  DEFAULT_LAUNCH_ARM_TTL_MS,
  DEFAULT_PIPE_COMMAND_WAIT_MS,
  DEFAULT_MAX_BOOTSTRAP_ATTEMPTS,
  inspectWindowsPipeSddl,
  createAuthManager,
};

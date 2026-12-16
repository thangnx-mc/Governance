// Broker Lifecycle Supervisor for Governance Owner Console (GOV-P2-3.3).
// Implements deterministic lifecycle state machine, multi-signal Windows process identity
// verification, DPAPI multi-role credential loading, isolated child-process environment,
// authenticated external Broker adoption, graceful shutdown, and Owner-confirmed stale-lock recovery.

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const {
  CredentialProviderError,
  getDefaultCredentialDir,
  getRoleCredentialPath,
  dpapiUnprotect,
  readAndDecryptRoleFile,
  inspectRoleCredential,
  verifyRestrictiveAcl,
  verifyRestrictiveAclsBatch,
  validateRoleTokenFormat,
  assertPairwiseDistinctTokens,
} = require('../../extension-host/src/dpapi');
const { redactString } = require('./sanitize');
const winInspect = require('./windows-inspect');

const LIFECYCLE_STATES = Object.freeze({
  STOPPED: 'STOPPED',
  STARTING: 'STARTING',
  RUNNING_SUPERVISED: 'RUNNING_SUPERVISED',
  ATTACHED_EXTERNAL: 'ATTACHED_EXTERNAL',
  STOPPING: 'STOPPING',
  RESTARTING: 'RESTARTING',
  PORT_CONFLICT: 'PORT_CONFLICT',
  STALE_LOCK_DETECTED: 'STALE_LOCK_DETECTED',
  CREDENTIAL_ERROR: 'CREDENTIAL_ERROR',
  ERROR: 'ERROR',
});

const RECOVERY_GUIDANCE = Object.freeze({
  PORT_CONFLICT: 'Another process is listening on the configured Broker port and could not be verified as Governance Broker. Stop the conflicting process or configure a different BROKER_PORT.',
  CREDENTIAL_NOT_PROVISIONED: 'Provision missing role credentials using: node implementation/extension-host/bin/manage-credential.js <owner|worker|pet> provision',
  CREDENTIAL_CORRUPT: 'Re-provision the corrupt credential file using: node implementation/extension-host/bin/manage-credential.js <owner|worker|pet> rotate (or provision) and restart the Broker.',
  CREDENTIAL_ACL_INVALID: 'Repair NTFS ACLs on the credential directory/file so only CurrentUser and SYSTEM have FullControl, or re-provision the credential.',
  STATE_DIR_LOCKED: 'The Broker state directory is locked by .broker.lock. Inspect whether an active Broker owns it or run Owner-confirmed stale-lock recovery.',
  STALE_LOCK_DETECTED: 'A stale .broker.lock was detected with no active verified Broker. Review the stale-lock details and use Recover Stale Lock with explicit confirmation.',
  PROCESS_IDENTITY_MISMATCH: 'Live Windows process identity, SID, executable, or command line did not match the expected Governance Broker. Action refused fail-closed.',
  PROCESS_IDENTITY_UNVERIFIED: 'Required Windows process identity fields (executablePath, commandLine, ownerSid, or CreationDate) were unavailable. Action refused fail-closed.',
  PROCESS_INSPECTION_FAILED: 'Windows process inspection failed; cannot safely establish process presence or identity. Action refused fail-closed.',
  LOCK_CHANGED_DURING_RECOVERY: 'Broker lockfile changed concurrently during stale-lock recovery. Recovery aborted fail-closed.',
  RECOVERY_IN_PROGRESS: 'Another stale-lock recovery operation is already in progress for this state directory.',
  AUTHENTICATION_FAILED: 'Owner token authentication against the Broker failed. Verify owner-token.dpapi.json matches the running Broker.',
  GRACEFUL_SHUTDOWN_TIMEOUT: 'Broker did not exit within the graceful shutdown timeout. Inspect active work or retry with explicit Owner-confirmed fallback termination.',
  BROKER_START_TIMEOUT: 'Broker process did not pass lock, identity, and authenticated /health checks before startup timeout.',
});

const LOCK_FILENAME = '.broker.lock';
const RECOVERY_LOCK_FILENAME = '.broker.recovery.lock';
const crypto = require('node:crypto');
const ALLOWED_CHILD_ENV_KEYS = [
  'SystemRoot',
  'ComSpec',
  'PATH',
  'Path',
  'TEMP',
  'TMP',
  'LOCALAPPDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'PATHEXT',
  'WINDIR',
  'APPDATA',
  'NODE_ENV',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeWinPath(p) {
  return typeof p === 'string' ? path.resolve(p).toLowerCase() : '';
}

function isValidHealthSchema(data) {
  return Boolean(
    data &&
    typeof data === 'object' &&
    typeof data.ok === 'boolean' &&
    typeof data.paused === 'boolean' &&
    Number.isInteger(data.count)
  );
}

function getRecoveryMessage(code) {
  return RECOVERY_GUIDANCE[code] || 'Inspect operational logs and Broker state directory before retrying.';
}

function createBrokerSupervisor(options = {}) {
  const brokerHost = options.brokerHost || '127.0.0.1';
  const brokerPort = Number.isInteger(options.brokerPort)
    ? options.brokerPort
    : Number(process.env.BROKER_PORT || 5761);
  const brokerRepoRoot = path.resolve(options.brokerRepoRoot || path.join(__dirname, '..', '..', 'broker'));
  const desktopInstallDir = path.resolve(options.desktopInstallDir || path.resolve(brokerRepoRoot, '..', '..'));
  const pendingBrokerDir = path.resolve(
    options.pendingBrokerDir || path.join(desktopInstallDir, '.pending-updates', 'broker')
  );
  const pendingBrokerManifestPath = path.join(pendingBrokerDir, 'pending-update.json');
  const pendingBrokerPayloadDir = path.join(pendingBrokerDir, 'payload');
  const installerScriptPath = path.resolve(
    options.installerScriptPath || path.join(desktopInstallDir, 'implementation', 'desktop', 'packaging', 'install-desktop.ps1')
  );
  const brokerEntryScript = path.resolve(options.brokerEntryScript || path.join(brokerRepoRoot, 'src', 'broker.js'));
  const brokerCwd = path.resolve(options.brokerCwd || brokerRepoRoot);
  const stateDir = path.resolve(
    options.stateDir || process.env.BROKER_STATE_DIR || path.join(brokerRepoRoot, 'state')
  );
  const lockPath = path.join(stateDir, LOCK_FILENAME);
  const recoveryLockPath = path.join(stateDir, RECOVERY_LOCK_FILENAME);
  const credentialDir = (options.credentialDir || process.env.BROKER_CREDENTIAL_DIR || '').trim()
    ? path.resolve((options.credentialDir || process.env.BROKER_CREDENTIAL_DIR).trim())
    : getDefaultCredentialDir();
  const nodeExecutable = path.resolve(options.nodeExecutable || process.execPath);
  const startTimeoutMs = Number.isInteger(options.startTimeoutMs) ? options.startTimeoutMs : 10000;
  const shutdownTimeoutMs = Number.isInteger(options.shutdownTimeoutMs) ? options.shutdownTimeoutMs : 4000;

  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;
  const hasCustomVerifyAcl = typeof options.verifyAclFn === 'function';
  const verifyAclFn = hasCustomVerifyAcl ? options.verifyAclFn : verifyRestrictiveAcl;
  const verifyAclsBatchFn = typeof options.verifyAclsBatchFn === 'function'
    ? options.verifyAclsBatchFn
    : (hasCustomVerifyAcl ? null : verifyRestrictiveAclsBatch);
  const credentialsCacheTtlMs = Number.isInteger(options.credentialsCacheTtlMs) && options.credentialsCacheTtlMs >= 0
    ? options.credentialsCacheTtlMs
    : 30000;
  const statusCacheTtlMs = Number.isInteger(options.statusCacheTtlMs) && options.statusCacheTtlMs >= 0
    ? options.statusCacheTtlMs
    : 2000;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const inspectProcessFn = typeof options.inspectProcessFn === 'function'
    ? options.inspectProcessFn
    : winInspect.inspectWindowsProcess;
  const getCurrentUserSidFn = typeof options.getCurrentUserSidFn === 'function'
    ? options.getCurrentUserSidFn
    : winInspect.getCurrentUserSid;
  const checkTcpPortFn = typeof options.checkTcpPortFn === 'function'
    ? options.checkTcpPortFn
    : winInspect.checkTcpPortOpen;
  const inspectTcpListenerPidFn = typeof options.inspectTcpListenerPidFn === 'function'
    ? options.inspectTcpListenerPidFn
    : winInspect.inspectTcpListenerPid;
  const terminatePidFn = typeof options.terminatePidFn === 'function'
    ? options.terminatePidFn
    : winInspect.terminateProcessByPid;
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;
  const brokerClient = options.brokerClient;

  let currentState = LIFECYCLE_STATES.STOPPED;
  let supervisedChild = null;
  let attachedExternal = null;
  let lastOperation = null;
  let lastError = null;
  let cachedOwnerToken = null;
  let cachedOwnerTokenMeta = null;
  let ownerTokenInFlight = null;
  let credsCache = { value: null, fingerprint: null, expiresAt: 0 };
  let credsInFlight = null;
  let statusCache = { value: null, expiresAt: 0 };
  let statusInFlight = null;
  let opDepth = 0;
  let deferredUpdateCheckScheduled = false;
  let lastDeferredUpdateResult = null;
  const attemptedPendingUpdateKeys = new Set();
  const operationalEvents = [];

  function invalidateStatusCache({ includeCreds = false } = {}) {
    statusCache = { value: null, expiresAt: 0 };
    if (includeCreds) {
      credsCache = { value: null, fingerprint: null, expiresAt: 0 };
    }
  }

  // Exclusive operation lock to prevent concurrent start/stop/restart races.
  let opChain = Promise.resolve();
  function withOperationLock(fn) {
    const next = opChain.then(
      async () => {
        opDepth += 1;
        try {
          return await fn();
        } finally {
          opDepth -= 1;
        }
      },
      async () => {
        opDepth += 1;
        try {
          return await fn();
        } finally {
          opDepth -= 1;
        }
      }
    );
    opChain = next.then(() => {}, () => {});
    return next;
  }

  function sha256FileUpper(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
  }

  function readPendingBrokerManifest() {
    try {
      if (!fs.existsSync(pendingBrokerManifestPath)) return null;
      const raw = fs.readFileSync(pendingBrokerManifestPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.files || typeof parsed.files !== 'object') {
        return { malformed: true, error: 'Pending Broker update manifest is malformed.' };
      }
      return parsed;
    } catch (err) {
      return { malformed: true, error: err && err.message ? err.message : 'Failed to read pending Broker update manifest.' };
    }
  }

  function inspectPendingBrokerUpdate() {
    const meta = readPendingBrokerManifest();
    if (!meta) {
      return {
        pending: false,
        status: null,
        createdAt: null,
        fileCount: 0,
        lastAttempt: lastDeferredUpdateResult,
      };
    }
    if (meta.malformed) {
      return {
        pending: true,
        status: 'MALFORMED',
        createdAt: null,
        fileCount: 0,
        error: meta.error,
        lastAttempt: lastDeferredUpdateResult,
      };
    }
    const fileKeys = Object.keys(meta.files || {});
    return {
      pending: meta.status !== 'APPLIED',
      status: meta.status || 'PENDING_BROKER_EXIT',
      createdAt: meta.createdAt || null,
      fileCount: fileKeys.length,
      lastAttempt: lastDeferredUpdateResult,
    };
  }

  async function applyPendingBrokerUpdateIfReady({ deferCleanup = false } = {}) {
    const meta = readPendingBrokerManifest();
    if (!meta) {
      return { ok: true, applied: false };
    }
    if (meta.malformed) {
      lastDeferredUpdateResult = { ok: false, code: 'PENDING_UPDATE_MALFORMED', error: meta.error };
      return lastDeferredUpdateResult;
    }
    if (meta.status === 'APPLIED') {
      return { ok: true, applied: false };
    }

    const updateKey = crypto
      .createHash('sha256')
      .update(`${meta.createdAt || ''}:${JSON.stringify(meta.files)}`)
      .digest('hex');

    if (attemptedPendingUpdateKeys.has(updateKey) && lastDeferredUpdateResult && !lastDeferredUpdateResult.ok) {
      return {
        ok: false,
        skippedRetry: true,
        code: 'DEFERRED_UPDATE_RETRY_EXHAUSTED',
        error: lastDeferredUpdateResult.error || 'Deferred Broker update previously failed; preserving recovery data.',
      };
    }

    // Never apply while Broker is active or holding lock/port.
    const childStillAlive = supervisedChild && supervisedChild.child && supervisedChild.child.exitCode === null && supervisedChild.child.signalCode === null;
    const portOpen = await checkTcpPortFn(brokerPort, brokerHost, 200);
    if (childStillAlive || attachedExternal || fs.existsSync(lockPath) || portOpen) {
      return {
        ok: false,
        code: 'BROKER_STILL_ACTIVE',
        error: 'Cannot apply deferred Broker update while Broker is active.',
      };
    }

    // Pre-promotion SHA256 verification of staged payload.
    const entries = Object.entries(meta.files || {});
    for (const [relPath, expectedHashRaw] of entries) {
      const expectedHash = String(expectedHashRaw || '').toUpperCase();
      const stagedPath = path.join(pendingBrokerPayloadDir, relPath);
      if (!fs.existsSync(stagedPath)) {
        const errRes = { ok: false, code: 'PENDING_PAYLOAD_MISSING', error: `Staged Broker file missing: ${relPath}` };
        attemptedPendingUpdateKeys.add(updateKey);
        lastDeferredUpdateResult = errRes;
        recordEvent('broker_deferred_update_failed', errRes.error);
        return errRes;
      }
      const actualStaged = sha256FileUpper(stagedPath);
      if (actualStaged !== expectedHash) {
        const errRes = { ok: false, code: 'PENDING_PAYLOAD_HASH_MISMATCH', error: `Staged hash mismatch for ${relPath}` };
        attemptedPendingUpdateKeys.add(updateKey);
        lastDeferredUpdateResult = errRes;
        recordEvent('broker_deferred_update_failed', errRes.error);
        return errRes;
      }
    }

    attemptedPendingUpdateKeys.add(updateKey);
    try {
      if (typeof options.applyPendingBrokerUpdateFn === 'function') {
        const customRes = await options.applyPendingBrokerUpdateFn({
          desktopInstallDir,
          brokerRepoRoot,
          pendingBrokerDir,
          pendingBrokerManifestPath,
          pendingBrokerPayloadDir,
          deferCleanup,
          files: meta.files,
        });
        if (!customRes || customRes.ok === false) {
          const msg = (customRes && customRes.error) || 'Custom deferred Broker update failed.';
          lastDeferredUpdateResult = { ok: false, code: (customRes && customRes.code) || 'DEFERRED_UPDATE_APPLY_FAILED', error: msg };
          recordEvent('broker_deferred_update_failed', msg);
          return lastDeferredUpdateResult;
        }
      } else {
        const psArgs = [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-File', installerScriptPath,
          '-InstallDir', desktopInstallDir,
          '-ApplyPendingBrokerOnly',
        ];
        if (deferCleanup) psArgs.push('-DeferPendingCleanup');
        await execFileAsync('powershell.exe', psArgs, {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60000,
        });
      }

      // Post-promotion SHA256 verification of live Broker files.
      for (const [relPath, expectedHashRaw] of entries) {
        const expectedHash = String(expectedHashRaw || '').toUpperCase();
        const livePath = path.join(brokerRepoRoot, relPath);
        if (!fs.existsSync(livePath)) {
          const errRes = { ok: false, code: 'PROMOTED_FILE_MISSING', error: `Promoted Broker file missing: ${relPath}` };
          lastDeferredUpdateResult = errRes;
          recordEvent('broker_deferred_update_failed', errRes.error);
          return errRes;
        }
        const actualLive = sha256FileUpper(livePath);
        if (actualLive !== expectedHash) {
          const errRes = { ok: false, code: 'PROMOTED_HASH_MISMATCH', error: `Promoted hash mismatch for ${relPath}` };
          lastDeferredUpdateResult = errRes;
          recordEvent('broker_deferred_update_failed', errRes.error);
          return errRes;
        }
      }

      lastDeferredUpdateResult = {
        ok: true,
        applied: true,
        fileCount: entries.length,
        appliedAt: new Date().toISOString(),
        deferCleanup,
      };
      recordEvent('broker_deferred_update_applied', `Applied deferred Broker update (${entries.length} files).`);
      invalidateStatusCache();
      return lastDeferredUpdateResult;
    } catch (err) {
      const errRes = {
        ok: false,
        code: 'DEFERRED_UPDATE_APPLY_FAILED',
        error: redactString(err && (err.stderr || err.message) ? (err.stderr || err.message) : 'Deferred Broker update failed.'),
      };
      lastDeferredUpdateResult = errRes;
      recordEvent('broker_deferred_update_failed', errRes.error);
      return errRes;
    }
  }

  function finalizePendingBrokerUpdateCleanup() {
    const meta = readPendingBrokerManifest();
    if (!meta || meta.malformed) return;
    if (typeof meta.backupDir === 'string' && meta.backupDir.trim()) {
      try { fs.rmSync(meta.backupDir.trim(), { recursive: true, force: true }); } catch {}
    }
    try { fs.rmSync(pendingBrokerDir, { recursive: true, force: true }); } catch {}
    invalidateStatusCache();
  }

  function scheduleDeferredUpdateOnNormalExit() {
    if (deferredUpdateCheckScheduled) return;
    deferredUpdateCheckScheduled = true;
    setImmediate(() => {
      withOperationLock(async () => {
        deferredUpdateCheckScheduled = false;
        const meta = readPendingBrokerManifest();
        if (!meta || meta.malformed || meta.status === 'APPLIED') return;
        await applyPendingBrokerUpdateIfReady({ deferCleanup: false });
      }).catch(() => {
        deferredUpdateCheckScheduled = false;
      });
    });
  }

  function recordEvent(type, detail) {
    operationalEvents.unshift({
      timestamp: new Date().toISOString(),
      type,
      detail: redactString(String(detail || '')),
    });
    if (operationalEvents.length > 50) operationalEvents.length = 50;
  }

  function setLastError(code, message, stage = null) {
    lastError = {
      code: String(code || 'ERROR'),
      message: redactString(String(message || 'Operation failed.')),
      stage,
      recovery: getRecoveryMessage(code),
      timestamp: new Date().toISOString(),
    };
  }

  function clearLastError() {
    lastError = null;
  }

  function setLastOperation(action, status, detail = null) {
    lastOperation = {
      action,
      status,
      detail: detail ? redactString(String(detail)) : null,
      timestamp: new Date().toISOString(),
    };
  }

  function readSanitizedLockMeta() {
    try {
      if (!fs.existsSync(lockPath)) return { exists: false };
      const raw = fs.readFileSync(lockPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        return { exists: true, valid: false, error: 'Malformed .broker.lock JSON.' };
      }
      // Never return ownerToken (lock nonce) to callers or UI.
      return {
        exists: true,
        valid: parsed.lockVersion === 1 && Number.isInteger(parsed.pid) && parsed.pid > 0,
        lockVersion: parsed.lockVersion ?? null,
        pid: Number.isInteger(parsed.pid) ? parsed.pid : null,
        hostId: typeof parsed.hostId === 'string' ? parsed.hostId : null,
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : null,
        lockPath,
      };
    } catch (err) {
      return {
        exists: fs.existsSync(lockPath),
        valid: false,
        error: redactString(err ? err.message : 'Unable to read .broker.lock'),
        lockPath,
      };
    }
  }

  async function computeCredentialsFingerprint() {
    const roles = ['owner', 'worker', 'pet', 'extension'];
    const parts = await Promise.all(roles.map(async (role) => {
      const filePath = getRoleCredentialPath(role, credentialDir);
      try {
        const st = await fs.promises.stat(filePath);
        return `${role}:1:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${role}:0:0:0`;
      }
    }));
    return parts.join('|');
  }

  async function getCredentialsStatus({ forceRefresh = false } = {}) {
    const fp = await computeCredentialsFingerprint();
    if (
      !forceRefresh &&
      credentialsCacheTtlMs > 0 &&
      credsCache.value &&
      credsCache.fingerprint === fp &&
      nowFn() < credsCache.expiresAt
    ) {
      return credsCache.value;
    }
    if (!forceRefresh && credsInFlight) {
      return credsInFlight;
    }

    const run = async () => {
      const roles = ['owner', 'worker', 'pet', 'extension'];
      const inspected = await Promise.all(roles.map(async (role) => {
        const filePath = getRoleCredentialPath(role, credentialDir);
        const info = await inspectRoleCredential(role, { filePath });
        return { role, filePath, info };
      }));

      const provisionedPaths = inspected.filter((item) => item.info.ok).map((item) => item.filePath);
      const aclResults = {};
      if (provisionedPaths.length > 0) {
        if (verifyAclsBatchFn) {
          const batchRes = await verifyAclsBatchFn(provisionedPaths);
          for (const p of provisionedPaths) {
            aclResults[p] = Boolean(batchRes && batchRes[p] && batchRes[p].ok === true);
          }
        } else {
          await Promise.all(provisionedPaths.map(async (p) => {
            try {
              await verifyAclFn(p);
              aclResults[p] = true;
            } catch {
              aclResults[p] = false;
            }
          }));
        }
      }

      const entries = inspected.map(({ role, filePath, info }) => {
        let status = info.ok ? 'PROVISIONED' : (info.status || 'CREDENTIAL_CORRUPT');
        let aclOk = false;
        let ok = Boolean(info.ok);
        if (info.ok) {
          if (aclResults[filePath]) {
            aclOk = true;
          } else {
            aclOk = false;
            ok = false;
            status = 'CREDENTIAL_ACL_INVALID';
          }
        }
        return [role, {
          role,
          status,
          ok,
          keyId: info.keyId || null,
          createdAt: info.createdAt || null,
          aclOk,
          fileName: path.basename(filePath),
          recovery: ok ? null : getRecoveryMessage(status),
        }];
      });

      const results = Object.fromEntries(entries);
      const allOk = roles.every((r) => results[r].ok);
      const summary = {
        ok: allOk,
        credentialDir,
        roles: results,
      };
      if (credentialsCacheTtlMs > 0) {
        credsCache = {
          value: summary,
          fingerprint: fp,
          expiresAt: nowFn() + credentialsCacheTtlMs,
        };
      }
      return summary;
    };

    if (forceRefresh) {
      return run();
    }
    credsInFlight = run().finally(() => {
      credsInFlight = null;
    });
    return credsInFlight;
  }

  async function loadAndValidateAllCredentials() {
    const roles = ['owner', 'worker', 'pet', 'extension'];
    const loaded = {};
    for (const role of roles) {
      const filePath = getRoleCredentialPath(role, credentialDir);
      try {
        const tok = await readAndDecryptRoleFile(role, filePath, unprotectFn, { verifyAclFn });
        validateRoleTokenFormat(role, tok);
        loaded[role] = tok;
      } catch (err) {
        const code = err instanceof CredentialProviderError ? err.code : 'CREDENTIAL_CORRUPT';
        const wrapped = new CredentialProviderError(
          code,
          `Role '${role}' credential error (${code}): ${redactString(err.message)}`
        );
        wrapped.role = role;
        throw wrapped;
      }
    }
    assertPairwiseDistinctTokens(loaded);
    cachedOwnerToken = loaded.owner;
    return loaded;
  }

  async function getOwnerTokenForHealth() {
    if (typeof options.getStaticOwnerToken === 'function') {
      const staticTok = options.getStaticOwnerToken();
      if (staticTok) return staticTok;
    }
    const filePath = getRoleCredentialPath('owner', credentialDir);
    let meta = null;
    try {
      const st = await fs.promises.stat(filePath);
      meta = `${st.mtimeMs}:${st.size}`;
    } catch {
      meta = null;
    }
    if (cachedOwnerToken && meta && cachedOwnerTokenMeta === meta) {
      return cachedOwnerToken;
    }
    if (ownerTokenInFlight) {
      return ownerTokenInFlight;
    }
    ownerTokenInFlight = (async () => {
      try {
        const tok = await readAndDecryptRoleFile('owner', filePath, unprotectFn, { verifyAclFn });
        validateRoleTokenFormat('owner', tok);
        cachedOwnerToken = tok;
        cachedOwnerTokenMeta = meta;
        return tok;
      } catch {
        return cachedOwnerToken || null;
      }
    })().finally(() => {
      ownerTokenInFlight = null;
    });
    return ownerTokenInFlight;
  }

  function normalizeProcessResult(rawProc) {
    if (!rawProc || typeof rawProc !== 'object') {
      return { status: 'INSPECTION_FAILED', exists: false, error: 'Missing process inspection result.' };
    }
    if (rawProc.status === 'INSPECTION_FAILED' || rawProc.inspectError === true) {
      return {
        ...rawProc,
        status: 'INSPECTION_FAILED',
        exists: false,
        error: rawProc.error || 'Process inspection failed.',
      };
    }
    if (rawProc.status === 'FOUND' || rawProc.exists === true) {
      return { ...rawProc, status: 'FOUND', exists: true };
    }
    if (rawProc.status === 'NOT_FOUND' || rawProc.exists === false) {
      return { ...rawProc, status: 'NOT_FOUND', exists: false };
    }
    return { status: 'INSPECTION_FAILED', exists: false, error: 'Unknown process inspection status.' };
  }

  function extractCommandLineTokens(commandLine) {
    if (typeof commandLine !== 'string' || !commandLine.trim()) return [];
    const tokens = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < commandLine.length; i += 1) {
      const ch = commandLine[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (!inQuotes && /\s/.test(ch)) {
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
      } else {
        current += ch;
      }
    }
    if (current.length > 0) tokens.push(current);
    return tokens;
  }

  function commandLineMatchesBroker(commandLine) {
    const tokens = extractCommandLineTokens(commandLine);
    if (tokens.length < 2) return false;
    const expectedScript = normalizeWinPath(brokerEntryScript);
    for (let i = 1; i < tokens.length; i += 1) {
      const arg = tokens[i];
      if (!arg || arg.startsWith('-')) continue;
      // Only accept an argument token that resolves directly to the exact expected brokerEntryScript.
      const resolved = normalizeWinPath(path.isAbsolute(arg) ? arg : path.resolve(brokerCwd, arg));
      if (resolved === expectedScript) {
        return true;
      }
    }
    return false;
  }

  function executableMatchesNode(proc) {
    if (!proc || proc.status !== 'FOUND' || !proc.exists) return false;
    if (typeof proc.name !== 'string' || !proc.name.trim()) return false;
    if (typeof proc.executablePath !== 'string' || !proc.executablePath.trim()) return false;
    const expectedBase = path.basename(nodeExecutable).toLowerCase();
    if (proc.name.trim().toLowerCase() !== expectedBase) return false;
    if (normalizeWinPath(proc.executablePath) !== normalizeWinPath(nodeExecutable)) return false;
    return true;
  }

  function isPidReused(proc, lockMeta) {
    if (!proc || proc.status !== 'FOUND' || !proc.exists) return false;
    if (proc.creationDate && lockMeta && lockMeta.startedAt) {
      const procMs = Date.parse(proc.creationDate);
      const lockMs = Date.parse(lockMeta.startedAt);
      // If the live process started >5s AFTER the lockfile was created, PID was reused.
      if (Number.isFinite(procMs) && Number.isFinite(lockMs) && procMs > lockMs + 5000) {
        return true;
      }
    }
    if (typeof proc.commandLine === 'string' && proc.commandLine.trim() && !commandLineMatchesBroker(proc.commandLine)) {
      return true;
    }
    if (typeof proc.executablePath === 'string' && proc.executablePath.trim() && !executableMatchesNode(proc)) {
      return true;
    }
    return false;
  }

  function verifyStrictProcessRecord(rawProc, lockMeta, currentSid, expectedPid = null) {
    const proc = normalizeProcessResult(rawProc);
    if (proc.status === 'INSPECTION_FAILED') {
      return {
        ok: false,
        code: 'PROCESS_INSPECTION_FAILED',
        reason: `Windows process inspection failed: ${redactString(proc.error || 'unknown error')}`,
        proc,
      };
    }
    if (proc.status === 'NOT_FOUND' || !proc.exists) {
      return {
        ok: false,
        code: 'STALE_LOCK_DETECTED',
        reason: `Lockfile PID ${lockMeta ? lockMeta.pid : expectedPid} is not running.`,
        proc,
      };
    }
    if (expectedPid !== null && proc.pid !== expectedPid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: `Live process PID (${proc.pid}) does not match expected PID (${expectedPid}).`,
        proc,
      };
    }
    if (lockMeta && proc.pid !== lockMeta.pid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: `Live process PID (${proc.pid}) does not match .broker.lock PID (${lockMeta.pid}).`,
        proc,
      };
    }
    if (
      typeof proc.name !== 'string' || !proc.name.trim() ||
      typeof proc.executablePath !== 'string' || !proc.executablePath.trim() ||
      typeof proc.commandLine !== 'string' || !proc.commandLine.trim() ||
      typeof proc.ownerSid !== 'string' || !proc.ownerSid.trim() ||
      typeof proc.creationDate !== 'string' || !Number.isFinite(Date.parse(proc.creationDate)) ||
      typeof currentSid !== 'string' || !currentSid.trim()
    ) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_UNVERIFIED',
        reason: 'Missing required process identity fields (name, executablePath, commandLine, ownerSid, or CreationDate).',
        proc,
      };
    }
    if (proc.ownerSid !== currentSid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: `Process SID (${proc.ownerSid}) does not match CurrentUser SID (${currentSid}).`,
        proc,
      };
    }
    if (!executableMatchesNode(proc)) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: 'Process executable name or path does not match configured Node executable.',
        proc,
      };
    }
    if (!commandLineMatchesBroker(proc.commandLine)) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: 'Process command line does not match exact expected Governance Broker entry script.',
        proc,
      };
    }
    if (isPidReused(proc, lockMeta)) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: `PID ${proc.pid} failed PID reuse check (CreationDate > lock startedAt + 5s).`,
        proc,
        pidReused: true,
      };
    }
    return { ok: true, proc };
  }

  async function verifyBrokerIdentity({ expectedPid = null, requireHealth = true } = {}) {
    const lockMeta = readSanitizedLockMeta();
    if (!lockMeta.exists || !lockMeta.valid) {
      return {
        ok: false,
        code: lockMeta.exists ? 'STALE_LOCK_DETECTED' : 'PROCESS_IDENTITY_MISMATCH',
        reason: lockMeta.exists ? 'Broker lockfile is missing valid metadata.' : 'Broker lockfile does not exist.',
        lockMeta,
      };
    }
    if (expectedPid !== null && lockMeta.pid !== expectedPid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: `Lockfile PID (${lockMeta.pid}) does not match expected PID (${expectedPid}).`,
        lockMeta,
      };
    }

    const pid = lockMeta.pid;
    const rawProc = await inspectProcessFn(pid);
    const currentSid = await getCurrentUserSidFn();
    const strict = verifyStrictProcessRecord(rawProc, lockMeta, currentSid, expectedPid);
    if (!strict.ok) {
      return {
        ok: false,
        code: strict.code,
        reason: strict.reason,
        lockMeta,
        proc: strict.proc,
        pidReused: Boolean(strict.pidReused),
      };
    }
    const proc = strict.proc;

    let healthRes = null;
    if (requireHealth) {
      const ownerToken = await getOwnerTokenForHealth();
      if (!ownerToken) {
        return {
          ok: false,
          code: 'AUTHENTICATION_FAILED',
          reason: 'Owner DPAPI credential unavailable for authenticated /health verification.',
          lockMeta,
          proc,
        };
      }
      healthRes = await brokerClient.getHealth(ownerToken);
      if (!healthRes.ok || !isValidHealthSchema(healthRes.data)) {
        return {
          ok: false,
          code: healthRes.statusCode === 401 || healthRes.statusCode === 403 ? 'AUTHENTICATION_FAILED' : 'PORT_CONFLICT',
          reason: `Authenticated /health check failed: ${redactString(healthRes.error || 'invalid schema')}`,
          lockMeta,
          proc,
          healthRes,
        };
      }
    }

    return {
      ok: true,
      pid,
      executablePath: proc.executablePath,
      commandLine: proc.commandLine,
      ownerSid: proc.ownerSid,
      creationDate: proc.creationDate,
      lockStartedAt: lockMeta.startedAt,
      stateDir,
      port: brokerPort,
      health: healthRes ? healthRes.data : null,
    };
  }

  async function reconcileState({ forceRefresh = false } = {}) {
    if (supervisedChild) {
      const exited = supervisedChild.child.exitCode !== null || supervisedChild.child.signalCode !== null;
      if (exited) {
        const oldPid = supervisedChild.pid;
        const code = supervisedChild.child.exitCode;
        const sig = supervisedChild.child.signalCode;
        supervisedChild = null;
        if (currentState !== LIFECYCLE_STATES.STOPPING && currentState !== LIFECYCLE_STATES.RESTARTING) {
          setLastError('ERROR', `Supervised Broker PID ${oldPid} exited unexpectedly (code=${code}, signal=${sig}).`, 'runtime');
          recordEvent('broker_crashed', `Supervised Broker PID ${oldPid} exited unexpectedly (code=${code}, signal=${sig}).`);
        }
      } else {
        const identity = await verifyBrokerIdentity({ expectedPid: supervisedChild.pid, requireHealth: true });
        if (identity.ok) {
          currentState = LIFECYCLE_STATES.RUNNING_SUPERVISED;
          return { state: currentState, ownership: 'SUPERVISED', identity, lockMeta: readSanitizedLockMeta() };
        }
        if (currentState === LIFECYCLE_STATES.STARTING || currentState === LIFECYCLE_STATES.STOPPING || currentState === LIFECYCLE_STATES.RESTARTING) {
          return { state: currentState, ownership: 'SUPERVISED', identity, lockMeta: readSanitizedLockMeta() };
        }
        currentState = LIFECYCLE_STATES.ERROR;
        setLastError(identity.code, identity.reason, 'verify');
        return { state: currentState, ownership: 'SUPERVISED', identity, lockMeta: readSanitizedLockMeta() };
      }
    }

    const lockMeta = readSanitizedLockMeta();
    const portOpen = await checkTcpPortFn(brokerPort, brokerHost);

    if (portOpen) {
      const identity = await verifyBrokerIdentity({ requireHealth: true });
      if (identity.ok) {
        attachedExternal = {
          pid: identity.pid,
          executablePath: identity.executablePath,
          commandLine: identity.commandLine,
          ownerSid: identity.ownerSid,
          stateDir: identity.stateDir,
          port: brokerPort,
          lockStartedAt: identity.lockStartedAt,
          attachedAt: attachedExternal ? attachedExternal.attachedAt : new Date().toISOString(),
        };
        currentState = LIFECYCLE_STATES.ATTACHED_EXTERNAL;
        return { state: currentState, ownership: 'ATTACHED_EXTERNAL', identity, lockMeta };
      }
      attachedExternal = null;
      const listenerPid = await inspectTcpListenerPidFn(brokerPort, brokerHost);
      currentState = LIFECYCLE_STATES.PORT_CONFLICT;
      return {
        state: currentState,
        ownership: 'NONE',
        identity: null,
        lockMeta,
        portConflict: {
          port: brokerPort,
          listenerPid,
          reason: identity.reason,
          code: identity.code,
        },
      };
    }

    attachedExternal = null;

    if (lockMeta.exists) {
      const rawProc = lockMeta.pid ? await inspectProcessFn(lockMeta.pid) : { status: 'NOT_FOUND', exists: false };
      const proc = normalizeProcessResult(rawProc);
      if (proc.status === 'INSPECTION_FAILED') {
        currentState = LIFECYCLE_STATES.ERROR;
        setLastError('PROCESS_INSPECTION_FAILED', proc.error || 'Windows process inspection failed.', 'reconcile');
        return {
          state: currentState,
          ownership: 'NONE',
          identity: null,
          lockMeta,
        };
      }
      const pidAlive = proc.status === 'FOUND' && proc.exists;
      const pidReused = pidAlive ? isPidReused(proc, lockMeta) : false;
      currentState = LIFECYCLE_STATES.STALE_LOCK_DETECTED;
      return {
        state: currentState,
        ownership: 'NONE',
        identity: null,
        lockMeta,
        staleLock: {
          lockPath,
          pid: lockMeta.pid,
          startedAt: lockMeta.startedAt,
          hostId: lockMeta.hostId,
          pidAlive,
          pidReused,
          reason: !lockMeta.valid
            ? 'Malformed .broker.lock file.'
            : (pidReused
              ? `Lock PID ${lockMeta.pid} belongs to a different/reused process and no verified Broker is listening.`
              : (pidAlive
                ? `Lock PID ${lockMeta.pid} is alive but no verified Broker is listening on ${brokerHost}:${brokerPort}.`
                : `Lock PID ${lockMeta.pid} is not running and no Broker is listening on ${brokerHost}:${brokerPort}.`)),
        },
      };
    }

    const credStatus = await getCredentialsStatus({ forceRefresh });
    if (!credStatus.ok) {
      currentState = LIFECYCLE_STATES.CREDENTIAL_ERROR;
      return { state: currentState, ownership: 'NONE', identity: null, lockMeta, credStatus };
    }

    currentState = LIFECYCLE_STATES.STOPPED;
    return { state: currentState, ownership: 'NONE', identity: null, lockMeta, credStatus };
  }

  async function getStatus({ forceRefresh = false } = {}) {
    if (supervisedChild && (supervisedChild.child.exitCode !== null || supervisedChild.child.signalCode !== null)) {
      invalidateStatusCache();
    }
    if (
      !forceRefresh &&
      statusCacheTtlMs > 0 &&
      statusCache.value &&
      nowFn() < statusCache.expiresAt
    ) {
      return statusCache.value;
    }
    if (!forceRefresh && statusInFlight) {
      return statusInFlight;
    }

    const run = async () => {
      const rec = await reconcileState({ forceRefresh });
      const credStatus = rec.credStatus || await getCredentialsStatus({ forceRefresh });
      const health = rec.identity && rec.identity.health ? rec.identity.health : null;
      const result = {
        checkedAt: new Date().toISOString(),
        state: rec.state,
        ownership: rec.ownership,
        port: brokerPort,
        host: brokerHost,
        stateDir,
        pid: rec.identity ? rec.identity.pid : null,
        processIdentity: rec.identity ? {
          pid: rec.identity.pid,
          executablePath: rec.identity.executablePath,
          commandLine: rec.identity.commandLine,
          ownerSid: rec.identity.ownerSid,
          lockStartedAt: rec.identity.lockStartedAt,
          stateDir: rec.identity.stateDir,
        } : null,
        health: health ? {
          ok: health.ok,
          paused: health.paused,
          taskCount: health.count,
        } : null,
        staleLock: rec.staleLock || null,
        portConflict: rec.portConflict || null,
        credentialsOk: credStatus.ok,
        lastOperation,
        lastError,
        pendingBrokerUpdate: inspectPendingBrokerUpdate(),
        recoveryGuidance: lastError ? lastError.recovery : (rec.staleLock ? getRecoveryMessage('STALE_LOCK_DETECTED') : (rec.portConflict ? getRecoveryMessage('PORT_CONFLICT') : null)),
        operationalEvents: operationalEvents.slice(0, 15),
      };
      if (statusCacheTtlMs > 0) {
        statusCache = {
          value: result,
          expiresAt: nowFn() + statusCacheTtlMs,
        };
      }
      return result;
    };

    if (forceRefresh) {
      return run();
    }
    statusInFlight = run().finally(() => {
      statusInFlight = null;
    });
    return statusInFlight;
  }

  function getCachedStatusSnapshot() {
    const cached = statusCache.value;
    return {
      state: currentState,
      ownership: supervisedChild ? 'SUPERVISED' : (attachedExternal ? 'ATTACHED_EXTERNAL' : (cached?.ownership || 'NONE')),
      pid: supervisedChild ? supervisedChild.pid : (attachedExternal ? attachedExternal.pid : (cached?.pid || null)),
      port: brokerPort,
      host: brokerHost,
      lastError,
      staleLock: cached?.staleLock || null,
      portConflict: cached?.portConflict || null,
      checkedAt: cached?.checkedAt || null,
    };
  }

  function buildIsolatedChildEnv(creds) {
    const env = {};
    for (const key of ALLOWED_CHILD_ENV_KEYS) {
      if (process.env[key] !== undefined) {
        env[key] = process.env[key];
      }
    }
    env.BROKER_PORT = String(brokerPort);
    env.BROKER_STATE_DIR = stateDir;
    env.BROKER_API_TOKEN = creds.worker;
    env.BROKER_OWNER_TOKEN = creds.owner;
    env.BROKER_PET_TOKEN = creds.pet;
    env.BROKER_EXTENSION_TOKEN = creds.extension;
    return env;
  }

  async function spawnAndVerifyBroker(creds) {
    currentState = LIFECYCLE_STATES.STARTING;
    const childEnv = buildIsolatedChildEnv(creds);
    const child = spawnFn(nodeExecutable, [brokerEntryScript], {
      cwd: brokerCwd,
      env: childEnv,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrTail = '';
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-1024);
      });
    }
    if (child.stdout) {
      child.stdout.resume();
    }

    const childPid = child.pid;
    let earlyExit = null;
    child.once('exit', (code, signal) => {
      earlyExit = { code, signal };
      if (supervisedChild && supervisedChild.child === child) {
        supervisedChild = null;
        if (currentState === LIFECYCLE_STATES.RUNNING_SUPERVISED) {
          currentState = LIFECYCLE_STATES.STOPPED;
        }
      }
      invalidateStatusCache();
      if (code === 0 && opDepth === 0) {
        scheduleDeferredUpdateOnNormalExit();
      }
    });

    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() < deadline) {
      if (earlyExit) {
        setLastError('ERROR', `Broker exited prematurely during startup (code=${earlyExit.code}, signal=${earlyExit.signal}): ${redactString(stderrTail)}`, 'start');
        currentState = LIFECYCLE_STATES.ERROR;
        return { ok: false, statusCode: 500, code: 'BROKER_START_FAILED', error: lastError.message };
      }
      const portOpen = await checkTcpPortFn(brokerPort, brokerHost, 300);
      if (portOpen) {
        const identity = await verifyBrokerIdentity({ expectedPid: childPid, requireHealth: true });
        if (identity.ok) {
          supervisedChild = {
            child,
            pid: childPid,
            executablePath: identity.executablePath,
            entryScript: brokerEntryScript,
            stateDir,
            port: brokerPort,
            ownerSid: identity.ownerSid,
            startedAt: new Date().toISOString(),
          };
          currentState = LIFECYCLE_STATES.RUNNING_SUPERVISED;
          clearLastError();
          return { ok: true, identity };
        }
      }
      await sleep(100);
    }

    // Startup timed out: strictly verify process identity before attempting cleanup of the spawned child.
    if (!earlyExit && childPid) {
      const rawProc = await inspectProcessFn(childPid);
      const currentSid = await getCurrentUserSidFn();
      const strict = verifyStrictProcessRecord(rawProc, null, currentSid, childPid);
      if (strict.ok) {
        try { await terminatePidFn(childPid); } catch {}
      }
    }
    setLastError('BROKER_START_TIMEOUT', `Broker PID ${childPid} did not become healthy within ${startTimeoutMs} ms.`, 'start');
    currentState = LIFECYCLE_STATES.ERROR;
    return { ok: false, statusCode: 504, code: 'BROKER_START_TIMEOUT', error: lastError.message };
  }

  async function startBrokerProcess({ confirm } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation ({ confirm: true }) is required.' };
    }
    return withOperationLock(async () => {
      invalidateStatusCache();
      const rec = await reconcileState();
      if (rec.state === LIFECYCLE_STATES.RUNNING_SUPERVISED) {
        return { ok: false, statusCode: 409, code: 'ALREADY_RUNNING_SUPERVISED', error: 'Broker is already running under Owner Console supervision.' };
      }
      if (rec.state === LIFECYCLE_STATES.ATTACHED_EXTERNAL) {
        return { ok: false, statusCode: 409, code: 'ALREADY_RUNNING_EXTERNAL', error: 'An external Governance Broker is already running on this port.' };
      }
      if (rec.state === LIFECYCLE_STATES.PORT_CONFLICT) {
        setLastError('PORT_CONFLICT', rec.portConflict.reason, 'precheck');
        return { ok: false, statusCode: 409, code: 'PORT_CONFLICT', error: rec.portConflict.reason, recovery: getRecoveryMessage('PORT_CONFLICT') };
      }
      if (rec.state === LIFECYCLE_STATES.STALE_LOCK_DETECTED) {
        setLastError('STALE_LOCK_DETECTED', rec.staleLock.reason, 'precheck');
        return { ok: false, statusCode: 409, code: 'STALE_LOCK_DETECTED', error: rec.staleLock.reason, staleLock: rec.staleLock, recovery: getRecoveryMessage('STALE_LOCK_DETECTED') };
      }

      let creds;
      try {
        creds = await loadAndValidateAllCredentials();
      } catch (credErr) {
        const code = credErr.code || 'CREDENTIAL_ERROR';
        currentState = LIFECYCLE_STATES.CREDENTIAL_ERROR;
        setLastError(code, credErr.message, 'credentials');
        setLastOperation('start', 'FAILED', `${code} (${credErr.role || 'distinctness'})`);
        return {
          ok: false,
          statusCode: 400,
          code,
          role: credErr.role || null,
          error: redactString(credErr.message),
          recovery: getRecoveryMessage(code),
        };
      }

      const pendingBeforeStart = readPendingBrokerManifest();
      let appliedPendingBeforeStart = false;
      if (pendingBeforeStart && !pendingBeforeStart.malformed && pendingBeforeStart.status !== 'APPLIED') {
        const applyRes = await applyPendingBrokerUpdateIfReady({ deferCleanup: true });
        if (!applyRes.ok) {
          setLastError(applyRes.code || 'DEFERRED_UPDATE_APPLY_FAILED', applyRes.error || 'Deferred Broker update failed before start.', 'deferred_update');
          setLastOperation('start', 'FAILED', applyRes.code || 'DEFERRED_UPDATE_APPLY_FAILED');
          return { ok: false, statusCode: 500, code: applyRes.code || 'DEFERRED_UPDATE_APPLY_FAILED', error: applyRes.error };
        }
        appliedPendingBeforeStart = Boolean(applyRes.applied);
      }

      const spawnRes = await spawnAndVerifyBroker(creds);
      if (!spawnRes.ok) {
        if (appliedPendingBeforeStart) {
          lastDeferredUpdateResult = { ok: false, code: 'DEFERRED_UPDATE_HEALTH_FAILED', error: spawnRes.error || 'Broker failed health verification after deferred update; recovery data preserved.' };
          recordEvent('broker_deferred_update_health_failed', lastDeferredUpdateResult.error);
        }
        setLastOperation('start', 'FAILED', spawnRes.code);
        return { ...spawnRes, recovery: getRecoveryMessage(spawnRes.code) };
      }
      if (appliedPendingBeforeStart) {
        finalizePendingBrokerUpdateCleanup();
      }
      setLastOperation('start', 'SUCCESS', `Started supervised Broker PID ${spawnRes.identity.pid}`);
      recordEvent('broker_started', `Started supervised Broker PID ${spawnRes.identity.pid} on ${brokerHost}:${brokerPort}`);
      invalidateStatusCache();
      return { ok: true, statusCode: 200, status: await getStatus({ forceRefresh: true }) };
    });
  }

  async function waitForBrokerExitAndCleanup(targetPid, childObj = null) {
    const deadline = Date.now() + shutdownTimeoutMs;
    while (Date.now() < deadline) {
      const childExited = childObj ? (childObj.exitCode !== null || childObj.signalCode !== null) : false;
      const proc = normalizeProcessResult(await inspectProcessFn(targetPid));
      // External Brokers require positive NOT_FOUND confirmation; supervised Brokers rely on
      // ChildProcess exitCode/signalCode (and never treat INSPECTION_FAILED as exit while alive).
      const processConfirmedExited = childObj ? childExited : (proc.status === 'NOT_FOUND');
      const portOpen = await checkTcpPortFn(brokerPort, brokerHost, 200);
      const lockExists = fs.existsSync(lockPath);
      if (processConfirmedExited && !portOpen && !lockExists) {
        return { ok: true };
      }
      await sleep(100);
    }
    return { ok: false };
  }

  async function executeVerifiedStop({ targetPid, childObj = null, isExternal = false, forceAfterTimeout = false }) {
    const identity = await verifyBrokerIdentity({ expectedPid: targetPid, requireHealth: true });
    if (!identity.ok) {
      setLastError(identity.code, identity.reason, 'identity_reverify');
      return { ok: false, statusCode: 409, code: identity.code, error: identity.reason, recovery: getRecoveryMessage(identity.code) };
    }

    const ownerToken = await getOwnerTokenForHealth();
    if (!ownerToken) {
      setLastError('AUTHENTICATION_FAILED', 'Owner credential missing for graceful shutdown.', 'auth');
      return { ok: false, statusCode: 400, code: 'AUTHENTICATION_FAILED', error: 'Owner credential missing.' };
    }

    const shutRes = await brokerClient.postShutdown(ownerToken);
    if (!shutRes.ok) {
      setLastError('ERROR', `Graceful shutdown request failed: ${redactString(shutRes.error)}`, 'shutdown_rpc');
      return { ok: false, statusCode: 502, code: 'SHUTDOWN_REQUEST_FAILED', error: lastError.message };
    }

    const exitedCleanly = await waitForBrokerExitAndCleanup(targetPid, childObj);
    if (exitedCleanly.ok) {
      if (!isExternal) supervisedChild = null;
      else attachedExternal = null;
      currentState = LIFECYCLE_STATES.STOPPED;
      clearLastError();
      return { ok: true };
    }

    if (!forceAfterTimeout) {
      setLastError('GRACEFUL_SHUTDOWN_TIMEOUT', `Broker PID ${targetPid} did not exit within ${shutdownTimeoutMs} ms after POST /shutdown.`, 'shutdown_wait');
      recordEvent('graceful_shutdown_timeout', `Graceful shutdown timed out for PID ${targetPid}; waiting for Owner decision.`);
      return {
        ok: false,
        statusCode: 504,
        code: 'GRACEFUL_SHUTDOWN_TIMEOUT',
        error: lastError.message,
        recovery: getRecoveryMessage('GRACEFUL_SHUTDOWN_TIMEOUT'),
      };
    }

    // Re-verify strict process identity immediately before verified-PID fallback termination.
    const reverifyProc = await inspectProcessFn(targetPid);
    const lockMeta = readSanitizedLockMeta();
    const currentSid = await getCurrentUserSidFn();
    const strict = verifyStrictProcessRecord(reverifyProc, lockMeta.exists ? lockMeta : null, currentSid, targetPid);
    if (!strict.ok) {
      setLastError(strict.code, `Fallback termination refused: ${strict.reason}`, 'fallback_reverify');
      return { ok: false, statusCode: 409, code: strict.code, error: lastError.message, recovery: getRecoveryMessage(strict.code) };
    }

    await terminatePidFn(targetPid);
    recordEvent('fallback_pid_termination', `Executed Owner-confirmed verified-PID termination fallback for PID ${targetPid} after graceful shutdown timeout.`);
    await sleep(250);
    if (!isExternal) supervisedChild = null;
    else attachedExternal = null;
    currentState = LIFECYCLE_STATES.STOPPED;
    return { ok: true, usedFallbackTermination: true };
  }

  async function stopBrokerProcess({ confirm, allowExternalStop = false, forceAfterTimeout = false } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation ({ confirm: true }) is required.' };
    }
    return withOperationLock(async () => {
      invalidateStatusCache();
      const rec = await reconcileState();
      if (rec.state === LIFECYCLE_STATES.ATTACHED_EXTERNAL) {
        if (allowExternalStop !== true) {
          return {
            ok: false,
            statusCode: 403,
            code: 'EXTERNAL_BROKER_STOP_REFUSED',
            error: 'Refused to stop externally owned Broker. Explicit external stop confirmation is required.',
          };
        }
        const res = await executeVerifiedStop({
          targetPid: rec.identity.pid,
          isExternal: true,
          forceAfterTimeout,
        });
        setLastOperation('stop_external', res.ok ? 'SUCCESS' : 'FAILED', res.ok ? `Stopped external PID ${rec.identity.pid}` : res.code);
        if (res.ok) {
          await applyPendingBrokerUpdateIfReady({ deferCleanup: false });
          recordEvent('external_broker_stopped', `Stopped external Broker PID ${rec.identity.pid}`);
          invalidateStatusCache();
          return { ok: true, statusCode: 200, usedFallbackTermination: Boolean(res.usedFallbackTermination), status: await getStatus({ forceRefresh: true }) };
        }
        return res;
      }

      if (rec.state !== LIFECYCLE_STATES.RUNNING_SUPERVISED || !supervisedChild) {
        return { ok: false, statusCode: 409, code: 'NOT_RUNNING_SUPERVISED', error: `Cannot stop Broker from state ${rec.state}.` };
      }

      currentState = LIFECYCLE_STATES.STOPPING;
      const targetPid = supervisedChild.pid;
      const res = await executeVerifiedStop({
        targetPid,
        childObj: supervisedChild.child,
        isExternal: false,
        forceAfterTimeout,
      });
      setLastOperation('stop', res.ok ? 'SUCCESS' : 'FAILED', res.ok ? `Stopped PID ${targetPid}` : res.code);
      if (res.ok) {
        await applyPendingBrokerUpdateIfReady({ deferCleanup: false });
        recordEvent('broker_stopped', `Stopped supervised Broker PID ${targetPid}`);
        invalidateStatusCache();
        return { ok: true, statusCode: 200, usedFallbackTermination: Boolean(res.usedFallbackTermination), status: await getStatus({ forceRefresh: true }) };
      }
      return res;
    });
  }

  async function restartBrokerProcess({ confirm } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation ({ confirm: true }) is required.' };
    }
    return withOperationLock(async () => {
      invalidateStatusCache();
      const rec = await reconcileState();
      if (rec.state === LIFECYCLE_STATES.ATTACHED_EXTERNAL) {
        return { ok: false, statusCode: 403, code: 'EXTERNAL_BROKER_RESTART_REFUSED', error: 'Cannot restart an externally owned Broker.' };
      }
      if (rec.state !== LIFECYCLE_STATES.RUNNING_SUPERVISED || !supervisedChild) {
        return { ok: false, statusCode: 409, code: 'NOT_RUNNING_SUPERVISED', error: `Cannot restart Broker from state ${rec.state}.` };
      }

      currentState = LIFECYCLE_STATES.RESTARTING;
      const oldPid = supervisedChild.pid;
      const stopRes = await executeVerifiedStop({ targetPid: oldPid, childObj: supervisedChild.child, isExternal: false });
      if (!stopRes.ok) {
        setLastOperation('restart', 'FAILED', `stage=stop (${stopRes.code})`);
        return { ...stopRes, stage: 'stop' };
      }

      let creds;
      try {
        creds = await loadAndValidateAllCredentials();
      } catch (credErr) {
        const code = credErr.code || 'CREDENTIAL_ERROR';
        currentState = LIFECYCLE_STATES.CREDENTIAL_ERROR;
        setLastError(code, credErr.message, 'credentials');
        setLastOperation('restart', 'FAILED', `stage=credentials (${code})`);
        return { ok: false, statusCode: 400, code, stage: 'credentials', error: redactString(credErr.message), recovery: getRecoveryMessage(code) };
      }

      const pendingBeforeRestart = readPendingBrokerManifest();
      let appliedPendingOnRestart = false;
      if (pendingBeforeRestart && !pendingBeforeRestart.malformed && pendingBeforeRestart.status !== 'APPLIED') {
        const applyRes = await applyPendingBrokerUpdateIfReady({ deferCleanup: true });
        if (!applyRes.ok) {
          setLastError(applyRes.code || 'DEFERRED_UPDATE_APPLY_FAILED', applyRes.error || 'Deferred Broker update failed during restart.', 'deferred_update');
          setLastOperation('restart', 'FAILED', `stage=deferred_update (${applyRes.code || 'FAILED'})`);
          return { ok: false, statusCode: 500, stage: 'deferred_update', code: applyRes.code || 'DEFERRED_UPDATE_APPLY_FAILED', error: applyRes.error };
        }
        appliedPendingOnRestart = Boolean(applyRes.applied);
      }

      const spawnRes = await spawnAndVerifyBroker(creds);
      if (!spawnRes.ok) {
        if (appliedPendingOnRestart) {
          lastDeferredUpdateResult = { ok: false, code: 'DEFERRED_UPDATE_HEALTH_FAILED', error: spawnRes.error || 'Broker failed health verification after deferred update; recovery data preserved.' };
          recordEvent('broker_deferred_update_health_failed', lastDeferredUpdateResult.error);
        }
        setLastOperation('restart', 'FAILED', `stage=start (${spawnRes.code})`);
        return { ...spawnRes, stage: 'start', recovery: getRecoveryMessage(spawnRes.code) };
      }
      if (appliedPendingOnRestart) {
        finalizePendingBrokerUpdateCleanup();
      }

      setLastOperation('restart', 'SUCCESS', `Restarted PID ${oldPid} -> PID ${spawnRes.identity.pid}`);
      recordEvent('broker_restarted', `Restarted supervised Broker PID ${oldPid} -> PID ${spawnRes.identity.pid}`);
      invalidateStatusCache();
      return { ok: true, statusCode: 200, status: await getStatus({ forceRefresh: true }) };
    });
  }

  async function adoptExternalBroker() {
    return withOperationLock(async () => {
      invalidateStatusCache();
      if (supervisedChild && supervisedChild.child.exitCode === null && supervisedChild.child.signalCode === null) {
        return { ok: false, statusCode: 409, code: 'ALREADY_RUNNING_SUPERVISED', error: 'Broker is already supervised by this Owner Console.' };
      }
      const identity = await verifyBrokerIdentity({ requireHealth: true });
      if (!identity.ok) {
        setLastError(identity.code, identity.reason, 'adopt');
        setLastOperation('adopt', 'FAILED', identity.code);
        return {
          ok: false,
          statusCode: identity.code === 'AUTHENTICATION_FAILED' ? 401 : 409,
          code: identity.code,
          error: identity.reason,
          recovery: getRecoveryMessage(identity.code),
        };
      }

      attachedExternal = {
        pid: identity.pid,
        executablePath: identity.executablePath,
        commandLine: identity.commandLine,
        ownerSid: identity.ownerSid,
        stateDir: identity.stateDir,
        port: brokerPort,
        lockStartedAt: identity.lockStartedAt,
        attachedAt: new Date().toISOString(),
      };
      currentState = LIFECYCLE_STATES.ATTACHED_EXTERNAL;
      clearLastError();
      setLastOperation('adopt', 'SUCCESS', `Adopted external Broker PID ${identity.pid}`);
      recordEvent('external_broker_adopted', `Adopted external Broker PID ${identity.pid} (read-only ownership boundary)`);
      invalidateStatusCache();
      return { ok: true, statusCode: 200, status: await getStatus({ forceRefresh: true }) };
    });
  }

  async function recoverStaleLock({ confirm } = {}) {
    if (confirm !== true) {
      return { ok: false, statusCode: 400, code: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation ({ confirm: true }) is required.' };
    }
    return withOperationLock(async () => {
      fs.mkdirSync(stateDir, { recursive: true });
      let recoveryFd = null;
      try {
        recoveryFd = fs.openSync(recoveryLockPath, 'wx');
        fs.writeFileSync(recoveryFd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n', 'utf8');
        fs.closeSync(recoveryFd);
        recoveryFd = 'LOCKED';
      } catch {
        if (recoveryFd !== null && recoveryFd !== 'LOCKED') {
          try { fs.closeSync(recoveryFd); } catch {}
        }
        return {
          ok: false,
          statusCode: 409,
          code: 'RECOVERY_IN_PROGRESS',
          error: 'Another stale-lock recovery operation is already in progress.',
          recovery: getRecoveryMessage('RECOVERY_IN_PROGRESS'),
        };
      }

      try {
        if (!fs.existsSync(lockPath)) {
          return { ok: false, statusCode: 409, code: 'NO_STALE_LOCK', error: 'No .broker.lock file exists.' };
        }
        const initialRaw = fs.readFileSync(lockPath, 'utf8');
        const lockMeta = readSanitizedLockMeta();

        // Recheck port before inspecting process.
        const portOpen = await checkTcpPortFn(brokerPort, brokerHost);
        if (portOpen) {
          return { ok: false, statusCode: 409, code: 'BROKER_OR_PORT_ACTIVE', error: 'Cannot recover lock while configured Broker port is actively listening.' };
        }

        if (lockMeta.pid) {
          const rawProc = await inspectProcessFn(lockMeta.pid);
          const proc = normalizeProcessResult(rawProc);
          if (proc.status === 'INSPECTION_FAILED') {
            setLastError('PROCESS_INSPECTION_FAILED', proc.error || 'Process inspection failed during stale-lock recovery.', 'recover_stale_lock');
            return {
              ok: false,
              statusCode: 503,
              code: 'PROCESS_INSPECTION_FAILED',
              error: lastError.message,
              recovery: getRecoveryMessage('PROCESS_INSPECTION_FAILED'),
            };
          }
          if (proc.status === 'FOUND' && proc.exists && !isPidReused(proc, lockMeta)) {
            return { ok: false, statusCode: 409, code: 'LOCK_PID_STILL_ACTIVE_BROKER', error: `Lock PID ${lockMeta.pid} still matches a live Broker process.` };
          }
        }

        const evidenceName = `.broker.lock.stale.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.bak`;
        const evidencePath = path.join(stateDir, evidenceName);
        fs.writeFileSync(evidencePath, initialRaw, { encoding: 'utf8', flag: 'wx' });

        if (typeof options.onBeforeRecoveryUnlink === 'function') {
          await options.onBeforeRecoveryUnlink({ lockPath, evidencePath, stateDir });
        }

        // Re-verify port and exact lockfile contents immediately before unlink.
        const portOpenBeforeUnlink = await checkTcpPortFn(brokerPort, brokerHost);
        if (portOpenBeforeUnlink) {
          return { ok: false, statusCode: 409, code: 'BROKER_OR_PORT_ACTIVE', error: 'Broker port became active before stale-lock removal.' };
        }
        if (!fs.existsSync(lockPath)) {
          return { ok: false, statusCode: 409, code: 'NO_STALE_LOCK', error: 'Lockfile was already removed by another process.' };
        }
        const currentRaw = fs.readFileSync(lockPath, 'utf8');
        if (currentRaw !== initialRaw) {
          setLastError('LOCK_CHANGED_DURING_RECOVERY', 'Lockfile contents changed concurrently during stale-lock recovery; aborting without removal.', 'recover_stale_lock');
          return {
            ok: false,
            statusCode: 409,
            code: 'LOCK_CHANGED_DURING_RECOVERY',
            error: lastError.message,
            evidenceFile: evidenceName,
            recovery: getRecoveryMessage('LOCK_CHANGED_DURING_RECOVERY'),
          };
        }

        fs.unlinkSync(lockPath);
        clearLastError();
        setLastOperation('recover_stale_lock', 'SUCCESS', `Archived stale lock to ${evidenceName}`);
        recordEvent('stale_lock_recovered', `Archived stale .broker.lock (pid=${lockMeta.pid ?? 'unknown'}) to ${evidenceName}`);
        invalidateStatusCache();
        return { ok: true, statusCode: 200, evidenceFile: evidenceName, status: await getStatus({ forceRefresh: true }) };
      } finally {
        try { fs.unlinkSync(recoveryLockPath); } catch {}
      }
    });
  }

  return {
    LIFECYCLE_STATES,
    getStatus,
    getCachedStatusSnapshot,
    getCredentialsStatus,
    getOwnerTokenForHealth,
    startBrokerProcess,
    stopBrokerProcess,
    restartBrokerProcess,
    adoptExternalBroker,
    recoverStaleLock,
    verifyBrokerIdentity,
    inspectPendingBrokerUpdate,
    applyPendingBrokerUpdateIfReady,
  };
}

module.exports = {
  LIFECYCLE_STATES,
  RECOVERY_GUIDANCE,
  getRecoveryMessage,
  createBrokerSupervisor,
};

// Governance v2 Core Local Store (GOV-P1-1)
// Isolated from frozen legacy v1. Default root: %LOCALAPPDATA%\Governance\v2\

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CURRENT_SCHEMA_VERSION = 1;

const STORE_FILES = Object.freeze({
  META: 'store-meta.json',
  PROJECTS: 'projects.json',
  TASKS: 'tasks.json',
  INBOX: 'inbox.json',
  EVIDENCE: 'evidence.json',
  AUDIT: 'audit.jsonl',
  LOCK: '.store.lock',
  LOCK_RECOVER: '.store.lock.recover',
});

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_ARRAY, 0, 0, Math.max(1, ms));
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    return true;
  }
}

class CoreStoreError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'CoreStoreError';
    this.code = code;
    if (details !== null) this.details = details;
  }
}

function getDefaultV2DataDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Governance', 'v2');
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const json = `${JSON.stringify(data, null, 2)}\n`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, json, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Retry boundedly on Windows transient rename contention (EPERM / EBUSY)
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY') && fd === null) {
      let renamed = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        sleepSync(15);
        try {
          fs.renameSync(tmp, filePath);
          renamed = true;
          break;
        } catch (retryErr) {
          if (!retryErr || (retryErr.code !== 'EPERM' && retryErr.code !== 'EBUSY')) {
            break;
          }
        }
      }
      if (renamed) return;
    }
    if (fd !== null && fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function cleanupOrphanTempFiles(dir, { minAgeMs = 60000 } = {}) {
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  const now = Date.now();
  for (const name of fs.readdirSync(dir)) {
    if (!name.includes('.tmp.')) continue;
    const fullPath = path.join(dir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && now - stat.mtimeMs >= minAgeMs) {
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    } catch {
      // Ignore files removed concurrently or inaccessible
    }
  }
  return removed;
}

function readJsonStrict(filePath, expectedType = 'object') {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CoreStoreError('STORE_FILE_MISSING', `Missing required store file: ${path.basename(filePath)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CoreStoreError('STORE_CORRUPT', `Corrupt JSON in store file: ${path.basename(filePath)}`);
  }
  if (!parsed || typeof parsed !== 'object' || (expectedType === 'array' ? !Array.isArray(parsed) : Array.isArray(parsed))) {
    throw new CoreStoreError('STORE_CORRUPT', `Invalid schema shape in store file: ${path.basename(filePath)}`);
  }
  return parsed;
}

function sanitizeAuditValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
      .replace(/\b(own|wrk|pet|ext)_[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_TOKEN]')
      .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]');
  }
  if (Array.isArray(value)) return value.map(sanitizeAuditValue);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/token|secret|password|apiKey|authorization|ciphertext/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeAuditValue(v);
      }
    }
    return out;
  }
  return value;
}

function createCoreStore(options = {}) {
  const dataDir = path.resolve(options.dataDir || getDefaultV2DataDir());
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => new Date().toISOString();

  const defaultLockTimeoutMs = typeof options.lockTimeoutMs === 'number' ? options.lockTimeoutMs : 5000;
  const defaultLockStaleAfterMs = typeof options.lockStaleAfterMs === 'number' ? options.lockStaleAfterMs : 30000;
  let lockDepth = 0;

  const paths = Object.freeze({
    dataDir,
    meta: path.join(dataDir, STORE_FILES.META),
    projects: path.join(dataDir, STORE_FILES.PROJECTS),
    tasks: path.join(dataDir, STORE_FILES.TASKS),
    inbox: path.join(dataDir, STORE_FILES.INBOX),
    evidence: path.join(dataDir, STORE_FILES.EVIDENCE),
    audit: path.join(dataDir, STORE_FILES.AUDIT),
    lock: path.join(dataDir, STORE_FILES.LOCK),
    lockRecover: path.join(dataDir, STORE_FILES.LOCK_RECOVER),
    ownerPolicy: path.join(dataDir, 'owner-policy.json'),
  });

  function readLockInfo(lockPath) {
    let stat;
    let raw;
    try {
      stat = fs.statSync(lockPath);
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { exists: false };
      }
      return { exists: true, readable: false, stat: stat || null };
    }
    try {
      const info = JSON.parse(raw);
      if (info && typeof info === 'object' && !Array.isArray(info)) {
        return { exists: true, readable: true, valid: true, info, stat };
      }
    } catch {
      // Corrupt or mid-write JSON
    }
    return { exists: true, readable: true, valid: false, stat };
  }

  function isLockStale(lockPath) {
    const entry = readLockInfo(lockPath);
    if (!entry.exists) {
      return { stale: false, gone: true };
    }
    if (!entry.readable) {
      return { stale: false };
    }
    if (entry.valid && Number.isInteger(entry.info.pid) && entry.info.pid > 0) {
      // Never reclaim a lock solely because its lease expired while its recorded PID is still alive.
      if (isProcessAlive(entry.info.pid)) {
        return {
          stale: false,
          reason: 'LIVE_PID',
          pid: entry.info.pid,
          token: typeof entry.info.token === 'string' ? entry.info.token : null,
        };
      }
      return {
        stale: true,
        reason: 'DEAD_PID',
        pid: entry.info.pid,
        token: typeof entry.info.token === 'string' ? entry.info.token : null,
      };
    }
    // Corrupt/empty lockfile: only eligible after 2s grace so a mid-write creator is not broken.
    if (entry.stat && Date.now() - entry.stat.mtimeMs > 2000) {
      return { stale: true, reason: 'CORRUPT_LOCK_AGED', token: null };
    }
    return { stale: false };
  }

  function tryReclaimStaleLock(observedStale) {
    if (typeof options.beforeStaleReclaim === 'function') {
      options.beforeStaleReclaim(observedStale);
    }

    const recToken = crypto.randomBytes(12).toString('hex');
    const recPayload = JSON.stringify({
      pid: process.pid,
      token: recToken,
      acquiredAtMs: Date.now(),
    });

    let recFd = null;
    try {
      recFd = fs.openSync(paths.lockRecover, 'wx', 0o600);
      fs.writeFileSync(recFd, recPayload, 'utf8');
      fs.fsyncSync(recFd);
      fs.closeSync(recFd);
      recFd = null;
    } catch (err) {
      if (recFd !== null) {
        try { fs.closeSync(recFd); } catch {}
      }
      if (!err || err.code !== 'EEXIST') {
        throw err;
      }

      // Never unlink or replace an existing .store.lock.recover from a contender:
      // only the creator that opened it via O_CREAT|O_EXCL may release it.
      const recEntry = readLockInfo(paths.lockRecover);
      if (!recEntry.exists || !recEntry.readable) {
        return false;
      }
      if (recEntry.valid && Number.isInteger(recEntry.info.pid) && recEntry.info.pid > 0) {
        if (isProcessAlive(recEntry.info.pid)) {
          // Live recovery owner: never evict regardless of elapsed time; wait up to timeoutMs.
          return false;
        }
        if (typeof options.onRecoveryLockObserved === 'function') {
          options.onRecoveryLockObserved({
            reason: 'DEAD_PID',
            pid: recEntry.info.pid,
            token: typeof recEntry.info.token === 'string' ? recEntry.info.token : null,
          });
        }
        throw new CoreStoreError(
          'STORE_RECOVERY_LOCK_STALE',
          `Stale recovery lock (.store.lock.recover) owned by dead PID ${recEntry.info.pid}; automatic reclamation is disabled to avoid displacing a replacement lock. Verify no Governance process is running and remove .store.lock.recover manually before retrying.`,
          {
            lockPath: paths.lockRecover,
            pid: recEntry.info.pid,
            token: typeof recEntry.info.token === 'string' ? recEntry.info.token : null,
          }
        );
      }

      const corruptGraceMs = typeof options.corruptRecoveryGraceMs === 'number' ? options.corruptRecoveryGraceMs : 500;
      if (recEntry.stat && Date.now() - recEntry.stat.mtimeMs > corruptGraceMs) {
        if (typeof options.onRecoveryLockObserved === 'function') {
          options.onRecoveryLockObserved({ reason: 'CORRUPT_RECOVERY_LOCK' });
        }
        throw new CoreStoreError(
          'STORE_RECOVERY_LOCK_CORRUPT',
          'Corrupt or partially written recovery lock (.store.lock.recover); failing closed without deleting to avoid displacing a live owner.',
          { lockPath: paths.lockRecover }
        );
      }
      return false;
    }

    try {
      if (typeof options.onRecoveryCriticalSection === 'function') {
        options.onRecoveryCriticalSection({ recToken, observedStale });
      }
      const recheck = isLockStale(paths.lock);
      if (!recheck.stale) {
        return false;
      }
      if (observedStale.token && recheck.token !== observedStale.token) {
        return false;
      }
      if (recheck.reason === 'DEAD_PID' && observedStale.pid && recheck.pid !== observedStale.pid) {
        return false;
      }
      const stalePath = `${paths.lock}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      try {
        fs.renameSync(paths.lock, stalePath);
        try { fs.unlinkSync(stalePath); } catch {}
        return true;
      } catch {
        return false;
      }
    } finally {
      try {
        if (fs.existsSync(paths.lockRecover)) {
          const curRec = JSON.parse(fs.readFileSync(paths.lockRecover, 'utf8'));
          if (curRec && curRec.token === recToken) {
            fs.unlinkSync(paths.lockRecover);
          }
        }
      } catch {
        // Ignore ENOENT
      }
    }
  }

  function withLock(fn, lockOpts = {}) {
    if (lockDepth > 0) {
      lockDepth += 1;
      try {
        return fn();
      } finally {
        lockDepth -= 1;
      }
    }

    const timeoutMs = typeof lockOpts.timeoutMs === 'number' ? lockOpts.timeoutMs : defaultLockTimeoutMs;
    const staleAfterMs = typeof lockOpts.staleAfterMs === 'number' ? lockOpts.staleAfterMs : defaultLockStaleAfterMs;
    const retryIntervalMs = typeof lockOpts.retryIntervalMs === 'number' ? lockOpts.retryIntervalMs : 15;

    fs.mkdirSync(dataDir, { recursive: true });
    const token = crypto.randomBytes(12).toString('hex');
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let acquired = false;

    while (!acquired) {
      const now = Date.now();
      const payload = JSON.stringify({
        pid: process.pid,
        token,
        acquiredAtUtc: new Date(now).toISOString(),
        acquiredAtMs: now,
        staleAfterMs,
      });

      let fd = null;
      try {
        fd = fs.openSync(paths.lock, 'wx', 0o600);
        fs.writeFileSync(fd, payload, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        acquired = true;
      } catch (err) {
        if (fd !== null) {
          try { fs.closeSync(fd); } catch {}
        }
        if (!err || err.code !== 'EEXIST') {
          throw err;
        }

        const staleCheck = isLockStale(paths.lock);
        if (staleCheck.gone) {
          continue;
        }
        if (staleCheck.stale && tryReclaimStaleLock(staleCheck)) {
          continue;
        }

        if (Date.now() >= deadline) {
          throw new CoreStoreError('STORE_LOCK_TIMEOUT', `Timed out waiting for store lock after ${timeoutMs}ms.`);
        }
        sleepSync(retryIntervalMs);
      }
    }

    lockDepth = 1;
    try {
      return fn();
    } finally {
      lockDepth = 0;
      try {
        if (fs.existsSync(paths.lock)) {
          const currentRaw = fs.readFileSync(paths.lock, 'utf8');
          const current = JSON.parse(currentRaw);
          if (current && current.token === token) {
            fs.unlinkSync(paths.lock);
          }
        }
      } catch {
        // Ignore ENOENT or already-reclaimed lock
      }
    }
  }

  function ensureInitialized() {
    if (!fs.existsSync(paths.meta)) {
      throw new CoreStoreError('STORE_NOT_INITIALIZED', 'Governance v2 store has not been initialized.');
    }
    const meta = readJsonStrict(paths.meta);
    if (!Number.isInteger(meta.schemaVersion) || meta.schemaVersion !== CURRENT_SCHEMA_VERSION) {
      throw new CoreStoreError(
        'SCHEMA_VERSION_UNSUPPORTED',
        `Unsupported store schemaVersion=${String(meta.schemaVersion)}; expected ${CURRENT_SCHEMA_VERSION}.`
      );
    }
    return meta;
  }

  function initialize() {
    return withLock(() => {
      fs.mkdirSync(dataDir, { recursive: true });
      const now = nowFn();

      if (fs.existsSync(paths.meta)) {
        const existingMeta = ensureInitialized();
        // Ensure all required collection files exist and parse cleanly.
        checkIntegrity();
        return { ok: true, initialized: false, schemaVersion: existingMeta.schemaVersion, dataDir };
      }

      writeJsonAtomic(paths.meta, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        createdAtUtc: now,
        updatedAtUtc: now,
      });
      writeJsonAtomic(paths.projects, { schemaVersion: CURRENT_SCHEMA_VERSION, projects: [] });
      writeJsonAtomic(paths.tasks, { schemaVersion: CURRENT_SCHEMA_VERSION, tasks: [] });
      writeJsonAtomic(paths.inbox, { schemaVersion: CURRENT_SCHEMA_VERSION, submissions: [], rateLimitTimestamps: [] });
      writeJsonAtomic(paths.evidence, { schemaVersion: CURRENT_SCHEMA_VERSION, records: [] });
      if (!fs.existsSync(paths.audit)) {
        fs.writeFileSync(paths.audit, '', 'utf8');
      }

      appendAudit('store_initialized', { schemaVersion: CURRENT_SCHEMA_VERSION });
      return { ok: true, initialized: true, schemaVersion: CURRENT_SCHEMA_VERSION, dataDir };
    });
  }

  function checkIntegrity() {
    const meta = ensureInitialized();
    const projects = readJsonStrict(paths.projects);
    const tasks = readJsonStrict(paths.tasks);
    const inbox = readJsonStrict(paths.inbox);
    const evidence = readJsonStrict(paths.evidence);

    if (!Array.isArray(projects.projects) || !Array.isArray(tasks.tasks) || !Array.isArray(inbox.submissions) || !Array.isArray(evidence.records)) {
      throw new CoreStoreError('STORE_CORRUPT', 'One or more store collections have invalid array structure.');
    }
    if (inbox.rateLimitTimestamps !== undefined) {
      if (!Array.isArray(inbox.rateLimitTimestamps) || inbox.rateLimitTimestamps.some((t) => typeof t !== 'number' || !Number.isFinite(t))) {
        throw new CoreStoreError('STORE_CORRUPT', 'Invalid inbox rateLimitTimestamps array.');
      }
    }
    if (!fs.existsSync(paths.audit)) {
      throw new CoreStoreError('STORE_FILE_MISSING', 'Missing audit.jsonl file.');
    }
    const auditRaw = fs.readFileSync(paths.audit, 'utf8');
    for (const line of auditRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        JSON.parse(line);
      } catch {
        throw new CoreStoreError('STORE_CORRUPT', 'Corrupt JSONL entry in audit.jsonl.');
      }
    }
    return {
      ok: true,
      schemaVersion: meta.schemaVersion,
      counts: {
        projects: projects.projects.length,
        tasks: tasks.tasks.length,
        inbox: inbox.submissions.length,
        evidence: evidence.records.length,
      },
    };
  }

  function readCollection(key) {
    ensureInitialized();
    if (key === 'projects') {
      const obj = readJsonStrict(paths.projects);
      if (!Array.isArray(obj.projects)) throw new CoreStoreError('STORE_CORRUPT', 'Invalid projects array.');
      return obj;
    }
    if (key === 'tasks') {
      const obj = readJsonStrict(paths.tasks);
      if (!Array.isArray(obj.tasks)) throw new CoreStoreError('STORE_CORRUPT', 'Invalid tasks array.');
      return obj;
    }
    if (key === 'inbox') {
      const obj = readJsonStrict(paths.inbox);
      if (!Array.isArray(obj.submissions)) throw new CoreStoreError('STORE_CORRUPT', 'Invalid inbox submissions array.');
      if (obj.rateLimitTimestamps === undefined) {
        obj.rateLimitTimestamps = [];
      } else if (!Array.isArray(obj.rateLimitTimestamps) || obj.rateLimitTimestamps.some((t) => typeof t !== 'number' || !Number.isFinite(t))) {
        throw new CoreStoreError('STORE_CORRUPT', 'Invalid inbox rateLimitTimestamps array.');
      }
      return obj;
    }
    if (key === 'evidence') {
      const obj = readJsonStrict(paths.evidence);
      if (!Array.isArray(obj.records)) throw new CoreStoreError('STORE_CORRUPT', 'Invalid evidence records array.');
      return obj;
    }
    throw new CoreStoreError('INVALID_COLLECTION', `Unknown collection: ${String(key)}`);
  }

  function writeCollection(key, data) {
    ensureInitialized();
    const target = paths[key];
    if (!target || key === 'meta' || key === 'audit' || key === 'ownerPolicy') {
      throw new CoreStoreError('INVALID_COLLECTION', `Cannot write collection: ${String(key)}`);
    }
    writeJsonAtomic(target, data);
  }

  function appendAudit(eventType, details = {}) {
    fs.mkdirSync(dataDir, { recursive: true });
    const entry = {
      timestampUtc: nowFn(),
      eventType: String(eventType),
      details: sanitizeAuditValue(details),
    };
    fs.appendFileSync(paths.audit, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  }

  function readAuditEntries() {
    if (!fs.existsSync(paths.audit)) return [];
    const raw = fs.readFileSync(paths.audit, 'utf8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      out.push(JSON.parse(line));
    }
    return out;
  }

  return {
    paths,
    initialize,
    checkIntegrity,
    readCollection,
    writeCollection,
    appendAudit,
    readAuditEntries,
    withLock,
    cleanupOrphanTempFiles: (opts) => cleanupOrphanTempFiles(dataDir, opts),
  };
}

module.exports = {
  CURRENT_SCHEMA_VERSION,
  STORE_FILES,
  CoreStoreError,
  getDefaultV2DataDir,
  sleepSync,
  isProcessAlive,
  writeJsonAtomic,
  cleanupOrphanTempFiles,
  readJsonStrict,
  sanitizeAuditValue,
  createCoreStore,
};

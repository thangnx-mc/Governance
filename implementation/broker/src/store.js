// Task state store, v2 Event Foundation envelope, Owner attention, and bounded quota controls.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STATES = Object.freeze({
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  CANCELLING: 'CANCELLING',
  INTERRUPTED: 'INTERRUPTED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
});

const TERMINAL_STATES = new Set([STATES.COMPLETED, STATES.CANCELLED, STATES.FAILED]);
const ATTENTION_ROLES = new Set(['opening', 'related', 'resolution', 'none']);
const RESERVED_PULL_CONSUMER_IDS = new Set(['pet', 'orch', 'owner']);
const SUBSCRIPTION_STATES = Object.freeze({
  PENDING_VERIFICATION: 'PENDING_VERIFICATION',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  ACTIVE: 'ACTIVE',
  OFFLINE: 'OFFLINE',
  EXPIRATION_PENDING: 'EXPIRATION_PENDING',
  INACTIVE: 'INACTIVE',
  EXPIRED: 'EXPIRED',
});
const ENTITLED_STATES = new Set([SUBSCRIPTION_STATES.ACTIVE, SUBSCRIPTION_STATES.OFFLINE, SUBSCRIPTION_STATES.EXPIRATION_PENDING]);
const OCCUPIED_SLOT_STATES = new Set([
  SUBSCRIPTION_STATES.ACTIVE,
  SUBSCRIPTION_STATES.OFFLINE,
  SUBSCRIPTION_STATES.EXPIRATION_PENDING,
  SUBSCRIPTION_STATES.PENDING_VERIFICATION,
]);

const ENVELOPE_SCHEMA_VERSION = 2;
const EVENT_SCHEMA_VERSION = 1;
const MAX_TASKS = 50;
const MAX_TASK_BYTES = 8 * 1024;
const MAX_EVENT_PAYLOAD_BYTES = 512;
const MAX_EVENTS = 500;
const MAX_EVENT_FOUNDATION_BYTES = 512 * 1024;
const MAX_LOG_BYTES = 64 * 1024;
const MAX_LOG_FILES = 2;
const MAX_STATE_BYTES = 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LEASE_MS = 120 * 1000;
const MAX_ACTIVE_SUBSCRIPTIONS = 10;
const MAX_TOMBSTONES = 50;
const MAX_UNPIN_TRANSACTIONS = 10;
const MAX_RAW_CALLBACK_URL_BYTES = 1024;
const MAX_CALLBACK_URL_BYTES = 512;
const MAX_FAILURE_REASON_BYTES = 256;
const MAX_FAILURE_ERROR_CODE_BYTES = 64;
const MIN_SUBSCRIPTION_TTL_MS = 60 * 1000;
const MAX_SUBSCRIPTION_TTL_MS = 72 * 60 * 60 * 1000;
const DEFAULT_SUBSCRIPTION_TTL_MS = 60 * 60 * 1000;
const DEFAULT_VERIFICATION_TIMEOUT_MS = 10 * 1000;

function computeRefreshBeforeMs(ttlMs) {
  return Math.min(300_000, Math.floor(ttlMs * 0.2));
}

class StoreError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    if (extra && typeof extra === 'object') {
      if (extra.rpcCode !== undefined) this.rpcCode = extra.rpcCode;
      if (extra.data !== undefined) this.data = extra.data;
    }
  }
}

function dirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function validateEvent(evt) {
  if (!evt || typeof evt !== 'object' || Array.isArray(evt)) {
    throw new Error('Corrupt event record: expected object.');
  }
  if (evt.schemaVersion !== EVENT_SCHEMA_VERSION) {
    throw new Error(`Unsupported event schemaVersion: ${evt.schemaVersion}`);
  }
  if (!Number.isInteger(evt.seq) || evt.seq < 1) {
    throw new Error(`Invalid event seq: ${evt.seq}`);
  }
  if (typeof evt.eventId !== 'string' || !new RegExp(`^evt-${evt.seq}-[0-9a-f]{8}$`).test(evt.eventId)) {
    throw new Error(`Invalid eventId: ${evt.eventId}`);
  }
  if (typeof evt.eventType !== 'string' || !evt.eventType.trim()) {
    throw new Error('Invalid eventType.');
  }
  if (typeof evt.timestamp !== 'string' || !evt.timestamp || !Number.isFinite(Date.parse(evt.timestamp))) {
    throw new Error('Invalid event timestamp.');
  }
  if (!evt.attentionRel || typeof evt.attentionRel !== 'object' || Array.isArray(evt.attentionRel) || !ATTENTION_ROLES.has(evt.attentionRel.role)) {
    throw new Error('Invalid event attentionRel.');
  }
  for (const key of Object.keys(evt.attentionRel)) {
    if (key !== 'role' && key !== 'attentionId') {
      throw new Error(`Unexpected attentionRel key: ${key}`);
    }
  }
  if (evt.attentionRel.role === 'none' && evt.attentionRel.attentionId !== null) {
    throw new Error('Ordinary event attentionRel.attentionId must be null.');
  }
  if (evt.attentionRel.role !== 'none' && (typeof evt.attentionRel.attentionId !== 'string' || !evt.attentionRel.attentionId)) {
    throw new Error('Attention-linked event requires non-empty attentionId.');
  }
  if (evt.requiresOwnerAction === true && (typeof evt.attentionRel.attentionId !== 'string' || !evt.attentionRel.attentionId)) {
    throw new Error('requiresOwnerAction event must reference a valid attentionId.');
  }
  if (!evt.payload || typeof evt.payload !== 'object' || Array.isArray(evt.payload)) {
    throw new Error('Event payload must be a plain object.');
  }
  if (Buffer.byteLength(JSON.stringify(evt.payload), 'utf8') > MAX_EVENT_PAYLOAD_BYTES) {
    throw new Error('Event payload exceeds 512 byte limit.');
  }
  if (evt.eventKind === 'task') {
    if (typeof evt.taskId !== 'string' || !evt.taskId.trim()) {
      throw new Error('Task event requires non-empty taskId.');
    }
    if (!Number.isInteger(evt.executionGen) || evt.executionGen < 0) {
      throw new Error('Task event requires integer executionGen >= 0.');
    }
    if (evt.objectId !== undefined && evt.objectId !== null) {
      throw new Error('Task event cannot set non-null objectId.');
    }
  } else if (evt.eventKind === 'non_task') {
    if (evt.taskId !== null || evt.executionGen !== null) {
      throw new Error('Non-task event must have taskId=null and executionGen=null.');
    }
    if (typeof evt.objectId !== 'string' || !evt.objectId.trim()) {
      throw new Error('Non-task event requires non-empty objectId.');
    }
  } else {
    throw new Error(`Invalid eventKind: ${evt.eventKind}`);
  }
}

function validateAttentionConsistency(events, ownerAttention) {
  const eventsBySeq = new Map(events.map((e) => [e.seq, e]));
  const attentionById = new Map();
  for (const a of ownerAttention) {
    if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.attentionId !== 'string' || !a.attentionId) {
      throw new Error('Corrupt ownerAttention record.');
    }
    attentionById.set(a.attentionId, a);
    const opening = eventsBySeq.get(a.openingSeq);
    if (!opening || opening.eventId !== a.openingEventId || opening.attentionRel?.role !== 'opening' || opening.attentionRel?.attentionId !== a.attentionId) {
      throw new Error(`Corrupt ownerAttention reference for ${a.attentionId}.`);
    }
  }
  for (const e of events) {
    if (e.attentionRel.role === 'opening') {
      const a = attentionById.get(e.attentionRel.attentionId);
      if (!a || a.openingEventId !== e.eventId || a.openingSeq !== e.seq) {
        throw new Error(`Opening event ${e.eventId} missing matching ownerAttention record.`);
      }
    }
  }
}

function createStore(stateDir, options = {}) {
  const logsDir = path.join(stateDir, 'logs');
  const tasksPath = path.join(stateDir, 'tasks.json');
  const consumersPath = path.join(stateDir, 'consumers.json');
  const subscriptionsPath = path.join(stateDir, 'subscriptions.json');
  const policyPath = path.join(stateDir, 'policy.json');
  const logPath = path.join(logsDir, 'broker.log');
  const maxLogBytes = Number.isInteger(options.maxLogBytes) ? options.maxLogBytes : MAX_LOG_BYTES;
  const leaseMs = Number.isInteger(options.leaseMs) ? options.leaseMs : LEASE_MS;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const verificationTimeoutMs = Number.isInteger(options.verificationTimeoutMs) && options.verificationTimeoutMs > 0
    ? options.verificationTimeoutMs
    : DEFAULT_VERIFICATION_TIMEOUT_MS;
  const persistHook = typeof options.persistHook === 'function' ? options.persistHook : null;

  fs.mkdirSync(logsDir, { recursive: true });

  let paused = false;
  let lastCommittedSeq = 0;
  let oldestAvailableSeq = 1;
  let tasks = [];
  let events = [];
  let ownerAttention = [];
  let consumers = {};
  let subscriptionsState = {
    schemaVersion: 1,
    lastSubscriptionSeq: 0,
    subscriptions: {},
    tombstones: [],
    unpinTransactions: [],
  };
  let policyState = {
    schemaVersion: 1,
    petEnabled: true,
    updatedAt: null,
    updatedBy: null,
  };
  let lastIssuedSnapshotSeq = null;
  let droppedLogCount = 0;

  function writeLog(event, detail = '') {
    try {
      fs.mkdirSync(logsDir, { recursive: true });
      const line = `${new Date().toISOString()} ${event}${detail ? ` ${detail}` : ''}\n`;
      const lineBytes = Buffer.byteLength(line, 'utf8');
      if (lineBytes > maxLogBytes) {
        droppedLogCount += 1;
        return false;
      }
      const hasLog = fs.existsSync(logPath);
      const currentLogSize = hasLog ? fs.statSync(logPath).size : 0;
      const needsRotate = hasLog && currentLogSize + lineBytes > maxLogBytes;
      const rotated = `${logPath}.1`;
      const rotatedSize = needsRotate && fs.existsSync(rotated) ? fs.statSync(rotated).size : 0;
      const projectedDirBytes = dirSizeBytes(stateDir) - rotatedSize + lineBytes;
      if (projectedDirBytes > MAX_STATE_BYTES) {
        droppedLogCount += 1;
        return false;
      }
      if (needsRotate) {
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(logPath, rotated);
      }
      fs.appendFileSync(logPath, line, 'utf8');
      return true;
    } catch {
      droppedLogCount += 1;
      return false;
    }
  }

  function buildEnvelope(nextState) {
    return {
      schemaVersion: ENVELOPE_SCHEMA_VERSION,
      paused: nextState.paused,
      lastCommittedSeq: nextState.lastCommittedSeq,
      oldestAvailableSeq: nextState.oldestAvailableSeq,
      tasks: nextState.tasks,
      events: nextState.events,
      ownerAttention: nextState.ownerAttention,
    };
  }

  function computeEventFoundationBytes(envelope, nextConsumers = consumers, nextSubs = subscriptionsState) {
    const fullBytes = Buffer.byteLength(JSON.stringify(envelope, null, 2) + '\n', 'utf8');
    const overheadEnvelope = { ...envelope, events: [], ownerAttention: [] };
    const overheadBytes = Buffer.byteLength(JSON.stringify(overheadEnvelope, null, 2) + '\n', 'utf8');
    const eventAndAttentionBytes = fullBytes - overheadBytes;
    const consumersBytes = fs.existsSync(consumersPath)
      ? fs.statSync(consumersPath).size
      : (Object.keys(nextConsumers).length > 0 ? Buffer.byteLength(JSON.stringify(nextConsumers, null, 2) + '\n', 'utf8') : 0);
    const subscriptionsBytes = fs.existsSync(subscriptionsPath)
      ? fs.statSync(subscriptionsPath).size
      : (Object.keys(nextSubs.subscriptions).length > 0 || nextSubs.tombstones.length > 0 || nextSubs.unpinTransactions.length > 0
        ? Buffer.byteLength(JSON.stringify(nextSubs, null, 2) + '\n', 'utf8')
        : 0);
    return eventAndAttentionBytes + consumersBytes + subscriptionsBytes;
  }

  function persistSubscriptions(nextSubState) {
    fs.mkdirSync(stateDir, { recursive: true });
    const payload = JSON.stringify(nextSubState, null, 2) + '\n';
    const temporaryFileBytes = Buffer.byteLength(payload, 'utf8');
    const envelope = buildEnvelope(currentSnapshot());
    const fullTasksBytes = Buffer.byteLength(JSON.stringify(envelope, null, 2) + '\n', 'utf8');
    const overheadBytes = Buffer.byteLength(JSON.stringify({ ...envelope, events: [], ownerAttention: [] }, null, 2) + '\n', 'utf8');
    const consumersBytes = fs.existsSync(consumersPath) ? fs.statSync(consumersPath).size : 0;
    if ((fullTasksBytes - overheadBytes) + consumersBytes + temporaryFileBytes > MAX_EVENT_FOUNDATION_BYTES) {
      throw new StoreError(429, 'Event Foundation quota exceeded (512 KB).');
    }
    if (dirSizeBytes(stateDir) + temporaryFileBytes > MAX_STATE_BYTES) {
      throw new StoreError(429, 'State directory quota exceeded (1 MB) during atomic persistence peak.');
    }
    const tmp = path.join(stateDir, `.subscriptions.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      if (persistHook) persistHook({ subscriptionsPath, tmp, payload });
      fs.renameSync(tmp, subscriptionsPath);
    } finally {
      if (fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
  }

  function persistConsumers(nextConsumers) {
    fs.mkdirSync(stateDir, { recursive: true });
    const payload = JSON.stringify(nextConsumers, null, 2) + '\n';
    const temporaryFileBytes = Buffer.byteLength(payload, 'utf8');
    const envelope = buildEnvelope(currentSnapshot());
    const fullTasksBytes = Buffer.byteLength(JSON.stringify(envelope, null, 2) + '\n', 'utf8');
    const overheadBytes = Buffer.byteLength(JSON.stringify({ ...envelope, events: [], ownerAttention: [] }, null, 2) + '\n', 'utf8');
    const subscriptionsBytes = fs.existsSync(subscriptionsPath) ? fs.statSync(subscriptionsPath).size : 0;
    if ((fullTasksBytes - overheadBytes) + temporaryFileBytes + subscriptionsBytes > MAX_EVENT_FOUNDATION_BYTES) {
      throw new StoreError(429, 'Event Foundation quota exceeded (512 KB).');
    }
    if (dirSizeBytes(stateDir) + temporaryFileBytes > MAX_STATE_BYTES) {
      throw new StoreError(429, 'State directory quota exceeded (1 MB) during atomic persistence peak.');
    }
    const tmp = path.join(stateDir, `.consumers.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      if (persistHook) persistHook({ consumersPath, tmp, payload });
      fs.renameSync(tmp, consumersPath);
    } finally {
      if (fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
  }

  function persistPolicy(nextPolicy) {
    fs.mkdirSync(stateDir, { recursive: true });
    const payload = JSON.stringify(nextPolicy, null, 2) + '\n';
    const temporaryFileBytes = Buffer.byteLength(payload, 'utf8');
    if (dirSizeBytes(stateDir) + temporaryFileBytes > MAX_STATE_BYTES) {
      throw new StoreError(429, 'State directory quota exceeded (1 MB) during atomic policy persistence.');
    }
    const tmp = path.join(stateDir, `.policy.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      if (persistHook) persistHook({ policyPath, tmp, payload });
      fs.renameSync(tmp, policyPath);
    } finally {
      if (fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
  }

  function persist(nextState) {
    for (const evt of nextState.events) validateEvent(evt);
    validateAttentionConsistency(nextState.events, nextState.ownerAttention);
    fs.mkdirSync(stateDir, { recursive: true });
    const envelope = buildEnvelope(nextState);
    const payload = JSON.stringify(envelope, null, 2) + '\n';
    const temporaryFileBytes = Buffer.byteLength(payload, 'utf8');
    if (computeEventFoundationBytes(envelope) > MAX_EVENT_FOUNDATION_BYTES) {
      throw new StoreError(429, 'Event Foundation quota exceeded (512 KB).');
    }
    const currentStateDirBytes = dirSizeBytes(stateDir);
    if (currentStateDirBytes + temporaryFileBytes > MAX_STATE_BYTES) {
      throw new StoreError(429, 'State directory quota exceeded (1 MB) during atomic persistence peak.');
    }
    const tmp = path.join(stateDir, `.tasks.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      if (persistHook) persistHook({ tasksPath, tmp, payload });
      fs.renameSync(tmp, tasksPath);
    } finally {
      if (fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
  }

  function isOpeningEventPinnedByAttention(evt, attentionList) {
    if (!evt.attentionRel || evt.attentionRel.role !== 'opening') return false;
    return attentionList.some((a) => a.attentionId === evt.attentionRel.attentionId && a.resolvedAt === null);
  }

  function isEventPinnedByActiveUnpinTx(evt) {
    if (subscriptionsState.unpinTransactions.length === 0) return false;
    return subscriptionsState.unpinTransactions.some((tx) => {
      if (evt.correlationId === tx.transactionId) return true;
      if (evt.attentionRel && evt.attentionRel.attentionId === tx.attentionId) return true;
      if (evt.eventKind === 'non_task' && evt.objectId === tx.subscriptionId) return true;
      return false;
    });
  }

  function getMinEntitledWatermark(consumerMap = consumers, subMap = subscriptionsState.subscriptions, nowMs = nowFn()) {
    let minSeq = null;
    for (const c of Object.values(consumerMap)) {
      if (c && c.entitled === true && ENTITLED_STATES.has(c.state)) {
        if (minSeq === null || c.lastAckedSeq < minSeq) {
          minSeq = c.lastAckedSeq;
        }
      }
    }
    for (const s of Object.values(subMap)) {
      const isEntitledPin = s && s.entitled === true && ENTITLED_STATES.has(s.state);
      const isVerificationPin = Boolean(
        s &&
        s.state === SUBSCRIPTION_STATES.PENDING_VERIFICATION &&
        typeof s.verificationDeadlineAt === 'string' &&
        nowMs < Date.parse(s.verificationDeadlineAt)
      );
      if (isEntitledPin || isVerificationPin) {
        if (minSeq === null || s.lastDeliveredSeq < minSeq) {
          minSeq = s.lastDeliveredSeq;
        }
      }
    }
    return minSeq;
  }

  function pruneEventsAndAttention(state, now = Date.now(), forceQuota = false) {
    if (subscriptionsState.unpinTransactions.length > 0) {
      return state;
    }
    const nextEvents = [...state.events];
    let nextAttention = [...state.ownerAttention];
    let nextOldest = state.oldestAvailableSeq;
    const cutoff = now - RETENTION_MS;
    const minEntitled = getMinEntitledWatermark();

    while (nextEvents.length > 0) {
      const head = nextEvents[0];
      if (isOpeningEventPinnedByAttention(head, nextAttention) || isEventPinnedByActiveUnpinTx(head)) {
        break;
      }
      // Fail closed when no entitled participants exist (minEntitled === null).
      if (minEntitled === null || head.seq > minEntitled) {
        break;
      }
      const overCount = nextEvents.length > MAX_EVENTS;
      const expired = Date.parse(head.timestamp) < cutoff;
      let overQuota = false;
      if (forceQuota) {
        const env = buildEnvelope({ ...state, events: nextEvents, ownerAttention: nextAttention, oldestAvailableSeq: nextOldest });
        const tmpBytes = Buffer.byteLength(JSON.stringify(env, null, 2) + '\n', 'utf8');
        overQuota = computeEventFoundationBytes(env) > MAX_EVENT_FOUNDATION_BYTES ||
          dirSizeBytes(stateDir) + tmpBytes > MAX_STATE_BYTES;
      }
      if (!overCount && !expired && !overQuota) {
        break;
      }
      const popped = nextEvents.shift();
      nextOldest = popped.seq + 1;
      nextAttention = nextAttention.filter((a) => a.openingSeq !== popped.seq);
    }

    return {
      ...state,
      oldestAvailableSeq: nextOldest,
      events: nextEvents,
      ownerAttention: nextAttention,
    };
  }

  function appendEvent(state, spec) {
    const seq = state.lastCommittedSeq + 1;
    const eventId = `evt-${seq}-${crypto.randomBytes(4).toString('hex')}`;
    const timestamp = spec.timestamp || new Date().toISOString();
    const payload = spec.payload && typeof spec.payload === 'object' ? spec.payload : {};
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_EVENT_PAYLOAD_BYTES) {
      throw new StoreError(413, 'Event payload exceeds 512 byte limit.');
    }

    let nextAttention = [...state.ownerAttention];
    let attentionRel = { role: 'none', attentionId: null };

    if (spec.attentionAction === 'open') {
      const attentionId = `att-${seq}-${crypto.randomBytes(4).toString('hex')}`;
      attentionRel = { role: 'opening', attentionId };
      nextAttention.push({
        attentionId,
        kind: spec.eventKind === 'task' ? 'task' : 'event',
        openingEventId: eventId,
        openingSeq: seq,
        latestRelatedSeq: seq,
        taskId: spec.eventKind === 'task' ? spec.taskId : null,
        executionGen: spec.eventKind === 'task' ? spec.executionGen : null,
        objectId: spec.eventKind === 'non_task' ? spec.objectId : null,
        stateAtEmit: spec.stateAtEmit || null,
        resolvedAt: null,
        resolvedBy: null,
        resolutionReason: null,
        resolutionTxId: null,
      });
    } else if (spec.attentionAction === 'relate' && spec.attentionId) {
      attentionRel = { role: 'related', attentionId: spec.attentionId };
      nextAttention = nextAttention.map((a) => (a.attentionId === spec.attentionId ? { ...a, latestRelatedSeq: seq } : a));
    } else if (spec.attentionAction === 'resolve' && spec.attentionId) {
      attentionRel = { role: 'resolution', attentionId: spec.attentionId };
      nextAttention = nextAttention.map((a) => (
        a.attentionId === spec.attentionId && a.resolvedAt === null
          ? { ...a, resolvedAt: timestamp, resolvedBy: spec.resolvedBy || 'system', resolutionReason: spec.resolutionReason || 'resolved', resolutionTxId: spec.resolutionTxId || null }
          : a
      ));
    }

    const evt = {
      schemaVersion: EVENT_SCHEMA_VERSION,
      seq,
      eventId,
      eventKind: spec.eventKind,
      eventType: spec.eventType,
      taskId: spec.eventKind === 'task' ? spec.taskId : null,
      executionGen: spec.eventKind === 'task' ? spec.executionGen : null,
      ...(spec.eventKind === 'non_task' ? { objectId: spec.objectId } : { objectId: null }),
      timestamp,
      attentionRel,
      ...(spec.correlationId !== undefined ? { correlationId: spec.correlationId } : {}),
      ...(spec.severity ? { severity: spec.severity } : {}),
      ...(spec.requiresOwnerAction !== undefined ? { requiresOwnerAction: spec.requiresOwnerAction } : {}),
      payload,
    };

    validateEvent(evt);

    return {
      ...state,
      lastCommittedSeq: seq,
      events: [...state.events, evt],
      ownerAttention: nextAttention,
    };
  }

  function findOpenTaskAttentionId(attentionList, taskId, executionGen) {
    const found = attentionList.find(
      (a) => a.kind === 'task' && a.taskId === taskId && a.executionGen === executionGen && a.resolvedAt === null
    );
    return found ? found.attentionId : null;
  }

  function resolveTaskAttentionInState(state, taskId, executionGen, resolvedAt, resolvedBy, resolutionReason) {
    const id = findOpenTaskAttentionId(state.ownerAttention, taskId, executionGen);
    if (!id) return { state, resolvedId: null };
    const nextAttention = state.ownerAttention.map((a) => (
      a.attentionId === id
        ? { ...a, resolvedAt, resolvedBy, resolutionReason }
        : a
    ));
    return { state: { ...state, ownerAttention: nextAttention }, resolvedId: id };
  }

  function currentSnapshot() {
    return { paused, lastCommittedSeq, oldestAvailableSeq, tasks, events, ownerAttention };
  }

  function commitEnvelope(nextState) {
    let candidate = pruneEventsAndAttention(nextState, Date.now(), false);
    try {
      persist(candidate);
    } catch (err) {
      if (err instanceof StoreError && err.statusCode === 429) {
        candidate = pruneEventsAndAttention(candidate, Date.now(), true);
        persist(candidate);
      } else {
        throw err;
      }
    }
    paused = candidate.paused;
    lastCommittedSeq = candidate.lastCommittedSeq;
    oldestAvailableSeq = candidate.oldestAvailableSeq;
    tasks = candidate.tasks;
    events = candidate.events;
    ownerAttention = candidate.ownerAttention;
    return candidate;
  }

  function cleanupOrphanTmps() {
    if (!fs.existsSync(stateDir)) return [];
    const removed = [];
    for (const entry of fs.readdirSync(stateDir, { withFileTypes: true })) {
      if (entry.isFile() && /^\.(tasks|consumers|subscriptions|policy)\.\d+\.[0-9a-f]+\.tmp$/i.test(entry.name)) {
        fs.unlinkSync(path.join(stateDir, entry.name));
        removed.push(entry.name);
      }
    }
    return removed;
  }

  function loadSubscriptions(hasOrphanSubTmps) {
    if (!fs.existsSync(subscriptionsPath)) {
      if (hasOrphanSubTmps) {
        throw new Error('Missing authoritative subscriptions.json while .subscriptions.*.tmp exists; failing closed.');
      }
      subscriptionsState = {
        schemaVersion: 1,
        lastSubscriptionSeq: 0,
        subscriptions: {},
        tombstones: [],
        unpinTransactions: [],
      };
      return;
    }
    const raw = JSON.parse(fs.readFileSync(subscriptionsPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schemaVersion !== 1) {
      throw new Error('Corrupt subscriptions.json: invalid schemaVersion.');
    }
    if (!Number.isInteger(raw.lastSubscriptionSeq) || raw.lastSubscriptionSeq < 0) {
      throw new Error('Corrupt subscriptions.json: invalid lastSubscriptionSeq.');
    }
    if (!raw.subscriptions || typeof raw.subscriptions !== 'object' || Array.isArray(raw.subscriptions)) {
      throw new Error('Corrupt subscriptions.json: subscriptions must be an object.');
    }
    if (!Array.isArray(raw.tombstones) || !Array.isArray(raw.unpinTransactions)) {
      throw new Error('Corrupt subscriptions.json: tombstones and unpinTransactions must be arrays.');
    }
    for (const [id, sub] of Object.entries(raw.subscriptions)) {
      const idMatch = typeof id === 'string' ? /^sub-(\d+)-[0-9a-f]{16}$/.exec(id) : null;
      if (
        !sub || typeof sub !== 'object' || Array.isArray(sub) ||
        sub.subscriptionId !== id ||
        !idMatch ||
        !Number.isInteger(sub.regSeq) || sub.regSeq < 1 || sub.regSeq > raw.lastSubscriptionSeq || Number(idMatch[1]) !== sub.regSeq ||
        typeof sub.consumerId !== 'string' || !sub.consumerId ||
        !Object.hasOwn(SUBSCRIPTION_STATES, sub.state) ||
        !Number.isInteger(sub.baselineSeq) || sub.baselineSeq < 0 || sub.baselineSeq > lastCommittedSeq ||
        !Number.isInteger(sub.lastDeliveredSeq) || sub.lastDeliveredSeq < sub.baselineSeq || sub.lastDeliveredSeq > lastCommittedSeq ||
        typeof sub.entitled !== 'boolean' ||
        sub.entitled !== ENTITLED_STATES.has(sub.state) ||
        (sub.retryCount !== undefined && (!Number.isInteger(sub.retryCount) || sub.retryCount < 0)) ||
        (sub.nextAttemptAt !== undefined && sub.nextAttemptAt !== null && typeof sub.nextAttemptAt !== 'string') ||
        (sub.deliveryHalted !== undefined && typeof sub.deliveryHalted !== 'boolean') ||
        (sub.deliveryHaltedReason !== undefined && sub.deliveryHaltedReason !== null && typeof sub.deliveryHaltedReason !== 'string') ||
        (sub.unpinTxId !== undefined && (typeof sub.unpinTxId !== 'string' || !/^utx-[0-9a-f]{16}$/.test(sub.unpinTxId) || sub.entitled !== false || (sub.state !== SUBSCRIPTION_STATES.EXPIRED && sub.state !== SUBSCRIPTION_STATES.INACTIVE)))
      ) {
        throw new Error(`Corrupt subscriptions.json record for ${id}.`);
      }
    }
    const seenTombSubIds = new Set();
    const seenTombTxIds = new Set();
    const tombBySubId = new Map();
    for (const tomb of raw.tombstones) {
      const idMatch = tomb && typeof tomb.subscriptionId === 'string' ? /^sub-(\d+)-[0-9a-f]{16}$/.exec(tomb.subscriptionId) : null;
      if (
        !tomb || typeof tomb !== 'object' || Array.isArray(tomb) ||
        !idMatch ||
        !Number.isInteger(tomb.regSeq) || tomb.regSeq < 1 || tomb.regSeq > raw.lastSubscriptionSeq || Number(idMatch[1]) !== tomb.regSeq ||
        typeof tomb.consumerId !== 'string' || !tomb.consumerId ||
        typeof tomb.transactionId !== 'string' || !/^utx-[0-9a-f]{16}$/.test(tomb.transactionId) ||
        (tomb.finalState !== SUBSCRIPTION_STATES.EXPIRED && tomb.finalState !== SUBSCRIPTION_STATES.INACTIVE) ||
        typeof tomb.tombstonedAt !== 'string' || !tomb.tombstonedAt ||
        'secret' in tomb
      ) {
        throw new Error('Corrupt subscriptions.json tombstone record.');
      }
      if (seenTombSubIds.has(tomb.subscriptionId) || seenTombTxIds.has(tomb.transactionId)) {
        throw new Error('Corrupt subscriptions.json: duplicate tombstone subscriptionId or transactionId.');
      }
      seenTombSubIds.add(tomb.subscriptionId);
      seenTombTxIds.add(tomb.transactionId);
      tombBySubId.set(tomb.subscriptionId, tomb);

      const sub = raw.subscriptions[tomb.subscriptionId];
      if (sub) {
        if (
          sub.subscriptionId !== tomb.subscriptionId ||
          sub.regSeq !== tomb.regSeq ||
          sub.consumerId !== tomb.consumerId ||
          sub.state !== tomb.finalState ||
          sub.entitled !== false ||
          sub.unpinTxId !== tomb.transactionId
        ) {
          throw new Error(`Corrupt subscriptions.json: tombstone/subscription mismatch for ${tomb.subscriptionId}.`);
        }
      }
    }
    for (const sub of Object.values(raw.subscriptions)) {
      if (sub.unpinTxId !== undefined) {
        const tomb = tombBySubId.get(sub.subscriptionId);
        if (!tomb || tomb.transactionId !== sub.unpinTxId) {
          throw new Error(`Corrupt subscriptions.json: subscription ${sub.subscriptionId} has unpinTxId without matching tombstone.`);
        }
      }
    }
    const seenActiveTxIds = new Set();
    const seenActiveTxSubIds = new Set();
    for (const tx of raw.unpinTransactions) {
      if (
        !tx || typeof tx !== 'object' || Array.isArray(tx) ||
        typeof tx.transactionId !== 'string' || !/^utx-[0-9a-f]{16}$/.test(tx.transactionId) ||
        typeof tx.subscriptionId !== 'string' || !/^sub-\d+-[0-9a-f]{16}$/.test(tx.subscriptionId) ||
        typeof tx.consumerId !== 'string' || !tx.consumerId ||
        typeof tx.attentionId !== 'string' || !tx.attentionId ||
        !['TOMBSTONE_COMMITTED', 'ATTENTION_RESOLVED', 'CONSUMERS_COMMITTED'].includes(tx.txState) ||
        (tx.finalState !== SUBSCRIPTION_STATES.EXPIRED && tx.finalState !== SUBSCRIPTION_STATES.INACTIVE) ||
        'secret' in tx
      ) {
        throw new Error('Corrupt subscriptions.json unpinTransaction record.');
      }
      if (seenActiveTxIds.has(tx.transactionId) || seenActiveTxSubIds.has(tx.subscriptionId)) {
        throw new Error('Corrupt subscriptions.json: duplicate unpinTransaction transactionId or subscriptionId.');
      }
      seenActiveTxIds.add(tx.transactionId);
      seenActiveTxSubIds.add(tx.subscriptionId);

      const sub = raw.subscriptions[tx.subscriptionId];
      const tomb = tombBySubId.get(tx.subscriptionId);
      if (
        !sub ||
        sub.subscriptionId !== tx.subscriptionId ||
        sub.consumerId !== tx.consumerId ||
        sub.unpinTxId !== tx.transactionId ||
        sub.state !== tx.finalState ||
        sub.entitled !== false ||
        !tomb ||
        tomb.subscriptionId !== tx.subscriptionId ||
        tomb.consumerId !== sub.consumerId ||
        tomb.regSeq !== sub.regSeq ||
        tomb.transactionId !== tx.transactionId ||
        tomb.finalState !== tx.finalState
      ) {
        throw new Error(`Corrupt subscriptions.json: unpinTransaction ${tx.transactionId} fails subscription/tombstone correspondence; failing closed.`);
      }
    }
    subscriptionsState = raw;
  }

  function loadConsumers() {
    if (!fs.existsSync(consumersPath)) {
      consumers = {};
      return;
    }
    const raw = JSON.parse(fs.readFileSync(consumersPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Corrupt consumers.json: expected object.');
    }
    for (const [id, rec] of Object.entries(raw)) {
      if (!rec || typeof rec !== 'object' || rec.consumerId !== id || !Number.isInteger(rec.lastAckedSeq) || rec.lastAckedSeq < 0 || typeof rec.entitled !== 'boolean') {
        throw new Error(`Corrupt consumers.json record for ${id}.`);
      }
    }
    consumers = raw;
  }

  function loadPolicy() {
    if (!fs.existsSync(policyPath)) {
      policyState = {
        schemaVersion: 1,
        petEnabled: true,
        updatedAt: null,
        updatedBy: null,
        browserExtensionEnabled: true,
        extensionUpdatedAt: null,
        extensionUpdatedBy: null,
      };
      return;
    }
    const raw = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      raw.schemaVersion !== 1 ||
      typeof raw.petEnabled !== 'boolean' ||
      (raw.updatedAt !== null && typeof raw.updatedAt !== 'string') ||
      (raw.updatedBy !== null && typeof raw.updatedBy !== 'string') ||
      (raw.browserExtensionEnabled !== undefined && typeof raw.browserExtensionEnabled !== 'boolean') ||
      (raw.extensionUpdatedAt !== undefined && raw.extensionUpdatedAt !== null && typeof raw.extensionUpdatedAt !== 'string') ||
      (raw.extensionUpdatedBy !== undefined && raw.extensionUpdatedBy !== null && typeof raw.extensionUpdatedBy !== 'string')
    ) {
      throw new Error('Corrupt policy.json: invalid policy structure.');
    }
    policyState = {
      schemaVersion: 1,
      petEnabled: raw.petEnabled,
      updatedAt: raw.updatedAt,
      updatedBy: raw.updatedBy,
      browserExtensionEnabled: raw.browserExtensionEnabled !== undefined ? raw.browserExtensionEnabled : true,
      extensionUpdatedAt: raw.extensionUpdatedAt !== undefined ? raw.extensionUpdatedAt : null,
      extensionUpdatedBy: raw.extensionUpdatedBy !== undefined ? raw.extensionUpdatedBy : null,
    };
  }

  function loadAndRecover() {
    const hasTasksFile = fs.existsSync(tasksPath);
    const hasTaskTmps = fs.existsSync(stateDir) && fs.readdirSync(stateDir).some((n) => /^\.tasks\.\d+\.[0-9a-f]+\.tmp$/i.test(n));
    const hasSubTmps = fs.existsSync(stateDir) && fs.readdirSync(stateDir).some((n) => /^\.subscriptions\.\d+\.[0-9a-f]+\.tmp$/i.test(n));

    if (!hasTasksFile) {
      if (hasTaskTmps || hasSubTmps || fs.existsSync(consumersPath) || fs.existsSync(subscriptionsPath)) {
        throw new Error('Missing authoritative tasks.json while state artifacts exist; failing closed.');
      }
      persist({ paused: false, lastCommittedSeq: 0, oldestAvailableSeq: 1, tasks: [], events: [], ownerAttention: [] });
      loadPolicy();
      return;
    }

    cleanupOrphanTmps();
    const raw = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.tasks)) {
      throw new Error('Corrupt tasks.json: invalid root structure.');
    }

    let state;
    let migratedFromV1 = false;
    if (raw.schemaVersion === undefined) {
      migratedFromV1 = true;
      state = {
        paused: Boolean(raw.paused),
        lastCommittedSeq: 0,
        oldestAvailableSeq: 1,
        tasks: raw.tasks,
        events: [],
        ownerAttention: [],
      };
    } else if (raw.schemaVersion === ENVELOPE_SCHEMA_VERSION) {
      if (!Number.isInteger(raw.lastCommittedSeq) || raw.lastCommittedSeq < 0) {
        throw new Error('Corrupt tasks.json v2: invalid lastCommittedSeq.');
      }
      if (!Number.isInteger(raw.oldestAvailableSeq) || raw.oldestAvailableSeq < 1) {
        throw new Error('Corrupt tasks.json v2: invalid oldestAvailableSeq.');
      }
      if (!Array.isArray(raw.events) || !Array.isArray(raw.ownerAttention)) {
        throw new Error('Corrupt tasks.json v2: events and ownerAttention must be arrays.');
      }
      if (raw.events.length === 0) {
        if (raw.oldestAvailableSeq !== raw.lastCommittedSeq + 1) {
          throw new Error('Corrupt tasks.json v2: empty events requires oldestAvailableSeq === lastCommittedSeq + 1.');
        }
      } else {
        if (raw.events[0].seq !== raw.oldestAvailableSeq || raw.events[raw.events.length - 1].seq !== raw.lastCommittedSeq) {
          throw new Error('Corrupt tasks.json v2: sequence watermark mismatch.');
        }
        for (let i = 0; i < raw.events.length; i++) {
          validateEvent(raw.events[i]);
          if (raw.events[i].seq !== raw.oldestAvailableSeq + i) {
            throw new Error(`Corrupt tasks.json v2: internal sequence gap at index ${i}.`);
          }
        }
      }
      validateAttentionConsistency(raw.events, raw.ownerAttention);
      state = {
        paused: Boolean(raw.paused),
        lastCommittedSeq: raw.lastCommittedSeq,
        oldestAvailableSeq: raw.oldestAvailableSeq,
        tasks: raw.tasks,
        events: raw.events,
        ownerAttention: raw.ownerAttention,
      };
    } else {
      throw new Error(`Unsupported tasks.json schemaVersion: ${raw.schemaVersion}`);
    }

    const nowIso = new Date().toISOString();
    let changed = migratedFromV1;
    const nextTasks = [];
    for (const task of state.tasks) {
      if (task.state === STATES.RUNNING || task.state === STATES.CANCELLING) {
        const updatedTask = {
          ...task,
          state: STATES.INTERRUPTED,
          leaseExpiresAt: null,
          updatedAt: nowIso,
          interruptedReason: 'broker_restart',
        };
        nextTasks.push(updatedTask);
        ({ state } = resolveTaskAttentionInState(state, task.id, task.executionGen, nowIso, 'system', 'broker_restart'));
        state = appendEvent(state, {
          eventKind: 'task',
          eventType: 'task.interrupted',
          taskId: task.id,
          executionGen: task.executionGen,
          timestamp: nowIso,
          attentionAction: 'open',
          stateAtEmit: STATES.INTERRUPTED,
          severity: 'warning',
          requiresOwnerAction: true,
          payload: { state: STATES.INTERRUPTED, previousState: task.state, interruptedReason: 'broker_restart' },
        });
        changed = true;
      } else {
        nextTasks.push(task);
      }
    }
    state = { ...state, tasks: nextTasks };
    lastCommittedSeq = state.lastCommittedSeq;
    loadConsumers();
    loadSubscriptions(hasSubTmps);
    loadPolicy();

    if (changed) {
      commitEnvelope(state);
      writeLog('recover', migratedFromV1 ? 'migrated_v1_to_v2_and_reconciled' : 'reconciled_running_tasks_to_interrupted');
    } else {
      paused = state.paused;
      lastCommittedSeq = state.lastCommittedSeq;
      oldestAvailableSeq = state.oldestAvailableSeq;
      tasks = state.tasks;
      events = state.events;
      ownerAttention = state.ownerAttention;
    }
    recoverPendingUnpinTransactions();
    sweepExpiredSubscriptions();
  }

  function sweepExpiredSubscriptions(nowMs = nowFn()) {
    const nowIso = new Date(nowMs).toISOString();
    let changed = false;
    const nextSubs = { ...subscriptionsState.subscriptions };
    for (const [id, sub] of Object.entries(nextSubs)) {
      if (!sub) continue;
      if (
        sub.state === SUBSCRIPTION_STATES.PENDING_VERIFICATION &&
        typeof sub.verificationDeadlineAt === 'string' &&
        nowMs >= Date.parse(sub.verificationDeadlineAt)
      ) {
        const { verificationChallenge, ...rest } = sub;
        nextSubs[id] = {
          ...rest,
          state: SUBSCRIPTION_STATES.VERIFICATION_FAILED,
          entitled: false,
          verificationFailedAt: nowIso,
          verificationError: 'VERIFICATION_TIMEOUT',
          updatedAt: nowIso,
        };
        changed = true;
      } else if (
        (sub.state === SUBSCRIPTION_STATES.ACTIVE || sub.state === SUBSCRIPTION_STATES.OFFLINE) &&
        typeof sub.expiresAt === 'string' &&
        nowMs >= Date.parse(sub.expiresAt)
      ) {
        nextSubs[id] = {
          ...sub,
          state: SUBSCRIPTION_STATES.EXPIRED,
          entitled: false,
          expiredAt: nowIso,
          updatedAt: nowIso,
        };
        changed = true;
      }
    }
    if (changed) {
      const nextSubState = { ...subscriptionsState, subscriptions: nextSubs };
      persistSubscriptions(nextSubState);
      subscriptionsState = nextSubState;
    }
    return changed;
  }

  function expireStaleLeases(now = Date.now()) {
    let state = currentSnapshot();
    let changed = false;
    const expiredLogs = [];
    const nowIso = new Date(now).toISOString();
    const nextTasks = [];

    for (const task of state.tasks) {
      if (
        (task.state === STATES.RUNNING || task.state === STATES.CANCELLING) &&
        Number.isFinite(task.leaseExpiresAt) &&
        task.leaseExpiresAt <= now
      ) {
        changed = true;
        expiredLogs.push(`taskId=${task.id} gen=${task.executionGen}`);
        nextTasks.push({
          ...task,
          state: STATES.INTERRUPTED,
          leaseExpiresAt: null,
          updatedAt: nowIso,
          interruptedReason: 'lease_expired',
        });
        ({ state } = resolveTaskAttentionInState(state, task.id, task.executionGen, nowIso, 'system', 'lease_expired'));
        state = appendEvent(state, {
          eventKind: 'task',
          eventType: 'task.interrupted',
          taskId: task.id,
          executionGen: task.executionGen,
          timestamp: nowIso,
          attentionAction: 'open',
          stateAtEmit: STATES.INTERRUPTED,
          severity: 'warning',
          requiresOwnerAction: true,
          payload: { state: STATES.INTERRUPTED, previousState: task.state, interruptedReason: 'lease_expired' },
        });
      } else {
        nextTasks.push(task);
      }
    }

    if (changed) {
      commitEnvelope({ ...state, tasks: nextTasks });
      for (const detail of expiredLogs) {
        writeLog('lease_expired', detail);
      }
    }
  }

  function pruneTerminal(now = Date.now()) {
    const cutoff = now - RETENTION_MS;
    const candidateTasks = tasks.filter((t) => !(TERMINAL_STATES.has(t.state) && Date.parse(t.updatedAt) < cutoff));
    while (candidateTasks.length >= MAX_TASKS) {
      const idx = candidateTasks.findIndex((t) => TERMINAL_STATES.has(t.state));
      if (idx === -1) break;
      candidateTasks.splice(idx, 1);
    }
    if (candidateTasks.length !== tasks.length) {
      commitEnvelope({ ...currentSnapshot(), tasks: candidateTasks });
    }
  }

  function createTask(input) {
    expireStaleLeases();
    pruneTerminal();

    if (!input || typeof input !== 'object') throw new StoreError(400, 'Invalid task payload.');
    if (input.mode === 'DISCUSS') throw new StoreError(400, 'DISCUSS messages cannot create executable tasks.');
    if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey.trim()) {
      throw new StoreError(400, 'idempotencyKey is required.');
    }

    const dup = tasks.find((t) => t.idempotencyKey === input.idempotencyKey.trim());
    if (dup) throw new StoreError(409, `Duplicate idempotencyKey (existing taskId=${dup.id}).`);

    if (tasks.length >= MAX_TASKS) {
      throw new StoreError(429, 'Task queue capacity reached (50 non-terminal tasks).');
    }

    const nowIso = new Date().toISOString();
    const summary = typeof input.summary === 'string' ? input.summary.slice(0, 4096) : '';
    const task = {
      id: `tsk-${crypto.randomBytes(6).toString('hex')}`,
      idempotencyKey: input.idempotencyKey.trim(),
      requestId: typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : null,
      state: STATES.AWAITING_APPROVAL,
      executionGen: 0,
      leaseExpiresAt: null,
      cancelAckAt: null,
      summary,
      resultSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (Buffer.byteLength(JSON.stringify(task), 'utf8') > MAX_TASK_BYTES) {
      throw new StoreError(413, 'Task metadata exceeds 8 KB limit.');
    }

    let nextState = { ...currentSnapshot(), tasks: [...tasks, task] };
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.created',
      taskId: task.id,
      executionGen: 0,
      timestamp: nowIso,
      attentionAction: 'open',
      stateAtEmit: STATES.AWAITING_APPROVAL,
      correlationId: task.requestId,
      severity: 'action_required',
      requiresOwnerAction: true,
      payload: { state: STATES.AWAITING_APPROVAL },
    });

    const projectedLogBytes = Buffer.byteLength(`${nowIso} task_created taskId=${task.id} state=${task.state}\n`, 'utf8');
    const projectedEnvelope = buildEnvelope(pruneEventsAndAttention(nextState, Date.now(), true));
    const projectedTmpBytes = Buffer.byteLength(JSON.stringify(projectedEnvelope, null, 2) + '\n', 'utf8');
    if (dirSizeBytes(stateDir) + projectedTmpBytes + projectedLogBytes > MAX_STATE_BYTES) {
      throw new StoreError(429, 'State directory quota exceeded (1 MB).');
    }

    commitEnvelope(nextState);
    writeLog('task_created', `taskId=${task.id} state=${task.state}`);
    return task;
  }

  function findTask(id) {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new StoreError(404, 'Task not found.');
    return task;
  }

  function approveTask(id) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state === STATES.QUEUED) return task;
    if (task.state !== STATES.AWAITING_APPROVAL && task.state !== STATES.INTERRUPTED) {
      throw new StoreError(409, `Cannot approve task in state ${task.state}.`);
    }
    const nowIso = new Date().toISOString();
    const prevState = task.state;
    const candidateTask = {
      ...task,
      state: STATES.QUEUED,
      cancelAckAt: null,
      interruptedReason: undefined,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const resolvedId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, task.executionGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.approved',
      taskId: task.id,
      executionGen: task.executionGen,
      timestamp: nowIso,
      attentionAction: resolvedId ? 'resolve' : 'none',
      attentionId: resolvedId,
      resolvedBy: 'owner',
      resolutionReason: 'task_approved',
      severity: 'info',
      payload: { state: STATES.QUEUED, previousState: prevState },
    });
    commitEnvelope(nextState);
    writeLog('task_approved', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function abortTask(id, targetState = STATES.FAILED) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.AWAITING_APPROVAL && task.state !== STATES.INTERRUPTED) {
      throw new StoreError(409, `Cannot abort task in state ${task.state}.`);
    }
    const nowIso = new Date().toISOString();
    const prevState = task.state;
    const finalState = targetState === STATES.CANCELLED ? STATES.CANCELLED : STATES.FAILED;
    const candidateTask = {
      ...task,
      state: finalState,
      leaseExpiresAt: null,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    if (finalState === STATES.FAILED) {
      ({ state: nextState } = resolveTaskAttentionInState(nextState, task.id, task.executionGen, nowIso, 'owner', 'task_aborted_failed'));
      nextState = appendEvent(nextState, {
        eventKind: 'task',
        eventType: 'task.failed',
        taskId: task.id,
        executionGen: task.executionGen,
        timestamp: nowIso,
        attentionAction: 'open',
        stateAtEmit: STATES.FAILED,
        severity: 'error',
        requiresOwnerAction: true,
        payload: { state: STATES.FAILED, previousState: prevState },
      });
    } else {
      const resolvedId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, task.executionGen);
      nextState = appendEvent(nextState, {
        eventKind: 'task',
        eventType: 'task.aborted',
        taskId: task.id,
        executionGen: task.executionGen,
        timestamp: nowIso,
        attentionAction: resolvedId ? 'resolve' : 'none',
        attentionId: resolvedId,
        resolvedBy: 'owner',
        resolutionReason: 'task_aborted',
        severity: 'warning',
        payload: { state: STATES.CANCELLED, previousState: prevState },
      });
    }
    commitEnvelope(nextState);
    writeLog('task_aborted', `taskId=${candidateTask.id} state=${candidateTask.state}`);
    return candidateTask;
  }

  function pullNextTask() {
    expireStaleLeases();
    if (paused) return null;
    const idx = tasks.findIndex((t) => t.state === STATES.QUEUED);
    if (idx === -1) return null;

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const task = tasks[idx];
    const candidateTask = {
      ...task,
      state: STATES.RUNNING,
      executionGen: task.executionGen + 1,
      leaseExpiresAt: now + leaseMs,
      cancelAckAt: null,
      updatedAt: nowIso,
    };
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.started',
      taskId: candidateTask.id,
      executionGen: candidateTask.executionGen,
      timestamp: nowIso,
      attentionAction: 'open',
      stateAtEmit: STATES.RUNNING,
      severity: 'info',
      payload: { state: STATES.RUNNING, previousState: STATES.QUEUED },
    });
    commitEnvelope(nextState);
    writeLog('task_pulled', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function heartbeat(id, executionGen) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.RUNNING || task.executionGen !== executionGen) {
      throw new StoreError(409, `Stale or invalid heartbeat (state=${task.state}, gen=${task.executionGen}).`);
    }
    const now = Date.now();
    const candidateTask = {
      ...task,
      leaseExpiresAt: now + leaseMs,
      updatedAt: new Date(now).toISOString(),
    };
    const idx = tasks.indexOf(task);
    commitEnvelope({ ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) });
    return candidateTask;
  }

  function reportResult(id, executionGen, resultSummary) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.RUNNING || task.executionGen !== executionGen) {
      throw new StoreError(409, `Rejected result (state=${task.state}, expectedGen=${task.executionGen}).`);
    }
    const nowIso = new Date().toISOString();
    const candidateTask = {
      ...task,
      state: STATES.COMPLETED,
      leaseExpiresAt: null,
      resultSummary: typeof resultSummary === 'string' ? resultSummary.slice(0, 4096) : '',
      updatedAt: nowIso,
    };
    if (Buffer.byteLength(JSON.stringify(candidateTask), 'utf8') > MAX_TASK_BYTES) {
      throw new StoreError(413, 'Task metadata exceeds 8 KB limit.');
    }
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const resolvedId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, executionGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.completed',
      taskId: task.id,
      executionGen,
      timestamp: nowIso,
      attentionAction: resolvedId ? 'resolve' : 'none',
      attentionId: resolvedId,
      resolvedBy: 'worker',
      resolutionReason: 'task_completed',
      severity: 'success',
      payload: { state: STATES.COMPLETED, previousState: STATES.RUNNING },
    });
    commitEnvelope(nextState);
    writeLog('task_completed', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function failTask(id, executionGen, reason, options = {}) {
    if (!Number.isInteger(executionGen) || executionGen < 1) {
      throw new StoreError(400, 'executionGen must be a positive integer.');
    }
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new StoreError(400, 'reason must be a non-empty string.');
    }
    const trimmedReason = reason.trim();
    if (Buffer.byteLength(trimmedReason, 'utf8') > MAX_FAILURE_REASON_BYTES) {
      throw new StoreError(413, `Failure reason exceeds ${MAX_FAILURE_REASON_BYTES} byte limit.`);
    }
    const reportedBy = options && (options.reportedBy === 'worker' || options.reportedBy === 'owner')
      ? options.reportedBy
      : 'worker';
    let errorCode;
    if (options && options.errorCode !== undefined) {
      if (typeof options.errorCode !== 'string' || !options.errorCode.trim()) {
        throw new StoreError(400, 'errorCode must be a non-empty string when provided.');
      }
      errorCode = options.errorCode.trim();
      if (Buffer.byteLength(errorCode, 'utf8') > MAX_FAILURE_ERROR_CODE_BYTES) {
        throw new StoreError(413, `errorCode exceeds ${MAX_FAILURE_ERROR_CODE_BYTES} byte limit.`);
      }
      if (!/^[A-Za-z0-9_.:-]+$/.test(errorCode)) {
        throw new StoreError(400, 'errorCode contains invalid characters.');
      }
    }
    let exitCode;
    if (options && options.exitCode !== undefined) {
      if (!Number.isInteger(options.exitCode)) {
        throw new StoreError(400, 'exitCode must be an integer when provided.');
      }
      exitCode = options.exitCode;
    }

    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.RUNNING || task.executionGen !== executionGen) {
      throw new StoreError(409, `Rejected failure report (state=${task.state}, expectedGen=${task.executionGen}).`);
    }

    const nowIso = new Date().toISOString();
    const failureDetails = {
      taskId: task.id,
      executionGen,
      reportedBy,
      reportedAt: nowIso,
      reason: trimmedReason,
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
      processTerminationVerified: false,
    };
    const candidateTask = {
      ...task,
      state: STATES.FAILED,
      leaseExpiresAt: null,
      failureDetails,
      updatedAt: nowIso,
    };
    if (Buffer.byteLength(JSON.stringify(candidateTask), 'utf8') > MAX_TASK_BYTES) {
      throw new StoreError(413, 'Task metadata exceeds 8 KB limit.');
    }

    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    ({ state: nextState } = resolveTaskAttentionInState(nextState, task.id, executionGen, nowIso, reportedBy, 'task_execution_failed'));
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.failed',
      taskId: task.id,
      executionGen,
      timestamp: nowIso,
      attentionAction: 'open',
      stateAtEmit: STATES.FAILED,
      severity: 'error',
      requiresOwnerAction: true,
      payload: {
        state: STATES.FAILED,
        previousState: STATES.RUNNING,
        reportedBy,
        reason: trimmedReason,
        ...(errorCode !== undefined ? { errorCode } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
      },
    });
    commitEnvelope(nextState);
    writeLog('task_failed', `taskId=${candidateTask.id} gen=${candidateTask.executionGen} by=${reportedBy}`);
    return candidateTask;
  }

  function requestCancel(id) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state === STATES.CANCELLING) return task;
    if (task.state !== STATES.RUNNING) {
      throw new StoreError(409, `Cannot request cancel in state ${task.state}.`);
    }
    const nowIso = new Date().toISOString();
    const candidateTask = {
      ...task,
      state: STATES.CANCELLING,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const existingId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, task.executionGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.cancel_requested',
      taskId: task.id,
      executionGen: task.executionGen,
      timestamp: nowIso,
      attentionAction: existingId ? 'relate' : 'open',
      attentionId: existingId,
      stateAtEmit: STATES.CANCELLING,
      severity: 'warning',
      payload: { state: STATES.CANCELLING, previousState: STATES.RUNNING },
    });
    commitEnvelope(nextState);
    writeLog('cancel_requested', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function ackCancel(id, executionGen) {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.CANCELLING || task.executionGen !== executionGen) {
      throw new StoreError(409, `Cannot ack cancel (state=${task.state}, expectedGen=${task.executionGen}).`);
    }
    if (task.cancelAckAt !== null && task.cancelAckAt !== undefined) {
      return task;
    }
    const nowIso = new Date().toISOString();
    const candidateTask = {
      ...task,
      cancelAckAt: nowIso,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const existingId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, executionGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.cancel_acked',
      taskId: task.id,
      executionGen,
      timestamp: nowIso,
      attentionAction: existingId ? 'relate' : 'none',
      attentionId: existingId,
      severity: 'info',
      payload: { state: STATES.CANCELLING },
    });
    commitEnvelope(nextState);
    writeLog('cancel_acked', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function confirmCancel(id, expectedGen, verifierResult) {
    expireStaleLeases();
    const task = findTask(id);

    if (task.state !== STATES.CANCELLING) {
      throw new StoreError(409, `Cannot confirm cancel in state ${task.state}.`);
    }
    if (task.executionGen !== expectedGen) {
      throw new StoreError(409, `Stale executionGen ${expectedGen} (current=${task.executionGen}).`);
    }
    if (!verifierResult || typeof verifierResult !== 'object' || verifierResult.verified !== true || verifierResult.active !== false) {
      throw new StoreError(409, 'Independent termination verifier did not confirm execution stopped.');
    }
    if (verifierResult.taskId !== task.id || verifierResult.executionGen !== task.executionGen) {
      throw new StoreError(409, 'Verifier result does not match current taskId/executionGen.');
    }
    if (task.requestId && verifierResult.requestId !== task.requestId) {
      throw new StoreError(409, 'Verifier result requestId mismatch.');
    }

    const nowIso = new Date().toISOString();
    const candidateTask = {
      ...task,
      state: STATES.CANCELLED,
      leaseExpiresAt: null,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const resolvedId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, expectedGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.cancelled',
      taskId: task.id,
      executionGen: expectedGen,
      timestamp: nowIso,
      attentionAction: resolvedId ? 'resolve' : 'none',
      attentionId: resolvedId,
      resolvedBy: 'verifier',
      resolutionReason: 'cancel_confirmed',
      severity: 'info',
      payload: { state: STATES.CANCELLED, previousState: STATES.CANCELLING },
    });
    commitEnvelope(nextState);
    writeLog('cancel_confirmed', `taskId=${candidateTask.id} gen=${candidateTask.executionGen}`);
    return candidateTask;
  }

  function getPetPolicy() {
    return {
      petEnabled: policyState.petEnabled === true,
      updatedAt: policyState.updatedAt,
      updatedBy: policyState.updatedBy,
    };
  }

  function isPetEnabled() {
    return policyState.petEnabled === true;
  }

  function setPetPolicy(enabled, updatedBy = 'owner') {
    if (typeof enabled !== 'boolean') {
      throw new StoreError(400, 'enabled must be a boolean.');
    }
    const actor = typeof updatedBy === 'string' && updatedBy.trim() ? updatedBy.trim() : 'owner';
    const nowIso = new Date().toISOString();
    const nextPolicy = {
      ...policyState,
      schemaVersion: 1,
      petEnabled: enabled,
      updatedAt: nowIso,
      updatedBy: actor,
    };
    persistPolicy(nextPolicy);
    policyState = nextPolicy;
    writeLog('pet_policy_set', `enabled=${enabled} by=${actor}`);
    try {
      const nextState = appendEvent(currentSnapshot(), {
        eventKind: 'non_task',
        eventType: enabled ? 'pet.policy_enabled' : 'pet.policy_disabled',
        objectId: 'pet',
        timestamp: nowIso,
        attentionAction: 'none',
        severity: enabled ? 'info' : 'warn',
        payload: { petEnabled: enabled, updatedBy: actor },
      });
      commitEnvelope(nextState);
    } catch {}
    return getPetPolicy();
  }

  function getExtensionPolicy() {
    return {
      browserExtensionEnabled: policyState.browserExtensionEnabled === true,
      updatedAt: policyState.extensionUpdatedAt ?? null,
      updatedBy: policyState.extensionUpdatedBy ?? null,
    };
  }

  function isExtensionEnabled() {
    return policyState.browserExtensionEnabled === true;
  }

  function setExtensionPolicy(enabled, updatedBy = 'owner') {
    if (typeof enabled !== 'boolean') {
      throw new StoreError(400, 'enabled must be a boolean.');
    }
    const actor = typeof updatedBy === 'string' && updatedBy.trim() ? updatedBy.trim() : 'owner';
    const nowIso = new Date().toISOString();
    const nextPolicy = {
      ...policyState,
      schemaVersion: 1,
      browserExtensionEnabled: enabled,
      extensionUpdatedAt: nowIso,
      extensionUpdatedBy: actor,
    };
    persistPolicy(nextPolicy);
    policyState = nextPolicy;
    writeLog('extension_policy_set', `enabled=${enabled} by=${actor}`);
    try {
      const nextState = appendEvent(currentSnapshot(), {
        eventKind: 'non_task',
        eventType: enabled ? 'extension.policy_enabled' : 'extension.policy_disabled',
        objectId: 'extension',
        timestamp: nowIso,
        attentionAction: 'none',
        severity: enabled ? 'info' : 'warn',
        payload: { browserExtensionEnabled: enabled, updatedBy: actor },
      });
      commitEnvelope(nextState);
    } catch {}
    return getExtensionPolicy();
  }

  function getFeaturePolicies() {
    return {
      petEnabled: policyState.petEnabled === true,
      browserExtensionEnabled: policyState.browserExtensionEnabled === true,
      petUpdatedAt: policyState.updatedAt ?? null,
      extensionUpdatedAt: policyState.extensionUpdatedAt ?? null,
    };
  }

  function setPaused(value) {
    const nextPaused = Boolean(value);
    const nowIso = new Date().toISOString();
    let nextState = { ...currentSnapshot(), paused: nextPaused };
    nextState = appendEvent(nextState, {
      eventKind: 'non_task',
      eventType: nextPaused ? 'broker.paused' : 'broker.resumed',
      objectId: 'broker',
      timestamp: nowIso,
      attentionAction: 'none',
      severity: 'info',
      payload: { paused: nextPaused },
    });
    commitEnvelope(nextState);
    writeLog('pause_set', `paused=${paused}`);
    return paused;
  }

  function getState(id) {
    expireStaleLeases();
    if (id) return findTask(id);
    return {
      paused,
      count: tasks.length,
      tasks: tasks.map((t) => ({ id: t.id, state: t.state, executionGen: t.executionGen })),
    };
  }

  function getEventFoundationSnapshot() {
    return {
      schemaVersion: ENVELOPE_SCHEMA_VERSION,
      lastCommittedSeq,
      oldestAvailableSeq,
      events: [...events],
      ownerAttention: [...ownerAttention],
      eventFoundationBytes: computeEventFoundationBytes(buildEnvelope(currentSnapshot())),
    };
  }

  function validateConsumerId(consumerId) {
    if (typeof consumerId !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(consumerId)) {
      throw new StoreError(400, 'Invalid consumerId.');
    }
  }

  function registerConsumer(consumerId, initialSeq = lastCommittedSeq) {
    validateConsumerId(consumerId);
    if (consumers[consumerId]) return consumers[consumerId];
    if (!Number.isInteger(initialSeq) || initialSeq < 0 || initialSeq > lastCommittedSeq) {
      throw new StoreError(409, 'INVALID_CONSUMER_BASELINE');
    }
    const nextConsumers = {
      ...consumers,
      [consumerId]: {
        consumerId,
        entitled: true,
        state: 'ACTIVE',
        lastAckedSeq: initialSeq,
        updatedAt: new Date().toISOString(),
      },
    };
    persistConsumers(nextConsumers);
    consumers = nextConsumers;
    writeLog('consumer_registered', `consumerId=${consumerId} baseline=${initialSeq}`);
    return consumers[consumerId];
  }

  function getEvents(sinceSeq = 0, limit = 100) {
    if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
      throw new StoreError(400, 'sinceSeq must be a non-negative integer.');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new StoreError(400, 'limit must be an integer between 1 and 500.');
    }
    if (sinceSeq < oldestAvailableSeq - 1) {
      lastIssuedSnapshotSeq = lastCommittedSeq;
      return {
        resyncRequired: true,
        reason: 'CURSOR_EXPIRED',
        oldestAvailableSeq,
        highWatermarkSeq: lastCommittedSeq,
        snapshot: {
          snapshotSeq: lastCommittedSeq,
          paused,
          tasks: tasks.map((t) => ({ ...t })),
        },
      };
    }
    const slice = events.filter((e) => e.seq > sinceSeq).slice(0, limit);
    return {
      resyncRequired: false,
      oldestAvailableSeq,
      highWatermarkSeq: lastCommittedSeq,
      events: slice,
    };
  }

  function ackConsumer(consumerId, ackSeq, expectedPrevSeq) {
    validateConsumerId(consumerId);
    if (!Number.isInteger(ackSeq) || ackSeq < 0) {
      throw new StoreError(400, 'ackSeq must be a non-negative integer.');
    }
    if (expectedPrevSeq !== undefined && (!Number.isInteger(expectedPrevSeq) || expectedPrevSeq < 0)) {
      throw new StoreError(400, 'expectedPrevSeq must be a non-negative integer.');
    }
    const existing = consumers[consumerId];
    const prev = existing ? existing.lastAckedSeq : 0;
    if (prev < oldestAvailableSeq - 1) {
      throw new StoreError(410, 'CURSOR_EXPIRED');
    }
    if (ackSeq <= prev) {
      return {
        duplicate: true,
        consumer: existing || { consumerId, entitled: true, state: 'ACTIVE', lastAckedSeq: 0 },
      };
    }
    if (ackSeq > lastCommittedSeq) {
      throw new StoreError(409, 'INVALID_ACK_SEQ');
    }
    if (expectedPrevSeq !== undefined && expectedPrevSeq !== prev) {
      throw new StoreError(409, 'ACK_SEQUENCE_GAP');
    }
    if (ackSeq !== prev + 1) {
      throw new StoreError(409, 'ACK_SEQUENCE_GAP');
    }
    const nowIso = new Date().toISOString();
    const nextConsumers = {
      ...consumers,
      [consumerId]: {
        consumerId,
        entitled: existing ? existing.entitled : true,
        state: existing ? existing.state : 'ACTIVE',
        lastAckedSeq: ackSeq,
        updatedAt: nowIso,
      },
    };
    persistConsumers(nextConsumers);
    consumers = nextConsumers;
    return { duplicate: false, consumer: consumers[consumerId] };
  }

  function resyncConsumer(consumerId, snapshotSeq) {
    validateConsumerId(consumerId);
    if (!Number.isInteger(snapshotSeq) || snapshotSeq < 0) {
      throw new StoreError(400, 'snapshotSeq must be a non-negative integer.');
    }
    const existing = consumers[consumerId];
    if (existing && snapshotSeq < existing.lastAckedSeq) {
      throw new StoreError(409, 'RESYNC_REWIND_FORBIDDEN');
    }
    if (existing && snapshotSeq === existing.lastAckedSeq) {
      return { duplicate: true, consumer: existing };
    }
    if (snapshotSeq !== lastCommittedSeq || lastIssuedSnapshotSeq !== snapshotSeq) {
      throw new StoreError(409, 'INVALID_RESYNC_SEQ');
    }
    const nowIso = new Date().toISOString();
    const nextConsumers = {
      ...consumers,
      [consumerId]: {
        consumerId,
        entitled: existing ? existing.entitled : true,
        state: existing ? existing.state : 'ACTIVE',
        lastAckedSeq: snapshotSeq,
        updatedAt: nowIso,
      },
    };
    persistConsumers(nextConsumers);
    consumers = nextConsumers;
    writeLog('consumer_resynced', `consumerId=${consumerId} snapshotSeq=${snapshotSeq}`);
    return { duplicate: false, consumer: consumers[consumerId] };
  }

  function ackFailure(id, executionGen, ownerActorId = 'owner', reason = 'owner_acknowledged_failure') {
    expireStaleLeases();
    const task = findTask(id);
    if (task.state !== STATES.FAILED) {
      throw new StoreError(409, `Cannot ack failure in state ${task.state}.`);
    }
    if (!Number.isInteger(executionGen) || task.executionGen !== executionGen) {
      throw new StoreError(409, `Stale or invalid executionGen ${executionGen} (current=${task.executionGen}).`);
    }
    if (task.failureAudit && task.failureAudit.executionGen === executionGen) {
      return { duplicate: true, task, audit: task.failureAudit };
    }

    const nowIso = new Date().toISOString();
    const safeReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 256) : 'owner_acknowledged_failure';
    const audit = {
      taskId: task.id,
      executionGen,
      ownerActorId,
      acknowledgedAt: nowIso,
      reason: safeReason,
    };
    const candidateTask = {
      ...task,
      failureAudit: audit,
      updatedAt: nowIso,
    };
    const idx = tasks.indexOf(task);
    let nextState = { ...currentSnapshot(), tasks: tasks.map((t, i) => (i === idx ? candidateTask : t)) };
    const resolvedId = findOpenTaskAttentionId(nextState.ownerAttention, task.id, executionGen);
    nextState = appendEvent(nextState, {
      eventKind: 'task',
      eventType: 'task.failure_acknowledged',
      taskId: task.id,
      executionGen,
      timestamp: nowIso,
      attentionAction: resolvedId ? 'resolve' : 'none',
      attentionId: resolvedId,
      resolvedBy: ownerActorId,
      resolutionReason: safeReason,
      severity: 'info',
      payload: { state: STATES.FAILED, ownerActorId },
    });
    commitEnvelope(nextState);
    writeLog('failure_acknowledged', `taskId=${candidateTask.id} gen=${executionGen} actor=${ownerActorId}`);
    return { duplicate: false, task: candidateTask, audit };
  }

  function redactSubscription(sub) {
    const { secret, verificationChallenge, ...safe } = sub;
    return { ...safe, hasSecret: Boolean(secret) };
  }

  function validateAndNormalizeCallbackUrl(rawInput) {
    if (typeof rawInput !== 'string' || !rawInput.trim()) {
      throw new StoreError(400, 'callbackUrl is required.', { rpcCode: -32602 });
    }
    const trimmed = rawInput.trim();
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_RAW_CALLBACK_URL_BYTES) {
      throw new StoreError(400, `callbackUrl exceeds raw ${MAX_RAW_CALLBACK_URL_BYTES} UTF-8 byte limit.`, { rpcCode: -32602 });
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new StoreError(400, 'Invalid callbackUrl.', { rpcCode: -32602 });
    }
    const allowLocalTest = options.allowLoopbackMockCallbacksForTest === true &&
      parsedUrl.protocol === 'http:' &&
      (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost');
    if (parsedUrl.protocol !== 'https:' && !allowLocalTest) {
      throw new StoreError(400, 'callbackUrl must use https://.', { rpcCode: -32602 });
    }
    const canonicalUrl = parsedUrl.toString();
    if (Buffer.byteLength(canonicalUrl, 'utf8') > MAX_CALLBACK_URL_BYTES) {
      throw new StoreError(400, `Canonical callbackUrl exceeds ${MAX_CALLBACK_URL_BYTES} UTF-8 byte limit.`, { rpcCode: -32602 });
    }
    return canonicalUrl;
  }

  function validateSubscriptionTtl(rawTtlMs) {
    if (rawTtlMs === undefined) {
      return DEFAULT_SUBSCRIPTION_TTL_MS;
    }
    if (!Number.isInteger(rawTtlMs) || rawTtlMs < MIN_SUBSCRIPTION_TTL_MS || rawTtlMs > MAX_SUBSCRIPTION_TTL_MS) {
      throw new StoreError(
        400,
        `ttlMs must be an integer between ${MIN_SUBSCRIPTION_TTL_MS} and ${MAX_SUBSCRIPTION_TTL_MS}.`,
        { rpcCode: -32602 }
      );
    }
    return rawTtlMs;
  }

  function pruneVerificationFailedBounded(subsMap) {
    const failed = Object.values(subsMap)
      .filter((s) => s && s.state === SUBSCRIPTION_STATES.VERIFICATION_FAILED)
      .sort((a, b) => (a.regSeq || 0) - (b.regSeq || 0));
    if (failed.length < MAX_ACTIVE_SUBSCRIPTIONS) return subsMap;
    const next = { ...subsMap };
    const toRemove = failed.length - (MAX_ACTIVE_SUBSCRIPTIONS - 1);
    for (let i = 0; i < toRemove; i++) {
      delete next[failed[i].subscriptionId];
    }
    return next;
  }

  function registerSubscription(input, regOpts = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new StoreError(400, 'Invalid subscription payload.', { rpcCode: -32602 });
    }
    const consumerId = typeof input.consumerId === 'string' ? input.consumerId.trim() : '';
    validateConsumerId(consumerId);
    if (RESERVED_PULL_CONSUMER_IDS.has(consumerId.toLowerCase())) {
      throw new StoreError(400, 'RESERVED_CONSUMER_ID', { rpcCode: -32602 });
    }

    sweepExpiredSubscriptions();

    if (subscriptionsState.unpinTransactions.some((tx) => tx && tx.consumerId === consumerId)) {
      throw new StoreError(409, 'UNPIN_RECOVERY_IN_PROGRESS');
    }
    for (const existing of Object.values(subscriptionsState.subscriptions)) {
      if (existing.consumerId === consumerId && OCCUPIED_SLOT_STATES.has(existing.state)) {
        throw new StoreError(409, `ACTIVE_SUBSCRIPTION_EXISTS (existing=${existing.subscriptionId})`);
      }
    }

    // Validate cursor BEFORE capacity / URL or creating any subscription (DEC-07)
    let baselineSeq = lastCommittedSeq;
    if (input.cursor !== undefined) {
      if (!Number.isInteger(input.cursor) || input.cursor < 0 || input.cursor > lastCommittedSeq) {
        throw new StoreError(400, 'INVALID_CURSOR', { rpcCode: -32602 });
      }
      if (input.cursor < oldestAvailableSeq - 1) {
        throw new StoreError(409, 'CURSOR_EXPIRED', {
          rpcCode: -32015,
          data: {
            reason: 'CURSOR_EXPIRED',
            oldestAvailableSeq,
            highWatermarkSeq: lastCommittedSeq,
          },
        });
      }
      baselineSeq = input.cursor;
    }

    const pendingVerification = regOpts.pendingVerification === true || input.pendingVerification === true;
    const hasTtl = pendingVerification || input.ttlMs !== undefined;
    const ttlMs = hasTtl ? validateSubscriptionTtl(input.ttlMs) : undefined;
    const refreshBefore = hasTtl ? computeRefreshBeforeMs(ttlMs) : undefined;
    const canonicalUrl = validateAndNormalizeCallbackUrl(input.callbackUrl);

    const secret = typeof input.secret === 'string' ? input.secret.trim() : '';
    if (!/^whsec_[A-Za-z0-9+/=_-]{16,128}$/.test(secret)) {
      throw new StoreError(400, 'secret must be a valid whsec_ signing secret.', { rpcCode: -32602 });
    }

    const occupiedCount = Object.values(subscriptionsState.subscriptions)
      .filter((s) => s && OCCUPIED_SLOT_STATES.has(s.state)).length;
    if (occupiedCount >= MAX_ACTIVE_SUBSCRIPTIONS) {
      throw new StoreError(429, 'SUBSCRIPTION_CAPACITY_REACHED');
    }

    const regSeq = subscriptionsState.lastSubscriptionSeq + 1;
    let subscriptionId;
    const usedIds = new Set([
      ...Object.keys(subscriptionsState.subscriptions),
      ...subscriptionsState.tombstones.map((t) => t.subscriptionId),
      ...subscriptionsState.unpinTransactions.map((t) => t.subscriptionId),
    ]);
    do {
      subscriptionId = `sub-${regSeq}-${crypto.randomBytes(8).toString('hex')}`;
    } while (usedIds.has(subscriptionId));

    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = hasTtl ? new Date(nowMs + ttlMs).toISOString() : null;
    const initialState = pendingVerification ? SUBSCRIPTION_STATES.PENDING_VERIFICATION : SUBSCRIPTION_STATES.ACTIVE;
    const sub = {
      subscriptionId,
      regSeq,
      consumerId,
      callbackUrl: canonicalUrl,
      secret,
      state: initialState,
      entitled: ENTITLED_STATES.has(initialState),
      baselineSeq,
      lastDeliveredSeq: baselineSeq,
      ...(hasTtl ? { ttlMs, refreshBefore, expiresAt } : {}),
      ...(pendingVerification
        ? {
            verificationDeadlineAt: new Date(nowMs + verificationTimeoutMs).toISOString(),
            verificationChallenge: crypto.randomBytes(24).toString('hex'),
          }
        : {}),
      offlineSince: null,
      expirationPendingAt: null,
      retryCount: 0,
      nextAttemptAt: null,
      deliveryHalted: false,
      deliveryHaltedReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const boundedSubs = pruneVerificationFailedBounded(subscriptionsState.subscriptions);
    const nextSubState = {
      ...subscriptionsState,
      lastSubscriptionSeq: regSeq,
      subscriptions: {
        ...boundedSubs,
        [subscriptionId]: sub,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    writeLog('subscription_registered', `subscriptionId=${subscriptionId} consumerId=${consumerId} baseline=${baselineSeq} state=${initialState}`);
    return redactSubscription(sub);
  }

  function subscribeMcpEvents(input) {
    return registerSubscription(input, { pendingVerification: true });
  }

  function completeSubscriptionVerification(subscriptionId) {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    if (sub.state !== SUBSCRIPTION_STATES.PENDING_VERIFICATION) {
      throw new StoreError(409, `INVALID_VERIFICATION_STATE (${sub.state})`);
    }
    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    if (typeof sub.verificationDeadlineAt === 'string' && nowMs >= Date.parse(sub.verificationDeadlineAt)) {
      return failSubscriptionVerification(subscriptionId, 'VERIFICATION_TIMEOUT');
    }
    const { verificationChallenge, ...rest } = sub;
    const updated = {
      ...rest,
      state: SUBSCRIPTION_STATES.ACTIVE,
      entitled: true,
      verifiedAt: nowIso,
      updatedAt: nowIso,
    };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    writeLog('subscription_verified', `subscriptionId=${subscriptionId}`);
    return redactSubscription(updated);
  }

  function failSubscriptionVerification(subscriptionId, reason = 'VERIFICATION_FAILED') {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    if (sub.state === SUBSCRIPTION_STATES.VERIFICATION_FAILED) {
      return redactSubscription(sub);
    }
    if (sub.state !== SUBSCRIPTION_STATES.PENDING_VERIFICATION) {
      throw new StoreError(409, `INVALID_VERIFICATION_STATE (${sub.state})`);
    }
    const nowIso = new Date(nowFn()).toISOString();
    const { verificationChallenge, ...rest } = sub;
    const updated = {
      ...rest,
      state: SUBSCRIPTION_STATES.VERIFICATION_FAILED,
      entitled: false,
      verificationFailedAt: nowIso,
      verificationError: String(reason || 'VERIFICATION_FAILED').slice(0, 64),
      updatedAt: nowIso,
    };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    writeLog('subscription_verification_failed', `subscriptionId=${subscriptionId} reason=${updated.verificationError}`);
    return redactSubscription(updated);
  }

  function unsubscribeMcpEvents(subscriptionId) {
    if (typeof subscriptionId !== 'string' || !/^sub-\d+-[0-9a-f]{16}$/.test(subscriptionId)) {
      throw new StoreError(404, 'Subscription not found.', { rpcCode: -32602 });
    }
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) {
      throw new StoreError(404, 'Subscription not found.');
    }
    if (
      subscriptionsState.tombstones.some((t) => t.subscriptionId === subscriptionId) ||
      sub.state === SUBSCRIPTION_STATES.EXPIRED ||
      sub.state === SUBSCRIPTION_STATES.INACTIVE ||
      sub.state === SUBSCRIPTION_STATES.VERIFICATION_FAILED
    ) {
      throw new StoreError(410, 'SUBSCRIPTION_TOMBSTONED');
    }
    if (sub.deliveryHalted === true && sub.deliveryHaltedReason === 'mcp_unsubscribed') {
      return { ok: true, idempotent: true, subscription: redactSubscription(sub) };
    }
    const nowIso = new Date(nowFn()).toISOString();
    const updated = {
      ...sub,
      deliveryHalted: true,
      deliveryHaltedReason: 'mcp_unsubscribed',
      unsubscribedAt: sub.unsubscribedAt || nowIso,
      updatedAt: nowIso,
    };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    writeLog('subscription_unsubscribed', `subscriptionId=${subscriptionId}`);
    return { ok: true, idempotent: false, subscription: redactSubscription(updated) };
  }

  function listSubscriptions() {
    return Object.values(subscriptionsState.subscriptions).map(redactSubscription);
  }

  function getSubscription(subscriptionId) {
    if (typeof subscriptionId !== 'string' || !/^sub-\d+-[0-9a-f]{16}$/.test(subscriptionId)) {
      throw new StoreError(404, 'Subscription not found.');
    }
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    return redactSubscription(sub);
  }

  function transitionSubscription(subscriptionId, targetState, reason = '') {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    if (
      subscriptionsState.tombstones.some((t) => t.subscriptionId === subscriptionId) ||
      sub.state === SUBSCRIPTION_STATES.EXPIRED ||
      sub.state === SUBSCRIPTION_STATES.INACTIVE
    ) {
      throw new StoreError(410, 'SUBSCRIPTION_TOMBSTONED');
    }
    if (!Object.hasOwn(SUBSCRIPTION_STATES, targetState)) {
      throw new StoreError(400, 'Invalid targetState.');
    }
    if (sub.state === targetState) return redactSubscription(sub);
    if (sub.deliveryHalted === true && sub.deliveryHaltedReason === 'mcp_unsubscribed' && reason === 'http_410') {
      return redactSubscription(sub);
    }

    const allowed = (
      (sub.state === SUBSCRIPTION_STATES.ACTIVE && targetState === SUBSCRIPTION_STATES.OFFLINE) ||
      (sub.state === SUBSCRIPTION_STATES.OFFLINE && targetState === SUBSCRIPTION_STATES.ACTIVE) ||
      ((sub.state === SUBSCRIPTION_STATES.ACTIVE || sub.state === SUBSCRIPTION_STATES.OFFLINE) && targetState === SUBSCRIPTION_STATES.EXPIRATION_PENDING)
    );
    if (!allowed) {
      throw new StoreError(409, `INVALID_SUBSCRIPTION_TRANSITION (${sub.state} -> ${targetState}).`);
    }

    const nowIso = new Date().toISOString();
    const updated = {
      ...sub,
      state: targetState,
      entitled: ENTITLED_STATES.has(targetState),
      offlineSince: targetState === SUBSCRIPTION_STATES.OFFLINE ? (sub.offlineSince || nowIso) : (targetState === SUBSCRIPTION_STATES.ACTIVE ? null : sub.offlineSince),
      expirationPendingAt: targetState === SUBSCRIPTION_STATES.EXPIRATION_PENDING ? (sub.expirationPendingAt || nowIso) : sub.expirationPendingAt,
      ...(targetState === SUBSCRIPTION_STATES.ACTIVE
        ? { retryCount: 0, nextAttemptAt: null, deliveryHalted: false, deliveryHaltedReason: null }
        : {}),
      updatedAt: nowIso,
    };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    if (targetState === SUBSCRIPTION_STATES.EXPIRATION_PENDING) {
      const hasOpenAtt = ownerAttention.some((a) => a.kind === 'event' && a.objectId === subscriptionId && a.resolvedAt === null);
      if (!hasOpenAtt) {
        const nextState = appendEvent(currentSnapshot(), {
          eventKind: 'non_task',
          eventType: 'subscription.expiration_pending',
          objectId: subscriptionId,
          timestamp: nowIso,
          attentionAction: 'open',
          stateAtEmit: SUBSCRIPTION_STATES.EXPIRATION_PENDING,
          severity: 'action_required',
          requiresOwnerAction: true,
          payload: {
            subscriptionId,
            consumerId: sub.consumerId,
            reason: typeof reason === 'string' && reason ? reason.slice(0, 64) : 'expiration_pending',
          },
        });
        commitEnvelope(nextState);
      }
    }
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    writeLog('subscription_transition', `subscriptionId=${subscriptionId} from=${sub.state} to=${targetState}${reason ? ` reason=${String(reason).slice(0, 64)}` : ''}`);
    return redactSubscription(updated);
  }

  function recordSubscriptionDelivery(subscriptionId, seq) {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    if (
      subscriptionsState.tombstones.some((t) => t.subscriptionId === subscriptionId) ||
      sub.state === SUBSCRIPTION_STATES.EXPIRED ||
      sub.state === SUBSCRIPTION_STATES.INACTIVE
    ) {
      throw new StoreError(410, 'SUBSCRIPTION_TOMBSTONED');
    }
    if (sub.state !== SUBSCRIPTION_STATES.ACTIVE && sub.state !== SUBSCRIPTION_STATES.OFFLINE) {
      throw new StoreError(409, `Cannot record delivery in state ${sub.state}.`);
    }
    if (!Number.isInteger(seq) || seq < 0) {
      throw new StoreError(400, 'seq must be a non-negative integer.');
    }
    if (seq <= sub.lastDeliveredSeq) {
      return { duplicate: true, subscription: redactSubscription(sub) };
    }
    if (seq > lastCommittedSeq || seq !== sub.lastDeliveredSeq + 1) {
      throw new StoreError(409, 'DELIVERY_SEQUENCE_GAP');
    }
    const nowIso = new Date().toISOString();
    const isHaltedUnsub = sub.deliveryHalted === true && sub.deliveryHaltedReason === 'mcp_unsubscribed';
    const updated = isHaltedUnsub
      ? {
          ...sub,
          lastDeliveredSeq: seq,
          updatedAt: nowIso,
        }
      : {
          ...sub,
          state: SUBSCRIPTION_STATES.ACTIVE,
          offlineSince: null,
          retryCount: 0,
          nextAttemptAt: null,
          lastDeliveredSeq: seq,
          updatedAt: nowIso,
        };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    return { duplicate: false, subscription: redactSubscription(updated) };
  }

  function recordSubscriptionDeliveryFailure(subscriptionId, patch = {}) {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) throw new StoreError(404, 'Subscription not found.');
    if (
      subscriptionsState.tombstones.some((t) => t.subscriptionId === subscriptionId) ||
      sub.state === SUBSCRIPTION_STATES.EXPIRED ||
      sub.state === SUBSCRIPTION_STATES.INACTIVE ||
      sub.state === SUBSCRIPTION_STATES.EXPIRATION_PENDING ||
      sub.state === SUBSCRIPTION_STATES.VERIFICATION_FAILED ||
      (sub.deliveryHalted === true && sub.deliveryHaltedReason === 'mcp_unsubscribed')
    ) {
      return redactSubscription(sub);
    }
    const nowIso = new Date().toISOString();
    const nextState = patch.targetState || sub.state;
    if (nextState !== SUBSCRIPTION_STATES.ACTIVE && nextState !== SUBSCRIPTION_STATES.OFFLINE) {
      throw new StoreError(400, 'Invalid failure targetState.');
    }
    const updated = {
      ...sub,
      state: nextState,
      entitled: ENTITLED_STATES.has(nextState),
      offlineSince: nextState === SUBSCRIPTION_STATES.OFFLINE ? (sub.offlineSince || nowIso) : sub.offlineSince,
      retryCount: Number.isInteger(patch.retryCount) && patch.retryCount >= 0 ? patch.retryCount : (sub.retryCount || 0),
      nextAttemptAt: patch.nextAttemptAt !== undefined ? patch.nextAttemptAt : (sub.nextAttemptAt ?? null),
      deliveryHalted: patch.deliveryHalted !== undefined ? Boolean(patch.deliveryHalted) : Boolean(sub.deliveryHalted),
      deliveryHaltedReason: patch.deliveryHaltedReason !== undefined ? patch.deliveryHaltedReason : (sub.deliveryHaltedReason ?? null),
      updatedAt: nowIso,
    };
    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...subscriptionsState.subscriptions,
        [subscriptionId]: updated,
      },
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;
    return redactSubscription(updated);
  }

  function generateUniqueTxId() {
    const used = new Set([
      ...subscriptionsState.unpinTransactions.map((t) => t.transactionId),
      ...subscriptionsState.tombstones.map((t) => t.transactionId),
      ...Object.values(subscriptionsState.subscriptions).map((s) => s.unpinTxId).filter(Boolean),
      ...Object.values(consumers).map((c) => c.lastUnpinTxId).filter(Boolean),
      ...events.map((e) => e.correlationId).filter(Boolean),
      ...ownerAttention.map((a) => a.resolutionTxId).filter(Boolean),
    ]);
    let txId;
    do {
      txId = typeof options.txIdGenerator === 'function'
        ? options.txIdGenerator()
        : `utx-${crypto.randomBytes(8).toString('hex')}`;
    } while (used.has(txId));
    return txId;
  }

  function validateUnpinTransactionIdentity(tx) {
    const sub = subscriptionsState.subscriptions[tx.subscriptionId];
    if (
      !sub ||
      sub.subscriptionId !== tx.subscriptionId ||
      tx.consumerId !== sub.consumerId ||
      sub.unpinTxId !== tx.transactionId ||
      sub.state !== tx.finalState ||
      sub.entitled !== false
    ) {
      throw new Error(`Unpin identity validation failed (subscription) for ${tx.transactionId}; failing closed.`);
    }

    const matchingTombstones = subscriptionsState.tombstones.filter((t) => t.subscriptionId === tx.subscriptionId);
    if (matchingTombstones.length !== 1) {
      throw new Error(`Unpin identity validation failed (tombstone count) for ${tx.transactionId}; failing closed.`);
    }
    const tomb = matchingTombstones[0];
    if (
      tomb.subscriptionId !== tx.subscriptionId ||
      tomb.consumerId !== sub.consumerId ||
      tomb.regSeq !== sub.regSeq ||
      tomb.transactionId !== tx.transactionId ||
      tomb.finalState !== tx.finalState
    ) {
      throw new Error(`Unpin identity validation failed (tombstone) for ${tx.transactionId}; failing closed.`);
    }

    const att = ownerAttention.find((a) => a.attentionId === tx.attentionId);
    if (
      !att ||
      att.attentionId !== tx.attentionId ||
      att.kind !== 'event' ||
      att.objectId !== tx.subscriptionId
    ) {
      throw new Error(`Unpin identity validation failed (ownerAttention) for ${tx.transactionId}; failing closed.`);
    }
    const openingEvt = events.find(
      (e) =>
        e.eventId === att.openingEventId &&
        e.seq === att.openingSeq &&
        e.eventKind === 'non_task' &&
        e.objectId === tx.subscriptionId &&
        e.attentionRel &&
        e.attentionRel.role === 'opening' &&
        e.attentionRel.attentionId === tx.attentionId
    );
    if (!openingEvt) {
      throw new Error(`Unpin identity validation failed (opening event) for ${tx.transactionId}; failing closed.`);
    }
    if (att.resolvedAt !== null && att.resolutionTxId !== tx.transactionId) {
      throw new Error(`Unpin identity validation failed (resolutionTxId) for ${tx.transactionId}; failing closed.`);
    }

    return { sub, tomb, att };
  }

  function validateResolutionEventForTx(evt, tx) {
    if (
      !evt ||
      evt.eventKind !== 'non_task' ||
      evt.eventType !== 'subscription.unpinned' ||
      evt.objectId !== tx.subscriptionId ||
      evt.correlationId !== tx.transactionId ||
      !evt.attentionRel ||
      evt.attentionRel.role !== 'resolution' ||
      evt.attentionRel.attentionId !== tx.attentionId ||
      !evt.payload ||
      evt.payload.subscriptionId !== tx.subscriptionId ||
      evt.payload.consumerId !== tx.consumerId
    ) {
      throw new Error(`Contradictory resolution event for ${tx.transactionId}; failing closed.`);
    }
  }

  function verifyFourPointConsistency(tx) {
    const { sub } = validateUnpinTransactionIdentity(tx);
    const att = ownerAttention.find((a) => a.attentionId === tx.attentionId);
    if (!att || att.resolvedAt === null || att.resolutionTxId !== tx.transactionId) {
      throw new Error(`4-point consistency failure (ownerAttention) for ${tx.transactionId}.`);
    }
    const matchingEvts = events.filter((e) => e.correlationId === tx.transactionId);
    if (matchingEvts.length !== 1) {
      throw new Error(`4-point consistency failure (event count) for ${tx.transactionId}.`);
    }
    validateResolutionEventForTx(matchingEvts[0], tx);

    const cons = consumers[tx.consumerId];
    if (
      !cons ||
      cons.consumerId !== sub.consumerId ||
      cons.subscriptionId !== tx.subscriptionId ||
      cons.lastUnpinTxId !== tx.transactionId ||
      cons.entitled !== false
    ) {
      throw new Error(`4-point consistency failure (consumer) for ${tx.transactionId}.`);
    }
  }

  function driveUnpinTransaction(initialTx) {
    let tx = subscriptionsState.unpinTransactions.find((t) => t.transactionId === initialTx.transactionId);
    if (!tx) return;

    if (tx.txState === 'TOMBSTONE_COMMITTED') {
      const { att } = validateUnpinTransactionIdentity(tx);

      const corrEvts = events.filter((e) => e.correlationId === tx.transactionId);
      if (corrEvts.length > 1) {
        throw new Error(`Multiple events with correlationId ${tx.transactionId}; failing closed.`);
      }
      const unpinnedEvt = corrEvts[0] || null;
      if (unpinnedEvt) {
        validateResolutionEventForTx(unpinnedEvt, tx);
      }

      const attResolvedForTx = att.resolvedAt !== null && att.resolutionTxId === tx.transactionId;
      if ((unpinnedEvt && !attResolvedForTx) || (!unpinnedEvt && attResolvedForTx)) {
        throw new Error(`Contradictory Commit 2 state for ${tx.transactionId}; failing closed.`);
      }

      const nowIso = new Date().toISOString();
      if (!unpinnedEvt && !attResolvedForTx) {
        const nextState = appendEvent(currentSnapshot(), {
          eventKind: 'non_task',
          eventType: 'subscription.unpinned',
          objectId: tx.subscriptionId,
          correlationId: tx.transactionId,
          timestamp: nowIso,
          attentionAction: 'resolve',
          attentionId: tx.attentionId,
          resolvedBy: tx.actorId || 'owner',
          resolutionReason: tx.reason || 'owner_unpinned',
          resolutionTxId: tx.transactionId,
          payload: {
            subscriptionId: tx.subscriptionId,
            consumerId: tx.consumerId,
            finalState: tx.finalState,
            reason: tx.reason || 'owner_unpinned',
          },
        });
        commitEnvelope(nextState);
      }

      const nextTx = { ...tx, txState: 'ATTENTION_RESOLVED', updatedAt: nowIso };
      const nextSubState = {
        ...subscriptionsState,
        unpinTransactions: subscriptionsState.unpinTransactions.map((t) => (t.transactionId === tx.transactionId ? nextTx : t)),
      };
      persistSubscriptions(nextSubState);
      subscriptionsState = nextSubState;
      tx = nextTx;
    }

    if (tx.txState === 'ATTENTION_RESOLVED') {
      const { sub, att } = validateUnpinTransactionIdentity(tx);
      if (att.resolvedAt === null || att.resolutionTxId !== tx.transactionId) {
        throw new Error(`Corrupt ATTENTION_RESOLVED attention state for ${tx.transactionId}; failing closed.`);
      }
      const corrEvts = events.filter((e) => e.correlationId === tx.transactionId);
      if (corrEvts.length !== 1) {
        throw new Error(`Corrupt ATTENTION_RESOLVED event count for ${tx.transactionId}; failing closed.`);
      }
      validateResolutionEventForTx(corrEvts[0], tx);

      const nowIso = new Date().toISOString();
      const targetConsumerId = sub.consumerId;
      const existingCons = consumers[targetConsumerId];
      if (
        !existingCons ||
        existingCons.lastUnpinTxId !== tx.transactionId ||
        existingCons.entitled !== false ||
        existingCons.subscriptionId !== tx.subscriptionId
      ) {
        const nextConsumers = {
          ...consumers,
          [targetConsumerId]: {
            ...(existingCons || {
              consumerId: targetConsumerId,
              lastAckedSeq: sub.lastDeliveredSeq,
              registeredAt: sub.createdAt,
            }),
            consumerId: targetConsumerId,
            subscriptionId: tx.subscriptionId,
            lastUnpinTxId: tx.transactionId,
            entitled: false,
            updatedAt: nowIso,
          },
        };
        persistConsumers(nextConsumers);
        consumers = nextConsumers;
      }

      const nextTx = { ...tx, txState: 'CONSUMERS_COMMITTED', updatedAt: nowIso };
      const nextSubState = {
        ...subscriptionsState,
        unpinTransactions: subscriptionsState.unpinTransactions.map((t) => (t.transactionId === tx.transactionId ? nextTx : t)),
      };
      persistSubscriptions(nextSubState);
      subscriptionsState = nextSubState;
      tx = nextTx;
    }

    if (tx.txState === 'CONSUMERS_COMMITTED') {
      verifyFourPointConsistency(tx);
      const nextSubState = {
        ...subscriptionsState,
        unpinTransactions: subscriptionsState.unpinTransactions.filter((t) => t.transactionId !== tx.transactionId),
      };
      persistSubscriptions(nextSubState);
      subscriptionsState = nextSubState;
      writeLog('subscription_unpinned', `subscriptionId=${tx.subscriptionId} txId=${tx.transactionId} finalState=${tx.finalState}`);
    }
  }

  function recoverPendingUnpinTransactions() {
    for (const tx of [...subscriptionsState.unpinTransactions]) {
      driveUnpinTransaction(tx);
    }
  }

  function unpinSubscription(subscriptionId, optionsArg = {}) {
    if (typeof subscriptionId !== 'string' || !/^sub-\d+-[0-9a-f]{16}$/.test(subscriptionId)) {
      throw new StoreError(404, 'Subscription not found.');
    }

    const activeTx = subscriptionsState.unpinTransactions.find((t) => t.subscriptionId === subscriptionId);
    if (activeTx) {
      driveUnpinTransaction(activeTx);
      const tombstone = subscriptionsState.tombstones.find((t) => t.subscriptionId === subscriptionId);
      const sub = subscriptionsState.subscriptions[subscriptionId];
      return {
        ok: true,
        duplicate: true,
        transactionId: activeTx.transactionId,
        tombstone,
        subscription: sub ? redactSubscription(sub) : null,
      };
    }

    const existingTombstone = subscriptionsState.tombstones.find((t) => t.subscriptionId === subscriptionId);
    if (existingTombstone) {
      const sub = subscriptionsState.subscriptions[subscriptionId];
      return {
        ok: true,
        duplicate: true,
        transactionId: existingTombstone.transactionId,
        tombstone: existingTombstone,
        subscription: sub ? redactSubscription(sub) : null,
      };
    }

    const sub = subscriptionsState.subscriptions[subscriptionId];
    if (!sub) {
      throw new StoreError(404, 'Subscription not found.');
    }
    if (sub.state !== SUBSCRIPTION_STATES.EXPIRATION_PENDING) {
      throw new StoreError(409, `INVALID_SUBSCRIPTION_STATE_FOR_UNPIN (${sub.state})`);
    }
    if (subscriptionsState.unpinTransactions.some((t) => t.consumerId === sub.consumerId)) {
      throw new StoreError(409, 'UNPIN_RECOVERY_IN_PROGRESS');
    }
    if (subscriptionsState.unpinTransactions.length >= MAX_UNPIN_TRANSACTIONS) {
      throw new StoreError(429, 'UNPIN_TRANSACTION_CAPACITY_REACHED');
    }

    let baseSubscriptions = subscriptionsState.subscriptions;
    let baseTombstones = subscriptionsState.tombstones;
    if (baseTombstones.length >= MAX_TOMBSTONES) {
      const pinnedSubIds = new Set(subscriptionsState.unpinTransactions.map((t) => t.subscriptionId));
      const pruneIdx = baseTombstones.findIndex((t) => !pinnedSubIds.has(t.subscriptionId));
      if (pruneIdx === -1) {
        throw new StoreError(429, 'TOMBSTONE_CAPACITY_PINNED');
      }
      const prunedTomb = baseTombstones[pruneIdx];
      baseTombstones = baseTombstones.filter((_, idx) => idx !== pruneIdx);
      baseSubscriptions = { ...baseSubscriptions };
      delete baseSubscriptions[prunedTomb.subscriptionId];
    }

    const openAtt = ownerAttention.find((a) => a.kind === 'event' && a.objectId === subscriptionId && a.resolvedAt === null);
    if (!openAtt) {
      throw new StoreError(409, 'MISSING_OPEN_OWNER_ATTENTION');
    }

    let finalState = SUBSCRIPTION_STATES.EXPIRED;
    if (optionsArg.finalState !== undefined) {
      if (optionsArg.finalState !== SUBSCRIPTION_STATES.EXPIRED && optionsArg.finalState !== SUBSCRIPTION_STATES.INACTIVE) {
        throw new StoreError(400, 'finalState must be EXPIRED or INACTIVE.');
      }
      finalState = optionsArg.finalState;
    }

    const reason = typeof optionsArg.reason === 'string' && optionsArg.reason.trim()
      ? optionsArg.reason.trim().slice(0, 128)
      : 'owner_unpinned';
    const actorId = typeof optionsArg.actorId === 'string' && optionsArg.actorId.trim()
      ? optionsArg.actorId.trim().slice(0, 64)
      : 'owner';
    const txId = generateUniqueTxId();
    const nowIso = new Date().toISOString();

    const updatedSub = {
      ...sub,
      state: finalState,
      entitled: false,
      unpinTxId: txId,
      updatedAt: nowIso,
    };
    const tombstone = {
      subscriptionId: sub.subscriptionId,
      regSeq: sub.regSeq,
      consumerId: sub.consumerId,
      transactionId: txId,
      finalState,
      reason,
      tombstonedAt: nowIso,
    };
    const tx = {
      transactionId: txId,
      subscriptionId: sub.subscriptionId,
      consumerId: sub.consumerId,
      attentionId: openAtt.attentionId,
      txState: 'TOMBSTONE_COMMITTED',
      finalState,
      reason,
      actorId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextSubState = {
      ...subscriptionsState,
      subscriptions: {
        ...baseSubscriptions,
        [subscriptionId]: updatedSub,
      },
      tombstones: [...baseTombstones, tombstone],
      unpinTransactions: [...subscriptionsState.unpinTransactions, tx],
    };
    persistSubscriptions(nextSubState);
    subscriptionsState = nextSubState;

    driveUnpinTransaction(tx);

    return {
      ok: true,
      duplicate: false,
      transactionId: txId,
      tombstone,
      subscription: redactSubscription(subscriptionsState.subscriptions[subscriptionId]),
    };
  }

  function getEventBySeq(seq) {
    if (!Number.isInteger(seq) || seq < 1) return null;
    return events.find((e) => e.seq === seq) || null;
  }

  function getDeliverableSubscriptions() {
    const activeTxSubIds = new Set(subscriptionsState.unpinTransactions.map((t) => t.subscriptionId));
    return Object.values(subscriptionsState.subscriptions)
      .filter((s) => (
        (s.state === SUBSCRIPTION_STATES.ACTIVE || s.state === SUBSCRIPTION_STATES.OFFLINE) &&
        !(s.deliveryHalted === true && s.deliveryHaltedReason === 'mcp_unsubscribed') &&
        !activeTxSubIds.has(s.subscriptionId)
      ))
      .map((s) => ({ ...s }));
  }

  function getAuthoritativeSubscription(subscriptionId) {
    const sub = subscriptionsState.subscriptions[subscriptionId];
    return sub ? { ...sub } : null;
  }

  loadAndRecover();

  return {
    STATES,
    SUBSCRIPTION_STATES,
    MAX_TASKS,
    MAX_TASK_BYTES,
    MAX_EVENT_PAYLOAD_BYTES,
    MAX_EVENTS,
    MAX_EVENT_FOUNDATION_BYTES,
    MAX_LOG_BYTES,
    MAX_LOG_FILES,
    MAX_STATE_BYTES,
    MAX_ACTIVE_SUBSCRIPTIONS,
    MAX_TOMBSTONES,
    MAX_UNPIN_TRANSACTIONS,
    MAX_RAW_CALLBACK_URL_BYTES,
    MAX_CALLBACK_URL_BYTES,
    MAX_FAILURE_REASON_BYTES,
    MAX_FAILURE_ERROR_CODE_BYTES,
    MIN_SUBSCRIPTION_TTL_MS,
    MAX_SUBSCRIPTION_TTL_MS,
    DEFAULT_SUBSCRIPTION_TTL_MS,
    computeRefreshBeforeMs,
    createTask,
    approveTask,
    abortTask,
    pullNextTask,
    heartbeat,
    reportResult,
    failTask,
    requestCancel,
    ackCancel,
    confirmCancel,
    setPaused,
    getPetPolicy,
    isPetEnabled,
    setPetPolicy,
    getExtensionPolicy,
    isExtensionEnabled,
    setExtensionPolicy,
    getFeaturePolicies,
    getState,
    getEventFoundationSnapshot,
    registerConsumer,
    getEvents,
    ackConsumer,
    resyncConsumer,
    getConsumers: () => ({ ...consumers }),
    ackFailure,
    registerSubscription,
    subscribeMcpEvents,
    completeSubscriptionVerification,
    failSubscriptionVerification,
    unsubscribeMcpEvents,
    sweepExpiredSubscriptions,
    listSubscriptions,
    getSubscription,
    getAuthoritativeSubscription,
    transitionSubscription,
    recordSubscriptionDelivery,
    recordSubscriptionDeliveryFailure,
    unpinSubscription,
    getEventBySeq,
    getDeliverableSubscriptions,
    getMinEntitledWatermark,
    writeLog,
    getStateBytes: () => dirSizeBytes(stateDir),
    getDroppedLogCount: () => droppedLogCount,
  };
}

module.exports = { createStore, StoreError, STATES, validateEvent };

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomic } = require('../../core/src/core-store');

const DEFAULT_HEARTBEAT_TTL_MS = 90_000;

function getMcpHealthPath(dataDir) {
  return path.join(dataDir, 'mcp-health.json');
}

function normalizeDimensions(state = {}) {
  const dims = state && state.dimensions && typeof state.dimensions === 'object' ? state.dimensions : {};
  const tunnelState = typeof state.tunnelState === 'string' ? state.tunnelState.trim() : 'UNKNOWN';
  const connectionHealth = typeof state.connectionHealth === 'string' ? state.connectionHealth.trim() : 'UNKNOWN';
  return {
    SERVICE_RUNNING: typeof dims.SERVICE_RUNNING === 'boolean' ? dims.SERVICE_RUNNING : false,
    LOCAL_MCP_HEALTHY: typeof dims.LOCAL_MCP_HEALTHY === 'boolean' ? dims.LOCAL_MCP_HEALTHY : false,
    TUNNEL_CONNECTED: typeof dims.TUNNEL_CONNECTED === 'boolean'
      ? dims.TUNNEL_CONNECTED
      : (tunnelState === 'CONNECTED' && connectionHealth === 'HEALTHY'),
    PUBLIC_ENDPOINT_HEALTHY: typeof dims.PUBLIC_ENDPOINT_HEALTHY === 'boolean' ? dims.PUBLIC_ENDPOINT_HEALTHY : false,
    LOCAL_AGENT_ONLINE: typeof dims.LOCAL_AGENT_ONLINE === 'boolean' ? dims.LOCAL_AGENT_ONLINE : false,
    // CHATGPT_WEB_VERIFIED must ONLY reflect explicit ChatGPT Web connector verification, never HTTP probes.
    CHATGPT_WEB_VERIFIED: state.chatGptWebVerified === true && dims.CHATGPT_WEB_VERIFIED !== false,
  };
}

function writeMcpHealth(dataDir, state = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('INVALID_DATA_DIR: dataDir is required for mcp-health.json');
  }
  const nowIso = new Date().toISOString();
  const heartbeatTtlMs = Number.isInteger(state.heartbeatTtlMs) && state.heartbeatTtlMs > 0
    ? state.heartbeatTtlMs
    : DEFAULT_HEARTBEAT_TTL_MS;
  const tunnelState = typeof state.tunnelState === 'string' && state.tunnelState.trim() ? state.tunnelState.trim() : 'UNKNOWN';
  const connectionHealth = typeof state.connectionHealth === 'string' && state.connectionHealth.trim() ? state.connectionHealth.trim() : 'UNKNOWN';
  const dimensions = normalizeDimensions({ ...state, tunnelState, connectionHealth });

  const payload = {
    schemaVersion: 2,
    tunnelState,
    connectionHealth,
    lastHeartbeatUtc: typeof state.lastHeartbeatUtc === 'string' ? state.lastHeartbeatUtc : nowIso,
    heartbeatTtlMs,
    chatGptWebVerified: state.chatGptWebVerified === true,
    transportMode: typeof state.transportMode === 'string' ? state.transportMode : 'https_custom_mcp',
    tunnelMode: typeof state.tunnelMode === 'string' ? state.tunnelMode : 'none',
    stableEndpointUrl: typeof state.stableEndpointUrl === 'string' && state.stableEndpointUrl.trim() ? state.stableEndpointUrl.trim() : null,
    pid: Number.isInteger(state.pid) ? state.pid : null,
    servicePid: Number.isInteger(state.servicePid) ? state.servicePid : null,
    startReason: typeof state.startReason === 'string' ? state.startReason : null,
    stopReason: typeof state.stopReason === 'string' ? state.stopReason : null,
    retryCount: Number.isInteger(state.retryCount) && state.retryCount >= 0 ? state.retryCount : 0,
    lastRecoveryResult: typeof state.lastRecoveryResult === 'string' ? state.lastRecoveryResult : null,
    lastLocalProbeUtc: typeof state.lastLocalProbeUtc === 'string' ? state.lastLocalProbeUtc : null,
    lastPublicProbeUtc: typeof state.lastPublicProbeUtc === 'string' ? state.lastPublicProbeUtc : null,
    lastMcpProtocolProbeUtc: typeof state.lastMcpProtocolProbeUtc === 'string' ? state.lastMcpProtocolProbeUtc : null,
    lastChatGptVerifiedUtc: typeof state.lastChatGptVerifiedUtc === 'string' ? state.lastChatGptVerifiedUtc : null,
    errorClass: typeof state.errorClass === 'string' ? state.errorClass : null,
    dimensions,
    ...(state.localAgent && typeof state.localAgent === 'object' ? { localAgent: state.localAgent } : {}),
    updatedAtUtc: nowIso,
    error: state.error ? String(state.error) : null,
  };
  const healthPath = getMcpHealthPath(dataDir);
  writeJsonAtomic(healthPath, payload);
  return { path: healthPath, payload };
}

function readMcpHealth(dataDir, { nowMs = Date.now(), defaultTtlMs = DEFAULT_HEARTBEAT_TTL_MS } = {}) {
  const healthPath = getMcpHealthPath(dataDir);
  if (!fs.existsSync(healthPath)) {
    return { exists: false, corrupt: false, stale: false, ageMs: null, payload: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(healthPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, corrupt: true, stale: false, ageMs: null, payload: null, error: 'Malformed mcp-health.json payload.' };
    }
  } catch (err) {
    return { exists: true, corrupt: true, stale: false, ageMs: null, payload: null, error: err && err.message ? err.message : 'Failed to parse mcp-health.json.' };
  }

  const schemaVersion = Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 1;
  const ttlMs = Number.isInteger(parsed.heartbeatTtlMs) && parsed.heartbeatTtlMs > 0 ? parsed.heartbeatTtlMs : defaultTtlMs;
  const hbRaw = typeof parsed.lastHeartbeatUtc === 'string' ? parsed.lastHeartbeatUtc : null;
  let ageMs = null;
  let stale = false;
  if (hbRaw) {
    const hbMs = Date.parse(hbRaw);
    if (!Number.isFinite(hbMs)) {
      stale = true;
    } else {
      ageMs = Math.max(0, nowMs - hbMs);
      stale = ageMs > ttlMs;
    }
  } else if (schemaVersion >= 2) {
    stale = true;
  }

  return {
    exists: true,
    corrupt: false,
    stale,
    ageMs,
    ttlMs,
    payload: {
      ...parsed,
      schemaVersion,
      dimensions: normalizeDimensions(parsed),
    },
  };
}

module.exports = {
  DEFAULT_HEARTBEAT_TTL_MS,
  getMcpHealthPath,
  normalizeDimensions,
  writeMcpHealth,
  readMcpHealth,
};

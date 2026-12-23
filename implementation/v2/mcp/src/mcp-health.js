'use strict';

const path = require('node:path');
const { writeJsonAtomic } = require('../../core/src/core-store');

function getMcpHealthPath(dataDir) {
  return path.join(dataDir, 'mcp-health.json');
}

function writeMcpHealth(dataDir, state = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('INVALID_DATA_DIR: dataDir is required for mcp-health.json');
  }
  const nowIso = new Date().toISOString();
  const payload = {
    schemaVersion: 1,
    tunnelState: typeof state.tunnelState === 'string' && state.tunnelState.trim() ? state.tunnelState.trim() : 'UNKNOWN',
    connectionHealth: typeof state.connectionHealth === 'string' && state.connectionHealth.trim() ? state.connectionHealth.trim() : 'UNKNOWN',
    lastHeartbeatUtc: typeof state.lastHeartbeatUtc === 'string' ? state.lastHeartbeatUtc : nowIso,
    chatGptWebVerified: state.chatGptWebVerified === true,
    transportMode: typeof state.transportMode === 'string' ? state.transportMode : 'https_custom_mcp',
    pid: Number.isInteger(state.pid) ? state.pid : null,
    updatedAtUtc: nowIso,
    error: state.error ? String(state.error) : null,
  };
  const healthPath = getMcpHealthPath(dataDir);
  writeJsonAtomic(healthPath, payload);
  return { path: healthPath, payload };
}

module.exports = {
  getMcpHealthPath,
  writeMcpHealth,
};

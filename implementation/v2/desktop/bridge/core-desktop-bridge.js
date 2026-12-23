// Governance v2 Private Local Stdio Core Bridge (GOV-P1-5)
// Connects the native WPF Desktop MVP to GOV-P1-1 Core, GOV-P1-2 Evidence Collector, and GOV-P1-3 MCP Gateway.
// No listening HTTP port; stdout is reserved exclusively for JSON-RPC 2.0 responses; diagnostics go to stderr.

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const { createGovernanceCore, inspectPathExistence } = require('../../core/src');
const { createMcpGateway } = require('../../mcp/src/mcp-gateway');

const MAX_ACTIVITY_ITEMS = 200;

function readMcpStatus(core, { nowMs = Date.now(), defaultTtlMs = 90_000 } = {}) {
  const healthPath = path.join(core.store.paths.dataDir, 'mcp-health.json');
  const healthExistence = inspectPathExistence(healthPath);

  const defaultDimensions = {
    SERVICE_RUNNING: false,
    LOCAL_MCP_HEALTHY: false,
    TUNNEL_CONNECTED: false,
    PUBLIC_ENDPOINT_HEALTHY: false,
    CHATGPT_WEB_VERIFIED: false,
  };

  const base = {
    ok: true,
    gatewayImplemented: true,
    gatewayConfigured: false,
    tunnelState: 'NOT_CONFIGURED',
    connectionHealth: 'UNKNOWN',
    chatGptWebVerified: false,
    lastHeartbeatUtc: null,
    stale: false,
    servicePid: null,
    tunnelMode: 'none',
    stableEndpointUrl: null,
    retryCount: 0,
    errorClass: null,
    dimensions: { ...defaultDimensions },
    toolsCount: 9,
    readOnlyToolsCount: 8,
    writeToolsCount: 1,
    exchangeChannel: 'Git (origin/main) — ChatGPT Web E2E pending GOV-P1-4',
    error: null,
  };

  if (healthExistence.status === 'ABSENT') {
    return base;
  }
  if (healthExistence.status === 'ERROR') {
    return {
      ...base,
      tunnelState: 'ERROR',
      connectionHealth: 'ERROR',
      error: `${healthExistence.code}: ${healthExistence.message}`,
    };
  }

  try {
    const raw = fs.readFileSync(healthPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ...base,
        tunnelState: 'ERROR',
        connectionHealth: 'ERROR',
        error: 'Malformed mcp-health.json payload.',
      };
    }

    const schemaVersion = Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 1;
    const ttlMs = Number.isInteger(parsed.heartbeatTtlMs) && parsed.heartbeatTtlMs > 0 ? parsed.heartbeatTtlMs : defaultTtlMs;
    const lastHeartbeatUtc = typeof parsed.lastHeartbeatUtc === 'string' ? parsed.lastHeartbeatUtc : null;
    let stale = false;
    if (lastHeartbeatUtc) {
      const hbMs = Date.parse(lastHeartbeatUtc);
      stale = !Number.isFinite(hbMs) || (nowMs - hbMs) > ttlMs;
    } else if (schemaVersion >= 2) {
      stale = true;
    }

    const rawDims = parsed.dimensions && typeof parsed.dimensions === 'object' ? parsed.dimensions : {};
    const rawTunnelState = typeof parsed.tunnelState === 'string' && parsed.tunnelState.trim() ? parsed.tunnelState.trim() : 'UNKNOWN';
    const rawConnHealth = typeof parsed.connectionHealth === 'string' && parsed.connectionHealth.trim() ? parsed.connectionHealth.trim() : 'UNKNOWN';

    if (stale) {
      return {
        ...base,
        gatewayConfigured: true,
        tunnelState: 'STALE',
        connectionHealth: 'STALE',
        lastHeartbeatUtc,
        chatGptWebVerified: false,
        stale: true,
        servicePid: Number.isInteger(parsed.servicePid) ? parsed.servicePid : null,
        tunnelMode: typeof parsed.tunnelMode === 'string' ? parsed.tunnelMode : 'none',
        stableEndpointUrl: typeof parsed.stableEndpointUrl === 'string' ? parsed.stableEndpointUrl : null,
        retryCount: Number.isInteger(parsed.retryCount) ? parsed.retryCount : 0,
        errorClass: 'STALE_HEARTBEAT',
        dimensions: {
          ...defaultDimensions,
          CHATGPT_WEB_VERIFIED: false,
        },
        error: 'mcp-health.json heartbeat is stale.',
      };
    }

    return {
      ...base,
      gatewayConfigured: true,
      tunnelState: rawTunnelState,
      connectionHealth: rawConnHealth,
      lastHeartbeatUtc,
      chatGptWebVerified: parsed.chatGptWebVerified === true,
      stale: false,
      servicePid: Number.isInteger(parsed.servicePid) ? parsed.servicePid : null,
      tunnelMode: typeof parsed.tunnelMode === 'string' ? parsed.tunnelMode : 'none',
      stableEndpointUrl: typeof parsed.stableEndpointUrl === 'string' ? parsed.stableEndpointUrl : null,
      retryCount: Number.isInteger(parsed.retryCount) ? parsed.retryCount : 0,
      errorClass: typeof parsed.errorClass === 'string' ? parsed.errorClass : null,
      dimensions: {
        SERVICE_RUNNING: typeof rawDims.SERVICE_RUNNING === 'boolean' ? rawDims.SERVICE_RUNNING : false,
        LOCAL_MCP_HEALTHY: typeof rawDims.LOCAL_MCP_HEALTHY === 'boolean' ? rawDims.LOCAL_MCP_HEALTHY : false,
        TUNNEL_CONNECTED: typeof rawDims.TUNNEL_CONNECTED === 'boolean'
          ? rawDims.TUNNEL_CONNECTED
          : (rawTunnelState === 'CONNECTED' && rawConnHealth === 'HEALTHY'),
        PUBLIC_ENDPOINT_HEALTHY: typeof rawDims.PUBLIC_ENDPOINT_HEALTHY === 'boolean' ? rawDims.PUBLIC_ENDPOINT_HEALTHY : false,
        CHATGPT_WEB_VERIFIED: parsed.chatGptWebVerified === true && rawDims.CHATGPT_WEB_VERIFIED !== false,
      },
      error: typeof parsed.error === 'string' ? parsed.error : null,
    };
  } catch (err) {
    return {
      ...base,
      tunnelState: 'ERROR',
      connectionHealth: 'ERROR',
      error: err && err.message ? err.message : 'Failed to read mcp-health.json.',
    };
  }
}

function createDesktopBridgeDispatcher(core, gateway) {
  async function dispatch(method, rawParams) {
    const params = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {};

    switch (method) {
      case 'dashboard.summary': {
        const projects = core.registry.listProjects();
        const inboxPending = core.inbox.listSubmissions({ status: 'INBOX_PENDING_OWNER_APPROVAL' });
        const auditAll = core.store.readAuditEntries();
        const recentActivity = auditAll.slice(-20).reverse();
        const runtimeState = core.evidence.collectRuntimeState({ persist: false });
        const mcpStatus = readMcpStatus(core);

        let coreRuntimeHealth = 'UNKNOWN';
        if (runtimeState.state === 'PRESENT') coreRuntimeHealth = 'HEALTHY';
        else if (runtimeState.state === 'ERROR') coreRuntimeHealth = 'DEGRADED';

        let systemHealth = 'UNKNOWN';
        if (
          runtimeState.state === 'ERROR' ||
          mcpStatus.tunnelState === 'ERROR' ||
          mcpStatus.connectionHealth === 'ERROR'
        ) {
          systemHealth = 'DEGRADED';
        } else if (
          runtimeState.state === 'PRESENT' &&
          mcpStatus.gatewayConfigured === true &&
          mcpStatus.tunnelState === 'CONNECTED' &&
          mcpStatus.connectionHealth === 'HEALTHY' &&
          mcpStatus.chatGptWebVerified === true
        ) {
          systemHealth = 'HEALTHY';
        }

        return {
          ok: true,
          systemHealth,
          coreRuntimeHealth,
          projectCount: projects.length,
          pendingApprovalsCount: inboxPending.length,
          runtimeState,
          mcpStatus,
          recentActivity,
        };
      }

      case 'projects.list': {
        const projects = core.registry.listProjects().map((p) => ({
          ...p,
          accessibility: core.registry.checkProjectAccessibility(p.projectId),
        }));
        return { ok: true, projects };
      }

      case 'projects.register': {
        const record = core.registry.registerProject(params);
        return { ok: true, project: record };
      }

      case 'docs.list': {
        return gateway.callToolWithTimeout('list_project_docs', params);
      }

      case 'docs.read': {
        return gateway.callToolWithTimeout('read_project_file', params);
      }

      case 'tasks.list': {
        return gateway.callToolWithTimeout('list_tasks', { ...params, includeInbox: true });
      }

      case 'tasks.approve': {
        return core.inbox.approveInboxTask(params.projectId, params.taskId, {
          confirm: params.confirm === true,
          approvalSource: 'owner-desktop',
        });
      }

      case 'tasks.reject': {
        return core.inbox.rejectInboxTask(params.projectId, params.taskId, {
          confirm: params.confirm === true,
          approvalSource: 'owner-desktop',
          reason: typeof params.reason === 'string' ? params.reason : '',
        });
      }

      case 'evidence.list': {
        const records = core.evidence.listEvidence({
          evidenceType: typeof params.evidenceType === 'string' && params.evidenceType.trim() ? params.evidenceType.trim() : undefined,
          scope: typeof params.scope === 'string' && params.scope.trim() ? params.scope.trim() : undefined,
          target: typeof params.target === 'string' && params.target.trim() ? params.target.trim() : undefined,
        });
        const runtimeState = core.evidence.collectRuntimeState({ persist: false });
        return { ok: true, records, runtimeState };
      }

      case 'mcp.status': {
        return readMcpStatus(core);
      }

      case 'activity.list': {
        const limit = Number.isInteger(params.limit) && params.limit > 0
          ? Math.min(params.limit, MAX_ACTIVITY_ITEMS)
          : MAX_ACTIVITY_ITEMS;
        const entries = core.store.readAuditEntries().slice(-limit).reverse();
        return { ok: true, count: entries.length, entries };
      }

      case 'owner.preview': {
        return { ok: true, preview: core.owner.prepareEnrollmentPreview() };
      }

      case 'owner.enroll': {
        return core.owner.enrollOwnerSid({
          confirm: params.confirm === true,
          expectedSid: params.expectedSid,
          allowReenroll: params.allowReenroll === true,
        });
      }

      default:
        return { ok: false, code: 'METHOD_NOT_FOUND', message: `Unsupported bridge method: ${String(method)}` };
    }
  }

  async function handleLine(line) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: parsed && !Array.isArray(parsed) && parsed.id !== undefined ? parsed.id : null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }
    try {
      const result = await dispatch(parsed.method, parsed.params);
      if (parsed.id === undefined) return null;
      return { jsonrpc: '2.0', id: parsed.id, result };
    } catch (err) {
      if (parsed.id === undefined) return null;
      return {
        jsonrpc: '2.0',
        id: parsed.id,
        result: {
          ok: false,
          code: (err && err.code) || 'BRIDGE_ERROR',
          message: err && err.message ? err.message : 'Bridge execution failed.',
        },
      };
    }
  }

  return { dispatch, handleLine };
}

function startDesktopBridge(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const dataDir = options.dataDir || process.env.GOVERNANCE_V2_DIR || undefined;

  const core = options.core || createGovernanceCore({ dataDir });
  const gateway = options.gateway || createMcpGateway(core);
  const dispatcher = createDesktopBridgeDispatcher(core, gateway);

  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity, terminal: false });
  let queue = Promise.resolve();
  let closed = false;

  rl.on('line', (line) => {
    if (!line || !line.trim()) return;
    queue = queue
      .then(async () => {
        const resp = await dispatcher.handleLine(line);
        if (resp && !closed) {
          stdout.write(`${JSON.stringify(resp)}\n`);
        }
      })
      .catch((err) => {
        stderr.write(`[governance-desktop-bridge] Error: ${err && err.message ? err.message : String(err)}\n`);
      });
  });

  rl.on('close', () => {
    if (closed) return;
    closed = true;
    rl.close();
    if (options.exitOnClose !== false && require.main === module) {
      queue.finally(() => process.exit(0));
    }
  });

  if (require.main === module) {
    stderr.write(`[governance-desktop-bridge] Ready (dataDir=${core.store.paths.dataDir})\n`);
  }

  return { core, gateway, dispatcher };
}

if (require.main === module) {
  startDesktopBridge();
}

module.exports = {
  readMcpStatus,
  createDesktopBridgeDispatcher,
  startDesktopBridge,
};

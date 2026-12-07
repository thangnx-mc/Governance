// Phase 1 stdio JSON-RPC 2.0 MCP server for Broker (zero external dependencies).
const http = require('node:http');

const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2024-11-05', '2025-03-26', PROTOCOL_VERSION]);

const TOOLS = [
  {
    name: 'broker_task_state',
    description: 'Read Broker queue state or a specific task by taskId.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'broker_next_task',
    description: 'Pull the next QUEUED approved task (transitions QUEUED -> RUNNING).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'broker_heartbeat',
    description: 'Renew the 120s lease for an active RUNNING task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        executionGen: { type: 'integer', minimum: 1 },
      },
      required: ['taskId', 'executionGen'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'broker_report_result',
    description: 'Submit a COMPLETED result summary for a RUNNING task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        executionGen: { type: 'integer', minimum: 1 },
        summary: { type: 'string', maxLength: 4096 },
      },
      required: ['taskId', 'executionGen', 'summary'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'broker_report_failure',
    description: 'Report an execution failure for a RUNNING task (transitions RUNNING -> FAILED; does not verify OS process termination).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        executionGen: { type: 'integer', minimum: 1 },
        reason: { type: 'string', minLength: 1, maxLength: 256 },
        errorCode: { type: 'string', minLength: 1, maxLength: 64 },
        exitCode: { type: 'integer' },
      },
      required: ['taskId', 'executionGen', 'reason'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'broker_cancel_ack',
    description: 'Record worker cancellation acknowledgment for a CANCELLING task (does not independently verify OS process termination or transition to CANCELLED; terminal cancellation requires the trusted Broker termination verifier via broker_cancel_confirm).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        executionGen: { type: 'integer', minimum: 1 },
      },
      required: ['taskId', 'executionGen'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'broker_cancel_confirm',
    description: 'Request Broker-owned independent termination verification to transition CANCELLING -> CANCELLED (fails closed when no verifier is configured).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        executionGen: { type: 'integer', minimum: 1 },
        evidence: {
          type: 'object',
          properties: {
            verified: { type: 'boolean' },
            source: { type: 'string' },
            taskId: { type: 'string' },
            executionGen: { type: 'integer', minimum: 1 },
            requestId: { type: 'string' },
          },
          required: ['verified', 'source', 'taskId', 'executionGen'],
          additionalProperties: false,
        },
      },
      required: ['taskId', 'executionGen', 'evidence'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

function brokerRequest(method, reqPath, body) {
  const port = Number(process.env.BROKER_PORT || 5761);
  const token = (process.env.BROKER_API_TOKEN || '').trim();
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      host: `127.0.0.1:${port}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
    };
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let value = null;
        try { value = text ? JSON.parse(text) : null; } catch {}
        resolve({ statusCode: res.statusCode || 500, value });
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('Broker request timed out.')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

function okResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

function errResult(msg) {
  return { content: [{ type: 'text', text: String(msg) }], isError: true };
}

async function callTool(params) {
  const name = params && typeof params.name === 'string' ? params.name : '';
  const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {};

  let res;
  if (name === 'broker_task_state') {
    const p = args.taskId ? `/tasks/${encodeURIComponent(args.taskId)}` : '/tasks';
    res = await brokerRequest('GET', p);
  } else if (name === 'broker_next_task') {
    res = await brokerRequest('GET', '/tasks/next');
  } else if (name === 'broker_heartbeat') {
    res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/heartbeat`, {
      executionGen: args.executionGen,
    });
  } else if (name === 'broker_report_result') {
    res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/result`, {
      executionGen: args.executionGen,
      summary: args.summary,
    });
  } else if (name === 'broker_report_failure') {
    res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/fail`, {
      executionGen: args.executionGen,
      reason: args.reason,
      ...(args.errorCode !== undefined ? { errorCode: args.errorCode } : {}),
      ...(args.exitCode !== undefined ? { exitCode: args.exitCode } : {}),
    });
  } else if (name === 'broker_cancel_ack') {
    res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/cancel-ack`, {
      executionGen: args.executionGen,
    });
  } else if (name === 'broker_cancel_confirm') {
    res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/cancel-confirm`, {
      executionGen: args.executionGen,
      evidence: args.evidence,
    });
  } else {
    return errResult(`Unknown tool: ${name}`);
  }

  return res.statusCode >= 200 && res.statusCode < 300
    ? okResult(res.value)
    : errResult(res.value?.error || `Broker error (${res.statusCode})`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request.' } };
  }
  const notification = !Object.hasOwn(msg, 'id');
  const id = notification ? null : msg.id;
  try {
    let result;
    if (msg.method === 'initialize') {
      const reqVer = msg.params?.protocolVersion;
      result = {
        protocolVersion: SUPPORTED_VERSIONS.has(reqVer) ? reqVer : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'broker-mcp', version: '0.1.0' },
      };
    } else if (msg.method === 'notifications/initialized' || msg.method === 'ping') {
      result = {};
    } else if (msg.method === 'tools/list') {
      result = { tools: TOOLS };
    } else if (msg.method === 'tools/call') {
      result = await callTool(msg.params);
    } else if (msg.method === 'events/subscribe') {
      const res = await brokerRequest('POST', '/events/subscribe', msg.params || {});
      if (res.statusCode < 200 || res.statusCode >= 300) {
        const code = res.value?.rpcCode !== undefined ? res.value.rpcCode : (res.statusCode === 400 ? -32602 : -32603);
        return notification ? null : {
          jsonrpc: '2.0',
          id,
          error: {
            code,
            message: res.value?.error || `Broker error (${res.statusCode})`,
            ...(res.value?.data !== undefined ? { data: res.value.data } : {}),
          },
        };
      }
      result = {
        subscriptionId: res.value?.subscription?.subscriptionId,
        subscription: res.value?.subscription,
      };
    } else if (msg.method === 'events/unsubscribe') {
      const res = await brokerRequest('POST', '/events/unsubscribe', msg.params || {});
      if (res.statusCode < 200 || res.statusCode >= 300) {
        const code = res.value?.rpcCode !== undefined ? res.value.rpcCode : (res.statusCode === 400 ? -32602 : -32603);
        return notification ? null : {
          jsonrpc: '2.0',
          id,
          error: {
            code,
            message: res.value?.error || `Broker error (${res.statusCode})`,
            ...(res.value?.data !== undefined ? { data: res.value.data } : {}),
          },
        };
      }
      result = {};
    } else {
      return notification ? null : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found.' } };
    }
    return notification ? null : { jsonrpc: '2.0', id, result };
  } catch (err) {
    return notification ? null : { jsonrpc: '2.0', id, error: { code: -32603, message: err.message || 'Internal error.' } };
  }
}

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      handleMessage(msg).then((res) => {
        if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
      });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

module.exports = { TOOLS, handleMessage };

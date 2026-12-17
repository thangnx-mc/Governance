// Governance v2 Stdio MCP Server (GOV-P1-3)
// Compatible with: tunnel-client-runtime.exe run --mcp.command "node <path>\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit
// stdout is reserved exclusively for newline-delimited JSON-RPC 2.0 responses; diagnostics go to stderr only.

const readline = require('node:readline');
const { createGovernanceCore } = require('../../core/src');
const { createMcpGateway } = require('./mcp-gateway');

function startStdioServer(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;
  const dataDir = options.dataDir || process.env.GOVERNANCE_V2_DIR || undefined;
  const tunnelId = options.tunnelId || process.env.GOVERNANCE_TUNNEL_ID || undefined;

  const core = options.core || createGovernanceCore({ dataDir });
  const gateway = createMcpGateway(core, {
    tunnelId,
    toolTimeoutMs: options.toolTimeoutMs,
  });

  const rl = readline.createInterface({
    input: stdin,
    crlfDelay: Infinity,
    terminal: false,
  });

  let queue = Promise.resolve();
  let closed = false;

  const writeResponse = (resp) => {
    if (resp && !closed) {
      stdout.write(`${JSON.stringify(resp)}\n`);
    }
  };

  rl.on('line', (line) => {
    if (!line || !line.trim()) return;
    queue = queue
      .then(async () => {
        const resp = await gateway.handleRawLine(line);
        writeResponse(resp);
      })
      .catch((err) => {
        stderr.write(`[governance-mcp-stdio] Request handling error: ${err && err.message ? err.message : String(err)}\n`);
      });
  });

  const shutdown = (signalName) => {
    if (closed) return;
    closed = true;
    if (signalName) {
      stderr.write(`[governance-mcp-stdio] Shutting down on ${signalName}\n`);
    }
    rl.close();
    if (options.exitOnClose !== false && require.main === module) {
      queue.finally(() => process.exit(0));
    }
  };

  rl.on('close', () => shutdown(null));

  if (require.main === module) {
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    stderr.write(`[governance-mcp-stdio] Ready (source=${gateway.submissionSource}, timeoutMs=${gateway.effectiveTimeoutMs})\n`);
  }

  return {
    gateway,
    core,
    close: () => shutdown('close'),
    waitForIdle: () => queue,
  };
}

if (require.main === module) {
  startStdioServer();
}

module.exports = { startStdioServer };

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createGovernanceCore } = require('../../core/src');
const { createMcpHttpServer, createHttpsTunnelSupervisor } = require('./index');

const localAppData = process.env.LOCALAPPDATA;
if (!localAppData || !path.isAbsolute(localAppData)) {
  throw new Error('LOCALAPPDATA must be set to an absolute path.');
}

const dataDir = path.join(localAppData, 'Governance', 'v2', 'test-workspace', 'gov-p1-5', 'e2e-session');
const cloudflaredExe = path.join(localAppData, 'Governance', 'v2', 'tools', 'cloudflared', 'cloudflared.exe');
const tracePath = path.resolve(__dirname, '../../../../reports/p1/evidence/phase-1/live-e2e-trace.jsonl');

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.dirname(tracePath), { recursive: true });

function appendTrace(entry) {
  fs.appendFileSync(tracePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

async function main() {
  const core = createGovernanceCore({ dataDir });
  let existingPolicy = null;
  try {
    existingPolicy = core.owner.readEnrolledPolicy();
  } catch {
    existingPolicy = null;
  }
  if (!existingPolicy) {
    const preview = core.owner.prepareEnrollmentPreview();
    core.owner.enrollOwnerSid({ confirm: true, expectedSid: preview.sid });
  }
  const existingProj = core.registry.getProject('gov-core');
  if (!existingProj) {
    core.registry.registerProject({
      projectId: 'gov-core',
      name: 'Governance',
      canonicalRootPath: 'C:\\PROJECT\\Governance',
      docsRoot: 'docs',
      reportsRoot: 'reports',
      allowedReadRoots: ['docs', 'reports', 'README.md'],
    });
  }

  const server = createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    onAuditEvent: (ev) => appendTrace(ev),
  });
  const info = await server.start();
  console.log(`LOCAL_PORT=${info.port}`);
  console.log(`ISOLATED_DATA_DIR=${dataDir}`);

  const supervisor = createHttpsTunnelSupervisor({ dataDir });
  supervisor.on('ready', ({ publicUrl, pid }) => {
    server.setPublicOrigin(publicUrl);
    appendTrace({ timestampUtc: new Date().toISOString(), eventType: 'tunnel_ready', publicUrl, pid });
    console.log(`READY_PUBLIC_MCP_URL=${publicUrl}/mcp`);
  });
  supervisor.on('error', (err) => {
    console.error(`TUNNEL_ERROR=${err && err.message ? err.message : String(err)}`);
  });

  await supervisor.start({
    localPort: info.port,
    provider: 'cloudflared',
    executable: cloudflaredExe,
  });

  const shutdown = async () => {
    await supervisor.stop();
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

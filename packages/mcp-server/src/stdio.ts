import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { createGovernanceMcpServer } from './server.ts';

function resolveDataDir(argv: string[]): string {
  const idx = argv.indexOf('--data-dir');
  if (idx !== -1 && argv[idx + 1]) {
    return path.resolve(argv[idx + 1]);
  }
  const envDir = process.env.GOVERNANCE_DATA_DIR;
  if (envDir) {
    return path.resolve(envDir);
  }
  const localAppData = process.env.LOCALAPPDATA ?? process.cwd();
  return path.join(localAppData, 'Governance');
}

async function main(): Promise<void> {
  const dataDir = resolveDataDir(process.argv.slice(2));
  const { server, close } = createGovernanceMcpServer({ dataDir });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = () => {
    void close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((err) => {
  process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
  process.exit(1);
});

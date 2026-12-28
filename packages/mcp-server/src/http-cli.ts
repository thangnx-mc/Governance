import { pathToFileURL } from 'node:url';
import { createGovernanceHttpMcpServer } from './http-server.ts';

export interface HttpCliOptions {
  dataDir: string;
  port?: number;
  publicBaseUrl?: string;
  allowedOrigins?: string[];
  allowedRedirectUris?: string[];
  maxRegisteredClients?: number;
}

export function parseHttpCliArgs(argv: string[]): HttpCliOptions {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const key = cur.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error(`MISSING_FLAG_VALUE: --${key}`);
      }
      flags[key] = val;
      i++;
    }
  }
  const dataDir = flags['data-dir'];
  if (!dataDir) {
    throw new Error('MISSING_REQUIRED_FLAG: --data-dir');
  }
  const port = flags['port'] ? Number(flags['port']) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new Error(`INVALID_PORT: ${flags['port']}`);
  }
  const maxRegisteredClients = flags['max-clients'] ? Number(flags['max-clients']) : undefined;
  return {
    dataDir,
    port,
    publicBaseUrl: flags['public-base-url'],
    allowedOrigins: flags['allowed-origins']
      ? flags['allowed-origins'].split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
    allowedRedirectUris: flags['allowed-redirect-uris']
      ? flags['allowed-redirect-uris'].split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
    maxRegisteredClients,
  };
}

export async function startHttpMcpCli(argv: string[]) {
  const opts = parseHttpCliArgs(argv);
  const srv = await createGovernanceHttpMcpServer(opts);
  process.stdout.write(
    JSON.stringify({
      ok: true,
      bindUrl: srv.baseUrl,
      publicBaseUrl: srv.publicBaseUrl,
      port: srv.port,
    }) + '\n',
  );
  return srv;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startHttpMcpCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
    process.exitCode = 1;
  });
}

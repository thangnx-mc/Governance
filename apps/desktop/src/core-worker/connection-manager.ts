import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSystemExecutable, resolveExecutableFromPathExcludingDirs } from '@governance/core';
import { createGovernanceHttpMcpServer } from '@governance/mcp-server';
import { createOAuthPairingCode } from '@governance/owner-cli';
import type { ConnectionStatusSnapshot, PairingCodeSnapshot } from '../shared/ipc-schema.ts';

type RunningMcpHttpServer = Awaited<ReturnType<typeof createGovernanceHttpMcpServer>>;

const DEFAULT_REDIRECT_URIS = ['https://chatgpt.com/connector_platform_oauth_redirect'] as const;

export function resolveMcpLiveDataDir(): string {
  return path.resolve(
    process.env.GOVERNANCE_MCP_DATA_DIR ||
      path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Governance', 'live-data'),
  );
}

function resolveCloudflaredExecutable(): string | null {
  const override = process.env.GOVERNANCE_CLOUDFLARED_BIN;
  if (override && override.trim().length > 0) {
    const resolved = path.resolve(override.trim());
    if (fs.existsSync(resolved)) {
      return resolved;
    }
    return null;
  }
  const localAppTool = path.join(
    process.env.LOCALAPPDATA || os.tmpdir(),
    'Governance',
    'v2',
    'tools',
    'cloudflared',
    'cloudflared.exe',
  );
  if (fs.existsSync(localAppTool)) {
    return localAppTool;
  }
  try {
    return (
      resolveExecutableFromPathExcludingDirs('cloudflared.exe', [process.cwd()]) ??
      resolveExecutableFromPathExcludingDirs('cloudflared', [process.cwd()])
    );
  } catch {
    return null;
  }
}

function killProcessTreeBounded(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    const taskkill = resolveSystemExecutable('taskkill.exe');
    execFileSync(taskkill, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 5_000,
      stdio: 'ignore',
    });
  } catch {
    // Process may already have exited
  }
}

/**
 * Manages the Local MCP HTTP Server and Owner-managed Cloudflare Tunnel
 * from inside core-worker so the Owner never needs PowerShell for daily use.
 */
export class ConnectionManager {
  readonly mcpDataDir: string;
  #mcpServer: RunningMcpHttpServer | null = null;
  #mcpPort: number | null = null;
  #tunnelProc: ChildProcess | null = null;
  #tunnelUrl: string | null = null;
  #tunnelError: string | null = null;

  constructor(mcpDataDir?: string) {
    this.mcpDataDir = mcpDataDir ? path.resolve(mcpDataDir) : resolveMcpLiveDataDir();
    fs.mkdirSync(this.mcpDataDir, { recursive: true });
  }

  getStatus(): ConnectionStatusSnapshot {
    const publicBaseUrl = this.#tunnelUrl ?? this.#mcpServer?.publicBaseUrl ?? null;
    const mcpEndpointUrl = publicBaseUrl ? `${publicBaseUrl.replace(/\/+$/, '')}/mcp` : null;
    return {
      ok: true,
      mcpRunning: Boolean(this.#mcpServer),
      port: this.#mcpPort,
      bindUrl: this.#mcpServer?.baseUrl ?? null,
      publicBaseUrl,
      mcpEndpointUrl,
      tunnelRunning: Boolean(this.#tunnelProc && this.#tunnelProc.exitCode === null && !this.#tunnelProc.killed),
      tunnelUrl: this.#tunnelUrl,
      tunnelError: this.#tunnelError,
      mcpDataDir: this.mcpDataDir,
      clients: this.#mcpServer ? this.#mcpServer.oauth.listRegisteredClients() : [],
    };
  }

  async startMcp(port = 3871): Promise<ConnectionStatusSnapshot> {
    if (this.#mcpServer) {
      return this.getStatus();
    }
    this.#mcpServer = await createGovernanceHttpMcpServer({
      dataDir: this.mcpDataDir,
      port,
      publicBaseUrl: this.#tunnelUrl ?? undefined,
      allowedRedirectUris: [...DEFAULT_REDIRECT_URIS],
    });
    this.#mcpPort = this.#mcpServer.port;
    return this.getStatus();
  }

  async stopMcp(): Promise<ConnectionStatusSnapshot> {
    if (this.#mcpServer) {
      const srv = this.#mcpServer;
      this.#mcpServer = null;
      this.#mcpPort = null;
      await srv.close();
    }
    return this.getStatus();
  }

  async startTunnel(): Promise<ConnectionStatusSnapshot> {
    if (this.#tunnelProc && this.#tunnelProc.exitCode === null && !this.#tunnelProc.killed) {
      return this.getStatus();
    }

    const exe = resolveCloudflaredExecutable();
    if (!exe) {
      this.#tunnelError =
        'Không tìm thấy cloudflared.exe. Hãy cài tại %LOCALAPPDATA%\\Governance\\v2\\tools\\cloudflared\\cloudflared.exe hoặc trong PATH.';
      throw new Error(`CLOUDFLARED_NOT_FOUND: ${this.#tunnelError}`);
    }

    if (!this.#mcpServer) {
      await this.startMcp(3871);
    }
    const targetPort = this.#mcpPort ?? 3871;

    this.#tunnelError = null;
    this.#tunnelUrl = null;

    const ext = path.extname(exe).toLowerCase();
    const isScript = ext === '.mjs' || ext === '.js';
    const spawnExe = isScript ? process.execPath : exe;
    const spawnArgs = isScript
      ? [exe, 'tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${targetPort}`]
      : ['tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${targetPort}`];

    const proc = spawn(spawnExe, spawnArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NoDefaultCurrentDirectoryInExePath: '1',
      },
    });
    this.#tunnelProc = proc;

    const detectedUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.#tunnelError = 'Hết thời gian chờ Cloudflare Tunnel cấp URL (15s).';
        reject(new Error('TUNNEL_START_TIMEOUT'));
      }, 15_000);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(text);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0]);
        }
      };

      proc.stdout?.on('data', handleChunk);
      proc.stderr?.on('data', handleChunk);
      proc.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#tunnelError = err.message;
        reject(err);
      });
      proc.once('exit', (code) => {
        if (this.#tunnelProc === proc) {
          this.#tunnelProc = null;
          this.#tunnelUrl = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.#tunnelError = `cloudflared thoát sớm với mã ${String(code)}.`;
          reject(new Error(`CLOUDFLARED_EXITED_${String(code)}`));
        }
      });
    });

    this.#tunnelUrl = detectedUrl;
    if (this.#mcpServer) {
      const currentPort = this.#mcpPort ?? 3871;
      await this.stopMcp();
      await this.startMcp(currentPort);
    }
    return this.getStatus();
  }

  async stopTunnel(): Promise<ConnectionStatusSnapshot> {
    const proc = this.#tunnelProc;
    this.#tunnelProc = null;
    this.#tunnelUrl = null;
    if (proc && proc.pid) {
      killProcessTreeBounded(proc.pid);
    }
    if (this.#mcpServer) {
      const currentPort = this.#mcpPort ?? 3871;
      await this.stopMcp();
      await this.startMcp(currentPort);
    }
    return this.getStatus();
  }

  createOwnerPairingCode(): PairingCodeSnapshot {
    const res = createOAuthPairingCode(
      { dataDir: this.mcpDataDir },
      { stdinIsTty: true, stdoutIsTty: true },
    );
    return {
      ok: true,
      ...res,
    };
  }

  revokeClient(clientId: string): ConnectionStatusSnapshot {
    this.#mcpServer?.oauth.revokeClient(clientId);
    return this.getStatus();
  }

  async dispose(): Promise<void> {
    const proc = this.#tunnelProc;
    this.#tunnelProc = null;
    this.#tunnelUrl = null;
    if (proc && proc.pid) {
      killProcessTreeBounded(proc.pid);
    }
    if (this.#mcpServer) {
      const srv = this.#mcpServer;
      this.#mcpServer = null;
      this.#mcpPort = null;
      await srv.close().catch(() => {});
    }
  }
}

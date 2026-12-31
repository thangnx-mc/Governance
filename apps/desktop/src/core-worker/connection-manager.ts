import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSystemExecutable, resolveExecutableFromPathExcludingDirs } from '@governance/core';
import { createGovernanceHttpMcpServer } from '@governance/mcp-server';
import { createOAuthPairingCode } from '@governance/owner-cli';
import type { ConnectionStatusSnapshot, PairingCodeSnapshot } from '../shared/ipc-schema.ts';

type RunningMcpHttpServer = Awaited<ReturnType<typeof createGovernanceHttpMcpServer>>;
export type PublicUrlMode = 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | 'CUSTOM_PUBLIC_URL';

const DEFAULT_REDIRECT_URIS = ['https://chatgpt.com/connector_platform_oauth_redirect'] as const;
const DEFAULT_CLOUDFLARE_DNS_INITIAL_DELAY_MS = 30_000;
const DEFAULT_TAILSCALE_DNS_INITIAL_DELAY_MS = 2_000;
const DEFAULT_DNS_POLL_INTERVAL_MS = 5_000;
const MAX_DNS_POLL_ATTEMPTS = 30;

export interface ConnectionPersistedConfig {
  readonly publicUrlMode: PublicUrlMode;
  readonly customPublicBaseUrl: string | null;
}

export interface ConnectionManagerOptions {
  readonly mcpDataDir?: string;
  readonly getConfig?: () => ConnectionPersistedConfig;
  readonly setConfig?: (cfg: ConnectionPersistedConfig) => void;
}

export function resolveMcpLiveDataDir(): string {
  return path.resolve(
    process.env.GOVERNANCE_MCP_DATA_DIR ||
      path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Governance', 'live-data'),
  );
}

function resolveEnvDurationMs(name: string, fallbackMs: number): number {
  const raw = process.env[name];
  if (!raw) return fallbackMs;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallbackMs;
}

function normalizeCustomPublicBaseUrl(rawUrl: string | undefined): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('INVALID_PUBLIC_BASE_URL: Địa chỉ công khai riêng không được để trống.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('INVALID_PUBLIC_BASE_URL: Địa chỉ công khai riêng không đúng định dạng URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('INVALID_PUBLIC_BASE_URL: Địa chỉ công khai riêng bắt buộc phải dùng HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('INVALID_PUBLIC_BASE_URL: Địa chỉ công khai riêng không được chứa thông tin đăng nhập.');
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error(
      'INVALID_PUBLIC_BASE_URL: Chỉ nhập origin HTTPS (ví dụ https://mcp.example.com), không kèm đường dẫn hoặc tham số.',
    );
  }
  return parsed.origin;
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

function resolveTailscaleExecutable(): string | null {
  const override = process.env.GOVERNANCE_TAILSCALE_BIN;
  if (override && override.trim().length > 0) {
    const resolved = path.resolve(override.trim());
    if (fs.existsSync(resolved)) {
      return resolved;
    }
    return null;
  }
  const programFilesExe = path.join(
    process.env.ProgramFiles || 'C:\\Program Files',
    'Tailscale',
    'tailscale.exe',
  );
  if (fs.existsSync(programFilesExe)) {
    return programFilesExe;
  }
  try {
    return (
      resolveExecutableFromPathExcludingDirs('tailscale.exe', [process.cwd()]) ??
      resolveExecutableFromPathExcludingDirs('tailscale', [process.cwd()])
    );
  } catch {
    return null;
  }
}

function classifyTailscaleFailure(rawOutput: string): string {
  const lower = rawOutput.toLowerCase();
  if (
    lower.includes('logged out') ||
    lower.includes('needslogin') ||
    lower.includes('not logged in') ||
    lower.includes('tailscale up')
  ) {
    return 'Tailscale chưa đăng nhập. Hãy mở ứng dụng Tailscale trên Windows và đăng nhập tài khoản trước khi bật Funnel.';
  }
  if (
    lower.includes('funnel is not enabled') ||
    lower.includes('funnel not available') ||
    lower.includes('enable funnel') ||
    lower.includes('magicdns') ||
    lower.includes('https certificates') ||
    lower.includes('access denied') ||
    lower.includes('acl')
  ) {
    return 'Tailnet chưa bật MagicDNS, HTTPS hoặc quyền Funnel. Hãy vào trang quản trị Tailscale (Admin Console) để bật MagicDNS, HTTPS Certificates và thêm thuộc tính "funnel" trong ACL.';
  }
  return 'Không thể khởi chạy Tailscale Funnel. Hãy kiểm tra Tailscale đang chạy, đã đăng nhập và đã bật Funnel trên Tailnet.';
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
 * Manages the Local MCP HTTP Server and Owner-managed Tunnel (Tailscale Funnel primary,
 * Cloudflare Quick Tunnel backup, or Custom Public URL) from inside core-worker.
 */
export class ConnectionManager {
  readonly mcpDataDir: string;
  readonly #getConfig?: () => ConnectionPersistedConfig;
  readonly #setConfig?: (cfg: ConnectionPersistedConfig) => void;
  #mcpServer: RunningMcpHttpServer | null = null;
  #mcpPort: number | null = null;
  #tunnelProc: ChildProcess | null = null;
  #activeTunnelKind: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | null = null;
  #tunnelUrl: string | null = null;
  #tunnelDnsState: 'IDLE' | 'WAITING_DNS' | 'READY' | 'FAILED' = 'IDLE';
  #tunnelDnsLastCheckedAtUtc: string | null = null;
  #tunnelError: string | null = null;
  #tunnelGuidance: string | null = null;
  #dnsProbeTimer: NodeJS.Timeout | null = null;
  #dnsProbeGen = 0;
  #publicUrlMode: PublicUrlMode = 'TAILSCALE_FUNNEL';
  #customPublicBaseUrl: string | null = null;
  #tunnelStoppedByKillSwitch = false;

  constructor(options?: string | ConnectionManagerOptions) {
    const opts: ConnectionManagerOptions =
      typeof options === 'string' ? { mcpDataDir: options } : (options ?? {});
    this.mcpDataDir = opts.mcpDataDir ? path.resolve(opts.mcpDataDir) : resolveMcpLiveDataDir();
    fs.mkdirSync(this.mcpDataDir, { recursive: true });
    this.#getConfig = opts.getConfig;
    this.#setConfig = opts.setConfig;
    if (this.#getConfig) {
      const persisted = this.#getConfig();
      this.#publicUrlMode = persisted.publicUrlMode;
      this.#customPublicBaseUrl = persisted.customPublicBaseUrl;
    }
  }

  #cancelDnsProbe(): void {
    this.#dnsProbeGen += 1;
    if (this.#dnsProbeTimer) {
      clearTimeout(this.#dnsProbeTimer);
      this.#dnsProbeTimer = null;
    }
  }

  #scheduleDnsProbe(detectedUrl: string, kind: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL'): void {
    this.#cancelDnsProbe();
    const gen = this.#dnsProbeGen;
    const probeOrigin = (process.env.GOVERNANCE_TUNNEL_PROBE_BASE_URL || detectedUrl).replace(/\/+$/, '');
    const probeUrl = `${probeOrigin}/.well-known/oauth-authorization-server`;
    const defaultInitialDelay =
      kind === 'QUICK_TUNNEL'
        ? DEFAULT_CLOUDFLARE_DNS_INITIAL_DELAY_MS
        : DEFAULT_TAILSCALE_DNS_INITIAL_DELAY_MS;
    const initialDelayMs = resolveEnvDurationMs('GOVERNANCE_TUNNEL_DNS_INITIAL_DELAY_MS', defaultInitialDelay);
    const pollIntervalMs = resolveEnvDurationMs(
      'GOVERNANCE_TUNNEL_DNS_POLL_INTERVAL_MS',
      DEFAULT_DNS_POLL_INTERVAL_MS,
    );

    const runAttempt = async (attempt: number): Promise<void> => {
      if (gen !== this.#dnsProbeGen) return;
      if (!this.#tunnelProc || this.#tunnelProc.exitCode !== null || this.#tunnelProc.killed) {
        return;
      }
      this.#tunnelDnsLastCheckedAtUtc = new Date().toISOString();
      try {
        const resp = await fetch(probeUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(5_000),
        });
        if (gen !== this.#dnsProbeGen) return;
        if (resp.status === 200) {
          this.#tunnelDnsState = 'READY';
          this.#tunnelError = null;
          return;
        }
      } catch {
        if (gen !== this.#dnsProbeGen) return;
      }

      if (attempt >= MAX_DNS_POLL_ATTEMPTS) {
        this.#tunnelDnsState = 'FAILED';
        this.#tunnelError =
          kind === 'TAILSCALE_FUNNEL'
            ? 'Tailscale Funnel đã bật nhưng URL công khai chưa phản hồi HTTP 200 sau nhiều lần kiểm tra.'
            : 'Quick Tunnel đã bật nhưng DNS công khai chưa sẵn sàng sau nhiều lần kiểm tra.';
        this.#tunnelGuidance =
          kind === 'TAILSCALE_FUNNEL'
            ? 'Kiểm tra lại kết nối Internet và cấu hình Tailnet Funnel (MagicDNS + HTTPS), hoặc chuyển sang Cloudflare Quick Tunnel dự phòng.'
            : 'Hãy thử tắt/bật lại Quick Tunnel, hoặc chuyển sang Tailscale Funnel / Địa chỉ công khai riêng.';
        return;
      }

      this.#dnsProbeTimer = setTimeout(() => {
        void runAttempt(attempt + 1);
      }, pollIntervalMs);
      this.#dnsProbeTimer.unref?.();
    };

    // For Cloudflare Quick Tunnel, wait 30s before first DNS lookup to avoid Windows NXDOMAIN negative caching.
    this.#dnsProbeTimer = setTimeout(() => {
      void runAttempt(1);
    }, initialDelayMs);
    this.#dnsProbeTimer.unref?.();
  }

  #effectivePublicBaseUrl(): string | undefined {
    if (this.#publicUrlMode === 'CUSTOM_PUBLIC_URL') {
      return this.#customPublicBaseUrl ?? undefined;
    }
    return this.#tunnelUrl ?? undefined;
  }

  getStatus(): ConnectionStatusSnapshot {
    const tunnelRunning = Boolean(
      this.#tunnelProc && this.#tunnelProc.exitCode === null && !this.#tunnelProc.killed,
    );
    const publicBaseUrl =
      this.#publicUrlMode === 'CUSTOM_PUBLIC_URL'
        ? this.#customPublicBaseUrl
        : (this.#tunnelUrl ?? this.#mcpServer?.publicBaseUrl ?? null);
    const mcpEndpointUrl = publicBaseUrl ? `${publicBaseUrl.replace(/\/+$/, '')}/mcp` : null;
    const tunnelReady =
      this.#publicUrlMode === 'CUSTOM_PUBLIC_URL'
        ? Boolean(this.#mcpServer && this.#customPublicBaseUrl)
        : tunnelRunning && this.#tunnelDnsState === 'READY';

    return {
      ok: true,
      mcpRunning: Boolean(this.#mcpServer),
      port: this.#mcpPort,
      bindUrl: this.#mcpServer?.baseUrl ?? null,
      publicBaseUrl,
      mcpEndpointUrl,
      publicUrlMode: this.#publicUrlMode,
      customPublicBaseUrl: this.#customPublicBaseUrl,
      activeTunnelKind: tunnelRunning ? this.#activeTunnelKind : null,
      tunnelRunning,
      tunnelStoppedByKillSwitch: this.#tunnelStoppedByKillSwitch && !tunnelRunning,
      tunnelUrl: this.#tunnelUrl,
      tunnelDnsState: this.#tunnelDnsState,
      tunnelReady,
      tunnelDnsLastCheckedAtUtc: this.#tunnelDnsLastCheckedAtUtc,
      tunnelError: this.#tunnelError,
      tunnelGuidance: this.#tunnelGuidance,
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
      publicBaseUrl: this.#effectivePublicBaseUrl(),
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

  async setPublicUrlConfig(input: {
    mode: PublicUrlMode;
    customPublicBaseUrl?: string;
  }): Promise<ConnectionStatusSnapshot> {
    let nextCustomUrl = this.#customPublicBaseUrl;
    if (input.mode === 'CUSTOM_PUBLIC_URL') {
      nextCustomUrl = normalizeCustomPublicBaseUrl(input.customPublicBaseUrl);
    }

    const modeChanged = this.#publicUrlMode !== input.mode;
    this.#publicUrlMode = input.mode;
    this.#customPublicBaseUrl = nextCustomUrl;
    this.#setConfig?.({
      publicUrlMode: this.#publicUrlMode,
      customPublicBaseUrl: this.#customPublicBaseUrl,
    });

    if (input.mode === 'CUSTOM_PUBLIC_URL' || modeChanged) {
      this.#cancelDnsProbe();
      this.#tunnelStoppedByKillSwitch = false;
      this.#tunnelDnsState = 'IDLE';
      this.#tunnelDnsLastCheckedAtUtc = null;
      this.#tunnelError = null;
      this.#tunnelGuidance = null;
      if (this.#tunnelProc && this.#tunnelProc.pid) {
        const pid = this.#tunnelProc.pid;
        this.#tunnelProc = null;
        this.#activeTunnelKind = null;
        this.#tunnelUrl = null;
        killProcessTreeBounded(pid);
      }
    }

    if (this.#mcpServer) {
      const currentPort = this.#mcpPort ?? 3871;
      await this.stopMcp();
      await this.startMcp(currentPort);
    }

    return this.getStatus();
  }

  async startTunnel(): Promise<ConnectionStatusSnapshot> {
    const kind: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' =
      this.#publicUrlMode === 'QUICK_TUNNEL' ? 'QUICK_TUNNEL' : 'TAILSCALE_FUNNEL';
    if (this.#publicUrlMode === 'CUSTOM_PUBLIC_URL') {
      this.#publicUrlMode = 'TAILSCALE_FUNNEL';
      this.#setConfig?.({
        publicUrlMode: 'TAILSCALE_FUNNEL',
        customPublicBaseUrl: this.#customPublicBaseUrl,
      });
    }

    if (this.#tunnelProc && this.#tunnelProc.exitCode === null && !this.#tunnelProc.killed) {
      return this.getStatus();
    }

    const exe = kind === 'TAILSCALE_FUNNEL' ? resolveTailscaleExecutable() : resolveCloudflaredExecutable();
    if (!exe) {
      this.#tunnelDnsState = 'FAILED';
      if (kind === 'TAILSCALE_FUNNEL') {
        this.#tunnelError = 'Không tìm thấy tailscale.exe.';
        this.#tunnelGuidance =
          'Chưa cài Tailscale. Hãy cài Tailscale cho Windows (https://tailscale.com/download/windows), đăng nhập và bật Funnel trên Tailnet, hoặc chuyển sang Cloudflare Quick Tunnel dự phòng.';
        throw new Error(`TAILSCALE_NOT_FOUND: ${this.#tunnelGuidance}`);
      }
      this.#tunnelError = 'Không tìm thấy cloudflared.exe.';
      this.#tunnelGuidance =
        'Hãy cài cloudflared tại %LOCALAPPDATA%\\Governance\\v2\\tools\\cloudflared\\cloudflared.exe hoặc trong PATH.';
      throw new Error(`CLOUDFLARED_NOT_FOUND: ${this.#tunnelGuidance}`);
    }

    if (!this.#mcpServer) {
      await this.startMcp(3871);
    }
    const targetPort = this.#mcpPort ?? 3871;

    this.#cancelDnsProbe();
    this.#tunnelStoppedByKillSwitch = false;
    this.#tunnelError = null;
    this.#tunnelGuidance = null;
    this.#tunnelUrl = null;
    this.#tunnelDnsState = 'IDLE';
    this.#tunnelDnsLastCheckedAtUtc = null;
    this.#activeTunnelKind = kind;

    const ext = path.extname(exe).toLowerCase();
    const isScript = ext === '.mjs' || ext === '.js';
    const spawnExe = isScript ? process.execPath : exe;
    const rawArgs =
      kind === 'TAILSCALE_FUNNEL'
        ? ['funnel', String(targetPort)]
        : ['tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${targetPort}`];
    const spawnArgs = isScript ? [exe, ...rawArgs] : rawArgs;

    const proc = spawn(spawnExe, spawnArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NoDefaultCurrentDirectoryInExePath: '1',
      },
    });
    this.#tunnelProc = proc;

    const urlPattern =
      kind === 'TAILSCALE_FUNNEL'
        ? /https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?/i
        : /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

    const detectedUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let outputBuffer = '';
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.#tunnelDnsState = 'FAILED';
        this.#tunnelError =
          kind === 'TAILSCALE_FUNNEL'
            ? 'Hết thời gian chờ Tailscale Funnel cấp URL .ts.net (15s).'
            : 'Hết thời gian chờ Cloudflare Tunnel cấp URL (15s).';
        if (kind === 'TAILSCALE_FUNNEL') {
          this.#tunnelGuidance = classifyTailscaleFailure(outputBuffer);
        }
        if (proc.pid) killProcessTreeBounded(proc.pid);
        reject(new Error('TUNNEL_START_TIMEOUT'));
      }, 15_000);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        outputBuffer += text;
        if (outputBuffer.length > 4096) {
          outputBuffer = outputBuffer.slice(-4096);
        }
        const match = urlPattern.exec(text);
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
        this.#tunnelDnsState = 'FAILED';
        this.#tunnelError = err.message;
        if (kind === 'TAILSCALE_FUNNEL') {
          this.#tunnelGuidance = classifyTailscaleFailure(err.message);
        }
        reject(err);
      });
      proc.once('exit', (code) => {
        if (this.#tunnelProc === proc) {
          this.#cancelDnsProbe();
          this.#tunnelProc = null;
          this.#activeTunnelKind = null;
          this.#tunnelUrl = null;
          this.#tunnelDnsState = 'IDLE';
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.#tunnelDnsState = 'FAILED';
          this.#tunnelError =
            kind === 'TAILSCALE_FUNNEL'
              ? `tailscale funnel thoát sớm với mã ${String(code)}.`
              : `cloudflared thoát sớm với mã ${String(code)}.`;
          if (kind === 'TAILSCALE_FUNNEL') {
            this.#tunnelGuidance = classifyTailscaleFailure(outputBuffer);
          }
          reject(new Error(`TUNNEL_EXITED_${String(code)}`));
        }
      });
    });

    this.#tunnelUrl = detectedUrl;
    this.#tunnelDnsState = 'WAITING_DNS';
    if (this.#mcpServer) {
      const currentPort = this.#mcpPort ?? 3871;
      await this.stopMcp();
      await this.startMcp(currentPort);
    }
    this.#scheduleDnsProbe(detectedUrl, kind);
    return this.getStatus();
  }

  async stopTunnel(options?: { byKillSwitch?: boolean }): Promise<ConnectionStatusSnapshot> {
    this.#cancelDnsProbe();
    const proc = this.#tunnelProc;
    const wasRunning = Boolean(proc && proc.exitCode === null && !proc.killed);
    this.#tunnelStoppedByKillSwitch = Boolean(options?.byKillSwitch && wasRunning);
    this.#tunnelProc = null;
    this.#activeTunnelKind = null;
    this.#tunnelUrl = null;
    this.#tunnelDnsState = 'IDLE';
    this.#tunnelDnsLastCheckedAtUtc = null;
    this.#tunnelError = null;
    this.#tunnelGuidance = null;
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
    this.#cancelDnsProbe();
    const proc = this.#tunnelProc;
    this.#tunnelProc = null;
    this.#activeTunnelKind = null;
    this.#tunnelUrl = null;
    this.#tunnelDnsState = 'IDLE';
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

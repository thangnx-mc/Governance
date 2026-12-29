import { execFile, spawn } from 'node:child_process';
import { buildSanitizedChildEnv, isDeniedSecretEnvKey, SecretRedactor } from '@governance/core';
import {
  type IProviderAdapter,
  type ProviderCapabilityManifest,
  type ProviderEvent,
  type ProviderHealthStatus,
  type ProviderPolicyContext,
  type ProviderSessionContext,
} from './types.ts';
import { validateCapabilityManifest } from './validation.ts';

export const DEFAULT_SAFE_WIN_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'COMSPEC',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
];

async function killProcessTreeWindows(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    execFile(
      'taskkill.exe',
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: 3000 },
      () => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already exited.
        }
        resolve();
      },
    );
  });
}

function buildCliChildEnv(
  envAllowlist: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const sanitized = buildSanitizedChildEnv(envAllowlist, process.env);
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (!isDeniedSecretEnvKey(key) && typeof value === 'string') {
        sanitized[key] = value;
      }
    }
  }
  return sanitized;
}

export interface SupervisedCliAdapterOptions {
  readonly adapterId: string;
  readonly displayName: string;
  readonly executable: string;
  readonly buildArgs: (
    prompt: string,
    sessionContext: ProviderSessionContext,
    policyContext: ProviderPolicyContext,
  ) => string[];
  readonly cwd: string;
  readonly version?: string;
  readonly envAllowlist?: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly outputFormat?: 'stream-json' | 'json' | 'text';
  readonly healthArgs?: readonly string[];
}

/**
 * Supervised CLI provider adapter with sanitized environment and process-tree termination.
 */
export class SupervisedCliAdapter implements IProviderAdapter {
  private readonly manifest: ProviderCapabilityManifest;
  private readonly executable: string;
  private readonly buildArgs: SupervisedCliAdapterOptions['buildArgs'];
  private readonly cwd: string;
  private readonly envAllowlist: readonly string[];
  private readonly extraEnv?: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly outputFormat: 'stream-json' | 'json' | 'text';
  private readonly healthArgs: readonly string[];
  private readonly redactor = new SecretRedactor();

  constructor(options: SupervisedCliAdapterOptions) {
    this.executable = options.executable;
    this.buildArgs = options.buildArgs;
    this.cwd = options.cwd;
    this.envAllowlist = options.envAllowlist ?? DEFAULT_SAFE_WIN_ENV_ALLOWLIST;
    this.extraEnv = options.extraEnv;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.outputFormat = options.outputFormat ?? 'stream-json';
    this.healthArgs = options.healthArgs ?? ['--version'];
    this.manifest = validateCapabilityManifest({
      adapterId: options.adapterId,
      displayName: options.displayName,
      kind: 'CLI',
      version: options.version ?? '1.0.0',
      health: 'READY',
      capabilities: {
        streaming: true,
        toolCalling: true,
        nativeSessions: false,
        sessionResume: false,
        fileEdit: true,
        shellExec: true,
        mcpClient: false,
        structuredOutput: this.outputFormat !== 'text',
        cancellation: true,
        usageTelemetry: true,
      },
    });
  }

  getManifest(): ProviderCapabilityManifest {
    return this.manifest;
  }

  async checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus> {
    if (signal?.aborted) {
      return 'UNAVAILABLE';
    }
    const env = buildCliChildEnv(this.envAllowlist, this.extraEnv);
    return new Promise<ProviderHealthStatus>((resolve) => {
      const child = spawn(this.executable, [...this.healthArgs], {
        cwd: this.cwd,
        env,
        stdio: ['ignore', 'ignore', 'ignore'],
        windowsHide: true,
        shell: false,
      });
      let settled = false;
      const finish = (status: ProviderHealthStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(status);
      };
      const onAbort = () => {
        if (child.pid) {
          void killProcessTreeWindows(child.pid).finally(() => finish('UNAVAILABLE'));
        } else {
          finish('UNAVAILABLE');
        }
      };
      const timer = setTimeout(onAbort, 5000);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', () => finish('UNAVAILABLE'));
      child.once('exit', (code) => finish(code === 0 ? 'READY' : 'UNAVAILABLE'));
    });
  }

  async *startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    const args = this.buildArgs(prompt, sessionContext, policyContext);
    const env = buildCliChildEnv(this.envAllowlist, this.extraEnv);
    const child = spawn(this.executable, args, {
      cwd: this.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    const queue: Array<ProviderEvent | null> = [];
    let notify: (() => void) | null = null;
    const wake = () => {
      if (notify) {
        const fn = notify;
        notify = null;
        fn();
      }
    };
    let emittedComplete = false;
    const push = (item: ProviderEvent | null) => {
      if (item !== null && item.type === 'TURN_COMPLETE') {
        emittedComplete = true;
      }
      queue.push(item);
      wake();
    };

    let stderrBuf = '';
    let stdoutBuf = '';
    let ndjsonRemainder = '';
    let timedOut = false;
    let exited = false;
    let exitCode: number | null = null;
    let killPromise: Promise<void> | null = null;

    const terminateTree = (): Promise<void> => {
      if (!killPromise) {
        killPromise = child.pid ? killProcessTreeWindows(child.pid) : Promise.resolve();
      }
      return killPromise;
    };

    const onAbort = () => {
      void terminateTree();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const effectiveTimeoutMs = policyContext.timeoutMs ?? this.timeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateTree();
    }, effectiveTimeoutMs);

    const handleNdjsonLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (
          parsed.type === 'TEXT_DELTA' ||
          parsed.type === 'TOOL_INTENT' ||
          parsed.type === 'USAGE' ||
          parsed.type === 'ERROR' ||
          parsed.type === 'TURN_COMPLETE'
        ) {
          push(this.redactor.redactValue(parsed) as unknown as ProviderEvent);
          return;
        }
        if ((parsed.type === 'text' || parsed.type === 'message') && typeof (parsed.delta ?? parsed.text ?? parsed.content) === 'string') {
          const text = String(parsed.delta ?? parsed.text ?? parsed.content);
          push({
            type: 'TEXT_DELTA',
            delta: this.redactor.redactString(text),
            timestampUtc: new Date().toISOString(),
          });
          return;
        }
        if (typeof parsed.response === 'string') {
          push({
            type: 'TEXT_DELTA',
            delta: this.redactor.redactString(parsed.response),
            timestampUtc: new Date().toISOString(),
          });
          if (parsed.status === 'SUCCESS') {
            push({
              type: 'TURN_COMPLETE',
              finishReason: 'STOP',
              timestampUtc: new Date().toISOString(),
            });
          }
        }
      } catch {
        push({
          type: 'TEXT_DELTA',
          delta: this.redactor.redactString(trimmed),
          timestampUtc: new Date().toISOString(),
        });
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (this.outputFormat === 'stream-json') {
        ndjsonRemainder += chunk;
        let idx = ndjsonRemainder.indexOf('\n');
        while (idx !== -1) {
          const line = ndjsonRemainder.slice(0, idx);
          ndjsonRemainder = ndjsonRemainder.slice(idx + 1);
          handleNdjsonLine(line);
          idx = ndjsonRemainder.indexOf('\n');
        }
      } else if (this.outputFormat === 'json') {
        stdoutBuf += chunk;
      } else {
        push({
          type: 'TEXT_DELTA',
          delta: this.redactor.redactString(chunk),
          timestampUtc: new Date().toISOString(),
        });
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderrBuf.length < 32_768) {
        stderrBuf += chunk;
      }
    });

    child.once('error', (err) => {
      exited = true;
      push({
        type: 'ERROR',
        code: 'CLI_SPAWN_ERROR',
        message: this.redactor.redactString(err.message),
        retryable: false,
        timestampUtc: new Date().toISOString(),
      });
      push({
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      });
      push(null);
    });

    child.once('close', (code) => {
      exited = true;
      exitCode = code;
      if (this.outputFormat === 'stream-json' && ndjsonRemainder.trim()) {
        handleNdjsonLine(ndjsonRemainder);
        ndjsonRemainder = '';
      } else if (this.outputFormat === 'json' && stdoutBuf.trim()) {
        handleNdjsonLine(stdoutBuf);
      }

      if (signal?.aborted) {
        push({
          type: 'TURN_COMPLETE',
          finishReason: 'CANCELLED',
          timestampUtc: new Date().toISOString(),
        });
      } else if (timedOut) {
        push({
          type: 'ERROR',
          code: 'CLI_TIMEOUT',
          message: `CLI process timed out after ${effectiveTimeoutMs}ms`,
          retryable: true,
          timestampUtc: new Date().toISOString(),
        });
        push({
          type: 'TURN_COMPLETE',
          finishReason: 'ERROR',
          timestampUtc: new Date().toISOString(),
        });
      } else if (code !== 0) {
        const redactedErr = this.redactor.redactString(stderrBuf.trim() || `CLI exited with code ${String(code)}`);
        push({
          type: 'ERROR',
          code: 'CLI_NON_ZERO_EXIT',
          message: redactedErr,
          retryable: false,
          timestampUtc: new Date().toISOString(),
        });
        push({
          type: 'TURN_COMPLETE',
          finishReason: 'ERROR',
          timestampUtc: new Date().toISOString(),
        });
      } else if (!emittedComplete) {
        push({
          type: 'TURN_COMPLETE',
          finishReason: 'STOP',
          timestampUtc: new Date().toISOString(),
        });
      }
      push(null);
    });

    try {
      while (true) {
        if (queue.length === 0) {
          if (signal?.aborted && !exited) {
            await terminateTree();
          }
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
          continue;
        }
        const item = queue.shift();
        if (item === null || item === undefined) {
          break;
        }
        yield item;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (!exited) {
        await terminateTree();
      }
      void exitCode;
    }
  }
}

/**
 * Factory for Antigravity CLI (`agy`) adapter.
 * LUU Y: Co lenh (`-p`, `--output-format stream-json`) va dinh dang output cua `agy`
 * CHUA KIEM CHUNG voi ban that; chi coi la gia dinh cho toi khi Owner chay thu.
 */
export function createAntigravityCliAdapter(options: {
  readonly cwd: string;
  readonly executable?: string;
  readonly timeoutMs?: number;
}): SupervisedCliAdapter {
  return new SupervisedCliAdapter({
    adapterId: 'antigravity-cli',
    displayName: 'Antigravity CLI (agy)',
    executable: options.executable ?? 'agy',
    cwd: options.cwd,
    outputFormat: 'stream-json',
    timeoutMs: options.timeoutMs,
    buildArgs: (prompt) => ['-p', prompt, '--output-format', 'stream-json'],
  });
}

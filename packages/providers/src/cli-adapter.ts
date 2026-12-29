import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  buildSanitizedChildEnv,
  isDeniedSecretEnvKey,
  resolveExecutableFromPathExcludingDirs,
  resolveSystemExecutable,
  SecretRedactor,
  withSafeChildEnv,
} from '@governance/core';
import {
  ProviderError,
  type IProviderAdapter,
  type ProviderCapabilities,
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
    let taskkillExe = 'taskkill.exe';
    try {
      taskkillExe = resolveSystemExecutable('taskkill.exe');
    } catch {
      // Fallback to SIGKILL below if taskkill cannot be resolved
    }
    execFile(
      taskkillExe,
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: 3000, env: withSafeChildEnv(process.env) },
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

export function assertNoForbiddenCliArgs(args: readonly string[]): void {
  for (const arg of args) {
    const lower = arg.trim().toLowerCase();
    if (
      lower === '--dangerously-skip-permissions' ||
      lower.startsWith('--dangerously-skip-permissions=')
    ) {
      throw new ProviderError(
        'INVALID_MANIFEST',
        'Forbidden CLI argument: --dangerously-skip-permissions is not permitted',
      );
    }
  }
}

function extractUsage(
  rawUsage: unknown,
): { inputTokens: number; outputTokens: number; totalTokens: number } | null {
  if (typeof rawUsage !== 'object' || rawUsage === null) {
    return null;
  }
  const u = rawUsage as Record<string, unknown>;
  const rawIn = u.input_tokens ?? u.inputTokens;
  const rawOut = u.output_tokens ?? u.outputTokens;
  const rawTotal = u.total_tokens ?? u.totalTokens;
  if (
    typeof rawIn !== 'number' ||
    !Number.isInteger(rawIn) ||
    rawIn < 0 ||
    typeof rawOut !== 'number' ||
    !Number.isInteger(rawOut) ||
    rawOut < 0
  ) {
    return null;
  }
  const totalTokens =
    typeof rawTotal === 'number' && Number.isInteger(rawTotal) && rawTotal >= 0
      ? rawTotal
      : rawIn + rawOut;
  return { inputTokens: rawIn, outputTokens: rawOut, totalTokens };
}

function buildCliChildEnv(
  envAllowlist: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const sanitized = withSafeChildEnv(buildSanitizedChildEnv(envAllowlist, process.env));
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (!isDeniedSecretEnvKey(key) && typeof value === 'string') {
        sanitized[key] = value;
      }
    }
  }
  return sanitized;
}

function normalizeComparePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDirectory(candidatePath: string, parentDir: string): boolean {
  const normCandidate = normalizeComparePath(candidatePath);
  const normParent = normalizeComparePath(parentDir);
  const rel = path.relative(normParent, normCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const PLAN_READONLY_TOOL_ALLOWLIST = new Set([
  'view_file',
  'list_dir',
  'grep_search',
  'find_by_name',
  'list_permissions',
  'ask_question',
  'ask_permission',
  'ask_custom_permission',
  'finish',
  'wait',
  'wait_5_seconds',
]);

const PLAN_BRAIN_WRITE_TOOL_ALLOWLIST = new Set([
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

function detectDisallowedPlanToolStep(
  toolName: string,
  toolInfo: unknown,
  allowedBrainDir: string,
): string | null {
  const name = toolName.trim().toLowerCase();
  if (PLAN_READONLY_TOOL_ALLOWLIST.has(name)) {
    return null;
  }

  if (PLAN_BRAIN_WRITE_TOOL_ALLOWLIST.has(name)) {
    const info = typeof toolInfo === 'object' && toolInfo !== null ? (toolInfo as Record<string, unknown>) : {};
    const params =
      typeof info.parameters === 'object' && info.parameters !== null
        ? (info.parameters as Record<string, unknown>)
        : {};
    const pathKeys = ['path', 'Path', 'TargetFile', 'file_path', 'filePath', 'target_path', 'destination', 'AbsolutePath'];
    let candidatePath: string | null = null;
    for (const key of pathKeys) {
      if (typeof params[key] === 'string' && params[key].trim().length > 0) {
        candidatePath = params[key];
        break;
      }
    }
    if (candidatePath && isInsideDirectory(candidatePath, allowedBrainDir)) {
      return null;
    }
    return 'file write outside agy brain directory';
  }

  return 'non-allowlisted tool';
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
  readonly capabilities?: Partial<ProviderCapabilities>;
  readonly restrictPlanToolSteps?: boolean;
  readonly allowedBrainDir?: string;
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
  private readonly restrictPlanToolSteps: boolean;
  private readonly allowedBrainDir: string;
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
    this.restrictPlanToolSteps = options.restrictPlanToolSteps ?? false;
    this.allowedBrainDir =
      options.allowedBrainDir ?? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
    assertNoForbiddenCliArgs(this.healthArgs);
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
        ...options.capabilities,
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
    let resolvedExecutable: string;
    try {
      resolvedExecutable = resolveExecutableFromPathExcludingDirs(this.executable, [this.cwd]);
    } catch {
      return 'UNAVAILABLE';
    }
    return new Promise<ProviderHealthStatus>((resolve) => {
      const child = spawn(resolvedExecutable, [...this.healthArgs], {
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
    assertNoForbiddenCliArgs(args);
    const env = buildCliChildEnv(this.envAllowlist, this.extraEnv);
    let resolvedExecutable: string;
    try {
      resolvedExecutable = resolveExecutableFromPathExcludingDirs(this.executable, [this.cwd]);
    } catch (err) {
      const msg = this.redactor.redactString(err instanceof Error ? err.message : String(err));
      yield {
        type: 'ERROR',
        code: 'CLI_EXECUTABLE_NOT_RESOLVED',
        message: msg,
        retryable: false,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }
    const child = spawn(resolvedExecutable, args, {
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
    let emittedTextDelta = false;
    let sawError = false;
    const push = (item: ProviderEvent | null) => {
      if (item !== null) {
        if (item.type === 'TURN_COMPLETE') {
          emittedComplete = true;
        } else if (item.type === 'TEXT_DELTA') {
          emittedTextDelta = true;
        } else if (item.type === 'ERROR') {
          sawError = true;
        }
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
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        push({
          type: 'ERROR',
          code: 'CLI_UNRECOGNIZED_OUTPUT',
          message: `Unrecognized non-JSON CLI output: ${this.redactor.redactString(trimmed)}`,
          retryable: false,
          timestampUtc: new Date().toISOString(),
        });
        return;
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        push({
          type: 'ERROR',
          code: 'CLI_UNRECOGNIZED_OUTPUT',
          message: `Unrecognized CLI JSON value: ${this.redactor.redactString(trimmed)}`,
          retryable: false,
          timestampUtc: new Date().toISOString(),
        });
        return;
      }

      const obj = parsed as Record<string, unknown>;

      // 1. Standard normalized ProviderEvent JSON
      if (
        obj.type === 'TEXT_DELTA' ||
        obj.type === 'TOOL_INTENT' ||
        obj.type === 'USAGE' ||
        obj.type === 'ERROR' ||
        obj.type === 'TURN_COMPLETE'
      ) {
        push(this.redactor.redactValue(obj) as unknown as ProviderEvent);
        return;
      }

      // 2. Verified agy 1.5.25 stream-json events
      if (obj.event === 'init' && typeof obj.init === 'object' && obj.init !== null) {
        return;
      }

      if (obj.event === 'step_update' && typeof obj.step_update === 'object' && obj.step_update !== null) {
        const su = obj.step_update as Record<string, unknown>;
        if (su.step_type === 'agent_response') {
          if (typeof su.text_delta === 'string' && su.text_delta.length > 0) {
            push({
              type: 'TEXT_DELTA',
              delta: this.redactor.redactString(su.text_delta),
              timestampUtc: new Date().toISOString(),
            });
          }
          const usage = extractUsage(su.usage);
          if (usage) {
            push({
              type: 'USAGE',
              ...usage,
              timestampUtc: new Date().toISOString(),
            });
          }
          return;
        }

        if (su.step_type === 'tool') {
          const toolName =
            typeof su.tool_name === 'string' ? this.redactor.redactString(su.tool_name) : 'unknown_tool';
          if (su.state === 'ERROR') {
            const toolInfo =
              typeof su.tool_info === 'object' && su.tool_info !== null
                ? (this.redactor.redactValue(su.tool_info) as Record<string, unknown>)
                : {};
            const errDetail =
              typeof toolInfo.error === 'string'
                ? toolInfo.error
                : JSON.stringify(toolInfo);
            push({
              type: 'ERROR',
              code: 'CLI_TOOL_ERROR',
              message: `Tool ${toolName} failed: ${this.redactor.redactString(errDetail)}`,
              retryable: false,
              timestampUtc: new Date().toISOString(),
            });
            return;
          }
          if (su.state === 'ACTIVE' || su.state === 'DONE') {
            if (this.restrictPlanToolSteps) {
              const violation = detectDisallowedPlanToolStep(
                typeof su.tool_name === 'string' ? su.tool_name : '',
                su.tool_info,
                this.allowedBrainDir,
              );
              if (violation) {
                push({
                  type: 'ERROR',
                  code: 'CLI_UNEXPECTED_TOOL_ACTIVITY',
                  message: this.redactor.redactString(
                    `Post-hoc detection (not prevention): disallowed ${violation} "${toolName}" observed in plan stream; terminating CLI process`,
                  ),
                  retryable: false,
                  timestampUtc: new Date().toISOString(),
                });
                void terminateTree();
              }
            }
            return;
          }
          push({
            type: 'ERROR',
            code: 'CLI_UNRECOGNIZED_OUTPUT',
            message: `Unrecognized tool step state: ${this.redactor.redactString(trimmed)}`,
            retryable: false,
            timestampUtc: new Date().toISOString(),
          });
          return;
        }

        push({
          type: 'ERROR',
          code: 'CLI_UNRECOGNIZED_OUTPUT',
          message: `Unrecognized step_update: ${this.redactor.redactString(trimmed)}`,
          retryable: false,
          timestampUtc: new Date().toISOString(),
        });
        return;
      }

      if (obj.event === 'result' && typeof obj.result === 'object' && obj.result !== null) {
        const res = obj.result as Record<string, unknown>;
        const deniedActions = Array.isArray(res.denied_actions) ? res.denied_actions : [];
        if (deniedActions.length > 0) {
          const redactedDenied = this.redactor.redactValue(deniedActions) as Array<Record<string, unknown>>;
          const summary = redactedDenied
            .map((d) => {
              const action = typeof d?.action === 'string' ? d.action : 'unknown_action';
              const display = typeof d?.display_name === 'string' ? d.display_name : action;
              return `${action} (${display})`;
            })
            .join(', ');
          push({
            type: 'ERROR',
            code: 'CLI_DENIED_ACTIONS',
            message: `CLI denied actions: ${this.redactor.redactString(summary)}`,
            retryable: false,
            timestampUtc: new Date().toISOString(),
          });
        }

        if (!emittedTextDelta && typeof res.response === 'string' && res.response.length > 0) {
          push({
            type: 'TEXT_DELTA',
            delta: this.redactor.redactString(res.response),
            timestampUtc: new Date().toISOString(),
          });
        }

        const usage = extractUsage(res.usage);
        if (usage) {
          push({
            type: 'USAGE',
            ...usage,
            timestampUtc: new Date().toISOString(),
          });
        }

        const failed = sawError || res.status !== 'SUCCESS';
        push({
          type: 'TURN_COMPLETE',
          finishReason: failed ? 'ERROR' : 'STOP',
          timestampUtc: new Date().toISOString(),
        });
        return;
      }

      // 3. Any other unrecognized JSON shape fails closed as ERROR.
      push({
        type: 'ERROR',
        code: 'CLI_UNRECOGNIZED_OUTPUT',
        message: `Unrecognized CLI JSON event: ${this.redactor.redactString(trimmed)}`,
        retryable: false,
        timestampUtc: new Date().toISOString(),
      });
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
          finishReason: sawError ? 'ERROR' : 'STOP',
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

export function buildAntigravityCliArgs(prompt: string): string[] {
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--mode',
    'plan',
    '--sandbox',
    '--disable-slash-commands',
  ];
  assertNoForbiddenCliArgs(args);
  return args;
}

/**
 * Factory for Antigravity CLI (`agy`) adapter (verified against `agy 1.5.25`).
 * V1: planning/advisory only (NOT Executor) — toolCalling, fileEdit, shellExec, mcpClient = false.
 * Always enforces `--mode plan --sandbox` and forbids `--dangerously-skip-permissions`.
 * `restrictPlanToolSteps` performs post-hoc stream detection (not prevention) and aborts disallowed steps.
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
    capabilities: {
      toolCalling: false,
      fileEdit: false,
      shellExec: false,
      mcpClient: false,
    },
    restrictPlanToolSteps: true,
    buildArgs: (prompt) => buildAntigravityCliArgs(prompt),
  });
}

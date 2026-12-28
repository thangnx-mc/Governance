import type {
  IProviderAdapter,
  ProviderCapabilityManifest,
  ProviderEvent,
  ProviderHealthStatus,
  ProviderPolicyContext,
  ProviderSessionContext,
} from './types.ts';
import { validateCapabilityManifest } from './validation.ts';

export interface FakeProviderAdapterOptions {
  adapterId?: string;
  displayName?: string;
  kind?: ProviderCapabilityManifest['kind'];
  version?: string;
  health?: ProviderHealthStatus;
  healthCheck?: (signal?: AbortSignal) => Promise<ProviderHealthStatus>;
  capabilities?: Partial<ProviderCapabilityManifest['capabilities']>;
  events?: readonly ProviderEvent[];
  delayMs?: number;
  onTurn?: (
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ) => AsyncIterable<ProviderEvent>;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Deterministic in-memory provider adapter for contract and integration tests.
 */
export class FakeProviderAdapter implements IProviderAdapter {
  private readonly manifest: ProviderCapabilityManifest;
  private readonly health: ProviderHealthStatus;
  private readonly healthCheckFn?: (signal?: AbortSignal) => Promise<ProviderHealthStatus>;
  private readonly events?: readonly ProviderEvent[];
  private readonly delayMs: number;
  private readonly onTurnFn?: FakeProviderAdapterOptions['onTurn'];

  constructor(options: FakeProviderAdapterOptions = {}) {
    this.manifest = validateCapabilityManifest({
      adapterId: options.adapterId ?? 'fake-adapter',
      displayName: options.displayName ?? 'Fake Provider Adapter',
      kind: options.kind ?? 'CUSTOM',
      version: options.version ?? '1.0.0',
      health: options.health ?? 'READY',
      capabilities: {
        streaming: true,
        toolCalling: true,
        nativeSessions: false,
        sessionResume: false,
        fileEdit: false,
        shellExec: false,
        mcpClient: false,
        structuredOutput: true,
        cancellation: true,
        usageTelemetry: true,
        ...options.capabilities,
      },
    });
    this.health = options.health ?? 'READY';
    this.healthCheckFn = options.healthCheck;
    this.events = options.events;
    this.delayMs = options.delayMs ?? 0;
    this.onTurnFn = options.onTurn;
  }

  getManifest(): ProviderCapabilityManifest {
    return this.manifest;
  }

  async checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus> {
    if (this.healthCheckFn) {
      return this.healthCheckFn(signal);
    }
    return this.health;
  }

  async *startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    if (this.onTurnFn) {
      yield* this.onTurnFn(sessionContext, prompt, policyContext, signal);
      return;
    }

    const defaultEvents: readonly ProviderEvent[] = this.events ?? [
      {
        type: 'TEXT_DELTA',
        delta: `Echo: ${prompt}`,
        seq: 1,
        timestampUtc: new Date().toISOString(),
      },
      {
        type: 'USAGE',
        inputTokens: Math.max(1, prompt.length),
        outputTokens: Math.max(1, prompt.length + 6),
        totalTokens: Math.max(2, prompt.length * 2 + 6),
        seq: 2,
        timestampUtc: new Date().toISOString(),
      },
      {
        type: 'TURN_COMPLETE',
        finishReason: 'STOP',
        seq: 3,
        timestampUtc: new Date().toISOString(),
      },
    ];

    for (const ev of defaultEvents) {
      if (signal?.aborted) {
        return;
      }
      if (this.delayMs > 0) {
        await sleepWithSignal(this.delayMs, signal);
        if (signal?.aborted) {
          return;
        }
      }
      yield ev;
    }
  }
}

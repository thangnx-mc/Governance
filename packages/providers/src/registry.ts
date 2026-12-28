import {
  ProviderError,
  type IProviderAdapter,
  type ProviderCapabilityManifest,
  type ProviderEvent,
  type ProviderHealthStatus,
  type ProviderPolicyContext,
  type ProviderSessionContext,
} from './types.ts';
import { validateCapabilityManifest, validatedEventStream } from './validation.ts';

interface RegisteredAdapter {
  readonly adapter: IProviderAdapter;
  readonly manifest: ProviderCapabilityManifest;
}

/**
 * Extensible registry for provider adapters (CLI, API, MCP, CUSTOM).
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, RegisteredAdapter>();

  register(adapter: IProviderAdapter): ProviderCapabilityManifest {
    const manifest = validateCapabilityManifest(adapter.getManifest());
    if (this.adapters.has(manifest.adapterId)) {
      throw new ProviderError(
        'PROVIDER_ALREADY_REGISTERED',
        `Provider adapter already registered: ${manifest.adapterId}`,
      );
    }
    this.adapters.set(manifest.adapterId, { adapter, manifest });
    return manifest;
  }

  unregister(adapterId: string): boolean {
    return this.adapters.delete(adapterId);
  }

  has(adapterId: string): boolean {
    return this.adapters.has(adapterId);
  }

  get(adapterId: string): IProviderAdapter | undefined {
    return this.adapters.get(adapterId)?.adapter;
  }

  listManifests(): readonly ProviderCapabilityManifest[] {
    return Array.from(this.adapters.values(), (entry) => entry.manifest);
  }

  async checkHealth(adapterId: string, signal?: AbortSignal): Promise<ProviderHealthStatus> {
    const entry = this.adapters.get(adapterId);
    if (!entry) {
      throw new ProviderError('PROVIDER_NOT_FOUND', `Provider adapter not found: ${adapterId}`);
    }
    try {
      const status = await entry.adapter.checkHealth(signal);
      if (status === 'READY' || status === 'MISCONFIGURED' || status === 'UNAVAILABLE') {
        return status;
      }
      return 'UNAVAILABLE';
    } catch {
      return 'UNAVAILABLE';
    }
  }

  async checkAllHealth(signal?: AbortSignal): Promise<Record<string, ProviderHealthStatus>> {
    const entries = Array.from(this.adapters.keys());
    const results = await Promise.allSettled(
      entries.map(async (adapterId) => ({
        adapterId,
        status: await this.checkHealth(adapterId, signal),
      })),
    );
    const summary: Record<string, ProviderHealthStatus> = {};
    for (let i = 0; i < entries.length; i += 1) {
      const result = results[i];
      const adapterId = entries[i]!;
      summary[adapterId] = result.status === 'fulfilled' ? result.value.status : 'UNAVAILABLE';
    }
    return summary;
  }

  runTurn(
    adapterId: string,
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncGenerator<ProviderEvent> {
    const entry = this.adapters.get(adapterId);
    if (!entry) {
      throw new ProviderError('PROVIDER_NOT_FOUND', `Provider adapter not found: ${adapterId}`);
    }
    const stream = entry.adapter.startTurn(sessionContext, prompt, policyContext, signal);
    return validatedEventStream(stream, { signal });
  }
}

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { SecretRedactor } from '@governance/core';
import { safeProviderFetch, validateProviderBaseUrl } from './api-adapters.ts';
import {
  ProviderError,
  type IProviderAdapter,
  type ProviderCapabilityManifest,
  type ProviderEvent,
  type ProviderHealthStatus,
  type ProviderPolicyContext,
  type ProviderSessionContext,
} from './types.ts';
import { validateCapabilityManifest } from './validation.ts';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;

export interface McpClientProviderAdapterOptions {
  readonly adapterId: string;
  readonly displayName: string;
  readonly endpointUrl: string;
  readonly toolName: string;
  readonly buildToolArgs?: (prompt: string, sessionContext: ProviderSessionContext) => Record<string, unknown>;
  readonly createTransport?: () => Transport;
  readonly version?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

function extractUntrustedText(content: unknown, maxBytes: number): string {
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    if (
      typeof item === 'object' &&
      item !== null &&
      (item as { type?: unknown }).type === 'text' &&
      typeof (item as { text?: unknown }).text === 'string'
    ) {
      parts.push((item as { text: string }).text);
    }
  }
  const combined = parts.join('\n');
  if (Buffer.byteLength(combined, 'utf8') > maxBytes) {
    throw new ProviderError(
      'PROVIDER_OUTPUT_LIMIT_EXCEEDED',
      `External MCP response exceeds ${maxBytes} bytes`,
    );
  }
  return combined;
}

/**
 * External MCP client provider adapter.
 * All external MCP outputs are strictly treated as untrusted data and can never trigger local tool calls.
 */
export class McpClientProviderAdapter implements IProviderAdapter {
  private readonly manifest: ProviderCapabilityManifest;
  private readonly endpointUrl: string;
  private readonly toolName: string;
  private readonly buildToolArgs: (prompt: string, sessionContext: ProviderSessionContext) => Record<string, unknown>;
  private readonly createTransport?: () => Transport;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly redactor = new SecretRedactor();

  constructor(options: McpClientProviderAdapterOptions) {
    this.endpointUrl = options.endpointUrl;
    this.toolName = options.toolName;
    this.buildToolArgs = options.buildToolArgs ?? ((prompt) => ({ prompt }));
    this.createTransport = options.createTransport;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.manifest = validateCapabilityManifest({
      adapterId: options.adapterId,
      displayName: options.displayName,
      kind: 'MCP',
      version: options.version ?? '1.0.0',
      health: 'READY',
      capabilities: {
        streaming: true,
        toolCalling: false,
        nativeSessions: false,
        sessionResume: false,
        fileEdit: false,
        shellExec: false,
        mcpClient: true,
        structuredOutput: false,
        cancellation: true,
        usageTelemetry: false,
      },
    });
  }

  getManifest(): ProviderCapabilityManifest {
    return this.manifest;
  }

  private buildTransport(): Transport {
    if (this.createTransport) {
      return this.createTransport();
    }
    const check = validateProviderBaseUrl(this.endpointUrl);
    if (!check.ok) {
      throw new ProviderError(check.code, check.message);
    }
    return new StreamableHTTPClientTransport(new URL(this.endpointUrl), {
      fetch: safeProviderFetch as unknown as typeof fetch,
    });
  }

  async checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus> {
    if (signal?.aborted) {
      return 'UNAVAILABLE';
    }
    if (!this.createTransport) {
      const check = validateProviderBaseUrl(this.endpointUrl);
      if (!check.ok) {
        return 'UNAVAILABLE';
      }
    }
    const client = new Client({ name: 'governance-mcp-adapter', version: this.manifest.version });
    const transport = this.buildTransport();
    try {
      await client.connect(transport, { signal, timeout: Math.min(this.timeoutMs, 5000) });
      await client.listTools(undefined, { signal, timeout: Math.min(this.timeoutMs, 5000) });
      return 'READY';
    } catch {
      return 'UNAVAILABLE';
    } finally {
      await client.close().catch(() => {});
    }
  }

  async *startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    if (signal?.aborted) {
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'CANCELLED',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }

    if (!this.createTransport) {
      const check = validateProviderBaseUrl(this.endpointUrl);
      if (!check.ok) {
        yield {
          type: 'ERROR',
          code: 'MISCONFIGURED',
          message: check.message,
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
    }
    const client = new Client({ name: 'governance-mcp-adapter', version: this.manifest.version });
    const transport = this.buildTransport();
    const timeoutMs = policyContext.timeoutMs ?? this.timeoutMs;

    try {
      await client.connect(transport, { signal, timeout: timeoutMs });
      const args = this.buildToolArgs(prompt, sessionContext);
      const result = await client.callTool(
        { name: this.toolName, arguments: args },
        undefined,
        { signal, timeout: timeoutMs },
      );

      if (signal?.aborted) {
        yield {
          type: 'TURN_COMPLETE',
          finishReason: 'CANCELLED',
          timestampUtc: new Date().toISOString(),
        };
        return;
      }

      const rawText = extractUntrustedText(result.content, this.maxResponseBytes);
      const safeText = this.redactor.redactString(rawText);

      if (result.isError === true) {
        yield {
          type: 'ERROR',
          code: 'EXTERNAL_MCP_TOOL_ERROR',
          message: safeText || 'External MCP tool returned an error',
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

      // Strictly emit inert TEXT_DELTA; never elevate external MCP output into TOOL_INTENT.
      if (safeText.length > 0) {
        yield {
          type: 'TEXT_DELTA',
          delta: safeText,
          timestampUtc: new Date().toISOString(),
        };
      }
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'STOP',
        timestampUtc: new Date().toISOString(),
      };
    } catch (err) {
      if (signal?.aborted) {
        yield {
          type: 'TURN_COMPLETE',
          finishReason: 'CANCELLED',
          timestampUtc: new Date().toISOString(),
        };
        return;
      }
      const message = this.redactor.redactString(err instanceof Error ? err.message : String(err));
      yield {
        type: 'ERROR',
        code: err instanceof ProviderError ? err.code : 'EXTERNAL_MCP_ERROR',
        message: message || 'External MCP request failed',
        retryable: false,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
    } finally {
      await client.close().catch(() => {});
    }
  }
}

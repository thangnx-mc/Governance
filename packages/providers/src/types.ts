export type ProviderKind = 'CLI' | 'API' | 'MCP' | 'CUSTOM';

export type ProviderHealthStatus = 'READY' | 'MISCONFIGURED' | 'UNAVAILABLE';

export interface ProviderCapabilities {
  readonly streaming: boolean;
  readonly toolCalling: boolean;
  readonly nativeSessions: boolean;
  readonly sessionResume: boolean;
  readonly fileEdit: boolean;
  readonly shellExec: boolean;
  readonly mcpClient: boolean;
  readonly structuredOutput: boolean;
  readonly cancellation: boolean;
  readonly usageTelemetry: boolean;
}

export interface ProviderCapabilityManifest {
  readonly adapterId: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  readonly version: string;
  readonly capabilities: ProviderCapabilities;
  readonly health: ProviderHealthStatus;
}

export interface ProviderMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly name?: string;
}

export interface ProviderSessionContext {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly modelId?: string;
  readonly systemPrompt?: string;
  readonly history?: readonly ProviderMessage[];
}

export interface ProviderToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface ProviderPolicyContext {
  readonly permissionMode: 'REVIEW' | 'AUTO' | 'TURBO';
  readonly allowedTools?: readonly string[];
  readonly tools?: readonly ProviderToolDefinition[];
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
}

export type ProviderFinishReason = 'STOP' | 'TOOL_CALLS' | 'CANCELLED' | 'ERROR' | 'LENGTH';

export type ProviderEvent =
  | {
      readonly type: 'TEXT_DELTA';
      readonly delta: string;
      readonly seq?: number;
      readonly timestampUtc: string;
    }
  | {
      readonly type: 'TOOL_INTENT';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly arguments: Record<string, unknown>;
      readonly seq?: number;
      readonly timestampUtc: string;
    }
  | {
      readonly type: 'USAGE';
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly totalTokens: number;
      readonly seq?: number;
      readonly timestampUtc: string;
    }
  | {
      readonly type: 'ERROR';
      readonly code: string;
      readonly message: string;
      readonly retryable: boolean;
      readonly seq?: number;
      readonly timestampUtc: string;
    }
  | {
      readonly type: 'TURN_COMPLETE';
      readonly finishReason: ProviderFinishReason;
      readonly seq?: number;
      readonly timestampUtc: string;
    };

export interface IProviderAdapter {
  getManifest(): ProviderCapabilityManifest;
  checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus>;
  startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent>;
}

export type ProviderErrorCode =
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_ALREADY_REGISTERED'
  | 'INVALID_MANIFEST'
  | 'INVALID_PROVIDER_OUTPUT'
  | 'PROVIDER_CANCELLED'
  | 'PROVIDER_OUTPUT_LIMIT_EXCEEDED'
  | 'INVALID_PROVIDER_BASE_URL'
  | 'CROSS_HOST_REDIRECT_BLOCKED';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;

  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

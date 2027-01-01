import { readSecretDpapiFile, SecretRedactor } from '@governance/core';
import { parseSseStream } from './sse.ts';
import {
  ProviderError,
  type IProviderAdapter,
  type ProviderCapabilityManifest,
  type ProviderEvent,
  type ProviderFinishReason,
  type ProviderHealthStatus,
  type ProviderPolicyContext,
  type ProviderSessionContext,
} from './types.ts';
import { validateCapabilityManifest } from './validation.ts';

function redactWithKey(text: string, apiKey: string, redactor: SecretRedactor): string {
  const withoutKey = apiKey.length > 0 ? text.split(apiKey).join('[REDACTED]') : text;
  return redactor.redactString(withoutKey);
}

function loadDpapiApiKey(secretPath: string): string {
  try {
    const key = readSecretDpapiFile(secretPath).trim();
    if (!key) {
      throw new ProviderError('INVALID_MANIFEST', 'DPAPI secret is empty');
    }
    return key;
  } catch (err) {
    if (err instanceof ProviderError) {
      throw err;
    }
    throw new ProviderError(
      'INVALID_MANIFEST',
      `Unable to load DPAPI secret: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) {
    return {};
  }
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ProviderError('INVALID_PROVIDER_OUTPUT', 'Tool call arguments must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function buildMessages(sessionContext: ProviderSessionContext, prompt: string): Array<{ role: string; content: string }> {
  const messages: Array<{ role: string; content: string }> = [];
  if (sessionContext.systemPrompt) {
    messages.push({ role: 'system', content: sessionContext.systemPrompt });
  }
  if (sessionContext.history) {
    for (const msg of sessionContext.history) {
      messages.push({ role: msg.role, content: msg.content });
    }
  }
  messages.push({ role: 'user', content: prompt });
  return messages;
}

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export type ProviderBaseUrlValidationResult =
  | { readonly ok: true; readonly normalizedUrl: string; readonly host: string; readonly isLoopback: boolean }
  | { readonly ok: false; readonly code: 'INVALID_PROVIDER_BASE_URL'; readonly message: string };

export function validateProviderBaseUrl(baseUrl: string): ProviderBaseUrlValidationResult {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'INVALID_PROVIDER_BASE_URL',
      message: 'Địa chỉ máy chủ (base URL) không được để trống.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'INVALID_PROVIDER_BASE_URL',
      message: `Địa chỉ máy chủ không hợp lệ: ${trimmed}`,
    };
  }
  const loopback = isLoopbackBaseUrl(trimmed);
  if (parsed.protocol === 'https:') {
    return {
      ok: true,
      normalizedUrl: trimmed.replace(/\/+$/, ''),
      host: parsed.host.toLowerCase(),
      isLoopback: loopback,
    };
  }
  if (parsed.protocol === 'http:' && loopback) {
    return {
      ok: true,
      normalizedUrl: trimmed.replace(/\/+$/, ''),
      host: parsed.host.toLowerCase(),
      isLoopback: true,
    };
  }
  return {
    ok: false,
    code: 'INVALID_PROVIDER_BASE_URL',
    message: 'Bắt buộc dùng HTTPS cho máy chủ ngoài; chỉ cho phép HTTP với địa chỉ loopback (127.0.0.1, localhost, [::1]).',
  };
}

export async function safeProviderFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const initialStr = typeof url === 'string' ? url : url.toString();
  const check = validateProviderBaseUrl(initialStr);
  if (!check.ok) {
    throw new ProviderError(check.code, check.message);
  }
  const initialUrl = new URL(initialStr);
  const resp = await fetch(initialUrl, { ...init, redirect: 'manual' });
  if (resp.status >= 300 && resp.status < 400) {
    const location = resp.headers.get('location');
    if (!location) {
      throw new ProviderError('CROSS_HOST_REDIRECT_BLOCKED', 'Redirect missing Location header');
    }
    let nextUrl: URL;
    try {
      nextUrl = new URL(location, initialUrl);
    } catch {
      throw new ProviderError('CROSS_HOST_REDIRECT_BLOCKED', 'Redirect target URL is invalid');
    }
    const nextCheck = validateProviderBaseUrl(nextUrl.toString());
    if (!nextCheck.ok) {
      throw new ProviderError('CROSS_HOST_REDIRECT_BLOCKED', nextCheck.message);
    }
    if (nextUrl.host.toLowerCase() !== initialUrl.host.toLowerCase()) {
      throw new ProviderError(
        'CROSS_HOST_REDIRECT_BLOCKED',
        `Blocked redirect from ${initialUrl.host} to different host ${nextUrl.host}`,
      );
    }
    return await fetch(nextUrl, { ...init, redirect: 'manual' });
  }
  return resp;
}

export function resolveOpenAiEndpointUrl(
  baseUrl: string,
  explicitPath: string | undefined,
  defaultSuffix: '/models' | '/chat/completions',
): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  if (explicitPath && explicitPath.trim().length > 0) {
    const cleanPath = explicitPath.trim().startsWith('/') ? explicitPath.trim() : `/${explicitPath.trim()}`;
    return `${normalizedBase}${cleanPath}`;
  }
  let pathname = '/';
  try {
    pathname = new URL(normalizedBase).pathname || '/';
  } catch {
    pathname = '/';
  }
  const hasPrefixPath = pathname !== '/' && pathname !== '';
  return hasPrefixPath ? `${normalizedBase}${defaultSuffix}` : `${normalizedBase}/v1${defaultSuffix}`;
}

export function formatProviderHttpErrorVi(
  status: number,
  redactedBody: string,
  providerLabel?: string,
): { readonly code: string; readonly message: string; readonly retryable: boolean } {
  const prefix = providerLabel ? `[${providerLabel}] ` : '';
  if (status === 401) {
    return {
      code: 'HTTP_401',
      message: `${prefix}API key không hợp lệ hoặc đã hết hạn (401). Hãy kiểm tra lại API key trong Cài đặt.`,
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      code: 'HTTP_403',
      message: `${prefix}Không có quyền truy cập model hoặc endpoint này (403). Kiểm tra lại API key và quyền dự án.`,
      retryable: false,
    };
  }
  const isQuotaExhausted = /\b(insufficient_quota|quota|resource_exhausted|billing)\b/i.test(redactedBody);
  if (status === 429 || isQuotaExhausted) {
    return {
      code: `HTTP_${status || 429}`,
      message: isQuotaExhausted
        ? `${prefix}Đã hết hạn mức sử dụng (quota) của API key (${status || 429}). Vui lòng kiểm tra gói hoặc hạn mức trên nhà cung cấp.`
        : `${prefix}Quá giới hạn tốc độ yêu cầu (429) sau nhiều lần thử lại. Vui lòng đợi một lát rồi thử lại.`,
      retryable: status === 429,
    };
  }
  return {
    code: `HTTP_${status}`,
    message: redactedBody || `${prefix}Lỗi HTTP ${status}`,
    retryable: status >= 500,
  };
}

function parseRetryAfterMs(headerVal: string | null, maxDelayMs: number): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxDelayMs, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    return Math.min(maxDelayMs, Math.max(0, delta));
  }
  return null;
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface OpenAiCompatibleAdapterOptions {
  readonly adapterId: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKeySecretPath?: string;
  readonly allowNoAuthOnLoopback?: boolean;
  readonly version?: string;
  readonly healthPath?: string;
  readonly chatPath?: string;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly logger?: (line: string) => void;
}

/**
 * OpenAI-compatible HTTP + SSE provider adapter with DPAPI key storage
 * (or optional key-less auth on loopback URLs such as local Ollama).
 */
export class OpenAiCompatibleAdapter implements IProviderAdapter {
  private readonly manifest: ProviderCapabilityManifest;
  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly apiKeySecretPath?: string;
  private readonly allowNoAuthOnLoopback: boolean;
  private readonly healthPath?: string;
  private readonly chatPath?: string;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly logger?: (line: string) => void;
  private readonly redactor = new SecretRedactor();

  constructor(options: OpenAiCompatibleAdapterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.defaultModel = options.defaultModel;
    this.apiKeySecretPath = options.apiKeySecretPath;
    this.allowNoAuthOnLoopback = options.allowNoAuthOnLoopback === true;
    this.healthPath = options.healthPath;
    this.chatPath = options.chatPath;
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 500);
    this.maxRetryDelayMs = Math.max(50, options.maxRetryDelayMs ?? 8_000);
    this.logger = options.logger;
    this.manifest = validateCapabilityManifest({
      adapterId: options.adapterId,
      displayName: options.displayName,
      kind: 'API',
      version: options.version ?? '1.0.0',
      health: 'READY',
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
      },
    });
  }

  getManifest(): ProviderCapabilityManifest {
    return this.manifest;
  }

  #resolveAuthHeader(): { apiKey: string; headers: Record<string, string> } {
    const urlCheck = validateProviderBaseUrl(this.baseUrl);
    if (!urlCheck.ok) {
      throw new ProviderError(urlCheck.code, urlCheck.message);
    }
    if (this.apiKeySecretPath) {
      const apiKey = loadDpapiApiKey(this.apiKeySecretPath);
      return { apiKey, headers: { Authorization: `Bearer ${apiKey}` } };
    }
    if (this.allowNoAuthOnLoopback && isLoopbackBaseUrl(this.baseUrl)) {
      return { apiKey: '', headers: {} };
    }
    throw new ProviderError(
      'INVALID_MANIFEST',
      'API key DPAPI secret path is required for non-loopback OpenAI-compatible endpoints',
    );
  }

  async #fetchWith429Retry(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<Response> {
    let attempt = 0;
    while (true) {
      const resp = await safeProviderFetch(url, init);
      if (resp.status !== 429 || attempt >= this.maxRetries || signal?.aborted) {
        return resp;
      }
      const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'), this.maxRetryDelayMs);
      const backoffMs =
        retryAfterMs ?? Math.min(this.maxRetryDelayMs, this.retryBaseDelayMs * 2 ** attempt);
      attempt += 1;
      this.logger?.(
        `[${this.manifest.adapterId}] HTTP 429; retrying attempt ${attempt}/${this.maxRetries} after ${backoffMs}ms`,
      );
      await resp.text().catch(() => '');
      await sleepAbortable(backoffMs, signal);
    }
  }

  async listModels(
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly models: string[] }
    | { readonly ok: false; readonly code: string; readonly message: string }
  > {
    let auth: { apiKey: string; headers: Record<string, string> };
    try {
      auth = this.#resolveAuthHeader();
    } catch (err) {
      const msg = this.redactor.redactString(err instanceof Error ? err.message : String(err));
      return { ok: false, code: 'MISCONFIGURED', message: msg };
    }
    const modelsUrl = resolveOpenAiEndpointUrl(this.baseUrl, this.healthPath, '/models');
    try {
      const resp = await this.#fetchWith429Retry(
        modelsUrl,
        { method: 'GET', headers: auth.headers, signal },
        signal,
      );
      if (!resp.ok) {
        const rawError = await resp.text().catch(() => '');
        const redacted = redactWithKey(rawError || `HTTP ${resp.status}`, auth.apiKey, this.redactor);
        const formatted = formatProviderHttpErrorVi(resp.status, redacted, this.manifest.displayName);
        return { ok: false, code: formatted.code, message: formatted.message };
      }
      const body = (await resp.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawIds: string[] = [];
      if (Array.isArray(body.data)) {
        for (const item of body.data) {
          if (typeof item?.id === 'string' && item.id.trim()) {
            rawIds.push(item.id.trim());
          }
        }
      } else if (Array.isArray(body.models)) {
        for (const item of body.models) {
          const raw = typeof item?.id === 'string' ? item.id : typeof item?.name === 'string' ? item.name : '';
          if (raw.trim()) rawIds.push(raw.trim());
        }
      }
      const normalized = Array.from(
        new Set(rawIds.map((id) => id.replace(/^models\//i, ''))),
      ).sort((a, b) => a.localeCompare(b));
      return { ok: true, models: normalized };
    } catch (err) {
      const msg = redactWithKey(
        err instanceof Error ? err.message : String(err),
        auth.apiKey,
        this.redactor,
      );
      return { ok: false, code: 'UNAVAILABLE', message: msg };
    }
  }

  async checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus> {
    let auth: { apiKey: string; headers: Record<string, string> };
    try {
      auth = this.#resolveAuthHeader();
    } catch {
      return 'MISCONFIGURED';
    }
    try {
      const modelsUrl = resolveOpenAiEndpointUrl(this.baseUrl, this.healthPath, '/models');
      const resp = await safeProviderFetch(modelsUrl, {
        method: 'GET',
        headers: auth.headers,
        signal,
      });
      return resp.ok ? 'READY' : 'UNAVAILABLE';
    } catch {
      return 'UNAVAILABLE';
    }
  }

  async *startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    let auth: { apiKey: string; headers: Record<string, string> };
    try {
      auth = this.#resolveAuthHeader();
    } catch (err) {
      const msg = this.redactor.redactString(err instanceof Error ? err.message : String(err));
      this.logger?.(`[${this.manifest.adapterId}] misconfigured: ${msg}`);
      yield {
        type: 'ERROR',
        code: 'MISCONFIGURED',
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
    const apiKey = auth.apiKey;

    const model = sessionContext.modelId ?? this.defaultModel;
    const payload: Record<string, unknown> = {
      model,
      messages: buildMessages(sessionContext, prompt),
      stream: true,
      ...(policyContext.tools && policyContext.tools.length > 0
        ? {
            tools: policyContext.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
          }
        : {}),
      ...(policyContext.maxOutputTokens !== undefined ? { max_tokens: policyContext.maxOutputTokens } : {}),
    };

    const chatUrl = resolveOpenAiEndpointUrl(this.baseUrl, this.chatPath, '/chat/completions');
    const response = await this.#fetchWith429Retry(
      chatUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...auth.headers,
        },
        body: JSON.stringify(payload),
        signal,
      },
      signal,
    );

    if (!response.ok) {
      const rawError = await response.text().catch(() => '');
      const redacted = redactWithKey(rawError || `HTTP ${response.status}`, apiKey, this.redactor);
      const formatted = formatProviderHttpErrorVi(response.status, redacted, this.manifest.displayName);
      this.logger?.(`[${this.manifest.adapterId}] ${formatted.code}: ${formatted.message}`);
      yield {
        type: 'ERROR',
        code: formatted.code,
        message: formatted.message,
        retryable: formatted.retryable,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }

    if (!response.body) {
      yield {
        type: 'ERROR',
        code: 'EMPTY_RESPONSE_BODY',
        message: 'Response body is missing',
        retryable: true,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }

    const pendingToolCalls = new Map<number, { id: string; name: string; argsRaw: string }>();
    let emittedComplete = false;
    let lastFinishReason: ProviderFinishReason = 'STOP';

    const flushToolCalls = async function* (redactor: SecretRedactor, key: string): AsyncGenerator<ProviderEvent> {
      const entries = Array.from(pendingToolCalls.entries()).sort((a, b) => a[0] - b[0]);
      pendingToolCalls.clear();
      for (const [index, tc] of entries) {
        const parsedArgs = safeParseJsonObject(tc.argsRaw);
        yield {
          type: 'TOOL_INTENT',
          toolCallId: tc.id || `tc_${index}`,
          toolName: tc.name,
          arguments: parsedArgs,
          timestampUtc: new Date().toISOString(),
        };
      }
      void redactor;
      void key;
    };

    for await (const sse of parseSseStream(response.body, signal)) {
      if (signal?.aborted) {
        return;
      }
      const trimmed = sse.data.trim();
      if (!trimmed) {
        continue;
      }
      if (trimmed === '[DONE]') {
        if (pendingToolCalls.size > 0) {
          yield* flushToolCalls(this.redactor, apiKey);
        }
        if (!emittedComplete) {
          emittedComplete = true;
          yield {
            type: 'TURN_COMPLETE',
            finishReason: lastFinishReason,
            timestampUtc: new Date().toISOString(),
          };
        }
        return;
      }

      const chunk = JSON.parse(trimmed) as {
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      const choice = chunk.choices?.[0];
      if (choice?.delta?.content) {
        yield {
          type: 'TEXT_DELTA',
          delta: redactWithKey(choice.delta.content, apiKey, this.redactor),
          timestampUtc: new Date().toISOString(),
        };
      }

      if (choice?.delta?.tool_calls) {
        for (const tc of choice.delta.tool_calls) {
          const idx = tc.index ?? 0;
          const existing = pendingToolCalls.get(idx) ?? { id: '', name: '', argsRaw: '' };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.name += tc.function.name;
          if (tc.function?.arguments) existing.argsRaw += tc.function.arguments;
          pendingToolCalls.set(idx, existing);
        }
      }

      if (chunk.usage && typeof chunk.usage.prompt_tokens === 'number' && typeof chunk.usage.completion_tokens === 'number') {
        const inputTokens = chunk.usage.prompt_tokens;
        const outputTokens = chunk.usage.completion_tokens;
        const totalTokens = chunk.usage.total_tokens ?? inputTokens + outputTokens;
        yield {
          type: 'USAGE',
          inputTokens,
          outputTokens,
          totalTokens,
          timestampUtc: new Date().toISOString(),
        };
      }

      if (choice?.finish_reason) {
        if (choice.finish_reason === 'tool_calls') {
          lastFinishReason = 'TOOL_CALLS';
          if (pendingToolCalls.size > 0) {
            yield* flushToolCalls(this.redactor, apiKey);
          }
        } else if (choice.finish_reason === 'length') {
          lastFinishReason = 'LENGTH';
        } else {
          lastFinishReason = 'STOP';
        }
      }
    }

    if (pendingToolCalls.size > 0) {
      yield* flushToolCalls(this.redactor, apiKey);
    }
    if (!emittedComplete) {
      yield {
        type: 'TURN_COMPLETE',
        finishReason: lastFinishReason,
        timestampUtc: new Date().toISOString(),
      };
    }
  }
}

export interface AnthropicApiAdapterOptions {
  readonly adapterId: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKeySecretPath?: string;
  readonly version?: string;
  readonly anthropicVersion?: string;
  readonly logger?: (line: string) => void;
}

/**
 * Anthropic Messages HTTP + SSE provider adapter with DPAPI key storage.
 */
export class AnthropicApiAdapter implements IProviderAdapter {
  private readonly manifest: ProviderCapabilityManifest;
  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly apiKeySecretPath?: string;
  private readonly anthropicVersion: string;
  private readonly logger?: (line: string) => void;
  private readonly redactor = new SecretRedactor();

  constructor(options: AnthropicApiAdapterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.defaultModel = options.defaultModel;
    this.apiKeySecretPath = options.apiKeySecretPath;
    this.anthropicVersion = options.anthropicVersion ?? '2023-06-01';
    this.logger = options.logger;
    this.manifest = validateCapabilityManifest({
      adapterId: options.adapterId,
      displayName: options.displayName,
      kind: 'API',
      version: options.version ?? '1.0.0',
      health: 'READY',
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
      },
    });
  }

  getManifest(): ProviderCapabilityManifest {
    return this.manifest;
  }

  async checkHealth(signal?: AbortSignal): Promise<ProviderHealthStatus> {
    const urlCheck = validateProviderBaseUrl(this.baseUrl);
    if (!urlCheck.ok) {
      return 'MISCONFIGURED';
    }
    if (!this.apiKeySecretPath) {
      return 'MISCONFIGURED';
    }
    let apiKey: string;
    try {
      apiKey = loadDpapiApiKey(this.apiKeySecretPath);
    } catch {
      return 'MISCONFIGURED';
    }
    try {
      const resp = await safeProviderFetch(`${this.baseUrl}/v1/models`, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': this.anthropicVersion,
        },
        signal,
      });
      return resp.ok ? 'READY' : 'UNAVAILABLE';
    } catch {
      return 'UNAVAILABLE';
    }
  }

  async *startTurn(
    sessionContext: ProviderSessionContext,
    prompt: string,
    policyContext: ProviderPolicyContext,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    const urlCheck = validateProviderBaseUrl(this.baseUrl);
    if (!urlCheck.ok) {
      yield {
        type: 'ERROR',
        code: 'MISCONFIGURED',
        message: urlCheck.message,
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
    let apiKey: string;
    try {
      if (!this.apiKeySecretPath) {
        throw new ProviderError('INVALID_MANIFEST', 'Anthropic API key is not configured for current host');
      }
      apiKey = loadDpapiApiKey(this.apiKeySecretPath);
    } catch (err) {
      const msg = this.redactor.redactString(err instanceof Error ? err.message : String(err));
      this.logger?.(`[${this.manifest.adapterId}] misconfigured: ${msg}`);
      yield {
        type: 'ERROR',
        code: 'MISCONFIGURED',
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

    const historyMessages = (sessionContext.history ?? [])
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content }));
    historyMessages.push({ role: 'user', content: prompt });

    const payload: Record<string, unknown> = {
      model: sessionContext.modelId ?? this.defaultModel,
      max_tokens: policyContext.maxOutputTokens ?? 1024,
      messages: historyMessages,
      stream: true,
      ...(sessionContext.systemPrompt ? { system: sessionContext.systemPrompt } : {}),
    };

    const response = await safeProviderFetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': this.anthropicVersion,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const rawError = await response.text().catch(() => '');
      const redacted = redactWithKey(rawError || `HTTP ${response.status}`, apiKey, this.redactor);
      this.logger?.(`[${this.manifest.adapterId}] HTTP ${response.status}: ${redacted}`);
      yield {
        type: 'ERROR',
        code: `HTTP_${response.status}`,
        message: redacted,
        retryable: response.status >= 500 || response.status === 429,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }

    if (!response.body) {
      yield {
        type: 'ERROR',
        code: 'EMPTY_RESPONSE_BODY',
        message: 'Response body is missing',
        retryable: true,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'ERROR',
        timestampUtc: new Date().toISOString(),
      };
      return;
    }

    const toolBlocks = new Map<number, { id: string; name: string; inputRaw: string }>();
    let inputTokens = 0;
    let finishReason: ProviderFinishReason = 'STOP';
    let emittedComplete = false;

    for await (const sse of parseSseStream(response.body, signal)) {
      if (signal?.aborted) {
        return;
      }
      const trimmed = sse.data.trim();
      if (!trimmed) {
        continue;
      }

      const data = JSON.parse(trimmed) as {
        type?: string;
        index?: number;
        message?: { usage?: { input_tokens?: number } };
        content_block?: { type?: string; id?: string; name?: string };
        delta?: {
          type?: string;
          text?: string;
          partial_json?: string;
          stop_reason?: string;
        };
        usage?: { output_tokens?: number };
      };
      const evType = sse.event ?? data.type;

      if (evType === 'message_start') {
        if (typeof data.message?.usage?.input_tokens === 'number') {
          inputTokens = data.message.usage.input_tokens;
        }
      } else if (evType === 'content_block_start') {
        const idx = data.index ?? 0;
        if (data.content_block?.type === 'tool_use') {
          toolBlocks.set(idx, {
            id: data.content_block.id ?? `tc_${idx}`,
            name: data.content_block.name ?? '',
            inputRaw: '',
          });
        }
      } else if (evType === 'content_block_delta') {
        const idx = data.index ?? 0;
        if (data.delta?.type === 'text_delta' && typeof data.delta.text === 'string') {
          yield {
            type: 'TEXT_DELTA',
            delta: redactWithKey(data.delta.text, apiKey, this.redactor),
            timestampUtc: new Date().toISOString(),
          };
        } else if (data.delta?.type === 'input_json_delta' && typeof data.delta.partial_json === 'string') {
          const block = toolBlocks.get(idx);
          if (block) {
            block.inputRaw += data.delta.partial_json;
          }
        }
      } else if (evType === 'content_block_stop') {
        const idx = data.index ?? 0;
        const block = toolBlocks.get(idx);
        if (block) {
          toolBlocks.delete(idx);
          yield {
            type: 'TOOL_INTENT',
            toolCallId: block.id,
            toolName: block.name,
            arguments: safeParseJsonObject(block.inputRaw),
            timestampUtc: new Date().toISOString(),
          };
        }
      } else if (evType === 'message_delta') {
        if (data.delta?.stop_reason === 'tool_use') {
          finishReason = 'TOOL_CALLS';
        } else if (data.delta?.stop_reason === 'max_tokens') {
          finishReason = 'LENGTH';
        }
        if (typeof data.usage?.output_tokens === 'number') {
          const outputTokens = data.usage.output_tokens;
          yield {
            type: 'USAGE',
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            timestampUtc: new Date().toISOString(),
          };
        }
      } else if (evType === 'message_stop') {
        emittedComplete = true;
        yield {
          type: 'TURN_COMPLETE',
          finishReason,
          timestampUtc: new Date().toISOString(),
        };
        return;
      }
    }

    if (!emittedComplete) {
      yield {
        type: 'TURN_COMPLETE',
        finishReason,
        timestampUtc: new Date().toISOString(),
      };
    }
  }
}

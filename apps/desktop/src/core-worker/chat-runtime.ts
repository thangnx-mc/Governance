import { SecretRedactor } from '@governance/core';
import {
  AnthropicApiAdapter,
  createAntigravityCliAdapter,
  isLoopbackBaseUrl,
  McpClientProviderAdapter,
  OpenAiCompatibleAdapter,
  ProviderRegistry,
  type IProviderAdapter,
  type ProviderEvent,
} from '@governance/providers';
import { estimateTokensFromText } from '../shared/context-limits.ts';
import type { ChatMessageRecord, ChatStreamPushEvent, RegisteredProviderSummary } from '../shared/ipc-schema.ts';
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  validateProviderModelPair,
} from '../shared/provider-validation.ts';
import type { DesktopStore } from './desktop-store.ts';

/**
 * Manages provider registration, streaming turns, AbortController cancellation,
 * and secret redaction inside core-worker.
 */
export class ChatRuntime {
  readonly #store: DesktopStore;
  readonly #registry = new ProviderRegistry();
  readonly #redactor = new SecretRedactor();
  readonly #activeTurns = new Map<string, { controller: AbortController; messageId: string }>();

  constructor(store: DesktopStore) {
    this.#store = store;

    this.#registry.register(
      createAntigravityCliAdapter({
        cwd: store.dataDir,
        executable: process.env.GOVERNANCE_AGY_BIN || 'agy.exe',
      }),
    );

    this.refreshApiAdapters();
  }

  async registerTestFakeAdapterIfEnabled(): Promise<void> {
    if (process.env.GOVERNANCE_IS_PACKAGED === '1' || process.env.GOVERNANCE_ENABLE_FAKE_ADAPTER !== '1') {
      return;
    }
    const { FakeProviderAdapter } = await import('@governance/providers/testing');
    const chunkDelayMs = Number(process.env.GOVERNANCE_TEST_FAKE_CHUNK_DELAY_MS ?? '0');
    this.#registry.register(
      new FakeProviderAdapter({
        adapterId: 'fake',
        displayName: 'Fake Provider Adapter',
        delayMs: Number.isFinite(chunkDelayMs) && chunkDelayMs > 0 ? chunkDelayMs : 0,
        onTurn: async function* (ctx, prompt, _policy, signal) {
          const writeMatch = /\[WRITE_FILE:([^:\]]+):([^\]]*)\]/.exec(prompt);
          const alreadyWrote = ctx.history?.some((m) => m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'));
          if (writeMatch && !alreadyWrote) {
            yield {
              type: 'TOOL_INTENT',
              toolCallId: `tc_${Date.now()}`,
              toolName: 'write_file',
              arguments: { relativePath: writeMatch[1]!, content: writeMatch[2]! },
              timestampUtc: new Date().toISOString(),
            };
            yield {
              type: 'TURN_COMPLETE',
              finishReason: 'TOOL_CALLS',
              seq: 1,
              timestampUtc: new Date().toISOString(),
            };
            return;
          }
          const words = [
            `[fake] `,
            `Response `,
            `to: `,
            `${prompt} `,
            `— chunk 1 `,
            `— chunk 2 `,
            `— chunk 3 `,
            `— done.`,
          ];
          let seq = 1;
          for (const part of words) {
            if (signal?.aborted) return;
            if (chunkDelayMs > 0) {
              await new Promise<void>((resolve) => {
                const t = setTimeout(resolve, chunkDelayMs);
                signal?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(t);
                    resolve();
                  },
                  { once: true },
                );
              });
              if (signal?.aborted) return;
            }
            yield {
              type: 'TEXT_DELTA',
              delta: part,
              seq: seq++,
              timestampUtc: new Date().toISOString(),
            };
          }
          yield {
            type: 'TURN_COMPLETE',
            finishReason: 'STOP',
            seq: seq++,
            timestampUtc: new Date().toISOString(),
          };
        },
      }),
    );
  }

  refreshApiAdapters(): void {
    const settings = this.#store.getSettings();
    const openaiCfg = settings.providerConfigs['openai-compatible'] ?? {};
    const geminiCfg = settings.providerConfigs.gemini ?? {};
    const anthropicCfg = settings.providerConfigs.anthropic ?? {};

    this.#registry.unregister('openai-compatible');
    this.#registry.register(
      new OpenAiCompatibleAdapter({
        adapterId: 'openai-compatible',
        displayName: 'OpenAI-Compatible (incl. Ollama)',
        baseUrl: openaiCfg.baseUrl?.trim() || 'http://127.0.0.1:11434',
        defaultModel: openaiCfg.model?.trim() || '',
        apiKeySecretPath: this.#store.hasProviderSecret('openai-compatible')
          ? this.#store.getProviderSecretPath('openai-compatible')
          : undefined,
        allowNoAuthOnLoopback: true,
      }),
    );

    this.#registry.unregister('gemini');
    this.#registry.register(
      new OpenAiCompatibleAdapter({
        adapterId: 'gemini',
        displayName: 'Google Gemini (OpenAI-compatible)',
        baseUrl: geminiCfg.baseUrl?.trim() || DEFAULT_BASE_URLS_BY_PROVIDER.gemini!,
        defaultModel: geminiCfg.model?.trim() || DEFAULT_MODELS_BY_PROVIDER.gemini!,
        healthPath: '/models',
        chatPath: '/chat/completions',
        apiKeySecretPath: this.#store.hasProviderSecret('gemini')
          ? this.#store.getProviderSecretPath('gemini')
          : undefined,
        allowNoAuthOnLoopback: true,
      }),
    );

    this.#registry.unregister('anthropic');
    this.#registry.register(
      new AnthropicApiAdapter({
        adapterId: 'anthropic',
        displayName: 'Anthropic API',
        baseUrl: anthropicCfg.baseUrl?.trim() || 'https://api.anthropic.com',
        defaultModel: anthropicCfg.model?.trim() || '',
        apiKeySecretPath: this.#store.hasProviderSecret('anthropic')
          ? this.#store.getProviderSecretPath('anthropic')
          : undefined,
      }),
    );

    const mcpCfg = settings.providerConfigs['mcp-client'] ?? {};
    this.#registry.unregister('mcp-client');
    if (mcpCfg.baseUrl?.trim()) {
      this.#registry.register(
        new McpClientProviderAdapter({
          adapterId: 'mcp-client',
          displayName: 'External MCP Server (Chat/Advisory)',
          endpointUrl: mcpCfg.baseUrl.trim(),
          toolName: mcpCfg.model?.trim() || 'ask',
        }),
      );
    }
  }

  resolveExecutorAdapter(
    requestedProviderId?: string,
  ): { adapter: IProviderAdapter; providerId: string; modelId: string } | null {
    this.refreshApiAdapters();
    const settings = this.#store.getSettings();
    const candidateId = requestedProviderId?.trim() || settings.roleBindings.EXECUTOR.trim();
    if (!candidateId) {
      return null;
    }
    const adapter = this.#registry.get(candidateId);
    if (!adapter) {
      return null;
    }
    if (!adapter.getManifest().capabilities.toolCalling) {
      return null;
    }

    if (candidateId === 'openai-compatible' || candidateId === 'gemini') {
      const cfg = settings.providerConfigs[candidateId] ?? {};
      const baseUrl = cfg.baseUrl?.trim() || '';
      const model = cfg.model?.trim() || '';
      if (!baseUrl || !model) {
        return null;
      }
      if (!isLoopbackBaseUrl(baseUrl) && !this.#store.hasProviderSecret(candidateId)) {
        return null;
      }
      return { adapter, providerId: candidateId, modelId: model };
    }

    if (candidateId === 'anthropic') {
      const cfg = settings.providerConfigs.anthropic ?? {};
      const baseUrl = cfg.baseUrl?.trim() || '';
      const model = cfg.model?.trim() || '';
      if (!baseUrl || !model || !this.#store.hasProviderSecret('anthropic')) {
        return null;
      }
      return { adapter, providerId: candidateId, modelId: model };
    }

    if (candidateId === 'fake') {
      return {
        adapter,
        providerId: candidateId,
        modelId: settings.activeModelId || 'fake-model',
      };
    }

    return null;
  }

  listRegisteredProviders(): RegisteredProviderSummary[] {
    return this.#registry.listManifests().map((m) => ({
      adapterId: m.adapterId,
      displayName: m.displayName,
      kind: m.kind,
      capabilities: {
        streaming: m.capabilities.streaming,
        toolCalling: m.capabilities.toolCalling,
        fileEdit: m.capabilities.fileEdit,
        shellExec: m.capabilities.shellExec,
        mcpClient: m.capabilities.mcpClient,
        cancellation: m.capabilities.cancellation,
      },
    }));
  }

  getAdapter(providerId: string) {
    return this.#registry.get(providerId);
  }

  async listProviderModels(providerId: string): Promise<
    | { readonly ok: true; readonly providerId: string; readonly models: string[] }
    | { readonly ok: false; readonly code: string; readonly message: string }
  > {
    this.refreshApiAdapters();
    const adapter = this.#registry.get(providerId);
    if (!adapter || !(adapter instanceof OpenAiCompatibleAdapter)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MODEL_LIST',
        message: `Provider "${providerId}" không hỗ trợ tải danh sách model tự động.`,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await adapter.listModels(controller.signal);
      if (!res.ok) {
        return res;
      }
      return {
        ok: true,
        providerId,
        models: res.models,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async checkProviderHealth(providerId: string): Promise<{
    providerId: string;
    status: 'READY' | 'MISCONFIGURED' | 'UNAVAILABLE';
    message: string;
  }> {
    this.refreshApiAdapters();
    const adapter = this.#registry.get(providerId);
    if (!adapter) {
      return {
        providerId,
        status: 'MISCONFIGURED',
        message: `Chưa đăng ký provider "${providerId}".`,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const status = await adapter.checkHealth(controller.signal);
      if (status === 'READY') {
        return { providerId, status, message: `Kết nối "${providerId}" thành công (READY).` };
      }
      if (status === 'MISCONFIGURED') {
        return {
          providerId,
          status,
          message: `Thiếu cấu hình hoặc API key DPAPI cho "${providerId}" (MISCONFIGURED).`,
        };
      }
      return {
        providerId,
        status: 'UNAVAILABLE',
        message: `Không kết nối được tới endpoint của "${providerId}" (UNAVAILABLE). Kiểm tra lại Base URL hoặc dịch vụ cục bộ.`,
      };
    } catch (err) {
      return {
        providerId,
        status: 'UNAVAILABLE',
        message: `Lỗi kiểm tra "${providerId}": ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  sendMessage(
    input: { sessionId: string; prompt: string; providerId?: string },
    emitEvent: (ev: ChatStreamPushEvent) => void,
  ): { userMessage: ChatMessageRecord; assistantMessage: ChatMessageRecord } {
    const session = this.#store.getSessionById(input.sessionId);
    if (!session) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    if (this.#activeTurns.has(input.sessionId)) {
      throw new Error(`TURN_ALREADY_ACTIVE: ${input.sessionId}`);
    }

    const settings = this.#store.getSettings();
    const providerId = input.providerId ?? settings.activeProviderId;
    const configuredModel = settings.providerConfigs[providerId]?.model?.trim();
    const modelId = configuredModel || settings.activeModelId || DEFAULT_MODELS_BY_PROVIDER[providerId] || '';
    const pairCheck = validateProviderModelPair(providerId, modelId);
    if (!pairCheck.ok) {
      throw new Error(`${pairCheck.code}: ${pairCheck.message}`);
    }

    const adapter = this.#registry.get(providerId);
    if (!adapter) {
      throw new Error(`UNKNOWN_PROVIDER: ${providerId}`);
    }
    const sanitizedPrompt = this.#redactor.redactString(input.prompt);
    const userMessage = this.#store.appendMessage({
      sessionId: input.sessionId,
      role: 'user',
      content: sanitizedPrompt,
      status: 'COMPLETED',
      providerId,
    });
    const assistantMessage = this.#store.appendMessage({
      sessionId: input.sessionId,
      role: 'assistant',
      content: '',
      status: 'STREAMING',
      providerId,
    });

    const controller = new AbortController();
    this.#activeTurns.set(input.sessionId, { controller, messageId: assistantMessage.messageId });

    const history = this.#store.listSessionMessages(input.sessionId).slice(0, -1).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    void (async () => {
      let accumulated = '';
      let finalStatus: 'COMPLETED' | 'CANCELLED' | 'ERROR' = 'COMPLETED';
      let finishReason = 'STOP';
      let errorCode: string | null = null;
      let realUsage: { inputTokens: number; outputTokens: number; totalTokens: number } | null = null;
      try {
        const stream = adapter.startTurn(
          {
            sessionId: session.sessionId,
            workspaceId: session.projectId,
            modelId,
            history,
          },
          sanitizedPrompt,
          { permissionMode: session.permissionMode },
          controller.signal,
        );

        for await (const rawEv of stream as AsyncIterable<ProviderEvent>) {
          if (controller.signal.aborted) {
            finalStatus = 'CANCELLED';
            finishReason = 'CANCELLED';
            break;
          }
          if (rawEv.type === 'TEXT_DELTA') {
            const safeDelta = this.#redactor.redactString(rawEv.delta);
            accumulated += safeDelta;
            this.#store.updateMessage(assistantMessage.messageId, {
              content: accumulated,
              status: 'STREAMING',
            });
            emitEvent({
              sessionId: input.sessionId,
              messageId: assistantMessage.messageId,
              eventType: 'TEXT_DELTA',
              delta: safeDelta,
              status: 'STREAMING',
            });
          } else if (rawEv.type === 'USAGE') {
            realUsage = {
              inputTokens: rawEv.inputTokens,
              outputTokens: rawEv.outputTokens,
              totalTokens: rawEv.totalTokens,
            };
          } else if (rawEv.type === 'ERROR') {
            finalStatus = 'ERROR';
            finishReason = 'ERROR';
            errorCode = rawEv.code;
            const safeErr = this.#redactor.redactString(`${rawEv.code}: ${rawEv.message}`);
            accumulated = accumulated ? `${accumulated}\n[${safeErr}]` : `[${safeErr}]`;
            this.#store.updateMessage(assistantMessage.messageId, {
              content: accumulated,
              status: 'ERROR',
            });
            emitEvent({
              sessionId: input.sessionId,
              messageId: assistantMessage.messageId,
              eventType: 'ERROR',
              errorMessage: safeErr,
              status: 'ERROR',
            });
          } else if (rawEv.type === 'TURN_COMPLETE') {
            if (rawEv.finishReason === 'CANCELLED') {
              finalStatus = 'CANCELLED';
              finishReason = 'CANCELLED';
            } else if (rawEv.finishReason === 'ERROR') {
              finalStatus = 'ERROR';
              finishReason = 'ERROR';
            }
          }
        }
        if (controller.signal.aborted) {
          finalStatus = 'CANCELLED';
          finishReason = 'CANCELLED';
        }
      } catch (err) {
        if (controller.signal.aborted) {
          finalStatus = 'CANCELLED';
          finishReason = 'CANCELLED';
        } else {
          finalStatus = 'ERROR';
          finishReason = 'ERROR';
          errorCode = 'UNEXPECTED_ERROR';
          const safeErr = this.#redactor.redactString(err instanceof Error ? err.message : String(err));
          accumulated = accumulated ? `${accumulated}\n[${safeErr}]` : `[${safeErr}]`;
          emitEvent({
            sessionId: input.sessionId,
            messageId: assistantMessage.messageId,
            eventType: 'ERROR',
            errorMessage: safeErr,
            status: 'ERROR',
          });
        }
      } finally {
        this.#activeTurns.delete(input.sessionId);
        this.#store.updateMessage(assistantMessage.messageId, {
          content: accumulated,
          status: finalStatus,
        });
        const estInput =
          history.reduce((sum, h) => sum + estimateTokensFromText(h.content), 0) +
          estimateTokensFromText(sanitizedPrompt);
        const estOutput = estimateTokensFromText(accumulated);
        const usagePayload = realUsage
          ? {
              inputTokens: realUsage.inputTokens,
              outputTokens: realUsage.outputTokens,
              totalTokens: realUsage.totalTokens,
              estimated: false,
            }
          : {
              inputTokens: estInput,
              outputTokens: estOutput,
              totalTokens: estInput + estOutput,
              estimated: true,
            };
        this.#store.recordUsageEvent({
          sessionId: session.sessionId,
          projectId: session.projectId,
          providerId,
          modelId,
          inputTokens: usagePayload.inputTokens,
          outputTokens: usagePayload.outputTokens,
          totalTokens: usagePayload.totalTokens,
          estimated: usagePayload.estimated,
          status: finalStatus === 'ERROR' ? 'ERROR' : 'OK',
          errorCode,
        });
        emitEvent({
          sessionId: input.sessionId,
          messageId: assistantMessage.messageId,
          eventType: 'TURN_COMPLETE',
          finishReason,
          status: finalStatus,
          usage: usagePayload,
        });
      }
    })();

    return { userMessage, assistantMessage };
  }

  stopTurn(sessionId: string): { stopped: boolean; messageId: string | null } {
    const active = this.#activeTurns.get(sessionId);
    if (!active) {
      return { stopped: false, messageId: null };
    }
    active.controller.abort();
    return { stopped: true, messageId: active.messageId };
  }

  stopAllTurns(): string[] {
    const stoppedSessions: string[] = [];
    for (const [sessionId, active] of this.#activeTurns.entries()) {
      active.controller.abort();
      stoppedSessions.push(sessionId);
    }
    return stoppedSessions;
  }
}

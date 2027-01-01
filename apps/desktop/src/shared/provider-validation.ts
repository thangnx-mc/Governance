export const GEMINI_OPENAI_COMPATIBLE_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai';

export const DEFAULT_MODELS_BY_PROVIDER: Readonly<Record<string, string>> = {
  'antigravity-cli': 'agy-plan-only',
  'openai-compatible': '',
  gemini: 'gemini-2.5-flash',
  anthropic: '',
  'mcp-client': '',
};

export const DEFAULT_BASE_URLS_BY_PROVIDER: Readonly<Record<string, string>> = {
  'openai-compatible': 'http://127.0.0.1:11434',
  gemini: GEMINI_OPENAI_COMPATIBLE_BASE_URL,
  anthropic: 'https://api.anthropic.com',
  'mcp-client': '',
};

export function extractBaseUrlHost(rawUrl: string | undefined): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).host.toLowerCase();
  } catch {
    return '';
  }
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export type ProviderBaseUrlValidationResult =
  | { readonly ok: true; readonly host: string }
  | { readonly ok: false; readonly code: 'INVALID_PROVIDER_BASE_URL'; readonly message: string };

export function validateProviderBaseUrl(rawUrl: string): ProviderBaseUrlValidationResult {
  const trimmed = rawUrl.trim();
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
  if (parsed.protocol === 'https:') {
    return { ok: true, host: parsed.host.toLowerCase() };
  }
  if (parsed.protocol === 'http:' && isLoopbackUrl(trimmed)) {
    return { ok: true, host: parsed.host.toLowerCase() };
  }
  return {
    ok: false,
    code: 'INVALID_PROVIDER_BASE_URL',
    message: 'Bắt buộc dùng HTTPS cho máy chủ ngoài; chỉ cho phép HTTP với địa chỉ loopback (127.0.0.1, localhost, [::1]).',
  };
}

export type ProviderModelValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'INVALID_PROVIDER_MODEL_PAIR'; readonly message: string };

export function validateProviderModelPair(
  providerId: string,
  modelId: string | undefined,
): ProviderModelValidationResult {
  const provider = providerId.trim();
  const model = (modelId ?? '').trim();

  if (provider === 'antigravity-cli') {
    if (model && model !== 'agy-plan-only') {
      return {
        ok: false,
        code: 'INVALID_PROVIDER_MODEL_PAIR',
        message: `Provider "antigravity-cli" chỉ hỗ trợ model "agy-plan-only" (không dùng "${model}").`,
      };
    }
    return { ok: true };
  }

  if (provider === 'openai-compatible' || provider === 'gemini') {
    if (model === 'agy-plan-only') {
      return {
        ok: false,
        code: 'INVALID_PROVIDER_MODEL_PAIR',
        message: `Không thể dùng model "agy-plan-only" cho provider "${provider}". Hãy nhập tên model hợp lệ (ví dụ: ${provider === 'gemini' ? 'gemini-2.5-flash' : 'qwen2.5-coder:7b'}).`,
      };
    }
    return { ok: true };
  }

  if (provider === 'anthropic') {
    if (model === 'agy-plan-only') {
      return {
        ok: false,
        code: 'INVALID_PROVIDER_MODEL_PAIR',
        message: 'Không thể dùng model "agy-plan-only" cho provider "anthropic". Hãy nhập model Claude (ví dụ: claude-sonnet-4-20250514).',
      };
    }
    if (model && !/^claude-/i.test(model)) {
      return {
        ok: false,
        code: 'INVALID_PROVIDER_MODEL_PAIR',
        message: `Provider "anthropic" yêu cầu model bắt đầu bằng "claude-" (không hợp lệ: "${model}").`,
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

export function validateRoleBindings(roleBindings: {
  readonly ORCHESTRATOR: string;
  readonly EXECUTOR: string;
}): ProviderModelValidationResult {
  const exec = roleBindings.EXECUTOR.trim();
  if (exec === 'antigravity-cli') {
    return {
      ok: false,
      code: 'INVALID_PROVIDER_MODEL_PAIR',
      message: 'Không thể chọn "antigravity-cli" làm Model thực thi (chỉ dùng cho lập kế hoạch/chat).',
    };
  }
  if (exec === 'mcp-client') {
    return {
      ok: false,
      code: 'INVALID_PROVIDER_MODEL_PAIR',
      message: 'Không thể chọn "mcp-client" làm Model thực thi (chỉ dùng cho tư vấn/chat).',
    };
  }
  return { ok: true };
}

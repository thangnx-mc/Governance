/**
 * Deterministic secret redaction pipeline for logs, audit events, and evidence.
 */

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PEM_KEY]'],
  [/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]'],
  [/Basic\s+[A-Za-z0-9+/=]{8,}/gi, 'Basic [REDACTED_CREDENTIALS]'],
  [/(\bx-api-key\s*:\s*)([^\s,;]+)/gi, '$1[REDACTED_API_KEY]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]'],
  [/\bghp_[A-Za-z0-9]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bAIza[0-9A-Za-z\-_]{25,}\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/("?(?:apiKey|api_key|accessToken|access_token|refreshToken|refresh_token|clientSecret|client_secret|password|dpapiCiphertext|ciphertextBase64)"?\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
];

export class SecretRedactor {
  readonly #registeredSecrets = new Set<string>();

  constructor() {
    Object.freeze(this);
  }

  registerSecret(secret: string): void {
    if (secret && secret.length >= 6) {
      this.#registeredSecrets.add(secret);
    }
  }

  redactString(input: string): string {
    return this.#redactString(input);
  }

  #redactString(input: string): string {
    let out = input;
    const sortedSecrets = [...this.#registeredSecrets].sort((a, b) => b.length - a.length);
    for (const secret of sortedSecrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join('[REDACTED_SECRET]');
      }
    }
    for (const [pattern, replacement] of SECRET_PATTERNS) {
      out = out.replace(pattern, replacement);
    }
    return out;
  }

  redactValue<T>(value: T): T {
    return this.#redactValue(value);
  }

  #redactValue<T>(value: T): T {
    if (typeof value === 'string') {
      return this.#redactString(value) as unknown as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.#redactValue(item)) as unknown as T;
    }
    if (value !== null && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (/^(?:api_?key|access_?token|refresh_?token|client_?secret|private_?key|tunnel_?token|password|authorization|dpapi_?ciphertext|ciphertext_?base64|secret)$/i.test(k)) {
          result[k] = '[REDACTED]';
        } else {
          result[k] = this.#redactValue(v);
        }
      }
      return result as T;
    }
    return value;
  }
}

Object.freeze(SecretRedactor.prototype);
Object.freeze(SecretRedactor);

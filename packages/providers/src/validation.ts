import {
  ProviderError,
  type ProviderCapabilities,
  type ProviderCapabilityManifest,
  type ProviderEvent,
  type ProviderFinishReason,
  type ProviderHealthStatus,
  type ProviderKind,
} from './types.ts';

const VALID_KINDS = new Set<ProviderKind>(['CLI', 'API', 'MCP', 'CUSTOM']);
const VALID_HEALTH = new Set<ProviderHealthStatus>(['READY', 'MISCONFIGURED', 'UNAVAILABLE']);
const VALID_FINISH_REASONS = new Set<ProviderFinishReason>([
  'STOP',
  'TOOL_CALLS',
  'CANCELLED',
  'ERROR',
  'LENGTH',
]);
const CAPABILITY_KEYS: readonly (keyof ProviderCapabilities)[] = [
  'streaming',
  'toolCalling',
  'nativeSessions',
  'sessionResume',
  'fileEdit',
  'shellExec',
  'mcpClient',
  'structuredOutput',
  'cancellation',
  'usageTelemetry',
];
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DEFAULT_MAX_DELTA_BYTES = 256 * 1024;
const DEFAULT_MAX_EVENTS = 10_000;
const DEFAULT_MAX_TEXT_BYTES = 4 * 1024 * 1024;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNonEmptyString(value: unknown, fieldName: string, code: 'INVALID_MANIFEST' | 'INVALID_PROVIDER_OUTPUT'): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ProviderError(code, `${fieldName} must be a non-empty string`);
  }
  return value;
}

function assertFiniteNonNegativeInteger(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new ProviderError('INVALID_PROVIDER_OUTPUT', `${fieldName} must be a non-negative integer`);
  }
  return value;
}

function sanitizeJsonValue(value: unknown, path: string, depth = 0): unknown {
  if (depth > 32) {
    throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Exceeded maximum nesting depth at ${path}`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Non-finite number at ${path}`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => sanitizeJsonValue(item, `${path}[${idx}]`, depth + 1));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Forbidden prototype key "${key}" at ${path}`);
      }
      out[key] = sanitizeJsonValue(value[key], `${path}.${key}`, depth + 1);
    }
    return out;
  }
  throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Unsupported value type at ${path}`);
}

/**
 * Validates and freezes a provider capability manifest.
 */
export function validateCapabilityManifest(manifest: unknown): ProviderCapabilityManifest {
  if (!isPlainObject(manifest)) {
    throw new ProviderError('INVALID_MANIFEST', 'Manifest must be a plain object');
  }

  const adapterId = assertNonEmptyString(manifest.adapterId, 'adapterId', 'INVALID_MANIFEST');
  const displayName = assertNonEmptyString(manifest.displayName, 'displayName', 'INVALID_MANIFEST');
  const version = assertNonEmptyString(manifest.version, 'version', 'INVALID_MANIFEST');

  if (typeof manifest.kind !== 'string' || !VALID_KINDS.has(manifest.kind as ProviderKind)) {
    throw new ProviderError('INVALID_MANIFEST', `Invalid provider kind: ${String(manifest.kind)}`);
  }
  if (typeof manifest.health !== 'string' || !VALID_HEALTH.has(manifest.health as ProviderHealthStatus)) {
    throw new ProviderError('INVALID_MANIFEST', `Invalid provider health status: ${String(manifest.health)}`);
  }

  if (!isPlainObject(manifest.capabilities)) {
    throw new ProviderError('INVALID_MANIFEST', 'capabilities must be a plain object');
  }

  const capsObj: Record<string, boolean> = {};
  for (const key of CAPABILITY_KEYS) {
    const flag = manifest.capabilities[key];
    if (typeof flag !== 'boolean') {
      throw new ProviderError('INVALID_MANIFEST', `capabilities.${key} must be a boolean`);
    }
    capsObj[key] = flag;
  }

  const frozenCapabilities = Object.freeze(capsObj) as unknown as ProviderCapabilities;
  return Object.freeze({
    adapterId,
    displayName,
    kind: manifest.kind as ProviderKind,
    version,
    capabilities: frozenCapabilities,
    health: manifest.health as ProviderHealthStatus,
  });
}

/**
 * Validates a single untrusted provider output event against the normalized schema.
 */
export function validateProviderEvent(
  event: unknown,
  options?: { maxDeltaBytes?: number },
): ProviderEvent {
  if (!isPlainObject(event)) {
    throw new ProviderError('INVALID_PROVIDER_OUTPUT', 'Provider event must be a plain object');
  }

  const maxDeltaBytes = options?.maxDeltaBytes ?? DEFAULT_MAX_DELTA_BYTES;
  const timestampUtc = assertNonEmptyString(event.timestampUtc, 'timestampUtc', 'INVALID_PROVIDER_OUTPUT');

  let seq: number | undefined;
  if (event.seq !== undefined) {
    seq = assertFiniteNonNegativeInteger(event.seq, 'seq');
  }

  const type = event.type;
  switch (type) {
    case 'TEXT_DELTA': {
      if (typeof event.delta !== 'string') {
        throw new ProviderError('INVALID_PROVIDER_OUTPUT', 'TEXT_DELTA.delta must be a string');
      }
      if (Buffer.byteLength(event.delta, 'utf8') > maxDeltaBytes) {
        throw new ProviderError('PROVIDER_OUTPUT_LIMIT_EXCEEDED', 'TEXT_DELTA exceeds maxDeltaBytes');
      }
      return seq !== undefined
        ? { type: 'TEXT_DELTA', delta: event.delta, seq, timestampUtc }
        : { type: 'TEXT_DELTA', delta: event.delta, timestampUtc };
    }
    case 'TOOL_INTENT': {
      const toolCallId = assertNonEmptyString(event.toolCallId, 'TOOL_INTENT.toolCallId', 'INVALID_PROVIDER_OUTPUT');
      const toolName = assertNonEmptyString(event.toolName, 'TOOL_INTENT.toolName', 'INVALID_PROVIDER_OUTPUT');
      if (!isPlainObject(event.arguments)) {
        throw new ProviderError('INVALID_PROVIDER_OUTPUT', 'TOOL_INTENT.arguments must be a plain object');
      }
      const sanitizedArgs = sanitizeJsonValue(event.arguments, 'arguments') as Record<string, unknown>;
      return seq !== undefined
        ? { type: 'TOOL_INTENT', toolCallId, toolName, arguments: sanitizedArgs, seq, timestampUtc }
        : { type: 'TOOL_INTENT', toolCallId, toolName, arguments: sanitizedArgs, timestampUtc };
    }
    case 'USAGE': {
      const inputTokens = assertFiniteNonNegativeInteger(event.inputTokens, 'USAGE.inputTokens');
      const outputTokens = assertFiniteNonNegativeInteger(event.outputTokens, 'USAGE.outputTokens');
      const totalTokens = assertFiniteNonNegativeInteger(event.totalTokens, 'USAGE.totalTokens');
      return seq !== undefined
        ? { type: 'USAGE', inputTokens, outputTokens, totalTokens, seq, timestampUtc }
        : { type: 'USAGE', inputTokens, outputTokens, totalTokens, timestampUtc };
    }
    case 'ERROR': {
      const code = assertNonEmptyString(event.code, 'ERROR.code', 'INVALID_PROVIDER_OUTPUT');
      const message = assertNonEmptyString(event.message, 'ERROR.message', 'INVALID_PROVIDER_OUTPUT');
      if (typeof event.retryable !== 'boolean') {
        throw new ProviderError('INVALID_PROVIDER_OUTPUT', 'ERROR.retryable must be a boolean');
      }
      return seq !== undefined
        ? { type: 'ERROR', code, message, retryable: event.retryable, seq, timestampUtc }
        : { type: 'ERROR', code, message, retryable: event.retryable, timestampUtc };
    }
    case 'TURN_COMPLETE': {
      if (typeof event.finishReason !== 'string' || !VALID_FINISH_REASONS.has(event.finishReason as ProviderFinishReason)) {
        throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Invalid TURN_COMPLETE.finishReason: ${String(event.finishReason)}`);
      }
      return seq !== undefined
        ? { type: 'TURN_COMPLETE', finishReason: event.finishReason as ProviderFinishReason, seq, timestampUtc }
        : { type: 'TURN_COMPLETE', finishReason: event.finishReason as ProviderFinishReason, timestampUtc };
    }
    default:
      throw new ProviderError('INVALID_PROVIDER_OUTPUT', `Unknown provider event type: ${String(type)}`);
  }
}

/**
 * Wraps an adapter's AsyncIterable<ProviderEvent> with untrusted-output validation,
 * byte/event limits, and cooperative AbortSignal cancellation.
 */
export async function* validatedEventStream(
  source: AsyncIterable<ProviderEvent>,
  options?: {
    signal?: AbortSignal;
    maxEvents?: number;
    maxTextBytes?: number;
    maxDeltaBytes?: number;
  },
): AsyncGenerator<ProviderEvent> {
  const signal = options?.signal;
  const maxEvents = options?.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxTextBytes = options?.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
  const iterator = source[Symbol.asyncIterator]();

  let eventCount = 0;
  let totalTextBytes = 0;
  let sawTurnComplete = false;

  const closeIterator = async (): Promise<void> => {
    if (typeof iterator.return === 'function') {
      try {
        await iterator.return();
      } catch {
        // Ignore cleanup errors on already-aborted streams.
      }
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await closeIterator();
        if (!sawTurnComplete) {
          yield {
            type: 'TURN_COMPLETE',
            finishReason: 'CANCELLED',
            timestampUtc: new Date().toISOString(),
          };
        }
        return;
      }

      const nextPromise = iterator.next();
      let step: IteratorResult<ProviderEvent>;
      if (signal) {
        step = await new Promise<IteratorResult<ProviderEvent>>((resolve, reject) => {
          const onAbort = () => {
            resolve({ value: undefined as unknown as ProviderEvent, done: true });
          };
          signal.addEventListener('abort', onAbort, { once: true });
          nextPromise.then(
            (res) => {
              signal.removeEventListener('abort', onAbort);
              resolve(res);
            },
            (err) => {
              signal.removeEventListener('abort', onAbort);
              reject(err);
            },
          );
        });
        if (signal.aborted) {
          await closeIterator();
          if (!sawTurnComplete) {
            yield {
              type: 'TURN_COMPLETE',
              finishReason: 'CANCELLED',
              timestampUtc: new Date().toISOString(),
            };
          }
          return;
        }
      } else {
        step = await nextPromise;
      }

      if (step.done) {
        return;
      }

      eventCount += 1;
      if (eventCount > maxEvents) {
        await closeIterator();
        throw new ProviderError('PROVIDER_OUTPUT_LIMIT_EXCEEDED', `Exceeded maxEvents (${maxEvents})`);
      }

      const validated = validateProviderEvent(step.value, {
        maxDeltaBytes: options?.maxDeltaBytes,
      });

      if (validated.type === 'TEXT_DELTA') {
        totalTextBytes += Buffer.byteLength(validated.delta, 'utf8');
        if (totalTextBytes > maxTextBytes) {
          await closeIterator();
          throw new ProviderError('PROVIDER_OUTPUT_LIMIT_EXCEEDED', `Exceeded maxTextBytes (${maxTextBytes})`);
        }
      }

      if (validated.type === 'TURN_COMPLETE') {
        sawTurnComplete = true;
      }

      yield validated;
    }
  } finally {
    if (signal?.aborted) {
      await closeIterator();
    }
  }
}

// Chromium Native Messaging stdio framing helpers (4-byte UInt32LE length + UTF-8 JSON).

const DEFAULT_MAX_INBOUND_BYTES = 64 * 1024;
const CHROMIUM_MAX_INBOUND_BYTES = 1024 * 1024;
const CHROMIUM_MAX_OUTBOUND_BYTES = 1024 * 1024;
const DEFAULT_MAX_OUTBOUND_BYTES = CHROMIUM_MAX_OUTBOUND_BYTES;

class FramingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FramingError';
    this.code = code;
  }
}

function resolveMaxOutboundBytes(rawLimit) {
  if (Number.isInteger(rawLimit) && rawLimit > 0) {
    return Math.min(rawLimit, CHROMIUM_MAX_OUTBOUND_BYTES);
  }
  return DEFAULT_MAX_OUTBOUND_BYTES;
}

function encodeMessage(value, maxBytes = DEFAULT_MAX_OUTBOUND_BYTES) {
  const effectiveMaxBytes = resolveMaxOutboundBytes(maxBytes);
  const json = JSON.stringify(value);
  if (typeof json !== 'string') {
    throw new FramingError('INVALID_OUTBOUND_MESSAGE', 'Outbound message is not JSON-serializable.');
  }
  const payload = Buffer.from(json, 'utf8');
  if (payload.length === 0 || payload.length > effectiveMaxBytes) {
    throw new FramingError(
      'OUTBOUND_TOO_LARGE',
      `Outbound message size (${payload.length} bytes) exceeds limit (${effectiveMaxBytes} bytes).`
    );
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

function createFrameDecoder(options = {}) {
  const rawMax = options.maxInboundBytes;
  const maxInboundBytes = Number.isInteger(rawMax) && rawMax > 0
    ? Math.min(rawMax, CHROMIUM_MAX_INBOUND_BYTES)
    : DEFAULT_MAX_INBOUND_BYTES;

  let buffer = Buffer.alloc(0);

  function push(chunk) {
    if (!Buffer.isBuffer(chunk)) {
      chunk = Buffer.from(chunk);
    }
    if (chunk.length === 0) return [];
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

    const results = [];
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length === 0) {
        buffer = buffer.subarray(4);
        results.push({ ok: false, error: new FramingError('EMPTY_FRAME', 'Native Messaging frame length must be > 0.') });
        continue;
      }
      if (length > maxInboundBytes) {
        // Discard buffered bytes to prevent unbounded memory growth or stream desync.
        buffer = Buffer.alloc(0);
        results.push({
          ok: false,
          fatal: true,
          error: new FramingError(
            'INBOUND_TOO_LARGE',
            `Native Messaging frame length (${length} bytes) exceeds maximum (${maxInboundBytes} bytes).`
          ),
        });
        break;
      }
      if (buffer.length < 4 + length) {
        break;
      }

      const payloadBuf = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);

      let parsed;
      try {
        parsed = JSON.parse(payloadBuf.toString('utf8'));
      } catch {
        results.push({ ok: false, error: new FramingError('INVALID_JSON', 'Malformed JSON in Native Messaging frame.') });
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        results.push({
          ok: false,
          error: new FramingError('INVALID_MESSAGE', 'Native Messaging payload must be a JSON object.'),
        });
        continue;
      }
      results.push({ ok: true, value: parsed });
    }
    return results;
  }

  function hasPendingBytes() {
    return buffer.length > 0;
  }

  return { push, hasPendingBytes, maxInboundBytes };
}

module.exports = {
  DEFAULT_MAX_INBOUND_BYTES,
  CHROMIUM_MAX_INBOUND_BYTES,
  CHROMIUM_MAX_OUTBOUND_BYTES,
  DEFAULT_MAX_OUTBOUND_BYTES,
  FramingError,
  resolveMaxOutboundBytes,
  encodeMessage,
  createFrameDecoder,
};

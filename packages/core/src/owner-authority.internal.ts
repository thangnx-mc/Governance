import crypto from 'node:crypto';
import type {
  OwnerActionScope,
  OwnerApprovalChannel,
  OwnerApprovalVerificationRequest,
  OwnerAuthorizationToken,
} from './owner-authority.ts';

/**
 * Internal authenticated Owner approval channel (NOT exported from `packages/core/src/index.ts`).
 * Models a single-session, bounded-memory, HMAC-signed Owner approval boundary for
 * future Phase 1/3/4 Owner interaction wiring and adversarial testing.
 */

const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 300_000;
const DEFAULT_MAX_CONSUMED_TRACKED = 10_000;

export class InternalAuthenticatedOwnerChannel implements OwnerApprovalChannel {
  readonly channelId = `och_${crypto.randomUUID()}`;
  readonly #signingKey = crypto.randomBytes(32);
  readonly #consumedTokens = new Map<string, number>();
  readonly #maxConsumedTracked: number;
  #closed = false;

  constructor(options?: { maxConsumedTracked?: number }) {
    this.#maxConsumedTracked = options?.maxConsumedTracked ?? DEFAULT_MAX_CONSUMED_TRACKED;
  }

  private assertOpen(): void {
    if (this.#closed) {
      throw new Error('OWNER_AUTH_CHANNEL_CLOSED');
    }
  }

  private pruneExpiredConsumed(nowMs: number): void {
    for (const [tid, exp] of this.#consumedTokens.entries()) {
      if (exp < nowMs - 5_000) {
        this.#consumedTokens.delete(tid);
      }
    }
  }

  private signPayload(payload: {
    tokenId: string;
    channelId: string;
    scope: OwnerActionScope;
    targetId: string;
    sessionId?: string;
    issuedAtUtc: string;
    expiresAtUtc: string;
    executionContext: false;
  }): string {
    const canonical = JSON.stringify([
      payload.tokenId,
      payload.channelId,
      payload.scope,
      payload.targetId,
      payload.sessionId ?? null,
      payload.issuedAtUtc,
      payload.expiresAtUtc,
      payload.executionContext,
    ]);
    return crypto.createHmac('sha256', this.#signingKey).update(canonical).digest('hex');
  }

  issueApprovedAuthorization(params: {
    scope: OwnerActionScope;
    targetId: string;
    sessionId?: string;
    ttlMs?: number;
    nowMs?: number;
  }): OwnerAuthorizationToken {
    this.assertOpen();
    if (!params.targetId || !params.targetId.trim()) {
      throw new Error('OWNER_AUTH_INVALID_TARGET: targetId must be non-empty');
    }
    const ttlMs = params.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
      throw new Error(`OWNER_AUTH_INVALID_TTL: ${String(params.ttlMs)}`);
    }
    const nowMs = params.nowMs ?? Date.now();
    this.pruneExpiredConsumed(nowMs);
    const tokenId = `oat_${crypto.randomUUID()}`;
    const issuedAtUtc = new Date(nowMs).toISOString();
    const expiresAtUtc = new Date(nowMs + ttlMs).toISOString();
    const base = {
      tokenId,
      channelId: this.channelId,
      scope: params.scope,
      targetId: params.targetId,
      ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
      issuedAtUtc,
      expiresAtUtc,
      executionContext: false as const,
    };
    const signatureHex = this.signPayload(base);
    return Object.freeze({ ...base, signatureHex });
  }

  verify(token: unknown, expected: OwnerApprovalVerificationRequest): number {
    this.assertOpen();
    if (!token || typeof token !== 'object') {
      throw new Error('OWNER_AUTH_REQUIRED');
    }
    const t = token as Partial<OwnerAuthorizationToken>;
    if (
      typeof t.tokenId !== 'string' ||
      !t.tokenId ||
      typeof t.channelId !== 'string' ||
      !t.channelId ||
      typeof t.scope !== 'string' ||
      typeof t.targetId !== 'string' ||
      typeof t.issuedAtUtc !== 'string' ||
      typeof t.expiresAtUtc !== 'string' ||
      t.executionContext !== false ||
      typeof t.signatureHex !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(t.signatureHex)
    ) {
      throw new Error('OWNER_AUTH_INVALID');
    }
    if (t.channelId !== this.channelId) {
      throw new Error(`OWNER_AUTH_CHANNEL_MISMATCH: expected=${this.channelId}, got=${t.channelId}`);
    }

    const expectedSigHex = this.signPayload({
      tokenId: t.tokenId,
      channelId: t.channelId,
      scope: t.scope as OwnerActionScope,
      targetId: t.targetId,
      ...(t.sessionId !== undefined ? { sessionId: t.sessionId } : {}),
      issuedAtUtc: t.issuedAtUtc,
      expiresAtUtc: t.expiresAtUtc,
      executionContext: false,
    });
    const actualBuf = Buffer.from(t.signatureHex.toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expectedSigHex, 'hex');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      throw new Error('OWNER_AUTH_FORGED');
    }

    const nowMs = expected.nowMs ?? Date.now();
    this.pruneExpiredConsumed(nowMs);
    if (this.#consumedTokens.has(t.tokenId)) {
      throw new Error(`OWNER_AUTH_REPLAYED: ${t.tokenId}`);
    }
    if (t.scope !== expected.scope) {
      throw new Error(`OWNER_AUTH_SCOPE_MISMATCH: expected=${expected.scope}, got=${t.scope}`);
    }
    if (t.targetId !== expected.targetId) {
      throw new Error(`OWNER_AUTH_TARGET_MISMATCH: expected=${expected.targetId}, got=${t.targetId}`);
    }
    if ((t.sessionId ?? null) !== (expected.sessionId ?? null)) {
      throw new Error('OWNER_AUTH_SESSION_MISMATCH');
    }

    const issuedMs = Date.parse(t.issuedAtUtc);
    const expiresMs = Date.parse(t.expiresAtUtc);
    if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
      throw new Error('OWNER_AUTH_INVALID');
    }
    if (nowMs > expiresMs || nowMs < issuedMs - 5_000) {
      throw new Error('OWNER_AUTH_EXPIRED');
    }
    return expiresMs;
  }

  consume(tokenId: string, expiresAtMs: number, nowMs = Date.now()): void {
    this.assertOpen();
    this.pruneExpiredConsumed(nowMs);
    if (this.#consumedTokens.has(tokenId)) {
      throw new Error(`OWNER_AUTH_REPLAYED: ${tokenId}`);
    }
    if (this.#consumedTokens.size >= this.#maxConsumedTracked) {
      const oldestKey = this.#consumedTokens.keys().next().value;
      if (oldestKey !== undefined) this.#consumedTokens.delete(oldestKey);
    }
    this.#consumedTokens.set(tokenId, expiresAtMs);
  }

  getConsumedCountForTest(): number {
    return this.#consumedTokens.size;
  }

  shutdown(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#signingKey.fill(0);
    this.#consumedTokens.clear();
  }
}

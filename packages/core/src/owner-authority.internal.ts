import crypto from 'node:crypto';
import type { AuditAndEvidenceStore } from './audit-evidence.ts';
import {
  DisabledOwnerApprovalChannel,
  type OwnerActionScope,
  type OwnerApprovalChannel,
  type OwnerApprovalVerificationRequest,
  type OwnerAuthorizationToken,
} from './owner-authority.ts';

/**
 * Internal authenticated Owner approval channel & trusted binding registry
 * (NOT exported from `packages/core/src/index.ts` or `package.json` exports).
 * - TB-01: Only instances created from InternalAuthenticatedOwnerChannel can be bound via
 *   `bindTrustedOwnerChannelForInternalUse`; production constructors never accept caller channels.
 * - TB-03: Never evicts unexpired consumed tokens; fails closed with
 *   `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED` and rejects clock rollback (`OWNER_AUTH_CLOCK_ROLLBACK_DETECTED`).
 */

const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 300_000;
const DEFAULT_MAX_CONSUMED_TRACKED = 10_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;

const TRUSTED_CHANNELS = new WeakSet<OwnerApprovalChannel>();
const BOUND_CHANNELS = new WeakMap<object, OwnerApprovalChannel>();
const SHARED_DISABLED_CHANNEL = new DisabledOwnerApprovalChannel();

export function bindTrustedOwnerChannelForInternalUse(
  target: object,
  channel: InternalAuthenticatedOwnerChannel,
): void {
  if (!TRUSTED_CHANNELS.has(channel)) {
    throw new Error('UNTRUSTED_OWNER_APPROVAL_CHANNEL');
  }
  if (BOUND_CHANNELS.has(target)) {
    throw new Error('OWNER_CHANNEL_ALREADY_BOUND_IMMUTABLE');
  }
  BOUND_CHANNELS.set(target, channel);
}

export function resolveBoundOwnerChannel(target: object): OwnerApprovalChannel {
  return BOUND_CHANNELS.get(target) ?? SHARED_DISABLED_CHANNEL;
}

export class InternalAuthenticatedOwnerChannel implements OwnerApprovalChannel {
  readonly channelId = `och_${crypto.randomUUID()}`;
  readonly #signingKey = crypto.randomBytes(32);
  readonly #consumedTokens = new Map<string, number>();
  readonly #maxConsumedTracked: number;
  readonly #auditStore: AuditAndEvidenceStore | null;
  #highestSeenNowMs = 0;
  #closed = false;

  constructor(options?: { maxConsumedTracked?: number; auditStore?: AuditAndEvidenceStore }) {
    this.#maxConsumedTracked = options?.maxConsumedTracked ?? DEFAULT_MAX_CONSUMED_TRACKED;
    this.#auditStore = options?.auditStore ?? null;
    TRUSTED_CHANNELS.add(this);
  }

  private assertOpen(): void {
    if (this.#closed) {
      throw new Error('OWNER_AUTH_CHANNEL_CLOSED');
    }
  }

  private advanceAndValidateClock(nowMs: number): number {
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new Error('OWNER_AUTH_INVALID_CLOCK');
    }
    if (this.#highestSeenNowMs > 0 && nowMs < this.#highestSeenNowMs - CLOCK_SKEW_TOLERANCE_MS) {
      this.#auditStore?.appendAudit({
        correlationId: `auth_${this.channelId}`,
        actor: 'owner-channel',
        role: 'SYSTEM',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: 'OWNER_AUTH_CLOCK_ROLLBACK_DETECTED',
        details: { nowMs, highestSeenNowMs: this.#highestSeenNowMs },
      });
      throw new Error('OWNER_AUTH_CLOCK_ROLLBACK_DETECTED');
    }
    if (nowMs > this.#highestSeenNowMs) {
      this.#highestSeenNowMs = nowMs;
    }
    return this.#highestSeenNowMs;
  }

  private pruneStrictlyExpired(referenceNowMs: number): void {
    for (const [tid, exp] of this.#consumedTokens.entries()) {
      if (exp < referenceNowMs - CLOCK_SKEW_TOLERANCE_MS) {
        this.#consumedTokens.delete(tid);
      }
    }
  }

  private assertReplayCapacity(referenceNowMs: number, context: string): void {
    this.pruneStrictlyExpired(referenceNowMs);
    if (this.#consumedTokens.size >= this.#maxConsumedTracked) {
      this.#auditStore?.appendAudit({
        correlationId: `auth_${this.channelId}`,
        actor: 'owner-channel',
        role: 'SYSTEM',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED:${context}`,
        details: { tracked: this.#consumedTokens.size, maxConsumedTracked: this.#maxConsumedTracked },
      });
      throw new Error('OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED');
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
    const refNow = this.advanceAndValidateClock(nowMs);
    this.assertReplayCapacity(refNow, 'issue');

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
    const refNow = this.advanceAndValidateClock(nowMs);
    this.pruneStrictlyExpired(refNow);

    if (this.#consumedTokens.has(t.tokenId)) {
      this.#auditStore?.appendAudit({
        correlationId: `auth_${t.tokenId}`,
        actor: 'owner-channel',
        role: 'SYSTEM',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: `OWNER_AUTH_REPLAYED:${t.tokenId}`,
        details: { scope: expected.scope, targetId: expected.targetId },
      });
      throw new Error(`OWNER_AUTH_REPLAYED: ${t.tokenId}`);
    }
    this.assertReplayCapacity(refNow, 'verify');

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
    if (nowMs > expiresMs || nowMs < issuedMs - CLOCK_SKEW_TOLERANCE_MS) {
      throw new Error('OWNER_AUTH_EXPIRED');
    }
    return expiresMs;
  }

  consume(tokenId: string, expiresAtMs: number, nowMs = Date.now()): void {
    this.assertOpen();
    const refNow = this.advanceAndValidateClock(nowMs);
    this.pruneStrictlyExpired(refNow);
    if (this.#consumedTokens.has(tokenId)) {
      this.#auditStore?.appendAudit({
        correlationId: `auth_${tokenId}`,
        actor: 'owner-channel',
        role: 'SYSTEM',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: `OWNER_AUTH_REPLAYED:${tokenId}`,
      });
      throw new Error(`OWNER_AUTH_REPLAYED: ${tokenId}`);
    }
    this.assertReplayCapacity(refNow, 'consume');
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

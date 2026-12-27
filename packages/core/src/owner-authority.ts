import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { trustedApply } from './trusted-invocation.internal.ts';

const appendAuditTrusted = AuditAndEvidenceStore.prototype.appendAudit;

/**
 * Public read-only / fail-closed Owner approval channel contract (Section 3 & 5).
 * Phase 0 exports NO token-minting class, NO internal channel-binding registry, and
 * NO public issueAuthorization() API (TB-04).
 * Until a genuine authenticated Owner interaction channel (Phase 1/3/4 UI/CLI)
 * is wired into GovernanceCoreHost, sensitive operations fail closed via
 * DisabledOwnerApprovalChannel.
 */

export type OwnerActionScope =
  | 'VALIDATION_PROFILE_REGISTER'
  | 'VALIDATION_PROFILE_UPDATE'
  | 'LOCK_ADMIN_RELEASE'
  | 'OWNER_CEILING_UPDATE'
  | 'KILL_SWITCH_UPDATE';

export interface OwnerAuthorizationToken {
  readonly tokenId: string;
  readonly channelId: string;
  readonly scope: OwnerActionScope;
  readonly targetId: string;
  readonly sessionId?: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly executionContext: false;
  readonly signatureHex: string;
}

export interface OwnerApprovalVerificationRequest {
  scope: OwnerActionScope;
  targetId: string;
  sessionId?: string;
  nowMs?: number;
}

export interface OwnerApprovalChannel {
  readonly channelId: string;
  verify(token: unknown, expected: OwnerApprovalVerificationRequest): number;
  consume(tokenId: string, expiresAtMs: number, nowMs?: number): void;
  shutdown(): void;
}

/**
 * Future Phase 1/3/4 integration contract for a genuine authenticated Owner channel.
 * Security properties that MUST remain distinct and never be treated as interchangeable:
 * 1. Cryptographic token integrity (e.g., HMAC/signature validity over canonical token fields).
 * 2. Authorization-channel authenticity (verified channel origin, not an arbitrary in-process class).
 * 3. Actual Owner authentication (out-of-band OS/UI/CLI human Owner verification in Phases 1/3/4).
 * 4. Owner approval of a specific operation (explicit Owner confirmation bound to exact scope,
 *    targetId, optional sessionId, and short TTL; token issuance MUST be unavailable to ordinary AI
 *    callers and arbitrary application components).
 */
export interface FutureOwnerChannelIntegrationContract extends OwnerApprovalChannel {
  readonly channelOrigin: 'DESKTOP_UI_INTERACTIVE' | 'CLI_INTERACTIVE';
  readonly ownerAuthenticationVerified: true;
}

export class DisabledOwnerApprovalChannel implements OwnerApprovalChannel {
  readonly channelId = 'disabled-phase0-channel';

  constructor() {
    Object.freeze(this);
  }

  verify(_token: unknown, _expected: OwnerApprovalVerificationRequest): number {
    throw new Error('OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED: sensitive operation disabled fail-closed in Phase 0');
  }

  consume(_tokenId: string, _expiresAtMs: number, _nowMs?: number): void {
    throw new Error('OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED: sensitive operation disabled fail-closed in Phase 0');
  }

  shutdown(): void {
    /* no-op */
  }
}

const DEFAULT_MAX_CONSUMED_TRACKED = 10_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;

/**
 * Pure, non-evicting replay & monotonic-clock guard (TB-03) for future authenticated channels.
 * Contains ZERO signing keys, ZERO token-minting methods, ZERO approval power, and ZERO
 * runtime channel-binding capabilities.
 * - Never evicts unexpired consumed token IDs; prunes ONLY strictly expired entries.
 * - Fails closed with `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED` when unexpired capacity is full.
 * - Fails closed with `OWNER_AUTH_CLOCK_ROLLBACK_DETECTED` on backward clock movement beyond skew.
 */
export class OwnerTokenReplayGuard {
  readonly channelId: string;
  readonly #consumedTokens = new Map<string, number>();
  readonly #maxConsumedTracked: number;
  readonly #auditStore: AuditAndEvidenceStore | null;
  #highestSeenNowMs = 0;
  #closed = false;

  constructor(options?: {
    channelId?: string;
    maxConsumedTracked?: number;
    auditStore?: AuditAndEvidenceStore;
  }) {
    this.channelId = options?.channelId ?? 'replay-guard';
    const max = options?.maxConsumedTracked ?? DEFAULT_MAX_CONSUMED_TRACKED;
    if (!Number.isInteger(max) || max <= 0) {
      throw new Error(`OWNER_AUTH_INVALID_REPLAY_CAPACITY: ${String(options?.maxConsumedTracked)}`);
    }
    this.#maxConsumedTracked = max;
    this.#auditStore = options?.auditStore ?? null;
    Object.freeze(this);
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new Error('OWNER_AUTH_CHANNEL_CLOSED');
    }
  }

  #advanceAndValidateClock(nowMs: number): number {
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new Error('OWNER_AUTH_INVALID_CLOCK');
    }
    if (this.#highestSeenNowMs > 0 && nowMs < this.#highestSeenNowMs - CLOCK_SKEW_TOLERANCE_MS) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `auth_${this.channelId}`,
            actor: 'owner-channel',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: 'OWNER_AUTH_CLOCK_ROLLBACK_DETECTED',
            details: { nowMs, highestSeenNowMs: this.#highestSeenNowMs },
          },
        ]);
      }
      throw new Error('OWNER_AUTH_CLOCK_ROLLBACK_DETECTED');
    }
    if (nowMs > this.#highestSeenNowMs) {
      this.#highestSeenNowMs = nowMs;
    }
    return this.#highestSeenNowMs;
  }

  #pruneStrictlyExpired(referenceNowMs: number): void {
    for (const [tid, exp] of this.#consumedTokens.entries()) {
      if (exp < referenceNowMs - CLOCK_SKEW_TOLERANCE_MS) {
        this.#consumedTokens.delete(tid);
      }
    }
  }

  #assertReplayCapacity(referenceNowMs: number, context: string): void {
    this.#pruneStrictlyExpired(referenceNowMs);
    if (this.#consumedTokens.size >= this.#maxConsumedTracked) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `auth_${this.channelId}`,
            actor: 'owner-channel',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED:${context}`,
            details: { tracked: this.#consumedTokens.size, maxConsumedTracked: this.#maxConsumedTracked },
          },
        ]);
      }
      throw new Error('OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED');
    }
  }

  assertNotReplayed(
    tokenId: string,
    nowMs = Date.now(),
    context?: { scope?: OwnerActionScope; targetId?: string },
  ): void {
    this.#assertOpen();
    if (typeof tokenId !== 'string' || !tokenId.trim()) {
      throw new Error('OWNER_AUTH_INVALID');
    }
    const refNow = this.#advanceAndValidateClock(nowMs);
    this.#pruneStrictlyExpired(refNow);
    if (this.#consumedTokens.has(tokenId)) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `auth_${tokenId}`,
            actor: 'owner-channel',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: `OWNER_AUTH_REPLAYED:${tokenId}`,
            details: context ? { scope: context.scope, targetId: context.targetId } : undefined,
          },
        ]);
      }
      throw new Error(`OWNER_AUTH_REPLAYED: ${tokenId}`);
    }
    this.#assertReplayCapacity(refNow, 'verify');
  }

  recordConsumed(tokenId: string, expiresAtMs: number, nowMs = Date.now()): void {
    this.#assertOpen();
    if (typeof tokenId !== 'string' || !tokenId.trim() || !Number.isFinite(expiresAtMs)) {
      throw new Error('OWNER_AUTH_INVALID');
    }
    const refNow = this.#advanceAndValidateClock(nowMs);
    this.#pruneStrictlyExpired(refNow);
    if (this.#consumedTokens.has(tokenId)) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `auth_${tokenId}`,
            actor: 'owner-channel',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: `OWNER_AUTH_REPLAYED:${tokenId}`,
          },
        ]);
      }
      throw new Error(`OWNER_AUTH_REPLAYED: ${tokenId}`);
    }
    this.#assertReplayCapacity(refNow, 'consume');
    this.#consumedTokens.set(tokenId, expiresAtMs);
  }

  getConsumedCount(): number {
    return this.#consumedTokens.size;
  }

  shutdown(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#consumedTokens.clear();
  }
}

Object.freeze(DisabledOwnerApprovalChannel.prototype);
Object.freeze(DisabledOwnerApprovalChannel);
Object.freeze(OwnerTokenReplayGuard.prototype);
Object.freeze(OwnerTokenReplayGuard);

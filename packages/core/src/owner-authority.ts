import crypto from 'node:crypto';

/**
 * Trusted in-process Owner authorization authority (NEW-01, NEW-06).
 * Issues single-use, scope-bound, target-bound, expiring HMAC-signed tokens
 * verified with constant-time comparison. Never exposes its signing key.
 */

export type OwnerActionScope =
  | 'VALIDATION_PROFILE_REGISTER'
  | 'VALIDATION_PROFILE_UPDATE'
  | 'LOCK_ADMIN_RELEASE';

export interface OwnerAuthorizationToken {
  readonly tokenId: string;
  readonly scope: OwnerActionScope;
  readonly targetId: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly executionContext: false;
  readonly signatureHex: string;
}

const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 300_000;

export class OwnerAuthorizationAuthority {
  readonly #signingKey = crypto.randomBytes(32);
  readonly #consumedTokenIds = new Set<string>();

  private signPayload(payload: {
    tokenId: string;
    scope: OwnerActionScope;
    targetId: string;
    issuedAtUtc: string;
    expiresAtUtc: string;
    executionContext: false;
  }): string {
    const canonical = JSON.stringify([
      payload.tokenId,
      payload.scope,
      payload.targetId,
      payload.issuedAtUtc,
      payload.expiresAtUtc,
      payload.executionContext,
    ]);
    return crypto.createHmac('sha256', this.#signingKey).update(canonical).digest('hex');
  }

  issueAuthorization(params: {
    scope: OwnerActionScope;
    targetId: string;
    ttlMs?: number;
    nowMs?: number;
  }): OwnerAuthorizationToken {
    if (!params.targetId || !params.targetId.trim()) {
      throw new Error('OWNER_AUTH_INVALID_TARGET: targetId must be non-empty');
    }
    const ttlMs = params.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
      throw new Error(`OWNER_AUTH_INVALID_TTL: ${String(params.ttlMs)}`);
    }
    const nowMs = params.nowMs ?? Date.now();
    const tokenId = `oat_${crypto.randomUUID()}`;
    const issuedAtUtc = new Date(nowMs).toISOString();
    const expiresAtUtc = new Date(nowMs + ttlMs).toISOString();
    const base = {
      tokenId,
      scope: params.scope,
      targetId: params.targetId,
      issuedAtUtc,
      expiresAtUtc,
      executionContext: false as const,
    };
    const signatureHex = this.signPayload(base);
    return Object.freeze({ ...base, signatureHex });
  }

  verifyAndConsume(
    token: unknown,
    expected: { scope: OwnerActionScope; targetId: string; nowMs?: number },
  ): void {
    if (!token || typeof token !== 'object') {
      throw new Error('OWNER_AUTH_REQUIRED');
    }
    const t = token as Partial<OwnerAuthorizationToken>;
    if (
      typeof t.tokenId !== 'string' ||
      !t.tokenId ||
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
    const expectedSigHex = this.signPayload({
      tokenId: t.tokenId,
      scope: t.scope,
      targetId: t.targetId,
      issuedAtUtc: t.issuedAtUtc,
      expiresAtUtc: t.expiresAtUtc,
      executionContext: false,
    });
    const actualBuf = Buffer.from(t.signatureHex.toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expectedSigHex, 'hex');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      throw new Error('OWNER_AUTH_FORGED');
    }

    if (this.#consumedTokenIds.has(t.tokenId)) {
      throw new Error(`OWNER_AUTH_REPLAYED: ${t.tokenId}`);
    }
    if (t.scope !== expected.scope) {
      throw new Error(`OWNER_AUTH_SCOPE_MISMATCH: expected=${expected.scope}, got=${t.scope}`);
    }
    if (t.targetId !== expected.targetId) {
      throw new Error(`OWNER_AUTH_TARGET_MISMATCH: expected=${expected.targetId}, got=${t.targetId}`);
    }

    const issuedMs = Date.parse(t.issuedAtUtc);
    const expiresMs = Date.parse(t.expiresAtUtc);
    const nowMs = expected.nowMs ?? Date.now();
    if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
      throw new Error('OWNER_AUTH_INVALID');
    }
    if (nowMs > expiresMs || nowMs < issuedMs - 5_000) {
      throw new Error('OWNER_AUTH_EXPIRED');
    }

    this.#consumedTokenIds.add(t.tokenId);
  }
}

import crypto from 'node:crypto';
import type { AuditAndEvidenceStore } from '../audit-evidence.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel, type OwnerAuthorizationToken } from '../owner-authority.ts';
import { SecretRedactor } from '../redaction.ts';
import type { ValidationManifest } from '../types.ts';
import { executeBoundedValidationProfileInternal } from './windows-job-runner.internal.ts';

/**
 * Scoped Windows native Job Object runner + ODD-07 immutable manifest-hash verifier.
 * - Registration/updates require a trusted, single-use OwnerAuthorizationToken (NEW-01).
 * - Approved manifests are deep-frozen and hash-verified via timingSafeEqual (NEW-02).
 * - Child environment uses an independent, non-overridable secret denylist (NEW-03).
 * - Production API exposes zero test hooks, failure-injection flags, or helper overrides.
 */

const SECRET_ENV_DENYLIST_PATTERNS: readonly RegExp[] = [
  /^GOV_/i,
  /API_?KEY/i,
  /SECRET/i,
  /TOKEN/i,
  /PASSWORD/i,
  /PASSWD/i,
  /^PWD$/i,
  /CREDENTIAL/i,
  /PRIVATE_?KEY/i,
  /ACCESS_?KEY/i,
  /AUTH_?HEADER/i,
  /^AUTHORIZATION$/i,
  /BEARER/i,
  /COOKIE/i,
  /SESSION_?ID/i,
  /CONNECTION_?STRING/i,
  /(?:^|_)DSN$/i,
  /CERT_?KEY/i,
  /SIGNING_?KEY/i,
  /ENCRYPTION_?KEY/i,
  /DPAPI/i,
];

/**
 * Independent, non-overridable denylist for Governance and credential environment variables.
 * Denylist precedence: always overrides `manifest.envAllowlist`; parent environment is never inherited.
 */
export function isDeniedSecretEnvKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return true;
  return SECRET_ENV_DENYLIST_PATTERNS.some((re) => re.test(trimmed));
}

export function buildSanitizedChildEnv(
  allowlist: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const key of allowlist) {
    if (isDeniedSecretEnvKey(key)) continue;
    const val = sourceEnv[key];
    if (val !== undefined) {
      sanitized[key] = val;
    }
  }
  return sanitized;
}

export function computeManifestHash(manifest: Omit<ValidationManifest, 'manifestHash'>): string {
  const canonical = JSON.stringify({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: manifest.args,
    cwd: manifest.cwd,
    envAllowlist: [...manifest.envAllowlist].sort(),
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface JobRunResult {
  profileId: string;
  profileVersion: string;
  manifestHash: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  stdoutBytes?: number;
  stderrBytes?: number;
}

function freezeManifestCopy(manifest: ValidationManifest): Readonly<ValidationManifest> {
  return Object.freeze({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: Object.freeze([...manifest.args]) as unknown as string[],
    cwd: manifest.cwd,
    envAllowlist: Object.freeze([...manifest.envAllowlist]) as unknown as string[],
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
    manifestHash: manifest.manifestHash,
  });
}

export class ValidationProfileRegistry {
  readonly #manifests = new Map<string, Readonly<ValidationManifest>>();
  readonly #approvedHashes = new Map<string, string>();
  readonly #auditStore: AuditAndEvidenceStore | null;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();
  readonly redactor: SecretRedactor;

  constructor(redactor?: SecretRedactor, auditStore?: AuditAndEvidenceStore) {
    if (redactor !== undefined && !(redactor instanceof SecretRedactor)) {
      throw new Error('INVALID_REDACTOR');
    }
    this.redactor = redactor ?? new SecretRedactor();
    this.#auditStore = auditStore ?? null;
  }

  registerApprovedManifest(
    manifest: ValidationManifest,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): void {
    if (
      !manifest ||
      !manifest.profileId?.trim() ||
      !manifest.profileVersion?.trim() ||
      !manifest.executable?.trim() ||
      !manifest.cwd?.trim() ||
      !Array.isArray(manifest.args) ||
      !Array.isArray(manifest.envAllowlist) ||
      !Number.isFinite(manifest.timeoutMs) ||
      manifest.timeoutMs <= 0 ||
      !Number.isFinite(manifest.maxOutputBytes) ||
      manifest.maxOutputBytes < 0 ||
      typeof manifest.manifestHash !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(manifest.manifestHash)
    ) {
      throw new Error(`INVALID_VALIDATION_MANIFEST: ${manifest?.profileId ?? 'unknown'}`);
    }
    for (const envKey of manifest.envAllowlist) {
      if (isDeniedSecretEnvKey(envKey)) {
        throw new Error(`SECRET_ENV_KEY_DENIED: ${envKey}`);
      }
    }
    const expected = computeManifestHash({
      profileId: manifest.profileId,
      profileVersion: manifest.profileVersion,
      executable: manifest.executable,
      args: manifest.args,
      cwd: manifest.cwd,
      envAllowlist: manifest.envAllowlist,
      timeoutMs: manifest.timeoutMs,
      maxOutputBytes: manifest.maxOutputBytes,
    });
    if (expected !== manifest.manifestHash.toLowerCase()) {
      throw new Error(`MANIFEST_HASH_MISMATCH_ON_REGISTER: ${manifest.profileId}`);
    }

    const exists = this.#manifests.has(manifest.profileId);
    const scope = exists ? 'VALIDATION_PROFILE_UPDATE' : 'VALIDATION_PROFILE_REGISTER';
    const approvalChannel = this.#approvalChannel;
    let expiresAtMs: number;
    try {
      expiresAtMs = approvalChannel.verify(authToken, {
        scope,
        targetId: manifest.profileId,
        sessionId: options?.sessionId,
        nowMs: options?.nowMs,
      });
    } catch (err) {
      this.#auditStore?.appendAudit({
        correlationId: `profile_${manifest.profileId}`,
        actor: 'validation-registry',
        role: 'SYSTEM',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: err instanceof Error ? err.message : String(err),
        details: { scope, targetId: manifest.profileId },
      });
      throw err;
    }

    approvalChannel.consume(authToken.tokenId, expiresAtMs, options?.nowMs);
    const normalized: ValidationManifest = {
      ...manifest,
      manifestHash: expected,
    };
    this.#manifests.set(manifest.profileId, freezeManifestCopy(normalized));
    this.#approvedHashes.set(manifest.profileId, expected);
    this.#auditStore?.appendAudit({
      correlationId: `profile_${manifest.profileId}`,
      actor: 'owner-channel',
      role: 'OWNER',
      eventType: 'OWNER_APPROVAL_GRANTED',
      decision: 'ALLOW',
      outcome: `${scope}:${manifest.profileId}`,
      details: { tokenId: authToken.tokenId, channelId: approvalChannel.channelId },
    });
  }

  resolveAndVerify(profileId: string): Readonly<ValidationManifest> {
    const m = this.#manifests.get(profileId);
    const approvedHash = this.#approvedHashes.get(profileId);
    if (!m || !approvedHash) {
      throw new Error(`UNKNOWN_VALIDATION_PROFILE: ${profileId}`);
    }
    const recomputed = computeManifestHash({
      profileId: m.profileId,
      profileVersion: m.profileVersion,
      executable: m.executable,
      args: m.args,
      cwd: m.cwd,
      envAllowlist: m.envAllowlist,
      timeoutMs: m.timeoutMs,
      maxOutputBytes: m.maxOutputBytes,
    });
    const recomputedBuf = Buffer.from(recomputed, 'hex');
    const approvedBuf = Buffer.from(approvedHash, 'hex');
    const storedBuf = Buffer.from(m.manifestHash, 'hex');
    if (
      recomputedBuf.length !== approvedBuf.length ||
      storedBuf.length !== approvedBuf.length ||
      !crypto.timingSafeEqual(recomputedBuf, approvedBuf) ||
      !crypto.timingSafeEqual(storedBuf, approvedBuf)
    ) {
      throw new Error(`MANIFEST_TAMPERED: ${profileId}`);
    }
    return freezeManifestCopy(m);
  }
}

export function runBoundedValidationProfile(
  registry: ValidationProfileRegistry,
  profileId: string,
): JobRunResult {
  return executeBoundedValidationProfileInternal(registry, profileId);
}

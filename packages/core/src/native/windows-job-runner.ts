import crypto from 'node:crypto';
import { SecretRedactor } from '../redaction.ts';
import type { Role, ValidationManifest } from '../types.ts';
import { executeBoundedValidationProfileInternal } from './windows-job-runner.internal.ts';

/**
 * Scoped Windows native Job Object runner + ODD-07 immutable manifest-hash verifier.
 * - Callers supply `profileId` only; server resolves & verifies `manifestHash` internally.
 * - Runs child inside a Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
 * - Strips Governance secrets via explicit envAllowlist.
 * - Production API exposes zero test hooks, failure-injection flags, or helper overrides.
 */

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
}

export interface ProfileRegistrationAuth {
  role: Role;
  allowUpdate?: boolean;
  executionContext?: boolean;
}

export class ValidationProfileRegistry {
  private readonly manifests = new Map<string, ValidationManifest>();
  readonly redactor: SecretRedactor;

  constructor(redactor?: SecretRedactor) {
    this.redactor = redactor ?? new SecretRedactor();
  }

  registerApprovedManifest(manifest: ValidationManifest, auth?: ProfileRegistrationAuth): void {
    if (auth?.executionContext) {
      throw new Error(`SAME_CONTEXT_MODIFY_AND_EXECUTE_FORBIDDEN: ${manifest.profileId}`);
    }
    if (auth && auth.role !== 'OWNER') {
      throw new Error(`UNAUTHORIZED_PROFILE_MUTATION: ${auth.role}`);
    }
    if (
      !manifest.profileId?.trim() ||
      !manifest.profileVersion?.trim() ||
      !manifest.executable?.trim() ||
      !manifest.cwd?.trim() ||
      !Number.isFinite(manifest.timeoutMs) ||
      manifest.timeoutMs <= 0 ||
      !Number.isFinite(manifest.maxOutputBytes) ||
      manifest.maxOutputBytes < 0
    ) {
      throw new Error(`INVALID_VALIDATION_MANIFEST: ${manifest.profileId}`);
    }
    if (this.manifests.has(manifest.profileId) && !(auth?.role === 'OWNER' && auth?.allowUpdate === true)) {
      throw new Error(`PROFILE_ALREADY_REGISTERED_IMMUTABLE: ${manifest.profileId}`);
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
    if (expected !== manifest.manifestHash) {
      throw new Error(`MANIFEST_HASH_MISMATCH_ON_REGISTER: ${manifest.profileId}`);
    }
    this.manifests.set(manifest.profileId, { ...manifest, args: [...manifest.args], envAllowlist: [...manifest.envAllowlist] });
  }

  resolveAndVerify(profileId: string): ValidationManifest {
    const m = this.manifests.get(profileId);
    if (!m) {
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
    if (recomputed !== m.manifestHash) {
      throw new Error(`MANIFEST_TAMPERED: ${profileId}`);
    }
    return m;
  }
}

export function runBoundedValidationProfile(
  registry: ValidationProfileRegistry,
  profileId: string,
): JobRunResult {
  return executeBoundedValidationProfileInternal(registry, profileId);
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuditAndEvidenceStore, sha256Hex, writeFileAtomic } from '@governance/core';
import { PINNED_UPDATE_PUBLIC_KEY_PEM } from './update-public-key.ts';

export interface UpdateManifestPayload {
  readonly version: string;
  readonly artifactName: string;
  readonly sha256Hex: string;
  readonly sizeBytes: number;
  readonly releasedAtUtc: string;
  readonly notes?: string;
}

export interface SignedUpdateManifest {
  readonly payload: UpdateManifestPayload;
  readonly algorithm: 'Ed25519';
  readonly signatureBase64: string;
}

export interface StagedUpdateRecord {
  readonly version: string;
  readonly artifactName: string;
  readonly stagedFilePath: string;
  readonly sha256Hex: string;
  readonly sizeBytes: number;
  readonly stagedAtUtc: string;
}

export interface UpdateTransactionRecord {
  readonly txId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly targetDir: string;
  readonly backupDir: string;
  readonly state: 'IN_PROGRESS' | 'COMMITTED' | 'ROLLED_BACK';
  readonly startedAtUtc: string;
  readonly finishedAtUtc?: string;
  readonly error?: string;
}

export type UpdateStageResult =
  | { readonly ok: true; readonly staged: StagedUpdateRecord }
  | {
      readonly ok: false;
      readonly code: 'UPDATE_MANIFEST_INVALID' | 'UPDATE_SIGNATURE_INVALID' | 'UPDATE_HASH_MISMATCH' | 'UPDATE_ARTIFACT_MISSING';
      readonly error: string;
    };

export type UpdateApplyResult =
  | { readonly ok: true; readonly version: string }
  | {
      readonly ok: false;
      readonly rolledBack: boolean;
      readonly code: 'UPDATE_NOT_STAGED' | 'UPDATE_APPLY_FAILED_ROLLED_BACK' | 'UPDATE_ROLLBACK_FAILED';
      readonly error: string;
    };

export type UpdateRollbackResult =
  | { readonly ok: true; readonly restoredVersion: string }
  | { readonly ok: false; readonly code: 'UPDATE_NO_ACTIVE_TRANSACTION' | 'UPDATE_ROLLBACK_FAILED'; readonly error: string };

export function canonicalizeUpdatePayload(payload: UpdateManifestPayload): string {
  const normalized: Record<string, unknown> = {
    artifactName: payload.artifactName,
    releasedAtUtc: payload.releasedAtUtc,
    sha256Hex: payload.sha256Hex.toLowerCase(),
    sizeBytes: payload.sizeBytes,
    version: payload.version,
  };
  if (payload.notes !== undefined) {
    normalized.notes = payload.notes;
  }
  const sortedKeys = Object.keys(normalized).sort();
  const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(normalized[k])}`);
  return `{${entries.join(',')}}`;
}

export function verifyUpdateManifestSignature(
  manifest: SignedUpdateManifest,
  publicKeyPem: string = PINNED_UPDATE_PUBLIC_KEY_PEM,
): boolean {
  if (!manifest || manifest.algorithm !== 'Ed25519' || typeof manifest.signatureBase64 !== 'string') {
    return false;
  }
  try {
    const canonical = canonicalizeUpdatePayload(manifest.payload);
    const sigBuf = Buffer.from(manifest.signatureBase64, 'base64');
    if (sigBuf.length === 0) return false;
    return crypto.verify(null, Buffer.from(canonical, 'utf8'), publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

function isSafeArtifactName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    path.basename(name) === name &&
    !name.includes('..') &&
    /^[a-zA-Z0-9._-]+$/.test(name)
  );
}

function copyDirRecursiveSync(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Manages Ed25519-verified update staging, atomic application, health checks, and rollback (T61).
 * User data in %LOCALAPPDATA%\Governance is strictly preserved across upgrades and rollbacks.
 */
export class UpdateManager {
  readonly dataDir: string;
  readonly currentVersion: string;
  readonly #publicKeyPem: string;
  readonly #audit: AuditAndEvidenceStore;
  readonly #updatesRoot: string;
  readonly #stagingRoot: string;
  readonly #backupsRoot: string;
  readonly #stagedJsonPath: string;
  readonly #txJsonPath: string;

  constructor(options: {
    dataDir: string;
    currentVersion: string;
    pinnedPublicKeyPem?: string;
    audit?: AuditAndEvidenceStore;
  }) {
    this.dataDir = path.resolve(options.dataDir);
    this.currentVersion = options.currentVersion;
    this.#publicKeyPem = options.pinnedPublicKeyPem ?? PINNED_UPDATE_PUBLIC_KEY_PEM;
    this.#audit = options.audit ?? new AuditAndEvidenceStore(this.dataDir);
    this.#updatesRoot = path.join(this.dataDir, 'updates');
    this.#stagingRoot = path.join(this.#updatesRoot, 'staging');
    this.#backupsRoot = path.join(this.#updatesRoot, 'backups');
    this.#stagedJsonPath = path.join(this.#stagingRoot, 'staged.json');
    this.#txJsonPath = path.join(this.#updatesRoot, 'update-transaction.json');
  }

  getStagedUpdate(): StagedUpdateRecord | null {
    if (!fs.existsSync(this.#stagedJsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.#stagedJsonPath, 'utf8')) as StagedUpdateRecord;
    } catch {
      return null;
    }
  }

  getTransaction(): UpdateTransactionRecord | null {
    if (!fs.existsSync(this.#txJsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.#txJsonPath, 'utf8')) as UpdateTransactionRecord;
    } catch {
      return null;
    }
  }

  stageUpdate(input: { manifest: SignedUpdateManifest; artifactFilePath: string }): UpdateStageResult {
    const m = input.manifest;
    const p = m?.payload;
    if (
      !p ||
      typeof p.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(p.version) ||
      !isSafeArtifactName(p.artifactName) ||
      typeof p.sha256Hex !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(p.sha256Hex) ||
      typeof p.sizeBytes !== 'number' ||
      !Number.isInteger(p.sizeBytes) ||
      p.sizeBytes <= 0
    ) {
      return {
        ok: false,
        code: 'UPDATE_MANIFEST_INVALID',
        error: 'Update manifest fields are invalid or malformed.',
      };
    }

    if (!verifyUpdateManifestSignature(m, this.#publicKeyPem)) {
      this.#audit.appendAudit({
        correlationId: `upd_${crypto.randomUUID()}`,
        actor: 'SYSTEM',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: 'UPDATE_REJECTED_SIGNATURE_INVALID',
        details: { version: p.version, artifactName: p.artifactName },
      });
      return {
        ok: false,
        code: 'UPDATE_SIGNATURE_INVALID',
        error: 'Ed25519 signature verification failed against pinned public key.',
      };
    }

    if (!fs.existsSync(input.artifactFilePath)) {
      return {
        ok: false,
        code: 'UPDATE_ARTIFACT_MISSING',
        error: `Update artifact not found: ${input.artifactFilePath}`,
      };
    }

    const versionDir = path.join(this.#stagingRoot, p.version);
    fs.mkdirSync(versionDir, { recursive: true });
    const tmpPath = path.join(versionDir, `${p.artifactName}.tmp`);
    const finalPath = path.join(versionDir, p.artifactName);

    fs.copyFileSync(input.artifactFilePath, tmpPath);
    const bytes = fs.readFileSync(tmpPath);
    const actualHashHex = sha256Hex(bytes).toLowerCase();
    const expectedHashHex = p.sha256Hex.toLowerCase();

    const hashMatches =
      bytes.length === p.sizeBytes &&
      actualHashHex.length === expectedHashHex.length &&
      crypto.timingSafeEqual(Buffer.from(actualHashHex, 'utf8'), Buffer.from(expectedHashHex, 'utf8'));

    if (!hashMatches) {
      fs.rmSync(tmpPath, { force: true });
      this.#audit.appendAudit({
        correlationId: `upd_${crypto.randomUUID()}`,
        actor: 'SYSTEM',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: 'UPDATE_REJECTED_HASH_MISMATCH',
        details: {
          version: p.version,
          expectedSha256: expectedHashHex,
          actualSha256: actualHashHex,
          expectedSize: p.sizeBytes,
          actualSize: bytes.length,
        },
      });
      return {
        ok: false,
        code: 'UPDATE_HASH_MISMATCH',
        error: 'Update artifact SHA-256 or byte size does not match signed manifest.',
      };
    }

    fs.renameSync(tmpPath, finalPath);
    const staged: StagedUpdateRecord = {
      version: p.version,
      artifactName: p.artifactName,
      stagedFilePath: finalPath,
      sha256Hex: expectedHashHex,
      sizeBytes: p.sizeBytes,
      stagedAtUtc: new Date().toISOString(),
    };
    writeFileAtomic(this.#stagedJsonPath, JSON.stringify(staged, null, 2));
    this.#audit.appendAudit({
      correlationId: `upd_${crypto.randomUUID()}`,
      actor: 'SYSTEM',
      role: 'SYSTEM',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'UPDATE_STAGED',
      details: { version: staged.version, artifactName: staged.artifactName, sha256Hex: staged.sha256Hex },
    });
    return { ok: true, staged };
  }

  async applyStagedUpdate(input: {
    targetDir: string;
    applyFn: (staged: StagedUpdateRecord, targetDir: string) => Promise<void> | void;
    healthCheckFn?: (targetDir: string) => Promise<boolean> | boolean;
  }): Promise<UpdateApplyResult> {
    const staged = this.getStagedUpdate();
    if (!staged || !fs.existsSync(staged.stagedFilePath)) {
      return {
        ok: false,
        rolledBack: false,
        code: 'UPDATE_NOT_STAGED',
        error: 'No verified staged update is available.',
      };
    }

    const resolvedTarget = path.resolve(input.targetDir);
    const txId = `tx_${crypto.randomUUID()}`;
    const backupDir = path.join(this.#backupsRoot, `${this.currentVersion}-${txId.slice(3, 11)}`);
    fs.rmSync(backupDir, { recursive: true, force: true });
    if (fs.existsSync(resolvedTarget)) {
      copyDirRecursiveSync(resolvedTarget, backupDir);
    } else {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.mkdirSync(resolvedTarget, { recursive: true });
    }

    const tx: UpdateTransactionRecord = {
      txId,
      fromVersion: this.currentVersion,
      toVersion: staged.version,
      targetDir: resolvedTarget,
      backupDir,
      state: 'IN_PROGRESS',
      startedAtUtc: new Date().toISOString(),
    };
    fs.mkdirSync(this.#updatesRoot, { recursive: true });
    writeFileAtomic(this.#txJsonPath, JSON.stringify(tx, null, 2));

    try {
      await input.applyFn(staged, resolvedTarget);
      if (input.healthCheckFn) {
        const healthy = await input.healthCheckFn(resolvedTarget);
        if (!healthy) {
          throw new Error('UPDATE_HEALTH_CHECK_FAILED');
        }
      }
      const committed: UpdateTransactionRecord = {
        ...tx,
        state: 'COMMITTED',
        finishedAtUtc: new Date().toISOString(),
      };
      writeFileAtomic(this.#txJsonPath, JSON.stringify(committed, null, 2));
      this.#audit.appendAudit({
        correlationId: txId,
        actor: 'SYSTEM',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'ALLOW',
        outcome: 'UPDATE_APPLIED',
        details: { fromVersion: this.currentVersion, toVersion: staged.version },
      });
      return { ok: true, version: staged.version };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const rb = this.rollbackUpdate(reason);
      if (!rb.ok) {
        return {
          ok: false,
          rolledBack: false,
          code: 'UPDATE_ROLLBACK_FAILED',
          error: `${reason}; rollback error: ${rb.error}`,
        };
      }
      return {
        ok: false,
        rolledBack: true,
        code: 'UPDATE_APPLY_FAILED_ROLLED_BACK',
        error: reason,
      };
    }
  }

  rollbackUpdate(reason = 'MANUAL_OR_AUTO_ROLLBACK'): UpdateRollbackResult {
    const tx = this.getTransaction();
    if (!tx || !fs.existsSync(tx.backupDir)) {
      return {
        ok: false,
        code: 'UPDATE_NO_ACTIVE_TRANSACTION',
        error: 'No update backup available to roll back.',
      };
    }
    try {
      fs.rmSync(tx.targetDir, { recursive: true, force: true });
      copyDirRecursiveSync(tx.backupDir, tx.targetDir);
      const rolledBackTx: UpdateTransactionRecord = {
        ...tx,
        state: 'ROLLED_BACK',
        finishedAtUtc: new Date().toISOString(),
        error: reason,
      };
      writeFileAtomic(this.#txJsonPath, JSON.stringify(rolledBackTx, null, 2));
      this.#audit.appendAudit({
        correlationId: tx.txId,
        actor: 'SYSTEM',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'ALLOW',
        outcome: 'UPDATE_ROLLED_BACK',
        details: { restoredVersion: tx.fromVersion, failedVersion: tx.toVersion, reason },
      });
      return { ok: true, restoredVersion: tx.fromVersion };
    } catch (err) {
      return {
        ok: false,
        code: 'UPDATE_ROLLBACK_FAILED',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  recoverIncompleteUpdate(): UpdateRollbackResult | null {
    const tx = this.getTransaction();
    if (!tx || tx.state !== 'IN_PROGRESS') {
      return null;
    }
    return this.rollbackUpdate('RECOVERED_INCOMPLETE_UPDATE_ON_STARTUP');
  }
}

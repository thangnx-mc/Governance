import fs from 'node:fs';
import {
  computeSimpleDiffSummaryInternal,
  mutateFileWithBackupInternal,
  sha256HexInternal,
  writeFileAtomicInternal,
  type MutationResultInternal,
} from './atomic-file.internal.ts';

/**
 * Atomic file writes, SHA-256 hashing, multiset diff summary,
 * pre-mutation backup snapshots, and rollback (Component 15).
 * Production API exposes zero test failure-injection hooks.
 */

export function sha256Hex(content: string | Buffer): string {
  return sha256HexInternal(content);
}

export function writeFileAtomic(targetPath: string, content: string | Buffer): void {
  writeFileAtomicInternal(targetPath, content);
}

export type MutationResult = MutationResultInternal;

export function computeSimpleDiffSummary(before: string | null, after: string, relLabel: string): string {
  return computeSimpleDiffSummaryInternal(before, after, relLabel);
}

export function mutateFileWithBackup(params: {
  targetPath: string;
  newContent: string;
  backupRootDir: string;
  workspaceId: string;
  correlationId: string;
  relLabel?: string;
}): MutationResult {
  return mutateFileWithBackupInternal({
    targetPath: params.targetPath,
    newContent: params.newContent,
    backupRootDir: params.backupRootDir,
    workspaceId: params.workspaceId,
    correlationId: params.correlationId,
    relLabel: params.relLabel,
  });
}

export function rollbackFromBackup(targetPath: string, backupRef: string | null): void {
  if (backupRef === null) {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    return;
  }
  const orig = fs.readFileSync(backupRef);
  writeFileAtomic(targetPath, orig);
}

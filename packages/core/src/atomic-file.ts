import fs from 'node:fs';
import {
  computeSimpleDiffSummaryInternal,
  mutateFileWithBackupInternal,
  sha256HexInternal,
  writeFileAtomicInternal,
  type MutationResultInternal,
} from './atomic-file.internal.ts';
import { resolveConfinedPath } from './path-confinement.ts';

/**
 * Atomic file writes, SHA-256 hashing, multiset diff summary,
 * cross-process serialized mutations, TOCTOU-revalidated confined mutations,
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
  expectedPreMutationSha256?: string | null;
}): MutationResult {
  return mutateFileWithBackupInternal({
    targetPath: params.targetPath,
    newContent: params.newContent,
    backupRootDir: params.backupRootDir,
    workspaceId: params.workspaceId,
    correlationId: params.correlationId,
    relLabel: params.relLabel,
    expectedPreMutationSha256: params.expectedPreMutationSha256,
  });
}

export function mutateConfinedFileWithBackup(params: {
  canonicalRootPath: string;
  requestedPath: string;
  allowedSubRoots?: string[];
  newContent: string;
  backupRootDir: string;
  workspaceId: string;
  correlationId: string;
  relLabel?: string;
  expectedPreMutationSha256?: string | null;
}): MutationResult {
  const initialTarget = resolveConfinedPath(params.requestedPath, {
    canonicalRootPath: params.canonicalRootPath,
    allowedSubRoots: params.allowedSubRoots,
  });

  return mutateFileWithBackupInternal({
    targetPath: initialTarget,
    newContent: params.newContent,
    backupRootDir: params.backupRootDir,
    workspaceId: params.workspaceId,
    correlationId: params.correlationId,
    relLabel: params.relLabel,
    expectedPreMutationSha256: params.expectedPreMutationSha256,
    revalidateInsideLock: () =>
      resolveConfinedPath(params.requestedPath, {
        canonicalRootPath: params.canonicalRootPath,
        allowedSubRoots: params.allowedSubRoots,
      }),
    beforeRenameCheck: () => {
      resolveConfinedPath(params.requestedPath, {
        canonicalRootPath: params.canonicalRootPath,
        allowedSubRoots: params.allowedSubRoots,
      });
    },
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

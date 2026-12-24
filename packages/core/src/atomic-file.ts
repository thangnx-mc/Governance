import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Atomic file writes, SHA-256 hashing, unified diff summary,
 * pre-mutation backup snapshots, and rollback (Component 15).
 */

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function writeFileAtomic(targetPath: string, content: string | Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

export interface MutationResult {
  targetPath: string;
  preMutationSha256: string | null;
  postMutationSha256: string;
  backupRef: string | null;
  diffSummary: string;
}

export function computeSimpleDiffSummary(before: string | null, after: string, relLabel: string): string {
  const beforeLines = before === null ? [] : before.split(/\r?\n/);
  const afterLines = after.split(/\r?\n/);
  const added = afterLines.filter((l) => !beforeLines.includes(l)).length;
  const removed = beforeLines.filter((l) => !afterLines.includes(l)).length;
  return `${relLabel}: +${added} -${removed} lines`;
}

export function mutateFileWithBackup(params: {
  targetPath: string;
  newContent: string;
  backupRootDir: string;
  workspaceId: string;
  correlationId: string;
  relLabel?: string;
}): MutationResult {
  const existed = fs.existsSync(params.targetPath);
  const beforeBuf = existed ? fs.readFileSync(params.targetPath) : null;
  const preMutationSha256 = beforeBuf ? sha256Hex(beforeBuf) : null;
  let backupRef: string | null = null;

  if (beforeBuf !== null) {
    const backupDir = path.join(params.backupRootDir, params.workspaceId, params.correlationId);
    fs.mkdirSync(backupDir, { recursive: true });
    backupRef = path.join(backupDir, `${path.basename(params.targetPath)}.bak`);
    writeFileAtomic(backupRef, beforeBuf);
  }

  writeFileAtomic(params.targetPath, params.newContent);
  const postMutationSha256 = sha256Hex(Buffer.from(params.newContent, 'utf8'));
  const diffSummary = computeSimpleDiffSummary(
    beforeBuf ? beforeBuf.toString('utf8') : null,
    params.newContent,
    params.relLabel ?? path.basename(params.targetPath),
  );

  return {
    targetPath: params.targetPath,
    preMutationSha256,
    postMutationSha256,
    backupRef,
    diffSummary,
  };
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

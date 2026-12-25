import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Internal-only atomic file helpers with failure-injection hooks for testing.
 * NOT exported from `packages/core/src/index.ts`.
 */

export interface AtomicWriteTestOptions {
  _testFailAt?: 'AFTER_WRITE' | 'BEFORE_RENAME';
}

export function sha256HexInternal(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function computeSimpleDiffSummaryInternal(
  before: string | null,
  after: string,
  relLabel: string,
): string {
  const beforeLines = before === null ? [] : before.split(/\r?\n/);
  const afterLines = after.split(/\r?\n/);

  const beforeCounts = new Map<string, number>();
  for (const line of beforeLines) {
    beforeCounts.set(line, (beforeCounts.get(line) ?? 0) + 1);
  }
  const afterCounts = new Map<string, number>();
  for (const line of afterLines) {
    afterCounts.set(line, (afterCounts.get(line) ?? 0) + 1);
  }

  let added = 0;
  for (const [line, afterCount] of afterCounts.entries()) {
    const beforeCount = beforeCounts.get(line) ?? 0;
    if (afterCount > beforeCount) {
      added += afterCount - beforeCount;
    }
  }

  let removed = 0;
  for (const [line, beforeCount] of beforeCounts.entries()) {
    const afterCount = afterCounts.get(line) ?? 0;
    if (beforeCount > afterCount) {
      removed += beforeCount - afterCount;
    }
  }

  return `${relLabel}: +${added} -${removed} lines`;
}

export function writeFileAtomicInternal(
  targetPath: string,
  content: string | Buffer,
  options?: AtomicWriteTestOptions,
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
  );
  try {
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeSync(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
      if (options?._testFailAt === 'AFTER_WRITE') {
        throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: AFTER_WRITE');
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (options?._testFailAt === 'BEFORE_RENAME') {
      throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: BEFORE_RENAME');
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

export interface MutationResultInternal {
  targetPath: string;
  preMutationSha256: string | null;
  postMutationSha256: string;
  backupRef: string | null;
  diffSummary: string;
}

export function mutateFileWithBackupInternal(params: {
  targetPath: string;
  newContent: string;
  backupRootDir: string;
  workspaceId: string;
  correlationId: string;
  relLabel?: string;
  _testFailAt?: 'AFTER_WRITE' | 'BEFORE_RENAME';
}): MutationResultInternal {
  const existed = fs.existsSync(params.targetPath);
  const beforeBuf = existed ? fs.readFileSync(params.targetPath) : null;
  const preMutationSha256 = beforeBuf ? sha256HexInternal(beforeBuf) : null;
  let backupRef: string | null = null;

  if (beforeBuf !== null) {
    const backupDir = path.join(params.backupRootDir, params.workspaceId, params.correlationId);
    fs.mkdirSync(backupDir, { recursive: true });
    backupRef = path.join(backupDir, `${path.basename(params.targetPath)}.bak`);
    writeFileAtomicInternal(backupRef, beforeBuf);
  }

  writeFileAtomicInternal(params.targetPath, params.newContent, { _testFailAt: params._testFailAt });
  const postMutationSha256 = sha256HexInternal(Buffer.from(params.newContent, 'utf8'));
  const diffSummary = computeSimpleDiffSummaryInternal(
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

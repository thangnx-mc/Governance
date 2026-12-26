import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Internal-only atomic file helpers with complete-write loop (NEW-10)
 * and deterministic fault-injection hooks for testing.
 * NOT exported from `packages/core/src/index.ts`.
 */

export type AtomicWriteFailAt =
  | 'PARTIAL_WRITE_LOOP'
  | 'ZERO_BYTE_WRITE'
  | 'AFTER_WRITE'
  | 'FSYNC_FAILED'
  | 'CLOSE_FAILED'
  | 'BEFORE_RENAME'
  | 'RENAME_FAILED'
  | 'CLEANUP_FAILED';

export interface AtomicWriteTestOptions {
  _testFailAt?: AtomicWriteFailAt;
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

export function writeAllSync(
  fd: number,
  buf: Buffer,
  options?: AtomicWriteTestOptions,
): void {
  let offset = 0;
  let iterations = 0;
  while (offset < buf.length) {
    iterations++;
    if (options?._testFailAt === 'ZERO_BYTE_WRITE') {
      throw new Error('ATOMIC_WRITE_ZERO_PROGRESS: 0 bytes written');
    }
    const maxChunk = options?._testFailAt === 'PARTIAL_WRITE_LOOP' ? Math.min(3, buf.length - offset) : buf.length - offset;
    const written = fs.writeSync(fd, buf, offset, maxChunk, null);
    if (written <= 0) {
      throw new Error(`ATOMIC_WRITE_ZERO_PROGRESS: ${written} bytes written at offset ${offset}`);
    }
    offset += written;
    if (iterations > buf.length + 1024) {
      throw new Error('ATOMIC_WRITE_EXCEEDED_MAX_ITERATIONS');
    }
  }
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
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  let primaryErr: unknown = null;
  let fd: number | null = null;
  let closed = false;

  try {
    fd = fs.openSync(tmpPath, 'w');
    writeAllSync(fd, buf, options);
    if (options?._testFailAt === 'AFTER_WRITE') {
      throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: AFTER_WRITE');
    }
    if (options?._testFailAt === 'FSYNC_FAILED') {
      throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: FSYNC_FAILED');
    }
    fs.fsyncSync(fd);
    if (options?._testFailAt === 'CLOSE_FAILED') {
      throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: CLOSE_FAILED');
    }
    fs.closeSync(fd);
    closed = true;

    if (options?._testFailAt === 'BEFORE_RENAME' || options?._testFailAt === 'CLEANUP_FAILED') {
      throw new Error(`ATOMIC_WRITE_INJECTED_FAILURE: ${options._testFailAt}`);
    }
    if (options?._testFailAt === 'RENAME_FAILED') {
      throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: RENAME_FAILED');
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    primaryErr = err;
    if (fd !== null && !closed) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const cMsg = closeErr instanceof Error ? closeErr.message : String(closeErr);
        primaryErr = new Error(`${pMsg} | CLOSE_FAILED(${cMsg})`);
      }
    }
    try {
      if (options?._testFailAt === 'CLEANUP_FAILED') {
        throw new Error('ATOMIC_WRITE_INJECTED_FAILURE: CLEANUP_FAILED');
      }
      fs.rmSync(tmpPath, { force: true });
    } catch (cleanupErr) {
      const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      const clMsg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
      primaryErr = new Error(`${pMsg} | TEMP_CLEANUP_FAILED(${clMsg})`);
    }
    throw primaryErr;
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
  _testFailAt?: AtomicWriteFailAt;
}): MutationResultInternal {
  const existed = fs.existsSync(params.targetPath);
  const beforeBuf = existed ? fs.readFileSync(params.targetPath) : null;
  const preMutationSha256 = beforeBuf ? sha256HexInternal(beforeBuf) : null;
  let backupRef: string | null = null;

  if (beforeBuf !== null) {
    const backupDir = path.join(params.backupRootDir, params.workspaceId, params.correlationId);
    fs.mkdirSync(backupDir, { recursive: true });
    backupRef = path.join(
      backupDir,
      `${path.basename(params.targetPath)}.${Date.now()}-${crypto.randomUUID().slice(0, 8)}.bak`,
    );
    const tmpBackup = path.join(backupDir, `.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
    const bfd = fs.openSync(tmpBackup, 'wx');
    let bClosed = false;
    try {
      writeAllSync(bfd, beforeBuf);
      fs.fsyncSync(bfd);
      fs.closeSync(bfd);
      bClosed = true;
      fs.linkSync(tmpBackup, backupRef);
    } finally {
      if (!bClosed) {
        try { fs.closeSync(bfd); } catch { /* ignore */ }
      }
      try { fs.rmSync(tmpBackup, { force: true }); } catch { /* ignore */ }
    }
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

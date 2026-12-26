import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Internal-only atomic file helpers with complete-write loop (NEW-10),
 * crash-safe cross-process lockfile recovery, and deterministic fault-injection hooks.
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
  beforeRenameCheck?: () => void;
}

export interface CrossProcessLockOptions {
  timeoutMs?: number;
  staleAfterMs?: number;
  isPidAlive?: (pid: number) => boolean;
}

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepMsSync(ms: number): void {
  Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function withCrossProcessLockFile<T>(
  lockPath: string,
  fn: () => T,
  options?: CrossProcessLockOptions,
): T {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const staleAfterMs = options?.staleAfterMs ?? 2000;
  const isPidAlive = options?.isPidAlive ?? defaultIsPidAlive;
  const deadline = Date.now() + timeoutMs;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const ownNonce = crypto.randomUUID();
  let acquired = false;
  let lastBlockReason = 'LOCK_TIMEOUT';

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      let closed = false;
      try {
        const meta = JSON.stringify({
          pid: process.pid,
          acquiredAtMs: Date.now(),
          nonce: ownNonce,
        });
        writeAllSync(fd, Buffer.from(meta, 'utf8'));
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        closed = true;
      } finally {
        if (!closed) {
          try { fs.closeSync(fd); } catch { /* ignore */ }
        }
      }
      acquired = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') {
        throw err;
      }

      // Inspect existing lock metadata for crash-safe stale recovery
      let recovered = false;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8').trim();
        const parsed = JSON.parse(raw) as { pid?: unknown; acquiredAtMs?: unknown; nonce?: unknown };
        if (
          typeof parsed.pid === 'number' &&
          Number.isInteger(parsed.pid) &&
          parsed.pid > 0 &&
          typeof parsed.acquiredAtMs === 'number' &&
          Number.isFinite(parsed.acquiredAtMs) &&
          typeof parsed.nonce === 'string' &&
          parsed.nonce.length > 0
        ) {
          const ageMs = Date.now() - parsed.acquiredAtMs;
          if (ageMs >= staleAfterMs) {
            if (isPidAlive(parsed.pid)) {
              lastBlockReason = 'LOCK_HELD_BY_LIVE_PROCESS';
            } else {
              // Atomic rename-to-claim ensures only one concurrent recoverer wins
              const claimPath = `${lockPath}.recovering-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
              try {
                fs.renameSync(lockPath, claimPath);
                try {
                  const claimedRaw = fs.readFileSync(claimPath, 'utf8').trim();
                  const claimed = JSON.parse(claimedRaw) as { nonce?: string };
                  if (claimed.nonce === parsed.nonce) {
                    recovered = true;
                  }
                } finally {
                  try { fs.rmSync(claimPath, { force: true }); } catch { /* ignore */ }
                }
              } catch {
                /* another process recovered or released first; retry */
              }
            }
          }
        } else {
          lastBlockReason = 'LOCK_AMBIGUOUS_FAIL_CLOSED';
        }
      } catch {
        lastBlockReason = 'LOCK_AMBIGUOUS_FAIL_CLOSED';
      }

      if (recovered) {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`${lastBlockReason}: ${path.basename(lockPath)}`);
      }
      sleepMsSync(10);
    }
  }

  try {
    return fn();
  } finally {
    try {
      const raw = fs.readFileSync(lockPath, 'utf8').trim();
      const parsed = JSON.parse(raw) as { nonce?: string };
      if (parsed.nonce === ownNonce) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {
      /* best-effort owner-checked cleanup */
    }
  }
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
    if (options?.beforeRenameCheck) {
      options.beforeRenameCheck();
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
  expectedPreMutationSha256?: string | null;
  revalidateInsideLock?: () => string;
  beforeRenameCheck?: () => void;
  lockOptions?: CrossProcessLockOptions;
  _testFailAt?: AtomicWriteFailAt;
}): MutationResultInternal {
  const lockPath = path.join(
    path.dirname(params.targetPath),
    `.${path.basename(params.targetPath)}.gov-mut.lock`,
  );

  return withCrossProcessLockFile(
    lockPath,
    () => {
      const activeTarget = params.revalidateInsideLock ? params.revalidateInsideLock() : params.targetPath;
      let existed = false;
      try {
        const lst = fs.lstatSync(activeTarget);
        if (lst.isSymbolicLink()) {
          throw new Error(`SYMLINK_OR_JUNCTION_BLOCKED: ${activeTarget}`);
        }
        if (lst.isDirectory()) {
          throw new Error(`TARGET_IS_DIRECTORY: ${activeTarget}`);
        }
        existed = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }

      const beforeBuf = existed ? fs.readFileSync(activeTarget) : null;
      const preMutationSha256 = beforeBuf ? sha256HexInternal(beforeBuf) : null;
      if (
        params.expectedPreMutationSha256 !== undefined &&
        preMutationSha256 !== params.expectedPreMutationSha256
      ) {
        throw new Error(
          `MUTATION_CONFLICT_PRE_HASH_MISMATCH: expected=${String(params.expectedPreMutationSha256)}, actual=${String(preMutationSha256)}`,
        );
      }

      let backupRef: string | null = null;
      if (beforeBuf !== null) {
        const backupDir = path.join(params.backupRootDir, params.workspaceId, params.correlationId);
        fs.mkdirSync(backupDir, { recursive: true });
        backupRef = path.join(
          backupDir,
          `${path.basename(activeTarget)}.${Date.now()}-${crypto.randomUUID().slice(0, 8)}.bak`,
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

      writeFileAtomicInternal(activeTarget, params.newContent, {
        _testFailAt: params._testFailAt,
        beforeRenameCheck: params.beforeRenameCheck,
      });
      const postMutationSha256 = sha256HexInternal(Buffer.from(params.newContent, 'utf8'));
      const diffSummary = computeSimpleDiffSummaryInternal(
        beforeBuf ? beforeBuf.toString('utf8') : null,
        params.newContent,
        params.relLabel ?? path.basename(activeTarget),
      );

      return {
        targetPath: activeTarget,
        preMutationSha256,
        postMutationSha256,
        backupRef,
        diffSummary,
      };
    },
    params.lockOptions,
  );
}

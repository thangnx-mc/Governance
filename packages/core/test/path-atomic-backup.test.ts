import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as coreExports from '../src/index.ts';
import {
  computeSimpleDiffSummary,
  mutateConfinedFileWithBackup,
  mutateFileWithBackup,
  resolveConfinedPath,
  rollbackFromBackup,
  sha256Hex,
  writeFileAtomic,
} from '../src/index.ts';
import { mutateFileWithBackupInternal } from '../src/atomic-file.internal.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('Path confinement blocks traversal, protected segments, and NTFS junctions', (t) => {
  const dir = createIsolatedTestDir(t, 'path-confine');
  const root = path.join(dir, 'repo');
  const docsDir = path.join(root, 'docs');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  fs.writeFileSync(path.join(docsDir, 'ok.md'), '# ok\n');

  const ok = resolveConfinedPath('docs/ok.md', {
    canonicalRootPath: root,
    allowedSubRoots: ['docs'],
    mustExist: true,
  });
  assert.equal(ok, path.join(fs.realpathSync(root), 'docs', 'ok.md'));

  // Traversal blocked
  assert.throws(
    () => resolveConfinedPath('../outside/secret.txt', { canonicalRootPath: root }),
    /PATH_TRAVERSAL_BLOCKED/,
  );

  // Protected paths blocked (.git, .env, *.dpapi.json)
  assert.throws(
    () => resolveConfinedPath('.git/config', { canonicalRootPath: root }),
    /PROTECTED_PATH_BLOCKED/,
  );
  assert.throws(
    () => resolveConfinedPath('.env.local', { canonicalRootPath: root }),
    /PROTECTED_PATH_BLOCKED/,
  );
  assert.throws(
    () => resolveConfinedPath('docs/key.dpapi.json', { canonicalRootPath: root }),
    /PROTECTED_PATH_BLOCKED/,
  );

  // Outside allowedSubRoots blocked
  assert.throws(
    () => resolveConfinedPath('src/index.ts', { canonicalRootPath: root, allowedSubRoots: ['docs'] }),
    /PATH_OUTSIDE_ALLOWED_SUBROOTS/,
  );

  // Real NTFS junction escape blocked
  const junctionPath = path.join(docsDir, 'escape-junction');
  fs.symlinkSync(outside, junctionPath, 'junction');
  assert.throws(
    () => resolveConfinedPath('docs/escape-junction/secret.txt', { canonicalRootPath: root }),
    /SYMLINK_OR_JUNCTION_BLOCKED/,
  );
});

test('Atomic mutation computes pre/post SHA-256, diffSummary, backupRef, and supports rollback', (t) => {
  const dir = createIsolatedTestDir(t, 'atomic-backup');
  const root = path.join(dir, 'repo');
  const docPath = path.join(root, 'docs', 'guide.md');
  const backupRoot = path.join(dir, 'backups');
  fs.mkdirSync(path.dirname(docPath), { recursive: true });
  fs.writeFileSync(docPath, 'line1\nline2\n', 'utf8');

  const expectedPre = sha256Hex('line1\nline2\n');
  const res = mutateFileWithBackup({
    targetPath: docPath,
    newContent: 'line1\nline2-updated\nline3\n',
    backupRootDir: backupRoot,
    workspaceId: 'ws-1',
    correlationId: 'corr-123',
    relLabel: 'docs/guide.md',
  });

  assert.equal(res.preMutationSha256, expectedPre);
  assert.equal(res.postMutationSha256, sha256Hex('line1\nline2-updated\nline3\n'));
  assert.ok(res.backupRef && fs.existsSync(res.backupRef));
  assert.match(res.diffSummary, /docs\/guide\.md:/);
  assert.equal(fs.readFileSync(docPath, 'utf8'), 'line1\nline2-updated\nline3\n');

  rollbackFromBackup(docPath, res.backupRef);
  assert.equal(fs.readFileSync(docPath, 'utf8'), 'line1\nline2\n');
});

test('Atomic mutation cleans up temp files on failure and preserves original content across Windows replacement', (t) => {
  const dir = createIsolatedTestDir(t, 'atomic-fail');
  const root = path.join(dir, 'repo');
  const docsDir = path.join(root, 'docs');
  const docPath = path.join(docsDir, 'critical.md');
  const backupRoot = path.join(dir, 'backups');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(docPath, 'original-safe-content\n', 'utf8');

  for (const stage of ['AFTER_WRITE', 'BEFORE_RENAME'] as const) {
    assert.throws(() => {
      mutateFileWithBackupInternal({
        targetPath: docPath,
        newContent: 'corrupted-partial-content\n',
        backupRootDir: backupRoot,
        workspaceId: 'ws-1',
        correlationId: `corr-${stage}`,
        _testFailAt: stage,
      });
    }, new RegExp(`ATOMIC_WRITE_INJECTED_FAILURE: ${stage}`));

    // Original content preserved byte-for-byte
    assert.equal(fs.readFileSync(docPath, 'utf8'), 'original-safe-content\n');

    // Zero .tmp-* files left in target directory
    const leftovers = fs.readdirSync(docsDir).filter((n) => n.includes('.tmp-'));
    assert.equal(leftovers.length, 0, `Expected 0 temp files after ${stage}, found: ${leftovers.join(',')}`);
  }

  // Subsequent successful atomic replacement on Windows overwrites cleanly
  const ok = mutateFileWithBackup({
    targetPath: docPath,
    newContent: 'replaced-cleanly\n',
    backupRootDir: backupRoot,
    workspaceId: 'ws-1',
    correlationId: 'corr-ok',
  });
  assert.equal(fs.readFileSync(docPath, 'utf8'), 'replaced-cleanly\n');
  assert.equal(ok.postMutationSha256, sha256Hex('replaced-cleanly\n'));
});

test('AUD-01/02/03: Production atomic API boundary, Windows ADS/device/trailing-dot path hardening, and multiset diff accuracy', (t) => {
  const dir = createIsolatedTestDir(t, 'aud-path-diff');
  const root = path.join(dir, 'repo');
  const docsDir = path.join(root, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });

  // AUD-01: Production API exposes zero test hooks
  assert.equal(writeFileAtomic.length, 2);
  assert.equal('writeFileAtomicInternal' in coreExports, false);
  assert.equal('mutateFileWithBackupInternal' in coreExports, false);

  // AUD-02: Trailing dots/spaces, NTFS ADS, reserved device names, and escaping allowedSubRoots
  assert.throws(() => resolveConfinedPath('.git.', { canonicalRootPath: root }), /TRAILING_DOT_OR_SPACE_BLOCKED/);
  assert.throws(() => resolveConfinedPath('.git ', { canonicalRootPath: root }), /TRAILING_DOT_OR_SPACE_BLOCKED/);
  assert.throws(() => resolveConfinedPath('state.', { canonicalRootPath: root }), /TRAILING_DOT_OR_SPACE_BLOCKED/);
  assert.throws(() => resolveConfinedPath('docs/key.dpapi.json.', { canonicalRootPath: root }), /TRAILING_DOT_OR_SPACE_BLOCKED/);
  assert.throws(() => resolveConfinedPath('docs/ok.md:ads', { canonicalRootPath: root }), /NTFS_ADS_BLOCKED/);
  assert.throws(() => resolveConfinedPath('docs/NUL', { canonicalRootPath: root }), /RESERVED_DEVICE_NAME_BLOCKED/);
  assert.throws(() => resolveConfinedPath('docs/CON.txt', { canonicalRootPath: root }), /RESERVED_DEVICE_NAME_BLOCKED/);
  assert.throws(
    () => resolveConfinedPath('docs/ok.md', { canonicalRootPath: root, allowedSubRoots: ['../outside'] }),
    /INVALID_ALLOWED_SUBROOT/,
  );

  // AUD-03: Multiset diff counts duplicate line additions & removals accurately
  assert.equal(computeSimpleDiffSummary('a\nb\n', 'a\na\nb\n', 'docs/dup.md'), 'docs/dup.md: +1 -0 lines');
  assert.equal(computeSimpleDiffSummary('a\na\nb\n', 'a\nb\n', 'docs/dup.md'), 'docs/dup.md: +0 -1 lines');
});

test('NEW-07 & NEW-10: Windows path alias attacks and atomic partial-write/fault-injection/backup non-collision', (t) => {
  const dir = createIsolatedTestDir(t, 'new07-new10');
  const root = path.join(dir, 'repo');
  const docsDir = path.join(root, 'docs');
  const backupRoot = path.join(dir, 'backups');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'nfc-caf\u00e9.md'), 'initial\n', 'utf8');

  // NEW-07: Drive-relative, UNC/extended-length, and trailing-space attacks fail closed
  assert.throws(() => resolveConfinedPath('C:docs/ok.md', { canonicalRootPath: root }), /DRIVE_RELATIVE_PATH_BLOCKED/);
  assert.throws(() => resolveConfinedPath('\\\\?\\' + path.join(docsDir, 'ok.md'), { canonicalRootPath: root }), /EXTENDED_OR_UNC_PATH_BLOCKED/);
  assert.throws(() => resolveConfinedPath('\\\\localhost\\c$\\Windows', { canonicalRootPath: root }), /EXTENDED_OR_UNC_PATH_BLOCKED/);
  assert.throws(() => resolveConfinedPath('docs/sub /ok.md', { canonicalRootPath: root }), /TRAILING_DOT_OR_SPACE_BLOCKED/);

  // NFC vs NFD Unicode normalization resolves identically
  const nfcResolved = resolveConfinedPath('docs/nfc-caf\u00e9.md', { canonicalRootPath: root, mustExist: true });
  const nfdResolved = resolveConfinedPath('docs/nfc-cafe\u0301.md', { canonicalRootPath: root, mustExist: true });
  assert.equal(nfcResolved.toLowerCase(), nfdResolved.toLowerCase());

  // NEW-10: Partial-write loop succeeds completely; fault injections preserve original & surface cleanup errors
  const target = path.join(docsDir, 'atomic-loop.md');
  fs.writeFileSync(target, 'safe-original\n', 'utf8');

  const loopRes = mutateFileWithBackupInternal({
    targetPath: target,
    newContent: 'partial-write-loop-complete-content-0123456789\n',
    backupRootDir: backupRoot,
    workspaceId: 'ws-1',
    correlationId: 'corr-loop',
    _testFailAt: 'PARTIAL_WRITE_LOOP',
  });
  assert.equal(fs.readFileSync(target, 'utf8'), 'partial-write-loop-complete-content-0123456789\n');
  assert.ok(loopRes.backupRef && fs.existsSync(loopRes.backupRef));

  // Repeated same correlationId does NOT clobber prior backup
  const loopRes2 = mutateFileWithBackupInternal({
    targetPath: target,
    newContent: 'second-edit-same-corr\n',
    backupRootDir: backupRoot,
    workspaceId: 'ws-1',
    correlationId: 'corr-loop',
  });
  assert.notEqual(loopRes.backupRef, loopRes2.backupRef);
  assert.equal(fs.readFileSync(loopRes.backupRef!, 'utf8'), 'safe-original\n');
  assert.equal(fs.readFileSync(loopRes2.backupRef!, 'utf8'), 'partial-write-loop-complete-content-0123456789\n');

  for (const [mode, expectedRegex] of [
    ['ZERO_BYTE_WRITE', /ATOMIC_WRITE_ZERO_PROGRESS/],
    ['FSYNC_FAILED', /FSYNC_FAILED/],
    ['CLOSE_FAILED', /CLOSE_FAILED/],
    ['RENAME_FAILED', /RENAME_FAILED/],
    ['CLEANUP_FAILED', /TEMP_CLEANUP_FAILED/],
  ] as const) {
    assert.throws(() => {
      mutateFileWithBackupInternal({
        targetPath: target,
        newContent: 'should-not-overwrite\n',
        backupRootDir: backupRoot,
        workspaceId: 'ws-1',
        correlationId: `corr-${mode}`,
        _testFailAt: mode,
      });
    }, expectedRegex);
    assert.equal(fs.readFileSync(target, 'utf8'), 'second-edit-same-corr\n');
  }
});

test('IR-04 & IR-05: Multi-process concurrent atomic mutation serialization, conflict detection, and TOCTOU junction defense', async (t) => {
  const dir = createIsolatedTestDir(t, 'ir04-ir05-mut-toctou');
  const root = path.join(dir, 'repo');
  const docsDir = path.join(root, 'docs');
  const outside = path.join(dir, 'outside');
  const backupRoot = path.join(dir, 'backups');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const docPath = path.join(docsDir, 'shared.md');
  fs.writeFileSync(docPath, 'v0\n', 'utf8');
  const v0Sha = sha256Hex('v0\n');

  // Optimistic expectedPreMutationSha256 mismatch fails closed
  assert.throws(
    () =>
      mutateConfinedFileWithBackup({
        canonicalRootPath: root,
        requestedPath: 'docs/shared.md',
        allowedSubRoots: ['docs'],
        newContent: 'bad-write\n',
        backupRootDir: backupRoot,
        workspaceId: 'ws-1',
        correlationId: 'corr-conflict',
        expectedPreMutationSha256: '0'.repeat(64),
      }),
    /MUTATION_CONFLICT_PRE_HASH_MISMATCH/,
  );
  assert.equal(fs.readFileSync(docPath, 'utf8'), 'v0\n');

  // Real 2-process concurrent mutation race on same file -> linearizable SHA-256 chain & intact backups
  const indexUrl = pathToFileURL(path.resolve('packages/core/src/index.ts')).href;
  const runMutator = (idx: number) =>
    new Promise<{ pre: string | null; post: string; backupRef: string | null }>((resolve, reject) => {
      const script = `
        import { mutateConfinedFileWithBackup } from ${JSON.stringify(indexUrl)};
        const res = mutateConfinedFileWithBackup({
          canonicalRootPath: ${JSON.stringify(root)},
          requestedPath: 'docs/shared.md',
          allowedSubRoots: ['docs'],
          newContent: 'writer-${idx}\\n',
          backupRootDir: ${JSON.stringify(backupRoot)},
          workspaceId: 'ws-1',
          correlationId: 'corr-race-${idx}',
        });
        process.stdout.write(JSON.stringify({ pre: res.preMutationSha256, post: res.postMutationSha256, backupRef: res.backupRef }));
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += String(d); });
      child.stderr.on('data', (d) => { err += String(d); });
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Mutator ${idx} exited ${code}: ${err}`));
        else resolve(JSON.parse(out.trim()));
      });
    });

  const mutResults = await Promise.all([runMutator(1), runMutator(2)]);
  const first = mutResults.find((r) => r.pre === v0Sha);
  const second = mutResults.find((r) => r.pre !== v0Sha);
  assert.ok(first && second, 'Expected one writer to observe v0Sha and the second to observe first.post');
  assert.equal(second.pre, first.post);
  assert.ok(first.backupRef && fs.existsSync(first.backupRef));
  assert.ok(second.backupRef && fs.existsSync(second.backupRef));

  // TOCTOU: Junction swapped in before rename is caught fail-closed by beforeRenameCheck
  const toctouDir = path.join(docsDir, 'swapdir');
  fs.mkdirSync(toctouDir, { recursive: true });
  const toctouFile = path.join(toctouDir, 'note.md');
  fs.writeFileSync(toctouFile, 'safe\n', 'utf8');
  assert.throws(
    () =>
      mutateFileWithBackupInternal({
        targetPath: toctouFile,
        newContent: 'escaped\n',
        backupRootDir: backupRoot,
        workspaceId: 'ws-1',
        correlationId: 'corr-toctou',
        beforeRenameCheck: () => {
          fs.rmSync(toctouDir, { recursive: true, force: true });
          fs.symlinkSync(outside, toctouDir, 'junction');
          resolveConfinedPath('docs/swapdir/note.md', { canonicalRootPath: root, allowedSubRoots: ['docs'] });
        },
      }),
    /SYMLINK_OR_JUNCTION_BLOCKED/,
  );
  assert.equal(fs.existsSync(path.join(outside, 'note.md')), false);
});

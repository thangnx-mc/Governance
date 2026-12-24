import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  mutateFileWithBackup,
  resolveConfinedPath,
  rollbackFromBackup,
  sha256Hex,
} from '../src/index.ts';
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
      mutateFileWithBackup({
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

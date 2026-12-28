import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { GovernanceCoreHost } from '@governance/core';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import {
  approveValidationManifest,
  approveWorkspaceRoots,
  assertInteractiveTty,
  runOwnerCli,
} from '../src/index.ts';
import * as loader from '../src/loader.ts';

test('T10: Non-TTY CLI invocation fails closed with OWNER_CLI_TTY_REQUIRED', async (t) => {
  const dir = createIsolatedTestDir(t, 't10-non-tty');
  const dataDir = path.join(dir, 'data');

  assert.throws(
    () => assertInteractiveTty({ stdinIsTty: false, stdoutIsTty: true }),
    /OWNER_CLI_TTY_REQUIRED/,
  );
  assert.throws(
    () => assertInteractiveTty({ stdinIsTty: true, stdoutIsTty: false }),
    /OWNER_CLI_TTY_REQUIRED/,
  );
  await assert.rejects(
    () => runOwnerCli(['verify', '--data-dir', dataDir], { stdinIsTty: false, stdoutIsTty: false }),
    /OWNER_CLI_TTY_REQUIRED/,
  );

  // Real spawned Node process with piped (non-TTY) stdio must exit non-zero
  const cliPath = path.resolve('packages/owner-cli/dist/cli.js');
  const res = spawnSync(process.execPath, [cliPath, 'verify', '--data-dir', dataDir], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /OWNER_CLI_TTY_REQUIRED/);
});

test('T10: TTY approval persists across restart, rejects tampering, and loader has no signing API', (t) => {
  const dir = createIsolatedTestDir(t, 't10-dpapi-hmac');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });

  const tty = { stdinIsTty: true, stdoutIsTty: true };

  // 1. Approve workspace + validation profile via interactive TTY
  const wsApproval = approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-t10',
      name: 'GovernanceRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['.', 'docs'],
      allowedDocRoots: ['docs'],
    },
    tty,
  );
  assert.equal(wsApproval.workspaceId, 'ws-t10');
  assert.match(wsApproval.hmacHex, /^[0-9a-f]{64}$/);

  const profApproval = approveValidationManifest(
    {
      dataDir,
      manifest: {
        profileId: 'node-version',
        profileVersion: '1.0.0',
        executable: process.execPath,
        args: ['-v'],
        cwd: wsRoot,
        envAllowlist: ['SystemRoot'],
        timeoutMs: 3000,
        maxOutputBytes: 4096,
      },
    },
    tty,
  );
  assert.equal(profApproval.manifest.profileId, 'node-version');
  assert.match(profApproval.hmacHex, /^[0-9a-f]{64}$/);

  // 2. Verify persistence across process restart using read-only loader in a fresh subprocess
  const loaderUrl = pathToFileURL(path.resolve('packages/owner-cli/dist/loader.js')).href;
  const checkScript = `
    import assert from 'node:assert/strict';
    import * as l from ${JSON.stringify(loaderUrl)};
    const ws = l.loadAllVerifiedWorkspaceApprovals(${JSON.stringify(dataDir)});
    const profs = l.loadAllVerifiedValidationManifests(${JSON.stringify(dataDir)});
    assert.equal(ws.length, 1);
    assert.equal(ws[0].workspaceId, 'ws-t10');
    assert.deepEqual(ws[0].allowedDocRoots, ['docs']);
    assert.equal(profs.length, 1);
    assert.equal(profs[0].profileId, 'node-version');
    assert.equal('approveWorkspaceRoots' in l, false);
    assert.equal('approveValidationManifest' in l, false);
    assert.equal('runOwnerCli' in l, false);
  `;
  const restartRes = spawnSync(process.execPath, ['--input-type=module', '-e', checkScript], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(restartRes.status, 0, restartRes.stderr);

  // Also verify loader surface directly
  assert.equal('approveWorkspaceRoots' in loader, false);
  assert.equal('approveValidationManifest' in loader, false);

  // 3. Tampering with workspace approval on disk must fail closed
  const wsPath = path.join(dataDir, 'approvals', 'workspaces', 'ws-t10.json');
  const wsOriginal = fs.readFileSync(wsPath, 'utf8');
  const wsTampered = JSON.parse(wsOriginal) as { allowedDocRoots: string[] };
  wsTampered.allowedDocRoots = ['.'];
  fs.writeFileSync(wsPath, JSON.stringify(wsTampered, null, 2));
  assert.throws(
    () => loader.loadVerifiedWorkspaceApproval(dataDir, 'ws-t10'),
    /OWNER_APPROVAL_HMAC_INVALID/,
  );
  fs.writeFileSync(wsPath, wsOriginal);

  // 4. Tampering with validation manifest on disk must fail closed
  const profPath = path.join(dataDir, 'approvals', 'profiles', 'node-version.json');
  const profOriginal = fs.readFileSync(profPath, 'utf8');
  const profTampered = JSON.parse(profOriginal) as { manifest: { args: string[] } };
  profTampered.manifest.args = ['-e', 'console.log("PWNED")'];
  fs.writeFileSync(profPath, JSON.stringify(profTampered, null, 2));
  assert.throws(
    () => loader.loadVerifiedValidationManifest(dataDir, 'node-version'),
    /OWNER_APPROVAL_HMAC_INVALID/,
  );
  fs.writeFileSync(profPath, profOriginal);

  // 5. Phase 0 fail-closed channels on GovernanceCoreHost remain intact
  const host = new GovernanceCoreHost(path.join(dir, 'core-data'));
  try {
    assert.throws(
      () => host.setOwnerPermissionCeiling('TURBO', { tokenId: 'fake' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
  } finally {
    host.shutdown();
  }
});

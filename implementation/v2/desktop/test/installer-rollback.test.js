const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const INSTALLER = path.resolve(__dirname, '../packaging/install-v2-desktop.ps1');
const TEST_WS_ROOT = path.join(process.env.LOCALAPPDATA, 'Governance', 'v2', 'test-workspace', 'gov-p1-5');

function runInstaller(args) {
  return spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALLER, ...args],
    { encoding: 'utf8', windowsHide: true }
  );
}

describe('GOV-P1-5-R5: Two-Phase Installer Manifest Integrity, Backup Guard & Rollback', () => {
  test('1. Fresh install succeeds without retaining a backup', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'fresh-'));
    const installDir = path.join(tmp, 'app');
    try {
      const res = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.match(res.stdout, /PARITY_VERIFIED=True/);
      assert.match(res.stdout, /BACKUP_RETAINED=False/);
      assert.ok(fs.existsSync(path.join(installDir, 'GovernanceV2Desktop.exe')));
      assert.ok(!fs.existsSync(`${installDir}.pending-backup.json`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. Upgrade retains backup until explicit Finalize -SmokeVerified, and Finalize without -SmokeVerified fails closed', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'retain-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_V1', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      assert.match(inst.stdout, /PARITY_VERIFIED=True/);
      assert.match(inst.stdout, /BACKUP_RETAINED=True/);
      const manifestPath = `${installDir}.pending-backup.json`;
      assert.ok(fs.existsSync(manifestPath));
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
      assert.ok(fs.existsSync(manifest.backupDir));
      assert.equal(fs.readFileSync(path.join(manifest.backupDir, 'prior-version.txt'), 'utf8'), 'PRIOR_V1');

      // Finalize without -SmokeVerified must fail closed and keep backup
      const badFin = runInstaller(['-Action', 'Finalize', '-InstallDir', installDir]);
      assert.notEqual(badFin.status, 0);
      assert.ok(fs.existsSync(manifest.backupDir));
      assert.ok(fs.existsSync(manifestPath));

      // Finalize with -SmokeVerified cleans backup
      const fin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.equal(fin.status, 0, fin.stderr || fin.stdout);
      assert.match(fin.stdout, /MANIFEST_VERIFIED=True/);
      assert.match(fin.stdout, /HASHES_VERIFIED=True/);
      assert.match(fin.stdout, /BACKUP_FINALIZED=True/);
      assert.match(fin.stdout, /BACKUP_CLEANED=True/);
      assert.ok(!fs.existsSync(manifest.backupDir));
      assert.ok(!fs.existsSync(manifestPath));
      assert.ok(fs.existsSync(path.join(installDir, 'GovernanceV2Desktop.exe')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('3. Manual -Action Rollback after successful upgrade restores prior installation', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'rollback-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_OK', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      assert.match(inst.stdout, /BACKUP_RETAINED=True/);

      const rb = runInstaller(['-Action', 'Rollback', '-InstallDir', installDir]);
      assert.equal(rb.status, 0, rb.stderr || rb.stdout);
      assert.match(rb.stdout, /ROLLBACK_RESTORED=True/);
      assert.equal(fs.readFileSync(path.join(installDir, 'prior-version.txt'), 'utf8'), 'PRIOR_OK');
      assert.ok(!fs.existsSync(`${installDir}.pending-backup.json`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('4. Shortcut creation failure automatically rolls back and preserves prior installation', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'shortcut-fail-'));
    const installDir = path.join(tmp, 'app');
    const deskDir = path.join(tmp, 'desktop');
    const startDir = path.join(tmp, 'startmenu');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_SHORTCUT_SAFE', 'utf8');
    try {
      const inst = runInstaller([
        '-Action', 'Install', '-SkipBuild',
        '-InstallDir', installDir,
        '-DesktopShortcutDir', deskDir,
        '-StartMenuShortcutDir', startDir,
        '-SimulateShortcutFailure',
      ]);
      assert.notEqual(inst.status, 0);
      assert.match(inst.stdout, /ROLLBACK_RESTORED=True/);
      assert.equal(fs.readFileSync(path.join(installDir, 'prior-version.txt'), 'utf8'), 'PRIOR_SHORTCUT_SAFE');
      assert.ok(!fs.existsSync(`${installDir}.pending-backup.json`));
      assert.ok(!fs.existsSync(`${installDir}.staging`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('5. Simulated post-swap failure (-SimulatePostSwapFailure) automatically rolls back and restores prior installation', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'postswap-fail-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_POSTSWAP_SAFE', 'utf8');
    try {
      const inst = runInstaller([
        '-Action', 'Install', '-SkipBuild', '-NoShortcut',
        '-InstallDir', installDir,
        '-SimulatePostSwapFailure',
      ]);
      assert.notEqual(inst.status, 0);
      assert.match(inst.stdout, /ROLLBACK_RESTORED=True/);
      assert.equal(fs.readFileSync(path.join(installDir, 'prior-version.txt'), 'utf8'), 'PRIOR_POSTSWAP_SAFE');
      assert.ok(!fs.existsSync(`${installDir}.pending-backup.json`));
      assert.ok(!fs.existsSync(`${installDir}.staging`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('6. Simulated manifest write failure (-SimulateManifestWriteFailure) automatically rolls back and preserves prior installation', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'manifest-fail-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_MANIFEST_SAFE', 'utf8');
    try {
      const inst = runInstaller([
        '-Action', 'Install', '-SkipBuild', '-NoShortcut',
        '-InstallDir', installDir,
        '-SimulateManifestWriteFailure',
      ]);
      assert.notEqual(inst.status, 0);
      assert.match(inst.stdout, /ROLLBACK_RESTORED=True/);
      assert.equal(fs.readFileSync(path.join(installDir, 'prior-version.txt'), 'utf8'), 'PRIOR_MANIFEST_SAFE');
      assert.ok(!fs.existsSync(`${installDir}.pending-backup.json`));
      assert.ok(!fs.existsSync(`${installDir}.staging`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('7. Finalize refuses manifest with mismatched installDir and preserves backup and install directory', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'mismatch-dir-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_MISMATCH', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const realBackupDir = manifest.backupDir;
      manifest.installDir = path.join(tmp, 'other-app');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const badFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badFin.status, 0);
      assert.ok(fs.existsSync(realBackupDir));
      assert.ok(fs.existsSync(installDir));
      assert.ok(fs.existsSync(manifestPath));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('8. Finalize refuses backupDir outside expected install parent and preserves both backup and unrelated target directory', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'outside-parent-'));
    const installParent = path.join(tmp, 'parent');
    const installDir = path.join(installParent, 'app');
    const unrelatedDir = path.join(tmp, 'unrelated-victim', 'app.backup-99999-20261219120000');
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_OUTSIDE', 'utf8');
    fs.writeFileSync(path.join(unrelatedDir, 'important.txt'), 'DO_NOT_DELETE', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const realBackupDir = manifest.backupDir;
      manifest.backupDir = unrelatedDir;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const badFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badFin.status, 0);
      assert.ok(fs.existsSync(realBackupDir));
      assert.equal(fs.readFileSync(path.join(unrelatedDir, 'important.txt'), 'utf8'), 'DO_NOT_DELETE');
      assert.ok(fs.existsSync(manifestPath));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('9. Finalize refuses unrelated sibling backupDir not matching backup naming convention and preserves it', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'bad-name-'));
    const installDir = path.join(tmp, 'app');
    const unrelatedSibling = path.join(tmp, 'sibling-data');
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(unrelatedSibling, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_BADNAME', 'utf8');
    fs.writeFileSync(path.join(unrelatedSibling, 'keep.txt'), 'KEEP_ME', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const realBackupDir = manifest.backupDir;
      manifest.backupDir = unrelatedSibling;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const badFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badFin.status, 0);
      assert.ok(fs.existsSync(realBackupDir));
      assert.equal(fs.readFileSync(path.join(unrelatedSibling, 'keep.txt'), 'utf8'), 'KEEP_ME');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('10. Finalize refuses junction/reparse-point backupDir and preserves target directory', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'junction-'));
    const installDir = path.join(tmp, 'app');
    const victimDir = path.join(tmp, 'victim-target');
    const junctionBackup = path.join(tmp, 'app.backup-99999-20261219120000');
    fs.mkdirSync(installDir, { recursive: true });
    fs.mkdirSync(victimDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_JUNCTION', 'utf8');
    fs.writeFileSync(path.join(victimDir, 'victim.txt'), 'VICTIM_SAFE', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const realBackupDir = manifest.backupDir;

      const mk = spawnSync('cmd', ['/c', 'mklink', '/J', junctionBackup, victimDir], { encoding: 'utf8', windowsHide: true });
      assert.equal(mk.status, 0, mk.stderr || mk.stdout);

      manifest.backupDir = junctionBackup;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const badFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badFin.status, 0);
      assert.ok(fs.existsSync(realBackupDir));
      assert.equal(fs.readFileSync(path.join(victimDir, 'victim.txt'), 'utf8'), 'VICTIM_SAFE');
    } finally {
      if (fs.existsSync(junctionBackup)) {
        spawnSync('cmd', ['/c', 'rmdir', junctionBackup], { encoding: 'utf8', windowsHide: true });
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('11. Finalize refuses malformed JSON and missing-field manifests and preserves backup', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'malformed-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_MALFORMED', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const validManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

      // Malformed JSON
      fs.writeFileSync(manifestPath, '{broken json', 'utf8');
      const badJsonFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badJsonFin.status, 0);
      assert.ok(fs.existsSync(validManifest.backupDir));

      // Missing required field (exeSha256)
      const incomplete = { ...validManifest };
      delete incomplete.exeSha256;
      fs.writeFileSync(manifestPath, JSON.stringify(incomplete, null, 2), 'utf8');
      const badFieldFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badFieldFin.status, 0);
      assert.ok(fs.existsSync(validManifest.backupDir));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('12. Finalize refuses installed EXE or bridge SHA-256 hash mismatch and preserves backup', () => {
    fs.mkdirSync(TEST_WS_ROOT, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(TEST_WS_ROOT, 'hash-mismatch-'));
    const installDir = path.join(tmp, 'app');
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'prior-version.txt'), 'PRIOR_HASH', 'utf8');
    try {
      const inst = runInstaller(['-Action', 'Install', '-SkipBuild', '-NoShortcut', '-InstallDir', installDir]);
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);
      const manifestPath = `${installDir}.pending-backup.json`;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

      // Tamper EXE
      const installedExe = path.join(installDir, 'GovernanceV2Desktop.exe');
      const origExe = fs.readFileSync(installedExe);
      fs.writeFileSync(installedExe, Buffer.from('TAMPERED_EXE'));
      const badExeFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badExeFin.status, 0);
      assert.ok(fs.existsSync(manifest.backupDir));
      fs.writeFileSync(installedExe, origExe);

      // Tamper bridge
      const installedBridge = path.join(installDir, 'implementation', 'v2', 'desktop', 'bridge', 'core-desktop-bridge.js');
      const origBridge = fs.readFileSync(installedBridge);
      fs.writeFileSync(installedBridge, '/* TAMPERED_BRIDGE */', 'utf8');
      const badBridgeFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.notEqual(badBridgeFin.status, 0);
      assert.ok(fs.existsSync(manifest.backupDir));
      fs.writeFileSync(installedBridge, origBridge);

      // Restore valid files -> Finalize succeeds
      const okFin = runInstaller(['-Action', 'Finalize', '-SmokeVerified', '-InstallDir', installDir]);
      assert.equal(okFin.status, 0, okFin.stderr || okFin.stdout);
      assert.match(okFin.stdout, /HASHES_VERIFIED=True/);
      assert.ok(!fs.existsSync(manifest.backupDir));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

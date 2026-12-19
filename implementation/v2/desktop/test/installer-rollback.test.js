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

describe('GOV-P1-5-R4: Two-Phase Installer Backup Retention, Finalize & Rollback', () => {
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
      assert.match(fin.stdout, /BACKUP_FINALIZED=True/);
      assert.match(fin.stdout, /BACKUP_CLEANED=True/);
      assert.ok(!fs.existsSync(manifest.backupDir));
      assert.ok(!fs.existsSync(manifestPath));
      assert.ok(fs.existsSync(path.join(installDir, 'GovernanceV2Desktop.exe')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('3. Simulated post-install smoke failure followed by -Action Rollback restores prior installation', () => {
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
});

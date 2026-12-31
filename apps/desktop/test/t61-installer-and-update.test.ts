import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '@governance/core';
import {
  UpdateManager,
  verifyUpdateManifestSignature,
  type SignedUpdateManifest,
} from '../src/core-worker/update-manager.ts';
import { PINNED_UPDATE_PUBLIC_KEY_PEM } from '../src/core-worker/update-public-key.ts';

test('T61-1: Ed25519 update verification rejects bad signature/hash, stages valid update, and rolls back on failure/crash without touching user data', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t61-upd-'));
  const dataDir = path.join(tempRoot, 'app-data');
  const installDir = path.join(tempRoot, 'install-dir');
  const userDbPath = path.join(dataDir, 'desktop.db');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(installDir, { recursive: true });
  fs.writeFileSync(userDbPath, 'user-sqlite-data', 'utf8');
  fs.writeFileSync(path.join(installDir, 'app.txt'), 'v0.1.0-clean', 'utf8');

  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // Generate an ephemeral Ed25519 keypair in tempRoot ONLY for testing (never committed)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const testPubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const testPrivPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const privKeyFile = path.join(tempRoot, 'ephemeral-test-key.pem');
  fs.writeFileSync(privKeyFile, testPrivPem, 'utf8');

  const installerFile = path.join(tempRoot, 'Governance-Setup-0.2.0.exe');
  fs.writeFileSync(installerFile, 'signed-installer-payload-v0.2.0', 'utf8');
  const manifestOut = path.join(tempRoot, 'update-manifest.json');

  execFileSync(
    process.execPath,
    [
      path.resolve('scripts/sign-update-manifest.mjs'),
      '--installer',
      installerFile,
      '--version',
      '0.2.0',
      '--private-key-file',
      privKeyFile,
      '--out',
      manifestOut,
    ],
    { cwd: path.resolve('.'), windowsHide: true },
  );

  const validManifest = JSON.parse(fs.readFileSync(manifestOut, 'utf8')) as SignedUpdateManifest;
  assert.equal(verifyUpdateManifestSignature(validManifest, testPubPem), true);
  // Must fail against the production pinned public key
  assert.equal(verifyUpdateManifestSignature(validManifest, PINNED_UPDATE_PUBLIC_KEY_PEM), false);

  const manager = new UpdateManager({
    dataDir,
    currentVersion: '0.1.0',
    pinnedPublicKeyPem: testPubPem,
  });

  // 1. Reject tampered signature
  const badSigManifest: SignedUpdateManifest = {
    ...validManifest,
    signatureBase64: Buffer.from(crypto.randomBytes(64)).toString('base64'),
  };
  const badSigRes = manager.stageUpdate({ manifest: badSigManifest, artifactFilePath: installerFile });
  assert.equal(badSigRes.ok, false);
  if (!badSigRes.ok) {
    assert.equal(badSigRes.code, 'UPDATE_SIGNATURE_INVALID');
  }

  // 2. Reject tampered artifact bytes (valid signature on manifest, mismatched artifact)
  const tamperedInstaller = path.join(tempRoot, 'tampered.exe');
  fs.writeFileSync(tamperedInstaller, 'tampered-installer-payload-xxxxx', 'utf8');
  const badHashRes = manager.stageUpdate({ manifest: validManifest, artifactFilePath: tamperedInstaller });
  assert.equal(badHashRes.ok, false);
  if (!badHashRes.ok) {
    assert.equal(badHashRes.code, 'UPDATE_HASH_MISMATCH');
  }

  // 3. Stage valid signed update
  const stagedRes = manager.stageUpdate({ manifest: validManifest, artifactFilePath: installerFile });
  assert.equal(stagedRes.ok, true);

  // 4. Failed apply / health check triggers automatic rollback & preserves user data
  const failedApply = await manager.applyStagedUpdate({
    targetDir: installDir,
    applyFn: async (_staged, target) => {
      fs.writeFileSync(path.join(target, 'app.txt'), 'v0.2.0-broken', 'utf8');
      fs.writeFileSync(path.join(target, 'broken.tmp'), 'bad', 'utf8');
    },
    healthCheckFn: async () => false,
  });
  assert.equal(failedApply.ok, false);
  if (!failedApply.ok) {
    assert.equal(failedApply.rolledBack, true);
    assert.equal(failedApply.code, 'UPDATE_APPLY_FAILED_ROLLED_BACK');
  }
  assert.equal(fs.readFileSync(path.join(installDir, 'app.txt'), 'utf8'), 'v0.1.0-clean');
  assert.equal(fs.existsSync(path.join(installDir, 'broken.tmp')), false);
  assert.equal(fs.readFileSync(userDbPath, 'utf8'), 'user-sqlite-data');

  // 5. Successful apply
  const okApply = await manager.applyStagedUpdate({
    targetDir: installDir,
    applyFn: async (_staged, target) => {
      fs.writeFileSync(path.join(target, 'app.txt'), 'v0.2.0-healthy', 'utf8');
    },
    healthCheckFn: async (target) => fs.readFileSync(path.join(target, 'app.txt'), 'utf8') === 'v0.2.0-healthy',
  });
  assert.equal(okApply.ok, true);
  assert.equal(fs.readFileSync(path.join(installDir, 'app.txt'), 'utf8'), 'v0.2.0-healthy');
  assert.equal(fs.readFileSync(userDbPath, 'utf8'), 'user-sqlite-data');

  // 6. Crash recovery rollback when transaction is left IN_PROGRESS
  const txPath = path.join(dataDir, 'updates', 'update-transaction.json');
  const currentTx = JSON.parse(fs.readFileSync(txPath, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(installDir, 'app.txt'), 'crashed-half-written', 'utf8');
  fs.writeFileSync(txPath, JSON.stringify({ ...currentTx, state: 'IN_PROGRESS' }, null, 2), 'utf8');
  const recovered = manager.recoverIncompleteUpdate();
  assert.ok(recovered && recovered.ok);
  assert.equal(fs.readFileSync(path.join(installDir, 'app.txt'), 'utf8'), 'v0.1.0-clean');

  const audit = new AuditAndEvidenceStore(dataDir);
  assert.equal(audit.verifyAuditChain().valid, true);
});

test('T61-2: Built NSIS installer & packaged Governance.exe pass hygiene scan, boot core-worker, and exclude FakeProviderAdapter', async (t) => {
  const builderYml = fs.readFileSync(path.resolve('apps/desktop/electron-builder.yml'), 'utf8');
  const installerNsh = fs.readFileSync(path.resolve('apps/desktop/build/installer.nsh'), 'utf8');
  assert.match(builderYml, /perMachine:\s*false/);
  assert.match(builderYml, /allowElevation:\s*false/);
  assert.match(builderYml, /deleteAppDataOnUninstall:\s*false/);
  assert.match(builderYml, /signAndEditExecutable:\s*false/);
  assert.match(installerNsh, /\$\{IfNot\}\s+\$\{isUpdated\}/);
  assert.match(installerNsh, /\$LOCALAPPDATA\\Governance/);

  const setupExe = path.resolve('apps/desktop/release/Governance-Setup.exe');
  const unpackedExe = path.resolve('apps/desktop/release/win-unpacked/Governance.exe');
  const asarPath = path.resolve('apps/desktop/release/win-unpacked/resources/app.asar');
  assert.equal(fs.existsSync(setupExe), true, 'Governance-Setup.exe must exist');
  assert.equal(fs.existsSync(unpackedExe), true, 'win-unpacked/Governance.exe must exist');
  assert.equal(fs.existsSync(asarPath), true, 'app.asar must exist');

  // Inspect app.asar contents for forbidden test/dev/secret artifacts
  const { listPackage } = await import('@electron/asar');
  const asarEntries = listPackage(asarPath).map((p: string) => p.replace(/\\/g, '/').toLowerCase());
  const forbiddenPatterns = [
    /fake-adapter/,
    /playwright/,
    /\.test\./,
    /\.dpapi\.json$/,
    /\.env($|\.)/,
    /wrangler\.toml$/,
    /ui-review/,
    /live-data/,
    /app-data/,
    /electron-builder/,
  ];
  for (const entry of asarEntries) {
    for (const pat of forbiddenPatterns) {
      assert.equal(pat.test(entry), false, `Forbidden entry found in app.asar: ${entry}`);
    }
  }

  // Launch real packaged Governance.exe and verify core-worker boots & fake adapter is NOT registered
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t61-pkg-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const projectsRoot = path.join(tempRoot, 'projects');
  fs.mkdirSync(path.join(projectsRoot, 'pkg-proj'), { recursive: true });

  const app = await electron.launch({
    executablePath: unpackedExe,
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: path.join(tempRoot, 'bridge'),
      GOVERNANCE_ENABLE_FAKE_ADAPTER: '1',
      GOVERNANCE_HEADLESS: '1',
    },
  });
  t.after(async () => {
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    try {
      app.process()?.kill();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="nav-connections"]', { timeout: 15_000 });
  const appState = await page.evaluate(() => window.governance.getAppState());
  assert.equal(appState.ok, true);
  if (appState.ok) {
    assert.equal(appState.coreReady, true);
  }
  const providers = await page.evaluate(() => window.governance.listRegisteredProviders());
  assert.equal(providers.ok, true);
  if (providers.ok) {
    assert.equal(
      providers.providers.some((p) => p.adapterId === 'fake'),
      false,
      'Packaged app must NEVER register FakeProviderAdapter even when GOVERNANCE_ENABLE_FAKE_ADAPTER=1',
    );
  }
});

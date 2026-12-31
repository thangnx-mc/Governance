import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

test('T61-2: Built NSIS installer & packaged Governance.exe pass hygiene scan, boot core-worker, and exclude FakeProviderAdapter and deferred auto-update', async (t) => {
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

  // Inspect app.asar contents for forbidden test/dev/secret/deferred-update artifacts
  const { listPackage } = await import('@electron/asar');
  const asarEntries = listPackage(asarPath).map((p: string) => p.replace(/\\/g, '/').toLowerCase());
  const forbiddenPatterns = [
    /fake-adapter/,
    /update-manager/,
    /update-public-key/,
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

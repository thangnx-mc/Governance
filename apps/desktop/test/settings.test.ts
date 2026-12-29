import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readSecretDpapiFile } from '@governance/core';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T32: Global Default AUTO, per-chat override isolation, independent per-project policies, and write-only DPAPI secrets', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t32-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-a'), { recursive: true });
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-b'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const currentApp = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  t.after(async () => {
    await currentApp.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await currentApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await currentApp.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-a"]', { timeout: 15_000 });
  await page.waitForSelector('[data-testid="project-branch-proj-b"]', { timeout: 15_000 });

  // 1. Verify Global Default starts as AUTO
  const initialSettings = await page.evaluate(() => window.governance.getSettings());
  assert.equal(initialSettings.ok, true);
  if (!initialSettings.ok) throw new Error('expected ok');
  assert.equal(initialSettings.globalDefaultPermissionMode, 'AUTO');

  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  assert.equal(tree.ok, true);
  if (!tree.ok) throw new Error('expected ok');
  const projA = tree.projects.find((p) => p.name === 'proj-a')!;
  const projB = tree.projects.find((p) => p.name === 'proj-b')!;

  // 2. Create Session 1 (inherits AUTO), then change Global Default to REVIEW
  const s1 = await page.evaluate(
    (projectId: string) =>
      window.governance.createRootSession({ projectId, title: 'Chat 1', role: 'ORCHESTRATOR' }),
    projA.projectId,
  );
  assert.equal(s1.ok, true);
  if (!s1.ok) throw new Error('expected ok');
  assert.equal(s1.session.permissionMode, 'AUTO');
  assert.equal(s1.session.permissionModeSource, 'INHERITED_DEFAULT');

  const updatedGlobal = await page.evaluate(() =>
    window.governance.updateGlobalSettings({ globalDefaultPermissionMode: 'REVIEW' }),
  );
  assert.equal(updatedGlobal.ok, true);
  if (!updatedGlobal.ok) throw new Error('expected ok');
  assert.equal(updatedGlobal.globalDefaultPermissionMode, 'REVIEW');

  // Session 1 must still be AUTO; new Session 2 must inherit REVIEW
  const s2 = await page.evaluate(
    (projectId: string) =>
      window.governance.createRootSession({ projectId, title: 'Chat 2', role: 'ORCHESTRATOR' }),
    projA.projectId,
  );
  assert.equal(s2.ok, true);
  if (!s2.ok) throw new Error('expected ok');
  assert.equal(s2.session.permissionMode, 'REVIEW');

  const treeAfterGlobal = await page.evaluate(() => window.governance.getWorkspaceTree());
  assert.equal(treeAfterGlobal.ok, true);
  if (!treeAfterGlobal.ok) throw new Error('expected ok');
  const s1After = treeAfterGlobal.sessions.find((s) => s.sessionId === s1.session.sessionId)!;
  assert.equal(s1After.permissionMode, 'AUTO');

  // Per-chat override & reset to default
  const s1Override = await page.evaluate(
    (sessionId: string) =>
      window.governance.setSessionPermissionMode({ sessionId, permissionMode: 'TURBO' }),
    s1.session.sessionId,
  );
  assert.equal(s1Override.ok, true);
  if (!s1Override.ok) throw new Error('expected ok');
  assert.equal(s1Override.session.permissionMode, 'TURBO');
  assert.equal(s1Override.session.permissionModeSource, 'EXPLICIT_OVERRIDE');

  const s1Reset = await page.evaluate(
    (sessionId: string) => window.governance.resetSessionPermissionMode({ sessionId }),
    s1.session.sessionId,
  );
  assert.equal(s1Reset.ok, true);
  if (!s1Reset.ok) throw new Error('expected ok');
  assert.equal(s1Reset.session.permissionMode, 'REVIEW');
  assert.equal(s1Reset.session.permissionModeSource, 'INHERITED_DEFAULT');

  // 3. Independent per-project policy: changing proj-a does NOT affect proj-b
  const updatedPolicyA = await page.evaluate(
    (projectId: string) =>
      window.governance.updateProjectPolicy({
        projectId,
        permissionMode: 'REVIEW',
        allowRules: ['npm test'],
        askRules: [],
        denyRules: ['rm -rf', 'secret.txt'],
      }),
    projA.projectId,
  );
  assert.equal(updatedPolicyA.ok, true);
  if (!updatedPolicyA.ok) throw new Error('expected ok');
  assert.equal(updatedPolicyA.policy.permissionMode, 'REVIEW');
  assert.deepEqual(updatedPolicyA.policy.denyRules, ['rm -rf', 'secret.txt']);

  const policyB = await page.evaluate(
    (projectId: string) => window.governance.getProjectPolicy({ projectId }),
    projB.projectId,
  );
  assert.equal(policyB.ok, true);
  if (!policyB.ok) throw new Error('expected ok');
  assert.equal(policyB.policy.permissionMode, 'AUTO');
  assert.deepEqual(policyB.policy.denyRules, []);

  // 4. Write-only DPAPI API key storage & renderer isolation
  const syntheticApiKey = 'sk-test-dpapi-secret-9876543210abcdef';
  const saveRes = await page.evaluate(
    (apiKey: string) =>
      window.governance.saveProviderSecret({
        providerId: 'openai-compatible',
        apiKey,
      }),
    syntheticApiKey,
  );
  assert.equal(saveRes.ok, true);
  if (!saveRes.ok) throw new Error('expected ok');
  assert.equal(saveRes.configured, true);
  assert.equal(saveRes.maskedPreview, '****');
  assert.equal(JSON.stringify(saveRes).includes(syntheticApiKey), false);

  const settingsAfterSecret = await page.evaluate(() => window.governance.getSettings());
  assert.equal(settingsAfterSecret.ok, true);
  if (!settingsAfterSecret.ok) throw new Error('expected ok');
  assert.equal(JSON.stringify(settingsAfterSecret).includes(syntheticApiKey), false);
  const openaiSecretMeta = settingsAfterSecret.providerSecrets.find(
    (p) => p.providerId === 'openai-compatible',
  );
  assert.equal(openaiSecretMeta?.configured, true);
  assert.equal(openaiSecretMeta?.maskedPreview, '****');

  // Verify no secret-reading method exists on window.governance
  const bridgeKeys = await page.evaluate(() => Object.keys(window.governance));
  assert.equal(
    bridgeKeys.some((k) => /get.*secret|read.*secret|decrypt/i.test(k)),
    false,
  );

  // Verify DPAPI file on disk is encrypted & decryptable via @governance/core, and desktop.db has no plaintext
  const dpapiFile = path.join(tempDataDir, 'secrets', 'openai-compatible.dpapi.json');
  assert.equal(fs.existsSync(dpapiFile), true);
  const dpapiRaw = fs.readFileSync(dpapiFile, 'utf8');
  assert.equal(dpapiRaw.includes(syntheticApiKey), false);
  assert.equal(readSecretDpapiFile(dpapiFile), syntheticApiKey);

  const dbBytes = fs.readFileSync(path.join(tempDataDir, 'desktop.db'));
  assert.equal(dbBytes.includes(Buffer.from(syntheticApiKey, 'utf8')), false);
});

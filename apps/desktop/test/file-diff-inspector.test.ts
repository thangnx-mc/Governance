import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T34: Confined file browser & diff inspector reads inside root, redacts secrets, shows git diff, and rejects outside/protected/junction paths', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t34-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projAlpha = path.join(tempProjectsRoot, 'proj-alpha');
  const outsideDir = path.join(tempRoot, 'outside-dir');
  fs.mkdirSync(projAlpha, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideFile = path.join(tempRoot, 'outside.txt');
  fs.writeFileSync(outsideFile, 'TOP_SECRET_OUTSIDE\n', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'leak.txt'), 'JUNCTION_SECRET\n', 'utf8');

  const trackedFile = path.join(projAlpha, 'notes.md');
  fs.writeFileSync(trackedFile, '# Alpha\nInitial line\n', 'utf8');
  fs.writeFileSync(path.join(projAlpha, '.env'), 'OPENAI_API_KEY=sk-env-secret-1234567890abcdef\n', 'utf8');

  execFileSync('git', ['init'], { cwd: projAlpha, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projAlpha, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projAlpha, windowsHide: true });
  execFileSync('git', ['add', 'notes.md'], { cwd: projAlpha, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projAlpha, windowsHide: true });

  const leakedToken = 'sk-proj-testtoken1234567890abcdef';
  fs.writeFileSync(trackedFile, `# Alpha\nModified line with ${leakedToken}\n`, 'utf8');

  let hasJunction = false;
  try {
    fs.symlinkSync(outsideDir, path.join(projAlpha, 'escape-link'), 'junction');
    hasJunction = true;
  } catch {
    // Ignore if junction creation is restricted
  }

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

  const page = await currentApp.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-alpha"]', { timeout: 15_000 });

  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const alphaId = tree.projects[0]!.projectId;

  // 1. List project files: sees notes.md, hides .env and .git
  const listRes = await page.evaluate(
    (projectId: string) => window.governance.listProjectFiles({ projectId }),
    alphaId,
  );
  assert.equal(listRes.ok, true);
  if (!listRes.ok) throw new Error('expected ok');
  const names = listRes.entries.map((e) => e.name);
  assert.equal(names.includes('notes.md'), true);
  assert.equal(names.includes('.env'), false);
  assert.equal(names.includes('.git'), false);

  // 2. Read file inside root -> succeeds & redacts token
  const readRes = await page.evaluate(
    (projectId: string) => window.governance.readProjectFile({ projectId, relativePath: 'notes.md' }),
    alphaId,
  );
  assert.equal(readRes.ok, true);
  if (!readRes.ok) throw new Error('expected ok');
  assert.equal(readRes.fileText.includes(leakedToken), false);
  assert.match(readRes.fileText, /Modified line/);

  // 3. Get diff -> shows unified diff & redacts token
  const diffRes = await page.evaluate(
    (projectId: string) => window.governance.getProjectDiff({ projectId }),
    alphaId,
  );
  assert.equal(diffRes.ok, true);
  if (!diffRes.ok) throw new Error('expected ok');
  assert.equal(diffRes.isGitRepo, true);
  assert.match(diffRes.diffText, /\+Modified line/);
  assert.equal(diffRes.diffText.includes(leakedToken), false);

  // 4. Negative tests: traversal, absolute outside, .env, junction
  const traversalRes = await page.evaluate(
    (projectId: string) => window.governance.readProjectFile({ projectId, relativePath: '../outside.txt' }),
    alphaId,
  );
  assert.equal(traversalRes.ok, false);

  const absRes = await page.evaluate(
    ({ projectId, absPath }) => window.governance.readProjectFile({ projectId, relativePath: absPath }),
    { projectId: alphaId, absPath: outsideFile },
  );
  assert.equal(absRes.ok, false);

  const envRes = await page.evaluate(
    (projectId: string) => window.governance.readProjectFile({ projectId, relativePath: '.env' }),
    alphaId,
  );
  assert.equal(envRes.ok, false);

  if (hasJunction) {
    const junctionRes = await page.evaluate(
      (projectId: string) =>
        window.governance.readProjectFile({ projectId, relativePath: 'escape-link/leak.txt' }),
      alphaId,
    );
    assert.equal(junctionRes.ok, false);
  }

  // 5. UI smoke check
  await page.click('[data-testid="open-inspector-btn"]');
  await page.waitForSelector('[data-testid="file-inspector-panel"]');
  await page.click('[data-testid="inspector-entry-notes.md"]');
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="file-preview"]');
    return Boolean(el && el.textContent && el.textContent.includes('Modified line'));
  });
});

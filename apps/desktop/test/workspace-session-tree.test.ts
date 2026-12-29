import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadAllVerifiedWorkspaceApprovals } from '@governance/owner-cli/loader';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T31-1..3: Projects Root auto-discovery, MCP unapproved default, root/nested/fork/archive tree, and restart persistence', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t31-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const outsideDir = path.join(tempRoot, 'outside-secret');
  fs.mkdirSync(path.join(tempProjectsRoot, 'alpha'), { recursive: true });
  fs.mkdirSync(path.join(tempProjectsRoot, 'beta'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  try {
    fs.symlinkSync(outsideDir, path.join(tempProjectsRoot, 'linked-outside'), 'junction');
  } catch {
    // Ignore if symlink creation is restricted; real dirs still tested.
  }

  const appMain = path.resolve('apps/desktop/dist/main/index.js');

  let currentApp: Awaited<ReturnType<typeof electron.launch>> | null = null;
  t.after(async () => {
    if (currentApp) {
      await currentApp.close().catch(() => {});
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // Launch 1: with GOVERNANCE_PROJECTS_ROOT
  currentApp = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  const page1 = await currentApp.firstWindow();
  await page1.waitForSelector('[data-testid="project-branch-alpha"]', { timeout: 15_000 });
  await page1.waitForSelector('[data-testid="project-branch-beta"]', { timeout: 15_000 });

  const tree1 = await page1.evaluate(async () => {
    return (window as unknown as { governance: { getWorkspaceTree: () => Promise<unknown> } }).governance.getWorkspaceTree();
  }) as {
    ok: boolean;
    projectsRootDir: string;
    projects: Array<{ projectId: string; name: string; canonicalPath: string; mcpApproved: boolean }>;
    sessions: unknown[];
  };

  assert.equal(tree1.ok, true);
  assert.deepEqual(
    tree1.projects.map((p) => p.name),
    ['alpha', 'beta'],
  );
  assert.equal(
    tree1.projects.some((p) => path.resolve(p.canonicalPath) === path.resolve(tempProjectsRoot)),
    false,
  );
  assert.equal(
    tree1.projects.every((p) => p.mcpApproved === false),
    true,
  );
  assert.deepEqual(loadAllVerifiedWorkspaceApprovals(tempDataDir), []);

  // Verify Projects Root contains no Governance app data or keys
  assert.equal(fs.existsSync(path.join(tempProjectsRoot, 'desktop.db')), false);
  assert.equal(fs.existsSync(path.join(tempProjectsRoot, 'governance.db')), false);

  const alphaId = tree1.projects[0]!.projectId;

  // T31-2: Create root, nested, fork, and archive sessions
  const rootRes = await page1.evaluate(
    async (projectId: string) =>
      (window as unknown as { governance: { createRootSession: (r: unknown) => Promise<unknown> } }).governance.createRootSession({
        projectId,
        title: 'Root Session',
        role: 'ORCHESTRATOR',
      }),
    alphaId,
  ) as { ok: true; session: { sessionId: string; rootSessionId: string } };
  assert.equal(rootRes.ok, true);

  const nestedRes = await page1.evaluate(
    async (parentSessionId: string) =>
      (window as unknown as { governance: { createNestedSession: (r: unknown) => Promise<unknown> } }).governance.createNestedSession({
        parentSessionId,
        title: 'Nested Executor',
        role: 'EXECUTOR',
      }),
    rootRes.session.sessionId,
  ) as { ok: true; session: { sessionId: string; parentSessionId: string; rootSessionId: string } };
  assert.equal(nestedRes.ok, true);
  assert.equal(nestedRes.session.parentSessionId, rootRes.session.sessionId);
  assert.equal(nestedRes.session.rootSessionId, rootRes.session.sessionId);

  const forkRes = await page1.evaluate(
    async (sourceSessionId: string) =>
      (window as unknown as { governance: { forkSession: (r: unknown) => Promise<unknown> } }).governance.forkSession({
        sourceSessionId,
        fromTurnId: 'turn_1',
        title: 'Forked Branch',
      }),
    rootRes.session.sessionId,
  ) as { ok: true; session: { sessionId: string; forkedFromSessionId: string; forkedFromTurnId: string } };
  assert.equal(forkRes.ok, true);
  assert.equal(forkRes.session.forkedFromSessionId, rootRes.session.sessionId);
  assert.equal(forkRes.session.forkedFromTurnId, 'turn_1');

  const archRes = await page1.evaluate(
    async (sessionId: string) =>
      (window as unknown as { governance: { archiveSession: (r: unknown) => Promise<unknown> } }).governance.archiveSession({
        sessionId,
        archived: true,
      }),
    nestedRes.session.sessionId,
  ) as { ok: true; session: { archived: boolean } };
  assert.equal(archRes.ok, true);
  assert.equal(archRes.session.archived, true);

  // T31-3 (Negative): Unknown IDs & invalid payloads fail closed
  const badRoot = await page1.evaluate(async () =>
    (window as unknown as { governance: { createRootSession: (r: unknown) => Promise<unknown> } }).governance.createRootSession({
      projectId: 'proj_missing',
      title: 'Bad',
    }),
  ) as { ok: boolean; code: string };
  assert.equal(badRoot.ok, false);
  assert.equal(badRoot.code, 'PROJECT_NOT_FOUND');

  const badPayload = await page1.evaluate(async () =>
    (window as unknown as { governance: { forkSession: (r: unknown) => Promise<unknown> } }).governance.forkSession({
      sourceSessionId: 123,
    }),
  ) as { ok: boolean; code: string };
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.code, 'INVALID_IPC_PAYLOAD');

  // Close app completely and relaunch WITHOUT GOVERNANCE_PROJECTS_ROOT env var
  await currentApp.close();
  currentApp = null;

  currentApp = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: '',
      GOVERNANCE_HEADLESS: '1',
    },
  });

  const page2 = await currentApp.firstWindow();
  await page2.waitForSelector(`[data-testid="session-item-${forkRes.session.sessionId}"]`, { timeout: 15_000 });

  const tree2 = await page2.evaluate(async () =>
    (window as unknown as { governance: { getWorkspaceTree: () => Promise<unknown> } }).governance.getWorkspaceTree(),
  ) as {
    ok: boolean;
    projectsRootDir: string;
    projects: Array<{ name: string }>;
    sessions: Array<{
      sessionId: string;
      parentSessionId: string | null;
      forkedFromSessionId: string | null;
      forkedFromTurnId: string | null;
      archived: boolean;
    }>;
  };

  assert.equal(tree2.ok, true);
  assert.equal(path.resolve(tree2.projectsRootDir), path.resolve(tempProjectsRoot));
  assert.deepEqual(
    tree2.projects.map((p) => p.name),
    ['alpha', 'beta'],
  );
  assert.equal(tree2.sessions.length, 3);
  const persistedNested = tree2.sessions.find((s) => s.sessionId === nestedRes.session.sessionId);
  const persistedFork = tree2.sessions.find((s) => s.sessionId === forkRes.session.sessionId);
  assert.equal(persistedNested?.archived, true);
  assert.equal(persistedFork?.forkedFromSessionId, rootRes.session.sessionId);
  assert.equal(persistedFork?.forkedFromTurnId, 'turn_1');
});

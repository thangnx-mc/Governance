import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '@governance/core';
import { createGovernanceMcpServer } from '@governance/mcp-server';
import { approveWorkspaceRoots } from '@governance/owner-cli';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

function parseToolJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const first = res.content[0];
  assert.ok(first && first.type === 'text' && typeof first.text === 'string');
  return JSON.parse(first.text) as Record<string, unknown>;
}

test('T45W-1: Electron App UI delegates task to Orchestrator/ExecutorLoop in isolated worktree, previews diff, and merges only after Owner dialog approval', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45w-ui-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'ui-orch-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_ENABLE_FAKE_ADAPTER: '1',
      GOVERNANCE_HEADLESS: '1',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    (globalThis as Record<string, unknown>).__t45wUiDialogs = [];
    dialog.showMessageBox = (async (winOrOpts: unknown, maybeOpts?: unknown) => {
      const opts = (maybeOpts ?? winOrOpts) as { title?: string; message?: string; detail?: string };
      ((globalThis as Record<string, unknown>).__t45wUiDialogs as unknown[]).push({
        title: opts.title ?? '',
        message: opts.message ?? '',
        detail: opts.detail ?? '',
      });
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-ui-orch-proj"]', { timeout: 15_000 });
  await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      activeProviderId: 'fake',
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'fake' },
    }),
  );
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  // Create root session via UI/IPC
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'T45W UI', role: 'ORCHESTRATOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected session');
  await page.reload();
  await page.waitForSelector(`[data-testid="session-item-${sess.session.sessionId}"]`, { timeout: 15_000 });
  await page.click(`[data-testid="session-item-${sess.session.sessionId}"]`);

  // Delegate task via Orchestrator UI (open right panel first since it defaults to closed in T70)
  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', '[WRITE_FILE:hello-wt.txt:from-orchestrator]');
  await page.click('[data-testid="delegate-task-btn"]');

  // Wait for merge diff preview & approve-merge-btn
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });
  const diffPreview = await page.textContent('[data-testid="merge-diff-preview"]');
  assert.match(diffPreview ?? '', /from-orchestrator/);

  // Main branch MUST still NOT have hello-wt.txt before Owner approves merge
  assert.equal(fs.existsSync(path.join(projDir, 'hello-wt.txt')), false);

  await page.click('[data-testid="approve-merge-btn"]');

  // Wait until merged into main branch
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(projDir, 'hello-wt.txt'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 'hello-wt.txt'), 'utf8'), 'from-orchestrator');

  const dialogs = await app.evaluate(() => (globalThis as Record<string, unknown>).__t45wUiDialogs as Array<{ detail: string }>);
  assert.ok(dialogs.some((d) => d.detail.includes('from-orchestrator')), 'Native merge dialog must show diff');
});

test('T45W-2: Real Electron App + Real MCP Server E2E: approve, deny, WORK_REQUEST, workspace mismatch, and APP_OFFLINE', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45w-mcp-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'e2e-proj');
  const mismatchDir = path.join(tempRoot, 'other-unlinked-proj');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(mismatchDir, { recursive: true });
  initGitRepo(projDir);
  initGitRepo(mismatchDir);

  const prevBridgeEnv = process.env.GOVERNANCE_BRIDGE_DIR;
  process.env.GOVERNANCE_BRIDGE_DIR = bridgeDir;

  // Register Owner-approved workspaces in mcpDataDir using real DPAPI+HMAC Owner CLI store
  approveWorkspaceRoots(
    {
      dataDir: mcpDataDir,
      workspaceId: 'ws-e2e',
      name: 'E2E Proj',
      rootPath: projDir,
      allowedReadRoots: ['.'],
      allowedDocRoots: ['docs'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );
  approveWorkspaceRoots(
    {
      dataDir: mcpDataDir,
      workspaceId: 'ws-mismatch',
      name: 'Unlinked Proj',
      rootPath: mismatchDir,
      allowedReadRoots: ['.'],
      allowedDocRoots: ['docs'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  // Start real Electron App
  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_ENABLE_FAKE_ADAPTER: '1',
      GOVERNANCE_HEADLESS: '1',
    },
  });

  // Start real MCP Server + Client
  const mcp = createGovernanceMcpServer({ dataDir: mcpDataDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't45w-e2e-client', version: '1.0.0' });
  await Promise.all([mcp.server.connect(serverTransport), client.connect(clientTransport)]);

  t.after(async () => {
    await client.close().catch(() => {});
    await mcp.close().catch(() => {});
    await app.close().catch(() => {});
    if (prevBridgeEnv === undefined) delete process.env.GOVERNANCE_BRIDGE_DIR;
    else process.env.GOVERNANCE_BRIDGE_DIR = prevBridgeEnv;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-e2e-proj"]', { timeout: 15_000 });
  await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      activeProviderId: 'fake',
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'fake' },
    }),
  );

  // Wait until core-worker has started DesktopBrokerBridge and written descriptor
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(bridgeDir, 'broker-app-bridge.json'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.existsSync(path.join(bridgeDir, 'broker-app-bridge.json')), true);

  // 1. Approve flow: apply_app_code_change -> QUEUED immediately -> native dialog shows full diff -> APPROVED -> COMPLETED -> get_evidence VERIFIED
  await app.evaluate(({ dialog }) => {
    (globalThis as Record<string, unknown>).__t45wBridgeDialogs = [];
    dialog.showMessageBox = (async (winOrOpts: unknown, maybeOpts?: unknown) => {
      const opts = (maybeOpts ?? winOrOpts) as {
        title?: string;
        message?: string;
        detail?: string;
        buttons?: string[];
        defaultId?: number;
        cancelId?: number;
        noLink?: boolean;
      };
      ((globalThis as Record<string, unknown>).__t45wBridgeDialogs as unknown[]).push({
        title: opts.title ?? '',
        message: opts.message ?? '',
        detail: opts.detail ?? '',
        buttons: opts.buttons ?? [],
        defaultId: opts.defaultId,
        cancelId: opts.cancelId,
        noLink: opts.noLink,
      });
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });

  const dispatchRes = parseToolJson(
    (await client.callTool({
      name: 'apply_app_code_change',
      arguments: {
        workspaceId: 'ws-e2e',
        summary: 'Create e2e-change.txt',
        files: [{ path: 'e2e-change.txt', content: 'approved-e2e-line\n' }],
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(dispatchRes.ok, true);
  assert.equal(dispatchRes.status, 'QUEUED');
  assert.ok(typeof dispatchRes.requestId === 'string');

  let statusRes = parseToolJson(
    (await client.callTool({
      name: 'get_execution_status',
      arguments: { requestId: dispatchRes.requestId },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  for (let i = 0; i < 40 && (statusRes.status === 'QUEUED' || statusRes.status === 'CLAIMED'); i++) {
    await new Promise((r) => setTimeout(r, 150));
    statusRes = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: dispatchRes.requestId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
  }
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.status, 'COMPLETED');
  assert.ok(typeof statusRes.evidenceId === 'string');
  assert.equal(fs.readFileSync(path.join(projDir, 'e2e-change.txt'), 'utf8'), 'approved-e2e-line\n');

  const bridgeDialogs = await app.evaluate(
    () =>
      (globalThis as Record<string, unknown>).__t45wBridgeDialogs as Array<{
        title: string;
        message: string;
        detail: string;
        buttons: string[];
        defaultId?: number;
        cancelId?: number;
        noLink?: boolean;
      }>,
  );
  const firstBridgeDialog = bridgeDialogs[0]!;
  assert.ok(firstBridgeDialog);
  assert.deepEqual(firstBridgeDialog.buttons, ['Ghi 1 file', 'Từ chối']);
  assert.equal(firstBridgeDialog.defaultId, 1);
  assert.equal(firstBridgeDialog.cancelId, 1);
  assert.equal(firstBridgeDialog.noLink, true);
  assert.ok(firstBridgeDialog.title.includes('AI bên ngoài (MCP)'));
  assert.ok(firstBridgeDialog.title.includes('e2e-proj'));
  assert.ok(firstBridgeDialog.message.includes('CẢNH BÁO'));
  assert.ok(firstBridgeDialog.detail.includes('e2e-change.txt'));
  assert.ok(bridgeDialogs.some((d) => d.detail.includes('+ approved-e2e-line')), 'Owner dialog must display full diff');

  const evRes = parseToolJson(
    (await client.callTool({
      name: 'get_evidence',
      arguments: { evidenceId: statusRes.evidenceId },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(evRes.ok, true);
  const evidence = evRes.evidence as { integrityStatus?: string } | null;
  assert.equal(evidence?.integrityStatus, 'VERIFIED');

  // 2. Deny flow: native dialog cancels -> FAILED (OWNER_APPROVAL_DENIED), file NOT created
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const denyDispatch = parseToolJson(
    (await client.callTool({
      name: 'apply_app_code_change',
      arguments: {
        workspaceId: 'ws-e2e',
        summary: 'Denied change',
        files: [{ path: 'e2e-denied.txt', content: 'nope\n' }],
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(denyDispatch.status, 'QUEUED');

  let denyStatus = parseToolJson(
    (await client.callTool({
      name: 'get_execution_status',
      arguments: { requestId: denyDispatch.requestId },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  for (let i = 0; i < 40 && (denyStatus.status === 'QUEUED' || denyStatus.status === 'CLAIMED'); i++) {
    await new Promise((r) => setTimeout(r, 150));
    denyStatus = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: denyDispatch.requestId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
  }
  assert.equal(denyStatus.ok, false);
  assert.equal(denyStatus.status, 'FAILED');
  assert.equal(fs.existsSync(path.join(projDir, 'e2e-denied.txt')), false);

  // 3. WORK_REQUEST flow: approved -> creates real session & runs real ExecutorLoop task
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const workDispatch = parseToolJson(
    (await client.callTool({
      name: 'submit_work_request',
      arguments: {
        workspaceId: 'ws-e2e',
        title: 'Create work-req.txt',
        description: '[WRITE_FILE:work-req.txt:real-work-request]',
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(workDispatch.status, 'QUEUED');

  let workStatus = parseToolJson(
    (await client.callTool({
      name: 'get_execution_status',
      arguments: { requestId: workDispatch.requestId },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  for (let i = 0; i < 40 && (workStatus.status === 'QUEUED' || workStatus.status === 'CLAIMED'); i++) {
    await new Promise((r) => setTimeout(r, 150));
    workStatus = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: workDispatch.requestId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
  }
  assert.equal(workStatus.ok, true);
  assert.equal(workStatus.status, 'COMPLETED');
  assert.equal(fs.readFileSync(path.join(projDir, 'work-req.txt'), 'utf8'), 'real-work-request');
  const treeAfter = await page.evaluate(() => window.governance.getWorkspaceTree());
  assert.equal(treeAfter.ok, true);
  if (treeAfter.ok) {
    assert.ok(treeAfter.sessions.some((s) => s.title.includes('Create work-req.txt')), 'WORK_REQUEST must create a real session in Desktop App');
  }

  // 4. Workspace canonical path mismatch -> rejected without prompting Owner
  const mismatchRes = parseToolJson(
    (await client.callTool({
      name: 'apply_app_code_change',
      arguments: {
        workspaceId: 'ws-mismatch',
        summary: 'Mismatched workspace',
        files: [{ path: 'x.txt', content: 'x\n' }],
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'WORKSPACE_PROJECT_MISMATCH');

  // 4b. Late Confirm after expiry -> must NOT write file, returns EXPIRED, and notifies Owner
  await app.evaluate(({ dialog }) => {
    (globalThis as Record<string, unknown>).__t52tLateDialogs = [];
    let callCount = 0;
    dialog.showMessageBox = (async (winOrOpts: unknown, maybeOpts?: unknown) => {
      const opts = (maybeOpts ?? winOrOpts) as { title?: string; message?: string; detail?: string };
      ((globalThis as Record<string, unknown>).__t52tLateDialogs as unknown[]).push({
        title: opts.title ?? '',
        message: opts.message ?? '',
        detail: opts.detail ?? '',
      });
      callCount += 1;
      if (callCount === 1) {
        await new Promise((r) => setTimeout(r, 3000));
      }
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });

  const lateDispatch = parseToolJson(
    (await client.callTool({
      name: 'apply_app_code_change',
      arguments: {
        workspaceId: 'ws-e2e',
        summary: 'Late confirm after expiry',
        files: [{ path: 'late-confirm-must-not-exist.txt', content: 'should-not-write\n' }],
        ttlMs: 2500,
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(lateDispatch.status, 'QUEUED');

  let lateStatus = parseToolJson(
    (await client.callTool({
      name: 'get_execution_status',
      arguments: { requestId: lateDispatch.requestId },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  for (let i = 0; i < 60 && (lateStatus.status === 'QUEUED' || lateStatus.status === 'CLAIMED'); i++) {
    await new Promise((r) => setTimeout(r, 150));
    lateStatus = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: lateDispatch.requestId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
  }
  assert.equal(lateStatus.ok, false);
  assert.equal(lateStatus.status, 'EXPIRED');
  assert.equal(fs.existsSync(path.join(projDir, 'late-confirm-must-not-exist.txt')), false);
  let lateDialogs: Array<{ title: string; message: string }> = [];
  for (let i = 0; i < 30; i++) {
    lateDialogs = await app.evaluate(
      () => (globalThis as Record<string, unknown>).__t52tLateDialogs as Array<{ title: string; message: string }>,
    );
    if (lateDialogs.some((d) => d.title.includes('hết hạn') || d.message.includes('hết hạn'))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(
    lateDialogs.some((d) => d.title.includes('hết hạn') || d.message.includes('hết hạn')),
    'Owner must be notified when Confirm is clicked after request expiry',
  );

  // 5. App offline -> APP_OFFLINE
  await app.close();
  for (let i = 0; i < 20 && fs.existsSync(path.join(bridgeDir, 'broker-app-bridge.json')); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const offlineRes = parseToolJson(
    (await client.callTool({
      name: 'apply_app_code_change',
      arguments: {
        workspaceId: 'ws-e2e',
        summary: 'After app closed',
        files: [{ path: 'offline.txt', content: 'no\n' }],
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.code, 'APP_OFFLINE');
  assert.ok(new AuditAndEvidenceStore(appDataDir).verifyAuditChain().valid);
});

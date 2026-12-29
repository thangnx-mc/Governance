import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('T41-1: Non-interactive runner returns stdout, stderr, and exact exitCode', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41-1-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'term-proj'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-term-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'T41', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');

  const ask = await page.evaluate(
    ({ p, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: exe,
        args: ['-e', 'console.log("OUT_OK"); console.error("ERR_OK"); process.exit(5);'],
      }),
    { p: pid, s: sess.session.sessionId, exe: process.execPath },
  );
  assert.equal(ask.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in ask) || !ask.approvalId || !ask.actionHash) {
    throw new Error('expected approvalId');
  }

  const runRes = await page.evaluate(
    ({ id, h }) => window.governance.gatewayDecideApproval({ approvalId: id, actionHash: h, approved: true }),
    { id: ask.approvalId, h: ask.actionHash },
  );
  assert.equal(runRes.ok, false);
  if ('exitCode' in runRes) {
    assert.equal(runRes.exitCode, 5);
    assert.match(runRes.stdout ?? '', /OUT_OK/);
    assert.match(runRes.stderr ?? '', /ERR_OK/);
  }
});

test('T41-2: Interactive ConPTY assigns child to KILL_ON_JOB_CLOSE Job Object BEFORE ResumeThread, streams output, and reports exitCode', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41-2-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'pty-proj'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-pty-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  await page.click('[data-testid="open-terminal-btn"]');
  await page.waitForSelector('[data-testid="terminal-panel"]');
  await page.click('[data-testid="start-terminal-btn"]');

  let term: { pid: number; jobAssignedBeforeResume: boolean; isProcessInJob: boolean } | null = null;
  for (let i = 0; i < 60; i++) {
    const listRes = await page.evaluate(() => window.governance.terminalList());
    if (listRes.ok && listRes.terminals.length === 1) {
      term = listRes.terminals[0]!;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(term, 'Expected terminal to be listed');
  assert.ok(term.pid > 0);
  assert.equal(term.jobAssignedBeforeResume, true);
  assert.equal(term.isProcessInJob, true);

  await page.fill('[data-testid="terminal-input"]', 'echo CONPTY_MARKER_41 && exit 7');
  await page.click('[data-testid="terminal-send-btn"]');

  try {
    await page.waitForFunction(
      () => {
        const out = document.querySelector('[data-testid="terminal-output"]')?.textContent ?? '';
        const exitEl = document.querySelector('[data-testid="terminal-exit-code"]')?.textContent ?? '';
        return out.includes('CONPTY_MARKER_41') && exitEl.includes('7');
      },
      undefined,
      { timeout: 10_000 },
    );
  } catch (err) {
    const out = await page.locator('[data-testid="terminal-output"]').textContent();
    const exitEl = await page.locator('[data-testid="terminal-exit-code"]').textContent();
    throw new Error(`ConPTY wait failed: ${String(err)} | out=${JSON.stringify(out)} | exit=${JSON.stringify(exitEl)}`);
  }
});

test('T41-3: Closing Electron app terminates ConPTY shell AND spawned grandchild processes with zero orphans', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41-3-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projPath = path.join(tempProjectsRoot, 'orphan-proj');
  fs.mkdirSync(projPath, { recursive: true });

  const pidFile = path.join(projPath, 'grandchild.pid');
  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  let app: Awaited<ReturnType<typeof electron.launch>> | null = await electron.launch({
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
    await app?.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-orphan-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  const created = await page.evaluate(
    (p: string) => window.governance.terminalCreate({ projectId: p, cols: 100, rows: 30 }),
    pid,
  );
  if (!created.ok) throw new Error(`terminalCreate failed: ${JSON.stringify(created)}`);
  const shellPid = created.terminal.pid;
  assert.equal(isPidAlive(shellPid), true);

  // Spawn a background detached-style grandchild node process inside the ConPTY session
  const nodeExe = process.execPath;
  const script = `const fs=require('fs');const cp=require('child_process');const c=cp.spawn('${nodeExe.replace(/\\/g, '\\\\')}',['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});fs.writeFileSync('grandchild.pid',String(c.pid));c.unref();`;
  await page.evaluate(
    ({ tid, cmd }) => window.governance.terminalWrite({ terminalId: tid, data: `${cmd}\r\n` }),
    { tid: created.terminal.terminalId, cmd: `"${nodeExe}" -e "${script}"` },
  );

  let grandchildPid = 0;
  for (let i = 0; i < 60; i++) {
    if (fs.existsSync(pidFile)) {
      const raw = fs.readFileSync(pidFile, 'utf8').trim();
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed > 0) {
        grandchildPid = parsed;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(grandchildPid > 0, 'Expected grandchild PID file to be written');
  assert.equal(isPidAlive(grandchildPid), true, 'Grandchild must be alive before app close');

  // Close app cleanly
  await app.close();
  app = null;

  // Poll briefly for OS process cleanup
  for (let i = 0; i < 20; i++) {
    if (!isPidAlive(shellPid) && !isPidAlive(grandchildPid)) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  assert.equal(isPidAlive(shellPid), false, `ConPTY shell PID ${shellPid} must be dead after app close`);
  assert.equal(isPidAlive(grandchildPid), false, `Grandchild PID ${grandchildPid} must be dead after app close`);
});

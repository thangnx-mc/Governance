import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '../../../packages/core/src/audit-evidence.ts';
import { runSafeGitAsync, runSafeGitSync } from '../../../packages/mcp-server/src/safe-git.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function compileDecoyExecutable(outExePath: string, markerFileName: string): void {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const psExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const csSource = `
using System;
using System.IO;
public class Program {
  public static int Main(string[] args) {
    string marker = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "${markerFileName}");
    File.WriteAllText(marker, "EXECUTED_DECOY");
    return 99;
  }
}`;
  const csPath = `${outExePath}.cs`;
  fs.writeFileSync(csPath, csSource, 'utf8');
  try {
    execFileSync(
      psExe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -Path '${csPath.replace(/'/g, "''")}' -OutputAssembly '${outExePath.replace(/'/g, "''")}' -OutputType ConsoleApplication`,
      ],
      { windowsHide: true, encoding: 'utf8' },
    );
  } finally {
    fs.rmSync(csPath, { force: true });
  }
}

function initGitRepoWithTrackedChange(repoDir: string): void {
  execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'initial\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'initial\nmodified-line\n', 'utf8');
}

test('T41R-1 & 2: Decoy powershell.exe, cmd.exe, git.exe, taskkill.exe in project root are never executed; NoDefaultCurrentDirectoryInExePath=1 is set', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41r-decoy-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projDir = path.join(tempProjectsRoot, 'decoy-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepoWithTrackedChange(projDir);

  const decoys = [
    { exe: 'powershell.exe', marker: 'pwned-powershell.txt' },
    { exe: 'cmd.exe', marker: 'pwned-cmd.txt' },
    { exe: 'git.exe', marker: 'pwned-git.txt' },
    { exe: 'taskkill.exe', marker: 'pwned-taskkill.txt' },
  ];
  for (const d of decoys) {
    compileDecoyExecutable(path.join(projDir, d.exe), d.marker);
  }

  // Sanity-check that running the decoy directly WOULD create the marker file, then clean it.
  let decoyExit = 0;
  try {
    execFileSync(path.join(projDir, 'cmd.exe'), [], { cwd: projDir, windowsHide: true });
  } catch (err) {
    decoyExit = (err as { status?: number }).status ?? 0;
  }
  assert.equal(decoyExit, 99);
  assert.equal(fs.existsSync(path.join(projDir, 'pwned-cmd.txt')), true);
  fs.rmSync(path.join(projDir, 'pwned-cmd.txt'), { force: true });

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
  await page.waitForSelector('[data-testid="project-branch-decoy-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  // 1. Open ConPTY terminal, check NoDefaultCurrentDirectoryInExePath=1, then close
  await page.click('[data-testid="open-terminal-btn"]');
  await page.waitForSelector('[data-testid="terminal-panel"]', { timeout: 15_000 });
  await page.click('[data-testid="start-terminal-btn"]');

  let term: { terminalId: string; pid: number } | null = null;
  for (let i = 0; i < 60; i++) {
    const listRes = await page.evaluate(() => window.governance.terminalList());
    if (listRes.ok && listRes.terminals.length === 1) {
      term = listRes.terminals[0]!;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(term, 'Expected ConPTY terminal to start');

  await page.fill('[data-testid="terminal-input"]', 'echo NODEF=%NoDefaultCurrentDirectoryInExePath% && echo OK_T41R');
  await page.click('[data-testid="terminal-send-btn"]');

  const deadline = Date.now() + 15_000;
  let termOut = '';
  while (Date.now() < deadline) {
    termOut = (await page.textContent('[data-testid="terminal-output"]')) ?? '';
    if (termOut.includes('NODEF=1') && termOut.includes('OK_T41R')) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.match(termOut, /NODEF=1/);
  assert.match(termOut, /OK_T41R/);

  const closeRes = await page.evaluate(
    (id: string) => window.governance.terminalClose({ terminalId: id }),
    term.terminalId,
  );
  assert.equal(closeRes.ok, true);

  // 2. Desktop getProjectDiff (runs safe-git in projDir containing git.exe decoy)
  const diffRes = await page.evaluate((p: string) => window.governance.getProjectDiff({ projectId: p }), pid);
  assert.equal(diffRes.ok, true);
  if (diffRes.ok) {
    assert.match(diffRes.diffText, /modified-line/);
  }

  // 3. MCP safe-git (used by inspect_git_state) in projDir containing git.exe decoy
  const mcpStatus = runSafeGitSync(projDir, ['status', '--short']);
  assert.match(mcpStatus, /README\.md/);
  const mcpHead = (await runSafeGitAsync(projDir, ['rev-parse', 'HEAD'])).trim();
  assert.match(mcpHead, /^[0-9a-f]{40}$/i);

  // 4. Assert NO decoy marker file was created
  for (const d of decoys) {
    assert.equal(
      fs.existsSync(path.join(projDir, d.marker)),
      false,
      `Decoy ${d.exe} was executed! Found ${d.marker}`,
    );
  }
});

test('T41R-3 & 4: Kill Switch blocks terminal-create and terminal-write; audit records open, close, and denied events', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41r-audit-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'audit-proj'), { recursive: true });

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

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-audit-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  // 1. Cancel dialog -> TERMINAL_DENIED (OWNER_DIALOG_CANCELLED)
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const cancelledRes = await page.evaluate(
    (p: string) => window.governance.terminalCreate({ projectId: p, cols: 80, rows: 24 }),
    pid,
  );
  assert.equal(cancelledRes.ok, false);
  if (!cancelledRes.ok) {
    assert.equal(cancelledRes.code, 'OWNER_DIALOG_CANCELLED');
  }

  // 2. Approve dialog -> TERMINAL_OPENED, then close -> TERMINAL_CLOSED
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const created = await page.evaluate(
    (p: string) => window.governance.terminalCreate({ projectId: p, cols: 80, rows: 24 }),
    pid,
  );
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error('expected terminal');
  const termId = created.terminal.terminalId;

  const closed = await page.evaluate((id: string) => window.governance.terminalClose({ terminalId: id }), termId);
  assert.equal(closed.ok, true);

  // 3. Activate Kill Switch -> terminalCreate and terminalWrite must both fail with KILL_SWITCH_ACTIVE
  const ks = await page.evaluate(() => window.governance.gatewayActivateKillSwitch({ reason: 'T41R_TEST' }));
  assert.equal(ks.ok, true);

  const deniedCreate = await page.evaluate(
    (p: string) => window.governance.terminalCreate({ projectId: p, cols: 80, rows: 24 }),
    pid,
  );
  assert.equal(deniedCreate.ok, false);
  if (!deniedCreate.ok) {
    assert.equal(deniedCreate.code, 'KILL_SWITCH_ACTIVE');
  }

  const deniedWrite = await page.evaluate(
    (id: string) => window.governance.terminalWrite({ terminalId: id, data: 'echo should_fail\r\n' }),
    termId,
  );
  assert.equal(deniedWrite.ok, false);
  if (!deniedWrite.ok) {
    assert.equal(deniedWrite.code, 'KILL_SWITCH_ACTIVE');
  }

  // 4. Verify audit log entries and hash chain
  const auditStore = new AuditAndEvidenceStore(tempDataDir);
  const chain = auditStore.verifyAuditChain();
  assert.equal(chain.valid, true);
  const events = auditStore.readAuditEvents();

  assert.ok(
    events.some((e) => e.eventType === 'TERMINAL_OPENED' && e.decision === 'ALLOW'),
    'Expected TERMINAL_OPENED audit event',
  );
  assert.ok(
    events.some((e) => e.eventType === 'TERMINAL_CLOSED' && e.decision === 'ALLOW'),
    'Expected TERMINAL_CLOSED audit event',
  );
  assert.ok(
    events.some((e) => e.eventType === 'TERMINAL_DENIED' && e.decision === 'DENY' && e.outcome === 'OWNER_DIALOG_CANCELLED'),
    'Expected TERMINAL_DENIED (OWNER_DIALOG_CANCELLED) audit event',
  );
  assert.ok(
    events.some((e) => e.eventType === 'TERMINAL_DENIED' && e.decision === 'DENY' && e.outcome === 'KILL_SWITCH_ACTIVE'),
    'Expected TERMINAL_DENIED (KILL_SWITCH_ACTIVE) audit event',
  );
});

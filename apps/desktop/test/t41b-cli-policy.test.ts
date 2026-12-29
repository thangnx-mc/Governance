import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '../../../packages/core/src/audit-evidence.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function compileFakeAgyExe(dir: string, markerPath: string): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const psExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const outExe = path.join(dir, 'fake-agy.exe');
  const csPath = path.join(dir, 'fake-agy.cs');
  const escapedMarker = markerPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const csSource = `
using System;
using System.IO;
public class Program {
  public static int Main(string[] args) {
    File.WriteAllText("${escapedMarker}", "INVOKED");
    Console.WriteLine("{\\"event\\":\\"init\\",\\"init\\":{\\"cwd\\":\\".\\",\\"tools\\":[],\\"permission_mode\\":\\"request-review\\"}}");
    Console.WriteLine("{\\"event\\":\\"step_update\\",\\"step_update\\":{\\"step_type\\":\\"agent_response\\",\\"state\\":\\"DONE\\",\\"text_delta\\":\\"PLAN_ONLY_OK\\"}}");
    Console.WriteLine("{\\"event\\":\\"result\\",\\"result\\":{\\"status\\":\\"SUCCESS\\",\\"response\\":\\"PLAN_ONLY_OK\\",\\"denied_actions\\":[]}}");
    return 0;
  }
}`;
  fs.writeFileSync(csPath, csSource, 'utf8');
  try {
    execFileSync(
      psExe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -Path '${csPath.replace(/'/g, "''")}' -OutputAssembly '${outExe.replace(/'/g, "''")}' -OutputType ConsoleApplication`,
      ],
      { windowsHide: true, encoding: 'utf8' },
    );
  } finally {
    fs.rmSync(csPath, { force: true });
  }
  return outExe;
}

test('T41B-1 & 2: CLI agent turn requires per-turn native approval with explicit non-sandbox warning and records audit', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t41b-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const binDir = path.join(tempRoot, 'bin');
  fs.mkdirSync(path.join(tempProjectsRoot, 'cli-proj'), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const markerPath = path.join(tempRoot, 'agy-invoked.txt');
  const fakeAgy = compileFakeAgyExe(binDir, markerPath);

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_AGY_BIN: fakeAgy,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-cli-proj"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'T41B', role: 'ORCHESTRATOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  // 1. Cancel dialog -> must reject with OWNER_DIALOG_CANCELLED, display non-sandbox warning, never invoke CLI
  await app.evaluate(({ dialog }) => {
    (globalThis as Record<string, unknown>).__t41bDialogs = [];
    dialog.showMessageBox = (async (winOrOpts: unknown, maybeOpts?: unknown) => {
      const opts = (maybeOpts ?? winOrOpts) as { title?: string; message?: string; detail?: string };
      ((globalThis as Record<string, unknown>).__t41bDialogs as unknown[]).push({
        title: opts.title ?? '',
        message: opts.message ?? '',
        detail: opts.detail ?? '',
      });
      return { response: 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });

  const deniedRes = await page.evaluate(
    ({ s }) =>
      window.governance.sendChatMessage({
        sessionId: s,
        prompt: 'Analyze repo',
        providerId: 'antigravity-cli',
      }),
    { s: sid },
  );
  assert.equal(deniedRes.ok, false);
  if (!deniedRes.ok) {
    assert.equal(deniedRes.code, 'OWNER_DIALOG_CANCELLED');
  }
  assert.equal(fs.existsSync(markerPath), false, 'CLI must not be invoked when Owner cancels dialog');

  const dialogs = await app.evaluate(() => (globalThis as Record<string, unknown>).__t41bDialogs as Array<{ title?: string; message?: string; detail?: string }>);
  assert.equal(dialogs.length, 1);
  const fullDialogText = `${dialogs[0]?.title ?? ''} ${dialogs[0]?.message ?? ''} ${dialogs[0]?.detail ?? ''}`;
  assert.match(fullDialogText, /worktree/i);
  assert.match(fullDialogText, /NOT a security sandbox/i);

  // 2. Approve dialog -> CLI runs and audit records both DENIED and APPROVED
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const okRes = await page.evaluate(
    ({ s }) =>
      window.governance.sendChatMessage({
        sessionId: s,
        prompt: 'Analyze repo approved',
        providerId: 'antigravity-cli',
      }),
    { s: sid },
  );
  assert.equal(okRes.ok, true);

  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(markerPath)) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.existsSync(markerPath), true, 'CLI should run after Owner approves dialog');

  const auditStore = new AuditAndEvidenceStore(tempDataDir);
  const chain = auditStore.verifyAuditChain();
  assert.equal(chain.valid, true);
  const events = auditStore.readAuditEvents();
  assert.ok(
    events.some((e) => e.eventType === 'CLI_AGENT_TURN_DENIED' && e.decision === 'DENY'),
    'Expected CLI_AGENT_TURN_DENIED audit event',
  );
  assert.ok(
    events.some((e) => e.eventType === 'CLI_AGENT_TURN_APPROVED' && e.decision === 'ALLOW'),
    'Expected CLI_AGENT_TURN_APPROVED audit event',
  );
});

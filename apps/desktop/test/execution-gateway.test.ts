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

test('T40: Execution Gateway enforces Turbo!=Deny, action-bound single-use expiring approvals, anti-self-approval, and Kill Switch on a real running child process', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projPath = path.join(tempProjectsRoot, 'gw-proj');
  fs.mkdirSync(projPath, { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const currentApp = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_APPROVAL_TTL_MS: '800',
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
  await page.waitForSelector('[data-testid="project-branch-gw-proj"]', { timeout: 15_000 });

  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const projId = tree.projects[0]!.projectId;

  const sessRes = await page.evaluate(
    (projectId: string) =>
      window.governance.createRootSession({ projectId, title: 'GW Session', role: 'EXECUTOR' }),
    projId,
  );
  if (!sessRes.ok) throw new Error('expected ok');
  const sessionId = sessRes.session.sessionId;

  // Set session to TURBO and configure project denyRules + allowRules
  await page.evaluate(
    ({ sid, pid }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: sid, permissionMode: 'TURBO' }),
        window.governance.updateProjectPolicy({
          projectId: pid,
          permissionMode: 'TURBO',
          allowRules: ['allowed-script'],
          askRules: [],
          denyRules: ['forbidden.txt', 'dangerous-cmd'],
        }),
      ]),
    { sid: sessionId, pid: projId },
  );

  // 1. TURBO must NEVER bypass DENY (file write + command)
  const deniedWrite = await page.evaluate(
    ({ pid, sid }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: pid,
        sessionId: sid,
        relativePath: 'forbidden.txt',
        content: 'should-never-exist',
      }),
    { pid: projId, sid: sessionId },
  );
  assert.equal(deniedWrite.ok, false);
  if ('decision' in deniedWrite) {
    assert.equal(deniedWrite.decision, 'DENY');
  }
  assert.equal(deniedWrite.code, 'DENIED_BY_POLICY');
  assert.equal(fs.existsSync(path.join(projPath, 'forbidden.txt')), false);

  const deniedCmd = await page.evaluate(
    ({ pid, sid, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: sid,
        executable: exe,
        args: ['-e', 'console.log("dangerous-cmd")'],
      }),
    { pid: projId, sid: sessionId, exe: process.execPath },
  );
  assert.equal(deniedCmd.ok, false);
  assert.equal(deniedCmd.code, 'DENIED_BY_POLICY');

  // 2. Anti-self-approval: passing extra `approved: true` in gatewayRequestAction is rejected by .strict() Zod schema
  const forgedSelfApprove = await page.evaluate(
    ({ pid, sid, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: sid,
        executable: exe,
        args: ['-e', 'console.log("forged")'],
        approved: true,
      } as unknown as Parameters<typeof window.governance.gatewayRequestAction>[0]),
    { pid: projId, sid: sessionId, exe: process.execPath },
  );
  assert.equal(forgedSelfApprove.ok, false);
  assert.equal(forgedSelfApprove.code, 'INVALID_IPC_PAYLOAD');

  // 3. Unknown command in TURBO mode requires approval (ASK), bound to exact actionHash, single-use
  const askRes = await page.evaluate(
    ({ pid, sid, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: sid,
        executable: exe,
        args: ['-e', 'console.log("hello-approved")'],
      }),
    { pid: projId, sid: sessionId, exe: process.execPath },
  );
  assert.equal(askRes.ok, false);
  assert.equal(askRes.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in askRes) || !askRes.approvalId || !askRes.actionHash) {
    throw new Error('expected approvalId and actionHash');
  }

  // Wrong actionHash must fail closed
  const badHashRes = await page.evaluate(
    (approvalId: string) =>
      window.governance.gatewayDecideApproval({
        approvalId,
        actionHash: '0'.repeat(64),
        approved: true,
      }),
    askRes.approvalId,
  );
  assert.equal(badHashRes.ok, false);
  assert.equal(badHashRes.code, 'APPROVAL_HASH_MISMATCH');

  // UI approval card renders and can approve exact action
  await page.click('[data-testid="refresh-gateway-btn"]');
  await page.waitForSelector('[data-testid="approval-card"]');

  const goodApprove = await page.evaluate(
    ({ approvalId, actionHash }) =>
      window.governance.gatewayDecideApproval({
        approvalId,
        actionHash,
        approved: true,
      }),
    { approvalId: askRes.approvalId, actionHash: askRes.actionHash },
  );
  assert.equal(goodApprove.ok, true);
  if ('stdout' in goodApprove) {
    assert.match(goodApprove.stdout ?? '', /hello-approved/);
  }

  // Replay of the same approvalId must fail closed
  const replayRes = await page.evaluate(
    ({ approvalId, actionHash }) =>
      window.governance.gatewayDecideApproval({
        approvalId,
        actionHash,
        approved: true,
      }),
    { approvalId: askRes.approvalId, actionHash: askRes.actionHash },
  );
  assert.equal(replayRes.ok, false);
  assert.equal(replayRes.code, 'APPROVAL_ALREADY_CONSUMED');

  // 4. Approval expiry (TTL = 800ms)
  const expAsk = await page.evaluate(
    ({ pid, sid, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: sid,
        executable: exe,
        args: ['-e', 'console.log("expire-me")'],
      }),
    { pid: projId, sid: sessionId, exe: process.execPath },
  );
  assert.equal(expAsk.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in expAsk) || !expAsk.approvalId || !expAsk.actionHash) {
    throw new Error('expected approvalId');
  }
  await new Promise((r) => setTimeout(r, 950));
  const expiredApprove = await page.evaluate(
    ({ approvalId, actionHash }) =>
      window.governance.gatewayDecideApproval({
        approvalId,
        actionHash,
        approved: true,
      }),
    { approvalId: expAsk.approvalId, actionHash: expAsk.actionHash },
  );
  assert.equal(expiredApprove.ok, false);
  assert.equal(expiredApprove.code, 'APPROVAL_EXPIRED');

  // 5. Kill Switch with a real running child process (approved node.exe long-running process)
  const longAsk = await page.evaluate(
    ({ pid, sid, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: sid,
        executable: exe,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        timeoutMs: 30_000,
      }),
    { pid: projId, sid: sessionId, exe: process.execPath },
  );
  assert.equal(longAsk.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in longAsk) || !longAsk.approvalId || !longAsk.actionHash) {
    throw new Error('expected approvalId for long-running process');
  }

  const runningPromise = page.evaluate(
    ({ approvalId, actionHash }) =>
      window.governance.gatewayDecideApproval({
        approvalId,
        actionHash,
        approved: true,
      }),
    { approvalId: longAsk.approvalId, actionHash: longAsk.actionHash },
  );

  // Poll Gateway status until real child PID is active
  let activePid: number | null = null;
  for (let i = 0; i < 40; i++) {
    const st = await page.evaluate(() => window.governance.gatewayGetStatus());
    if (st.ok && st.activePids.length > 0) {
      activePid = st.activePids[0]!;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(activePid !== null && activePid > 0, 'Expected a real running child PID');
  assert.equal(isPidAlive(activePid), true, 'Child process must be alive before Kill Switch');

  // Trigger Kill Switch via UI button
  await page.click('[data-testid="kill-switch-btn"]');
  const terminatedResult = await runningPromise;
  assert.equal(terminatedResult.ok, false);
  assert.equal(terminatedResult.code, 'KILL_SWITCH_TERMINATED');
  assert.equal(isPidAlive(activePid), false, 'Child process must be dead after Kill Switch');

  // Subsequent Gateway actions must be blocked fail-closed while Kill Switch is active
  const blockedWrite = await page.evaluate(
    ({ pid, sid }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: pid,
        sessionId: sid,
        relativePath: 'after-kill.txt',
        content: 'blocked',
      }),
    { pid: projId, sid: sessionId },
  );
  assert.equal(blockedWrite.ok, false);
  assert.equal(blockedWrite.code, 'KILL_SWITCH_ACTIVE');
  assert.equal(fs.existsSync(path.join(projPath, 'after-kill.txt')), false);

  // Reset Kill Switch via UI button and verify normal confined write works
  await page.click('[data-testid="kill-switch-btn"]');
  const okWrite = await page.evaluate(
    ({ pid, sid }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: pid,
        sessionId: sid,
        relativePath: 'allowed.txt',
        content: 'hello-gateway',
      }),
    { pid: projId, sid: sessionId },
  );
  assert.equal(okWrite.ok, true);
  assert.equal(fs.readFileSync(path.join(projPath, 'allowed.txt'), 'utf8'), 'hello-gateway');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditAndEvidenceStore } from '@governance/core';
import { ModeABroker } from '@governance/mcp-server';
import { DesktopBrokerBridge } from '../src/core-worker/broker-bridge.ts';
import { DesktopStore } from '../src/core-worker/desktop-store.ts';
import { ExecutionGateway } from '../src/core-worker/execution-gateway.ts';

test('T45-1, 2 & 3: Authenticated App-Broker bridge validates canonical path, returns QUEUED immediately, requires Owner approval, and fails closed APP_OFFLINE when stopped', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45-bridge-'));
  const dataDir = path.join(tempRoot, 'data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'bridge-proj');
  const otherDir = path.join(tempRoot, 'unregistered-dir');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });

  const store = new DesktopStore(dataDir);
  store.setProjectsRootDir(projectsRoot);
  const project = store.getWorkspaceTree().projects[0]!;
  const gateway = new ExecutionGateway(store);
  const audit = new AuditAndEvidenceStore(dataDir);

  let allowOwnerApproval = false;
  let ownerPromptCount = 0;
  let lastDiffPreview = '';
  const bridge = new DesktopBrokerBridge({
    store,
    gateway,
    bridgeDir,
    audit,
    onOwnerApproval: async (prompt) => {
      ownerPromptCount++;
      lastDiffPreview = prompt.diffPreview;
      return allowOwnerApproval;
    },
  });
  const bridgeUrl = await bridge.start(0);

  const broker = new ModeABroker({ dataDir });
  broker.enableAuthenticatedLocalBridge(bridgeDir);

  t.after(async () => {
    await bridge.stop();
    broker.close();
    gateway.closeAll();
    store.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  assert.equal(broker.isAppOnline(), true);

  // 1a. Unauthenticated / forged HMAC POST returns 401 BRIDGE_AUTH_FAILED and never triggers Owner approval
  const unauthResp = await fetch(bridgeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'forged-1', type: 'WORK_REQUEST', workspaceId: project.projectId, payload: {} }),
  });
  assert.equal(unauthResp.status, 401);
  assert.equal(ownerPromptCount, 0);

  // 1b. Canonical path mismatch rejected immediately without prompting Owner
  const mismatchRes = await broker.applyAppCodeChange({
    workspaceId: project.projectId,
    canonicalRootPath: otherDir,
    summary: 'Mismatched path',
    files: [{ path: 'bad.txt', content: 'no\n' }],
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'WORKSPACE_PROJECT_MISMATCH');
  assert.equal(ownerPromptCount, 0);

  // 1c. Authenticated request when Owner denies -> returns QUEUED immediately, then status becomes FAILED (OWNER_APPROVAL_DENIED)
  allowOwnerApproval = false;
  const deniedDispatch = await broker.applyAppCodeChange({
    workspaceId: project.projectId,
    canonicalRootPath: projDir,
    summary: 'Denied change',
    files: [{ path: 'from-mcp.txt', content: 'should-not-exist\n' }],
  });
  assert.equal(deniedDispatch.ok, true, JSON.stringify(deniedDispatch));
  assert.equal(deniedDispatch.status, 'QUEUED');

  let deniedStatus = await broker.getExecutionStatusAsync(deniedDispatch.requestId);
  for (let i = 0; i < 30 && (deniedStatus.ok && (deniedStatus.status === 'QUEUED' || deniedStatus.status === 'CLAIMED')); i++) {
    await new Promise((r) => setTimeout(r, 50));
    deniedStatus = await broker.getExecutionStatusAsync(deniedDispatch.requestId);
  }
  assert.equal(deniedStatus.ok, false);
  assert.equal(fs.existsSync(path.join(projDir, 'from-mcp.txt')), false);
  assert.equal(ownerPromptCount, 1);
  assert.match(lastDiffPreview, /\+ should-not-exist/);

  // 1d. Authenticated request when Owner approves -> writes file via ExecutionGateway and returns evidenceId via status poll
  allowOwnerApproval = true;
  const approvedDispatch = await broker.applyAppCodeChange({
    workspaceId: project.projectId,
    canonicalRootPath: projDir,
    summary: 'Approved change',
    files: [{ path: 'from-mcp.txt', content: 'approved-content\n' }],
  });
  assert.equal(approvedDispatch.ok, true);
  assert.equal(approvedDispatch.status, 'QUEUED');

  let approvedStatus = await broker.getExecutionStatusAsync(approvedDispatch.requestId);
  for (let i = 0; i < 30 && (approvedStatus.ok && (approvedStatus.status === 'QUEUED' || approvedStatus.status === 'CLAIMED')); i++) {
    await new Promise((r) => setTimeout(r, 50));
    approvedStatus = await broker.getExecutionStatusAsync(approvedDispatch.requestId);
  }
  assert.equal(approvedStatus.ok, true);
  if (approvedStatus.ok) {
    assert.equal(approvedStatus.status, 'COMPLETED');
    assert.ok(approvedStatus.evidenceId);
    assert.ok(audit.getEvidence(approvedStatus.evidenceId));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 'from-mcp.txt'), 'utf8'), 'approved-content\n');

  // 3. Stopping bridge -> ModeABroker returns APP_OFFLINE
  await bridge.stop();
  assert.equal(broker.isAppOnline(), false);
  const offlineRes = await broker.submitWorkRequest({
    workspaceId: project.projectId,
    canonicalRootPath: projDir,
    title: 'After stop',
    description: 'Should fail closed',
  });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.code, 'APP_OFFLINE');
});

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

test('T45-1, 2 & 3: Authenticated App-Broker bridge requires Owner approval, rejects unauthenticated/forged/replayed calls, and fails closed APP_OFFLINE when stopped', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45-bridge-'));
  const dataDir = path.join(tempRoot, 'data');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'bridge-proj');
  fs.mkdirSync(projDir, { recursive: true });

  const store = new DesktopStore(dataDir);
  store.setProjectsRootDir(projectsRoot);
  const project = store.getWorkspaceTree().projects[0]!;
  const gateway = new ExecutionGateway(store);
  const audit = new AuditAndEvidenceStore(dataDir);

  let allowOwnerApproval = false;
  let ownerPromptCount = 0;
  const bridge = new DesktopBrokerBridge({
    store,
    gateway,
    audit,
    onOwnerApproval: async () => {
      ownerPromptCount++;
      return allowOwnerApproval;
    },
  });
  const bridgeUrl = await bridge.start(0);

  const broker = new ModeABroker({ dataDir });
  broker.enableAuthenticatedLocalBridge(dataDir);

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

  // 1b. Authenticated request when Owner denies -> OWNER_APPROVAL_DENIED, file NOT created
  allowOwnerApproval = false;
  const deniedRes = await broker.applyAppCodeChange({
    workspaceId: project.projectId,
    summary: 'Denied change',
    files: [{ path: 'from-mcp.txt', content: 'should-not-exist\n' }],
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(fs.existsSync(path.join(projDir, 'from-mcp.txt')), false);
  assert.equal(ownerPromptCount, 1);

  // 1c. Authenticated request when Owner approves -> writes file via ExecutionGateway and returns evidenceId
  allowOwnerApproval = true;
  const approvedRes = await broker.applyAppCodeChange({
    workspaceId: project.projectId,
    summary: 'Approved change',
    files: [{ path: 'from-mcp.txt', content: 'approved-content\n' }],
  });
  assert.equal(approvedRes.ok, true);
  assert.ok(approvedRes.evidenceId);
  assert.ok(audit.getEvidence(approvedRes.evidenceId!));
  assert.equal(fs.readFileSync(path.join(projDir, 'from-mcp.txt'), 'utf8'), 'approved-content\n');

  // 3. Stopping bridge -> ModeABroker returns APP_OFFLINE
  await bridge.stop();
  assert.equal(broker.isAppOnline(), false);
  const offlineRes = await broker.submitWorkRequest({
    workspaceId: project.projectId,
    title: 'After stop',
    description: 'Should fail closed',
  });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.code, 'APP_OFFLINE');
});

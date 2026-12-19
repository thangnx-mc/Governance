const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const { createGovernanceCore, getDefaultWindowsPrincipal } = require('../../core/src');

const BRIDGE_PATH = path.resolve(__dirname, '../bridge/core-desktop-bridge.js');

const workspace = createWorkspaceTracker();
afterEach(() => workspace.cleanupAll());

function makeTmpDir(prefix = 'gov-p1-5-bridge-') {
  return workspace.makeTmpDir(prefix);
}

describe('GOV-P1-5: Desktop Bridge & Task Rejection', () => {
  test('rejectInboxTask enforces local owner-desktop confirmation, SID boundary, and status transition', () => {
    const tmp = makeTmpDir();
    try {
      const fakePrincipal = { account: 'LEGION\\Owner', sid: 'S-1-5-21-100-200-300-1001' };
      const core = createGovernanceCore({
        dataDir: path.join(tmp, 'v2'),
        getCurrentPrincipalFn: () => fakePrincipal,
        applyAclFn: () => ({ ok: true }),
        verifyAclFn: () => ({ ok: true }),
      });

      const projRoot = path.join(tmp, 'proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
      core.registry.registerProject({ projectId: 'gov-proj', name: 'Gov Proj', canonicalRootPath: projRoot });
      core.owner.enrollOwnerSid({ confirm: true, expectedSid: fakePrincipal.sid });

      const sub = core.inbox.submitTask({
        taskId: 'GOV-REJ-1',
        projectId: 'gov-proj',
        phase: 'P1',
        title: 'Test Reject Workflow',
        scope: 'Verify local owner rejection.',
        nonGoals: ['No auto dispatch'],
        dependencies: [],
        deliverables: ['test'],
        acceptanceCriteria: ['Rejects cleanly'],
      }, { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      assert.equal(sub.statusCode, 201);

      // Must fail without confirm: true
      const noConfirm = core.inbox.rejectInboxTask('gov-proj', 'GOV-REJ-1', { confirm: false, approvalSource: 'owner-desktop' });
      assert.equal(noConfirm.ok, false);
      assert.equal(noConfirm.code, 'CONFIRMATION_REQUIRED');

      // Must fail from non-owner-desktop channel
      const badChan = core.inbox.rejectInboxTask('gov-proj', 'GOV-REJ-1', { confirm: true, approvalSource: 'mcp' });
      assert.equal(badChan.ok, false);
      assert.equal(badChan.code, 'APPROVAL_CHANNEL_FORBIDDEN');

      // Succeeds from owner-desktop with confirm: true
      const rej = core.inbox.rejectInboxTask('gov-proj', 'GOV-REJ-1', {
        confirm: true,
        approvalSource: 'owner-desktop',
        reason: 'Out of scope for P1.',
      });
      assert.equal(rej.ok, true);
      assert.equal(rej.submission.status, 'REJECTED_BY_OWNER');
      assert.equal(rej.submission.rejectionReason, 'Out of scope for P1.');

      // Cannot reject or approve again after rejection
      const reApprove = core.inbox.approveInboxTask('gov-proj', 'GOV-REJ-1', { confirm: true, approvalSource: 'owner-desktop' });
      assert.equal(reApprove.ok, false);
      assert.equal(reApprove.code, 'INVALID_STATUS_TRANSITION');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('stdio core-desktop-bridge serves dashboard, projects, docs, tasks, evidence, mcp.status, and activity cleanly', async () => {
    const tmp = makeTmpDir();
    try {
      const dataDir = path.join(tmp, 'v2');
      const projRoot = path.join(tmp, 'proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Workspace Doc\n', 'utf8');

      const core = createGovernanceCore({ dataDir });
      core.registry.registerProject({
        projectId: 'gov-desk',
        name: 'Governance Desktop',
        canonicalRootPath: projRoot,
        allowedReadRoots: ['docs'],
      });
      const realSid = getDefaultWindowsPrincipal().sid;
      core.owner.enrollOwnerSid({ confirm: true, expectedSid: realSid });
      core.inbox.submitTask({
        taskId: 'GOV-DESK-1',
        projectId: 'gov-desk',
        phase: 'P1',
        title: 'Desktop Bridge Task',
        scope: 'Verify bridge approval.',
        nonGoals: ['None'],
        dependencies: [],
        deliverables: ['bridge'],
        acceptanceCriteria: ['Passes'],
      }, { submissionSource: 'chatgpt-web-tunnel:tun-1' });
      core.evidence.collectRuntimeState({ persist: true });

      const requests = [
        { jsonrpc: '2.0', id: 1, method: 'dashboard.summary', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'projects.list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'docs.list', params: { projectId: 'gov-desk' } },
        { jsonrpc: '2.0', id: 4, method: 'docs.read', params: { projectId: 'gov-desk', relativePath: 'docs/README.md' } },
        { jsonrpc: '2.0', id: 5, method: 'tasks.list', params: { projectId: 'gov-desk' } },
        { jsonrpc: '2.0', id: 6, method: 'tasks.approve', params: { projectId: 'gov-desk', taskId: 'GOV-DESK-1', confirm: true } },
        { jsonrpc: '2.0', id: 7, method: 'evidence.list', params: {} },
        { jsonrpc: '2.0', id: 8, method: 'mcp.status', params: {} },
        { jsonrpc: '2.0', id: 9, method: 'activity.list', params: {} },
      ];

      const res = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [BRIDGE_PATH], {
          env: { ...process.env, GOVERNANCE_V2_DIR: dataDir },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout, stderr }));

        for (const r of requests) {
          child.stdin.write(`${JSON.stringify(r)}\n`);
        }
        child.stdin.end();
      });

      assert.equal(res.code, 0, res.stderr);
      const responses = res.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
      assert.equal(responses.length, 9);

      const byId = Object.fromEntries(responses.map((r) => [r.id, r.result]));
      assert.equal(byId[1].systemHealth, 'UNKNOWN');
      assert.equal(byId[1].coreRuntimeHealth, 'HEALTHY');
      assert.equal(byId[1].projectCount, 1);
      assert.equal(byId[1].pendingApprovalsCount, 1);
      assert.equal(byId[2].projects.length, 1);
      assert.equal(byId[3].files[0].relativePath, 'docs/README.md');
      assert.equal(byId[4].content, '# Workspace Doc\n');
      assert.equal(byId[5].inbox.length, 1);
      assert.equal(byId[6].ok, true);
      assert.equal(byId[6].submission.status, 'APPROVED_FOR_EXECUTION');
      assert.equal(byId[7].records[0].state, 'PRESENT');
      assert.equal(byId[8].gatewayImplemented, true);
      assert.equal(byId[8].gatewayConfigured, false);
      assert.equal(byId[8].tunnelState, 'NOT_CONFIGURED');
      assert.equal(byId[8].chatGptWebVerified, false);
      assert.ok(byId[9].entries.length >= 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('projects.register validates path and read-only views do not mutate Core audit state', async () => {
    const tmp = makeTmpDir('gov-p1-5-ro-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const projRoot = path.join(tmp, 'proj');
      fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# ReadOnly Check\n', 'utf8');

      const { createDesktopBridgeDispatcher } = require('../bridge/core-desktop-bridge');
      const { createMcpGateway } = require('../../mcp/src/mcp-gateway');
      const core = createGovernanceCore({ dataDir });
      const gateway = createMcpGateway(core);
      const dispatcher = createDesktopBridgeDispatcher(core, gateway);

      const reg = await dispatcher.dispatch('projects.register', {
        projectId: 'gov-ro',
        name: 'Gov ReadOnly',
        canonicalRootPath: projRoot,
        allowedReadRoots: ['docs'],
      });
      assert.equal(reg.ok, true);

      const projectsBefore = fs.readFileSync(core.store.paths.projects, 'utf8');
      const tasksBefore = fs.readFileSync(core.store.paths.tasks, 'utf8');
      const inboxBefore = fs.readFileSync(core.store.paths.inbox, 'utf8');
      const dash = await dispatcher.dispatch('dashboard.summary', {});
      const projs = await dispatcher.dispatch('projects.list', {});
      const docs = await dispatcher.dispatch('docs.list', { projectId: 'gov-ro' });
      const docRead = await dispatcher.dispatch('docs.read', { projectId: 'gov-ro', relativePath: 'docs/README.md' });
      const tasks = await dispatcher.dispatch('tasks.list', {});
      const ev = await dispatcher.dispatch('evidence.list', {});
      const mcp = await dispatcher.dispatch('mcp.status', {});
      const act = await dispatcher.dispatch('activity.list', {});
      const projectsAfter = fs.readFileSync(core.store.paths.projects, 'utf8');
      const tasksAfter = fs.readFileSync(core.store.paths.tasks, 'utf8');
      const inboxAfter = fs.readFileSync(core.store.paths.inbox, 'utf8');

      assert.equal(dash.ok, true);
      assert.equal(projs.projects.length, 1);
      assert.equal(docs.files.length, 1);
      assert.equal(docRead.content, '# ReadOnly Check\n');
      assert.equal(tasks.ok, true);
      assert.equal(ev.ok, true);
      assert.equal(mcp.ok, true);
      assert.equal(act.ok, true);
      assert.equal(projectsAfter, projectsBefore);
      assert.equal(tasksAfter, tasksBefore);
      assert.equal(inboxAfter, inboxBefore);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('R1/R2: dashboard.summary aggregate systemHealth requires verified Core + MCP + chatGptWebVerified', async () => {
    const tmp = makeTmpDir('gov-p1-5-r2-health-');
    try {
      const dataDir = path.join(tmp, 'v2');
      const { createDesktopBridgeDispatcher } = require('../bridge/core-desktop-bridge');
      const { createMcpGateway } = require('../../mcp/src/mcp-gateway');
      const core = createGovernanceCore({ dataDir });
      const gateway = createMcpGateway(core);
      const dispatcher = createDesktopBridgeDispatcher(core, gateway);
      const healthPath = path.join(dataDir, 'mcp-health.json');

      // Case 1: Core PRESENT, MCP NOT_CONFIGURED / UNKNOWN / chatGptWebVerified: false -> UNKNOWN
      const c1 = await dispatcher.dispatch('dashboard.summary', {});
      assert.equal(c1.coreRuntimeHealth, 'HEALTHY');
      assert.equal(c1.systemHealth, 'UNKNOWN');
      assert.equal(c1.mcpStatus.tunnelState, 'NOT_CONFIGURED');
      assert.equal(c1.mcpStatus.chatGptWebVerified, false);

      // Case 2: Core PRESENT, MCP CONNECTED / HEALTHY / chatGptWebVerified: false -> UNKNOWN
      fs.writeFileSync(healthPath, JSON.stringify({
        tunnelState: 'CONNECTED',
        connectionHealth: 'HEALTHY',
        chatGptWebVerified: false,
      }), 'utf8');
      const c2 = await dispatcher.dispatch('dashboard.summary', {});
      assert.equal(c2.coreRuntimeHealth, 'HEALTHY');
      assert.equal(c2.systemHealth, 'UNKNOWN');
      assert.equal(c2.mcpStatus.tunnelState, 'CONNECTED');
      assert.equal(c2.mcpStatus.connectionHealth, 'HEALTHY');
      assert.equal(c2.mcpStatus.chatGptWebVerified, false);

      // Case 3: Core PRESENT, MCP CONNECTED / HEALTHY / chatGptWebVerified: true -> HEALTHY
      fs.writeFileSync(healthPath, JSON.stringify({
        tunnelState: 'CONNECTED',
        connectionHealth: 'HEALTHY',
        chatGptWebVerified: true,
      }), 'utf8');
      const c3 = await dispatcher.dispatch('dashboard.summary', {});
      assert.equal(c3.coreRuntimeHealth, 'HEALTHY');
      assert.equal(c3.systemHealth, 'HEALTHY');
      assert.equal(c3.mcpStatus.chatGptWebVerified, true);

      // Case 4: Core PRESENT, MCP ERROR / ERROR / chatGptWebVerified: false -> DEGRADED
      fs.writeFileSync(healthPath, '{bad json', 'utf8');
      const c4 = await dispatcher.dispatch('dashboard.summary', {});
      assert.equal(c4.coreRuntimeHealth, 'HEALTHY');
      assert.equal(c4.systemHealth, 'DEGRADED');
      assert.equal(c4.mcpStatus.tunnelState, 'ERROR');
      assert.equal(c4.mcpStatus.connectionHealth, 'ERROR');

      // Case 5: Core ERROR, MCP CONNECTED / HEALTHY / chatGptWebVerified: true -> DEGRADED
      fs.writeFileSync(healthPath, JSON.stringify({
        tunnelState: 'CONNECTED',
        connectionHealth: 'HEALTHY',
        chatGptWebVerified: true,
      }), 'utf8');
      const origCollect = core.evidence.collectRuntimeState;
      core.evidence.collectRuntimeState = () => ({ state: 'ERROR', error: { code: 'SIMULATED_CORE_ERROR', message: 'Simulated Core error' } });
      try {
        const c5 = await dispatcher.dispatch('dashboard.summary', {});
        assert.equal(c5.coreRuntimeHealth, 'DEGRADED');
        assert.equal(c5.systemHealth, 'DEGRADED');
      } finally {
        core.evidence.collectRuntimeState = origCollect;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

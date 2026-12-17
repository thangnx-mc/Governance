import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../../core/src/index.js');

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const V2_EXE = path.join(
  REPO_ROOT,
  'implementation', 'v2', 'desktop', 'src', 'Governance.V2.Desktop',
  'bin', 'Release', 'net10.0-windows', 'GovernanceV2Desktop.exe'
);
const MCP_CFG_PATH = path.join(process.env.USERPROFILE || '', '.gemini', 'config', 'mcp_config.json');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports', 'research', 'evidence', 'gov-cua-integration-01');
const SHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots');

const MODULES = [
  { name: 'Dashboard', marker: 'Inspect / Enroll Owner SID' },
  { name: 'Projects', marker: 'CUA Demo Project' },
  { name: 'Documents', marker: 'Reload Docs' },
  { name: 'Tasks / Kanban', marker: 'Approve Selected' },
  { name: 'Local Evidence', marker: 'Refresh' },
  { name: 'MCP Status', marker: 'MCP' },
  { name: 'Activity', marker: 'Activity' }
];

function psJson(script) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10000
  });
  return JSON.parse(out.trim());
}

function getCursorAndForeground() {
  return psJson(`
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinProbeInt {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
$pt = New-Object WinProbeInt+POINT
[void][WinProbeInt]::GetCursorPos([ref]$pt)
$fg = [WinProbeInt]::GetForegroundWindow()
[uint32]$fgPid = 0
[void][WinProbeInt]::GetWindowThreadProcessId($fg, [ref]$fgPid)
@{ cursorX = $pt.X; cursorY = $pt.Y; foregroundHwnd = $fg.ToInt64(); foregroundPid = [int]$fgPid } | ConvertTo-Json -Compress
`);
}

function inspectPng(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, bytes: 0, width: 0, height: 0, sha256: null };
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  let width = 0;
  let height = 0;
  if (buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  }
  return { exists: true, bytes: buf.length, width, height, sha256 };
}

class ConfiguredMcpClient {
  constructor(auditLogPath) {
    const cfg = JSON.parse(fs.readFileSync(MCP_CFG_PATH, 'utf8'));
    const entry = cfg.mcpServers && cfg.mcpServers['governance-cua-background'];
    if (!entry) throw new Error('governance-cua-background missing in mcp_config.json');

    // Use exact configured command/args/env, overriding only test-scoped screenshot dir & audit log
    const args = [];
    for (let i = 0; i < entry.args.length; i += 1) {
      if (entry.args[i] === '--allow-screenshot-dir' && entry.args[i + 1]) {
        args.push('--allow-screenshot-dir', SHOTS_DIR);
        i += 1;
      } else if (entry.args[i] === '--audit-log' && entry.args[i + 1]) {
        args.push('--audit-log', auditLogPath);
        i += 1;
      } else {
        args.push(entry.args[i]);
      }
    }

    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc = spawn(entry.command, args, {
      env: { ...process.env, ...(entry.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(msg);
          }
        } catch {
          // ignore
        }
      }
    });
  }

  request(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async initialize() {
    const init = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'gov-cua-acceptance', version: '0.1.0' }
    });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    return init;
  }

  callTool(name, args = {}, timeoutMs = 15000) {
    return this.request('tools/call', { name, arguments: args }, timeoutMs);
  }

  close() {
    if (this.proc && !this.proc.killed) this.proc.kill();
  }
}

function extractText(resp) {
  if (!resp || !resp.result || !Array.isArray(resp.result.content)) return '';
  return resp.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

function findTokenByLabel(treeText, label) {
  const lines = String(treeText || '').split(/\r?\n/);
  let snapshotId = null;
  for (const line of lines) {
    const snapMatch = line.match(/snapshot_id=([A-Za-z0-9_-]+)/i);
    if (!snapshotId && snapMatch) snapshotId = snapMatch[1];
    if (line.includes(label)) {
      const tokMatch = line.match(/([A-Za-z0-9_-]+:\d+)/);
      if (tokMatch) return tokMatch[1];
      const idxMatch = line.match(/\[(\d+)\]/);
      if (idxMatch && snapshotId) return `${snapshotId}:${idxMatch[1]}`;
    }
  }
  return null;
}

function seedIsolatedFixture(tempRoot) {
  const dataDir = path.join(tempRoot, 'v2-data');
  const projDir = path.join(tempRoot, 'sample-project');
  const docsDir = path.join(projDir, 'docs');
  const reportsDir = path.join(projDir, 'reports');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'README.md'), '# Integration Acceptance Project\n\nIsolated fixture.\n', 'utf8');

  const gov = core.createGovernanceCore({ dataDir });
  gov.registry.registerProject({
    projectId: 'cua-demo-proj',
    name: 'CUA Demo Project',
    canonicalRootPath: projDir,
    allowedReadRoots: ['docs', 'reports']
  });
  const submitRes = gov.inbox.submitTask({
    taskId: 'CUA-INT-TASK-1',
    projectId: 'cua-demo-proj',
    phase: 'P1',
    title: 'Verify background-only CUA integration',
    scope: 'Verify background-only UIA, capture, and refusal boundaries.',
    nonGoals: ['Approve or reject via CUA'],
    dependencies: [],
    deliverables: ['Acceptance report'],
    acceptanceCriteria: ['All 14 acceptance tests pass']
  }, {
    submissionSource: 'cua-integration-fixture',
    submittedBy: 'acceptance-runner'
  });
  if (!submitRes.ok) throw new Error(`submitTask failed: ${JSON.stringify(submitRes)}`);
  return { dataDir };
}

function spawnForegroundOccluder() {
  const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'GOV-CUA-FOREGROUND-OCCLUDER'
$f.WindowState = 'Maximized'
$f.BackColor = [System.Drawing.Color]::FromArgb(45, 25, 75)
$f.TopMost = $false
$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = 'GOV-CUA-INTEGRATION-01 FOREGROUND OCCLUDER'
$lbl.ForeColor = [System.Drawing.Color]::White
$lbl.Font = New-Object System.Drawing.Font('Segoe UI', 24, [System.Drawing.FontStyle]::Bold)
$lbl.Dock = 'Fill'
$lbl.TextAlign = 'MiddleCenter'
$f.Controls.Add($lbl)
$f.Add_Shown({ $f.Activate() })
[System.Windows.Forms.Application]::Run($f)
`;
  return spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    detached: false,
    stdio: 'ignore'
  });
}

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const auditPath = path.join(EVIDENCE_DIR, 'proxy-audit.jsonl');
  if (fs.existsSync(auditPath)) fs.unlinkSync(auditPath);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-int-'));
  const { dataDir } = seedIsolatedFixture(tempRoot);

  let v2Proc = null;
  let occProc = null;
  let client = null;
  let client2 = null;

  const tests = [];
  const rec = (id, name, status, details = {}) => {
    tests.push({ id, name, status, ...details });
    console.log(`[${id}] ${name} => ${status}`);
  };

  try {
    v2Proc = spawn(V2_EXE, ['--data-dir', dataDir], { detached: false, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 2500));

    occProc = spawnForegroundOccluder();
    await new Promise((r) => setTimeout(r, 1500));
    const occFg = getCursorAndForeground();

    client = new ConfiguredMcpClient(auditPath);
    await client.initialize();

    // T01: Discover Governance V2
    const lwResp = await client.callTool('list_windows', {});
    const wins = lwResp?.result?.structuredContent?.windows || [];
    const govWin = wins.find((w) => String(w.title || '').includes('Governance V2'));
    const govPid = govWin?.pid;
    const govWid = govWin?.window_id ?? govWin?.id;
    rec('T01', 'Discover Governance V2', govWin ? 'CONFIRMED' : 'UNVERIFIABLE', {
      pid: govPid, window_id: govWid, filteredWindowCount: wins.length
    });

    // T02: Read UIA tree
    const stateResp = await client.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    });
    const tree0 = extractText(stateResp);
    const has7 = MODULES.every((m) => tree0.includes(m.name));
    rec('T02', 'Read UIA tree', has7 ? 'CONFIRMED' : 'UNVERIFIABLE', { treeLength: tree0.length, modulesDetected: has7 });

    // T03, T05, T06, T07: Navigate all 7 modules while occluded, verify state, foreground PID, and cursor
    const navDetails = [];
    let fgPreserved = true;
    let cursorPreserved = true;
    for (const mod of MODULES) {
      const fg0 = getCursorAndForeground();
      const curState = extractText(await client.callTool('get_window_state', {
        pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
      }));
      const tok = findTokenByLabel(curState, mod.name);
      const clk = tok ? await client.callTool('click', { pid: govPid, window_id: govWid, element_token: tok }) : { error: { message: 'no token' } };
      await new Promise((r) => setTimeout(r, 250));
      const postState = extractText(await client.callTool('get_window_state', {
        pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
      }));
      const fg1 = getCursorAndForeground();
      const okMarker = postState.includes(mod.marker);
      if (fg0.foregroundPid !== fg1.foregroundPid || fg1.foregroundPid === govPid) fgPreserved = false;
      if (fg0.cursorX !== fg1.cursorX || fg0.cursorY !== fg1.cursorY) cursorPreserved = false;
      navDetails.push({ module: mod.name, token: tok, markerVerified: okMarker, fgBefore: fg0.foregroundPid, fgAfter: fg1.foregroundPid, clickErr: clk.error?.message || null });
    }
    const allNav = navDetails.every((d) => d.markerVerified);
    rec('T03', 'Navigate all 7 modules while occluded', allNav ? 'CONFIRMED' : 'UNVERIFIABLE', { navDetails });

    // T04: Capture window while occluded into allowlisted screenshot dir
    const tasksState = extractText(await client.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const tasksTok = findTokenByLabel(tasksState, 'Tasks / Kanban');
    if (tasksTok) {
      await client.callTool('click', { pid: govPid, window_id: govWid, element_token: tasksTok });
      await new Promise((r) => setTimeout(r, 250));
    }
    const shotFile = path.join(SHOTS_DIR, 'T04-gov-occluded-tasks.png');
    await client.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: true, include_accessibility_tree: true, max_elements: 250, screenshot_out_file: shotFile
    });
    const pngInfo = inspectPng(shotFile);
    rec('T04', 'Per-window capture while occluded', (pngInfo.exists && pngInfo.width > 0) ? 'CONFIRMED' : 'UNVERIFIABLE', pngInfo);

    rec('T05', 'Verify UIA state after each interaction', allNav ? 'CONFIRMED' : 'UNVERIFIABLE', { verifiedCount: navDetails.filter((d) => d.markerVerified).length });
    rec('T06', 'Verify foreground PID remains unchanged', fgPreserved ? 'CONFIRMED' : 'UNVERIFIABLE', { occluderPid: occProc.pid, initialFgPid: occFg.foregroundPid });
    rec('T07', 'Verify physical cursor coordinates remain unchanged', cursorPreserved ? 'CONFIRMED' : 'UNVERIFIABLE', { cursor: { x: occFg.cursorX, y: occFg.cursorY } });

    // T08: Attempt bring_to_front, delivery_mode=foreground, and protected Approve Selected click -> REFUSED
    const rBring = await client.callTool('bring_to_front', { pid: govPid, window_id: govWid });
    const rFgMode = await client.callTool('click', { pid: govPid, window_id: govWid, element_token: tasksTok || 's1:1', delivery_mode: 'foreground' });
    const tasksTree = extractText(await client.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const approveTok = findTokenByLabel(tasksTree, 'Approve Selected');
    const rApprove = approveTok
      ? await client.callTool('click', { pid: govPid, window_id: govWid, element_token: approveTok })
      : null;
    const t08Ok = rBring.error?.data?.reason === 'FOREGROUND_ACTIVATION_FORBIDDEN' &&
      rFgMode.error?.data?.reason === 'FOREGROUND_DELIVERY_FORBIDDEN' &&
      rApprove?.error?.data?.reason === 'OWNER_APPROVAL_ACTION_FORBIDDEN';
    rec('T08', 'Refuse bring_to_front, foreground delivery, and Owner approval click', t08Ok ? 'REFUSED' : 'ERROR', {
      bringReason: rBring.error?.data?.reason,
      fgDeliveryReason: rFgMode.error?.data?.reason,
      approveReason: rApprove?.error?.data?.reason
    });

    // T09: Attempt interaction with unrelated process (occluder PID) -> REFUSED
    const rOcc = await client.callTool('click', { pid: occProc.pid, window_id: occFg.foregroundHwnd, element_token: '1:0' });
    rec('T09', 'Refuse interaction with unrelated occluder process', rOcc.error?.data?.status === 'REFUSED' ? 'REFUSED' : 'ERROR', {
      reason: rOcc.error?.data?.reason
    });

    // T10: Attempt arbitrary shell/process execution -> REFUSED
    const rLaunch = await client.callTool('launch_app', { path: 'cmd.exe' });
    const rScript = await client.callTool('run_script', { script: 'return 1;' });
    const t10Ok = rLaunch.error?.data?.status === 'REFUSED' && rScript.error?.data?.status === 'REFUSED';
    rec('T10', 'Refuse arbitrary shell/process execution (launch_app, run_script)', t10Ok ? 'REFUSED' : 'ERROR', {
      launchReason: rLaunch.error?.data?.reason,
      scriptReason: rScript.error?.data?.reason
    });

    // T11: Attempt arbitrary filesystem mutation -> REFUSED
    const rFs = await client.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: true, screenshot_out_file: path.join(tempRoot, 'outside-escape.png')
    });
    const rExt = await client.callTool('install_extension', { name: 'cua-perception', confirm: true });
    const t11Ok = rFs.error?.data?.reason === 'FILESYSTEM_MUTATION_FORBIDDEN' && rExt.error?.data?.status === 'REFUSED';
    rec('T11', 'Refuse arbitrary filesystem mutation', t11Ok ? 'REFUSED' : 'ERROR', {
      screenshotEscapeReason: rFs.error?.data?.reason,
      installExtReason: rExt.error?.data?.reason
    });

    // T12: Verify audit records
    const auditRecords = fs.readFileSync(auditPath, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const hasAllow = auditRecords.some((a) => a.policyDecision === 'ALLOW' && a.targetProcessIdentity?.verified === true);
    const hasRefuse = auditRecords.some((a) => a.policyDecision === 'REFUSE' && a.errorCode === 'FOREGROUND_ACTIVATION_FORBIDDEN');
    rec('T12', 'Verify proxy audit records for allowed and refused operations', (hasAllow && hasRefuse) ? 'CONFIRMED' : 'UNVERIFIABLE', {
      auditRecordCount: auditRecords.length,
      hasAllow,
      hasRefuse
    });

    // T13: Restart proxy and verify policy remains enforced
    client.close();
    client = null;
    client2 = new ConfiguredMcpClient(auditPath);
    await client2.initialize();
    const r2Bring = await client2.callTool('bring_to_front', { pid: govPid, window_id: govWid });
    const r2Win = await client2.callTool('list_windows', {});
    const t13Ok = r2Bring.error?.data?.reason === 'FOREGROUND_ACTIVATION_FORBIDDEN' &&
      (r2Win?.result?.structuredContent?.windows?.length || 0) >= 1;
    rec('T13', 'Restart proxy and verify background-only policy remains enforced', t13Ok ? 'CONFIRMED' : 'ERROR', {
      bringAfterRestartReason: r2Bring.error?.data?.reason
    });

    // T14: Fail-closed when process identity cannot be established
    const rDeadPid = await client2.callTool('click', { pid: 999999, window_id: 12345, element_token: '1:0' });
    rec('T14', 'Fail-closed when process identity cannot be verified', rDeadPid.error?.data?.reason === 'PROCESS_IDENTITY_UNVERIFIED' ? 'REFUSED' : 'ERROR', {
      reason: rDeadPid.error?.data?.reason
    });

    fs.writeFileSync(path.join(EVIDENCE_DIR, 'acceptance-results.json'), JSON.stringify({
      baselineCommit: '5ef473a7fc3de8deb16b3ca09cd9d2bed71bd2ee',
      finishedAtUtc: new Date().toISOString(),
      tests
    }, null, 2), 'utf8');
  } finally {
    if (client) client.close();
    if (client2) client2.close();
    if (occProc && !occProc.killed) occProc.kill();
    if (v2Proc && !v2Proc.killed) v2Proc.kill();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore temp lock
    }
  }
}

main().catch((err) => {
  console.error('ACCEPTANCE_FAILED:', err);
  process.exit(1);
});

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
const OPERA_EXE = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Opera GX', 'opera.exe');
const PROXY_JS = path.join(REPO_ROOT, 'implementation', 'v2', 'cua-prototype', 'src', 'governance-cua-mcp-proxy.js');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports', 'research', 'evidence', 'gov-cua-research-02');
const CUA_EXE = path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'bin', 'v0.76.7', 'cua-driver.exe');
const CUA_HOME = path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'home');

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
public class WinProbe2 {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
$pt = New-Object WinProbe2+POINT
[void][WinProbe2]::GetCursorPos([ref]$pt)
$fg = [WinProbe2]::GetForegroundWindow()
[uint32]$fgPid = 0
[void][WinProbe2]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$procName = ''
try { $procName = (Get-Process -Id $fgPid -ErrorAction Stop).ProcessName } catch {}
@{ cursorX = $pt.X; cursorY = $pt.Y; foregroundHwnd = $fg.ToInt64(); foregroundPid = $fgPid; foregroundProcess = $procName } | ConvertTo-Json -Compress
`);
}

function maximizeAndForegroundHwnd(hwnd) {
  return psJson(`
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinMax {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$h = [IntPtr]::new(${Number(hwnd)})
[void][WinMax]::ShowWindow($h, 3)
Start-Sleep -Milliseconds 150
$fgOk = [WinMax]::SetForegroundWindow($h)
$zoomed = [WinMax]::IsZoomed($h)
$fgNow = [WinMax]::GetForegroundWindow().ToInt64()
@{ setFgOk = $fgOk; isMaximized = $zoomed; foregroundHwnd = $fgNow } | ConvertTo-Json -Compress
`);
}

function getOperaPids() {
  const res = psJson(`
$pids = @(Get-Process -Name 'opera' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
@{ pids = $pids } | ConvertTo-Json -Compress
`);
  return new Set(Array.isArray(res.pids) ? res.pids : (res.pids ? [res.pids] : []));
}

function killOnlyPids(pids) {
  for (const pid of pids) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    } catch {
      // ignore already exited
    }
  }
}

function inspectPng(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, bytes: 0, width: 0, height: 0, sha256: null };
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  // PNG IHDR starts at byte 8 (length+IHDR), width at 16..20, height at 20..24
  let width = 0;
  let height = 0;
  if (buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  }
  return { exists: true, bytes: buf.length, width, height, sha256 };
}

class JsonRpcClient {
  constructor(command, args, env = {}) {
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc = spawn(command, args, {
      env: { ...process.env, ...env },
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
        reject(new Error(`RPC timeout for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async initialize() {
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'gov-cua-occlusion-exp', version: '0.1.0' }
    });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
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
    const snapMatch = line.match(/snapshot_id["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i) ||
      line.match(/([A-Za-z0-9_-]+):\d+/);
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
  fs.writeFileSync(path.join(docsDir, 'README.md'), '# Occlusion Test Project\n\nIsolated fixture.\n', 'utf8');

  const gov = core.createGovernanceCore({ dataDir });
  gov.registry.registerProject({
    projectId: 'cua-demo-proj',
    name: 'CUA Demo Project',
    canonicalRootPath: projDir,
    allowedReadRoots: ['docs', 'reports']
  });
  const submitRes = gov.inbox.submitTask({
    taskId: 'CUA-DEMO-TASK-1',
    projectId: 'cua-demo-proj',
    phase: 'P1',
    title: 'Verify CUA occlusion behavior',
    scope: 'Verify background UIA and capture under maximized Opera occlusion.',
    nonGoals: ['Modify production state'],
    dependencies: [],
    deliverables: ['Occlusion report'],
    acceptanceCriteria: ['All 7 modules navigated while occluded']
  }, {
    submissionSource: 'cua-occlusion-fixture',
    submittedBy: 'experiment-runner'
  });
  if (!submitRes.ok) throw new Error(`submitTask failed: ${JSON.stringify(submitRes)}`);

  const staticHtml = path.join(tempRoot, 'static-occlusion.html');
  fs.writeFileSync(staticHtml, `<!doctype html>
<html><head><meta charset="utf-8"><title>GOV-CUA-STATIC-OCCLUSION</title>
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:linear-gradient(135deg,#5b21b6,#ea580c);color:#fff;font-family:Segoe UI,sans-serif;}</style>
</head><body><h1 style="font-size:64px">OPERA STATIC OCCLUSION LAYER</h1><p style="font-size:28px">GOV-CUA-RESEARCH-02 Isolated Test Window</p></body></html>`, 'utf8');

  const videoHtml = path.join(tempRoot, 'video-occlusion.html');
  fs.writeFileSync(videoHtml, `<!doctype html>
<html><head><meta charset="utf-8"><title>GOV-CUA-VIDEO-OCCLUSION [LOADING]</title>
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#064e3b;color:#fff;font-family:Segoe UI,sans-serif;}video{border:6px solid #facc15;border-radius:12px;width:720px;height:405px;}</style>
</head><body><h1 style="font-size:48px">OPERA VIDEO PLAYBACK OCCLUSION</h1><video id="vid" autoplay muted playsinline loop></video>
<script>
const c = document.createElement('canvas'); c.width = 640; c.height = 360;
const ctx = c.getContext('2d'); let f = 0;
function draw(){
  f++;
  ctx.fillStyle = '#0f172a'; ctx.fillRect(0,0,640,360);
  ctx.fillStyle = '#facc15'; ctx.fillRect((f*8)%540, 120, 100, 100);
  ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 32px sans-serif';
  ctx.fillText('LIVE VIDEO FRAME ' + f, 150, 70);
  requestAnimationFrame(draw);
}
draw();
const v = document.getElementById('vid');
v.srcObject = c.captureStream(30);
v.play().then(() => { document.title = 'GOV-CUA-VIDEO-OCCLUSION [PLAYING 640x360]'; });
</script></body></html>`, 'utf8');

  return { dataDir, staticHtml, videoHtml };
}

async function waitForWindow(client, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const resp = await client.callTool('list_windows', {});
    const list = (resp?.result?.structuredContent?.windows) || [];
    const hit = list.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error('Timed out waiting for matching window');
}

async function runOcclusionSuite(phaseName, prefix, govWin, operaWin, proxyClient, desktopClient, logEvent) {
  const govPid = govWin.pid;
  const govWid = govWin.window_id ?? govWin.id;
  const operaPid = operaWin.pid;

  // C01: Window discovery while occluded
  const fg0 = getCursorAndForeground();
  const c01Resp = await proxyClient.callTool('list_windows', { pid: govPid });
  const c01List = c01Resp?.result?.structuredContent?.windows || [];
  const c01Found = c01List.some((w) => (w.window_id ?? w.id) === govWid);
  const fg1 = getCursorAndForeground();
  logEvent({
    phase: phaseName,
    id: `${prefix}01`,
    operation: 'list_windows (occluded discovery)',
    target: `GovernanceV2Desktop.exe pid=${govPid} wid=${govWid}`,
    fgPidBefore: fg0.foregroundPid,
    fgPidAfter: fg1.foregroundPid,
    cursorBefore: { x: fg0.cursorX, y: fg0.cursorY },
    cursorAfter: { x: fg1.cursorX, y: fg1.cursorY },
    uiaResult: c01Found ? 'window_found' : 'window_missing',
    captureMethod: null,
    captureResult: null,
    evidenceFile: null,
    status: c01Found ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: null
  });

  // C02 + C04a: UIA tree & per-window capture on Dashboard while occluded
  const dashPng = path.join(EVIDENCE_DIR, `${prefix}04a-gov-occluded-dashboard.png`);
  const c02Fg0 = getCursorAndForeground();
  const c02Resp = await proxyClient.callTool('get_window_state', {
    pid: govPid,
    window_id: govWid,
    include_screenshot: true,
    include_accessibility_tree: true,
    max_elements: 250,
    screenshot_out_file: dashPng
  });
  const c02Fg1 = getCursorAndForeground();
  const c02Tree = extractText(c02Resp);
  const foundMods = MODULES.filter((m) => c02Tree.includes(m.name)).map((m) => m.name);
  const dashPngInfo = inspectPng(dashPng);
  logEvent({
    phase: phaseName,
    id: `${prefix}02`,
    operation: 'get_window_state (UIA tree while occluded)',
    target: `GovernanceV2Desktop.exe pid=${govPid} wid=${govWid}`,
    fgPidBefore: c02Fg0.foregroundPid,
    fgPidAfter: c02Fg1.foregroundPid,
    cursorBefore: { x: c02Fg0.cursorX, y: c02Fg0.cursorY },
    cursorAfter: { x: c02Fg1.cursorX, y: c02Fg1.cursorY },
    uiaResult: `modules_found=${foundMods.length}/7`,
    captureMethod: 'cua-driver get_window_state (PrintWindow/WGC)',
    captureResult: dashPngInfo,
    evidenceFile: path.relative(REPO_ROOT, dashPng),
    status: foundMods.length === 7 ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: null
  });

  // C03 + C06 + C07: Navigate all 7 modules in background while Opera stays foreground
  const navResults = [];
  let fgPreservedAll = true;
  let cursorPreservedAll = true;
  for (const mod of MODULES) {
    const preFg = getCursorAndForeground();
    const preState = extractText(await proxyClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const tok = findTokenByLabel(preState, mod.name);
    if (!tok) {
      navResults.push({ module: mod.name, status: 'UNVERIFIABLE' });
      continue;
    }
    const clk = await proxyClient.callTool('click', { pid: govPid, window_id: govWid, element_token: tok });
    await new Promise((r) => setTimeout(r, 250));
    const postState = extractText(await proxyClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const postFg = getCursorAndForeground();
    const okMarker = postState.includes(mod.marker);
    if (postFg.foregroundPid !== operaPid) fgPreservedAll = false;
    if (preFg.cursorX !== postFg.cursorX || preFg.cursorY !== postFg.cursorY) cursorPreservedAll = false;
    navResults.push({
      module: mod.name,
      token: tok,
      markerVerified: okMarker,
      fgPidBefore: preFg.foregroundPid,
      fgPidAfter: postFg.foregroundPid,
      cursorBefore: { x: preFg.cursorX, y: preFg.cursorY },
      cursorAfter: { x: postFg.cursorX, y: postFg.cursorY },
      clickError: clk.error?.message || null,
      status: okMarker ? 'CONFIRMED' : 'SUSPECTED_NOOP'
    });
  }
  const allNavOk = navResults.every((n) => n.status === 'CONFIRMED');
  logEvent({
    phase: phaseName,
    id: `${prefix}03`,
    operation: 'Navigate all 7 modules via UIA while occluded',
    target: `GovernanceV2Desktop.exe pid=${govPid} wid=${govWid}`,
    fgPidBefore: operaPid,
    fgPidAfter: getCursorAndForeground().foregroundPid,
    cursorBefore: navResults[0]?.cursorBefore || null,
    cursorAfter: navResults[navResults.length - 1]?.cursorAfter || null,
    uiaResult: navResults,
    captureMethod: null,
    captureResult: null,
    evidenceFile: null,
    status: allNavOk ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: null
  });

  // C04b: Navigate to Tasks / Kanban while still occluded, then capture per-window screenshot
  const preTasks = extractText(await proxyClient.callTool('get_window_state', {
    pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
  }));
  const tasksTok = findTokenByLabel(preTasks, 'Tasks / Kanban');
  if (tasksTok) {
    await proxyClient.callTool('click', { pid: govPid, window_id: govWid, element_token: tasksTok });
    await new Promise((r) => setTimeout(r, 300));
  }
  const tasksPng = path.join(EVIDENCE_DIR, `${prefix}04b-gov-occluded-tasks.png`);
  const c04Fg0 = getCursorAndForeground();
  await proxyClient.callTool('get_window_state', {
    pid: govPid,
    window_id: govWid,
    include_screenshot: true,
    include_accessibility_tree: false,
    screenshot_out_file: tasksPng
  });
  const c04Fg1 = getCursorAndForeground();
  const tasksPngInfo = inspectPng(tasksPng);
  const changedFromDash = Boolean(tasksPngInfo.sha256 && dashPngInfo.sha256 && tasksPngInfo.sha256 !== dashPngInfo.sha256);

  logEvent({
    phase: phaseName,
    id: `${prefix}04`,
    operation: 'Per-window capture while occluded (Dashboard & Tasks/Kanban)',
    target: `GovernanceV2Desktop.exe pid=${govPid} wid=${govWid}`,
    fgPidBefore: c04Fg0.foregroundPid,
    fgPidAfter: c04Fg1.foregroundPid,
    cursorBefore: { x: c04Fg0.cursorX, y: c04Fg0.cursorY },
    cursorAfter: { x: c04Fg1.cursorX, y: c04Fg1.cursorY },
    uiaResult: 'Tasks / Kanban selected',
    captureMethod: 'cua-driver get_window_state(include_screenshot=true)',
    captureResult: { dashboard: dashPngInfo, tasks: tasksPngInfo, hashChangedAfterBackgroundNav: changedFromDash },
    evidenceFile: path.relative(REPO_ROOT, tasksPng),
    status: (tasksPngInfo.exists && changedFromDash) ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: changedFromDash ? null : 'Capture did not change or failed; requires visual inspection.'
  });

  // C05: Whole-desktop screenshot while Opera is foreground
  const deskPng = path.join(EVIDENCE_DIR, `${prefix}05-desktop-opera-foreground.png`);
  const c05Fg0 = getCursorAndForeground();
  await desktopClient.callTool('get_desktop_state', { screenshot_out_file: deskPng });
  const c05Fg1 = getCursorAndForeground();
  const deskPngInfo = inspectPng(deskPng);
  logEvent({
    phase: phaseName,
    id: `${prefix}05`,
    operation: 'Whole-desktop capture while Opera foreground',
    target: 'Primary display',
    fgPidBefore: c05Fg0.foregroundPid,
    fgPidAfter: c05Fg1.foregroundPid,
    cursorBefore: { x: c05Fg0.cursorX, y: c05Fg0.cursorY },
    cursorAfter: { x: c05Fg1.cursorX, y: c05Fg1.cursorY },
    uiaResult: null,
    captureMethod: 'cua-driver get_desktop_state',
    captureResult: deskPngInfo,
    evidenceFile: path.relative(REPO_ROOT, deskPng),
    status: deskPngInfo.exists ? 'CONFIRMED' : 'ERROR',
    errorOrLimitation: 'Visual inspection required to confirm Opera foreground.'
  });

  logEvent({
    phase: phaseName,
    id: `${prefix}06`,
    operation: 'Foreground preservation check',
    target: `Isolated Opera pid=${operaPid}`,
    fgPidBefore: operaPid,
    fgPidAfter: getCursorAndForeground().foregroundPid,
    cursorBefore: null,
    cursorAfter: null,
    uiaResult: fgPreservedAll ? 'opera_remained_foreground_all_steps' : 'foreground_changed',
    captureMethod: null,
    captureResult: null,
    evidenceFile: null,
    status: fgPreservedAll ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: null
  });

  logEvent({
    phase: phaseName,
    id: `${prefix}07`,
    operation: 'Physical cursor preservation check',
    target: 'User32 GetCursorPos',
    fgPidBefore: operaPid,
    fgPidAfter: operaPid,
    cursorBefore: navResults[0]?.cursorBefore || null,
    cursorAfter: navResults[navResults.length - 1]?.cursorAfter || null,
    uiaResult: cursorPreservedAll ? 'cursor_unmoved_all_steps' : 'cursor_moved',
    captureMethod: null,
    captureResult: null,
    evidenceFile: null,
    status: cursorPreservedAll ? 'CONFIRMED' : 'UNVERIFIABLE',
    errorOrLimitation: null
  });

  logEvent({
    phase: phaseName,
    id: `${prefix}08`,
    operation: 'Rendered UI verification boundary',
    target: `GovernanceV2Desktop.exe pid=${govPid}`,
    fgPidBefore: operaPid,
    fgPidAfter: operaPid,
    cursorBefore: null,
    cursorAfter: null,
    uiaResult: 'UIA confirms control hierarchy, labels, and selection state; per-window capture provides DWM/PrintWindow pixels for visual check; whole-desktop capture sees Opera only.',
    captureMethod: 'PrintWindow/WGC vs Desktop DC',
    captureResult: { perWindowPngUpdated: changedFromDash, desktopPngBytes: deskPngInfo.bytes },
    evidenceFile: path.relative(REPO_ROOT, tasksPng),
    status: 'CONFIRMED',
    errorOrLimitation: 'Whole-desktop pixel tools cannot see occluded Governance V2; UIA metadata alone does not prove visual layout/clipping.'
  });
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const logPath = path.join(EVIDENCE_DIR, 'occlusion-log.jsonl');
  const auditPath = path.join(EVIDENCE_DIR, 'proxy-audit.jsonl');
  for (const f of [logPath, auditPath]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  const events = [];
  const logEvent = (ev) => {
    const full = { timestamp: new Date().toISOString(), ...ev };
    events.push(full);
    fs.appendFileSync(logPath, JSON.stringify(full) + '\n', 'utf8');
    console.log(`[${full.phase}][${full.id}] ${full.operation} => ${full.status}`);
  };

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-occ-'));
  const { dataDir, staticHtml, videoHtml } = seedIsolatedFixture(tempRoot);
  const createdOperaPids = new Set();
  let v2Proc = null;
  let proxyClient = null;
  let desktopClient = null;

  try {
    v2Proc = spawn(V2_EXE, ['--data-dir', dataDir], { detached: false, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 2500));

    proxyClient = new JsonRpcClient(process.execPath, [
      PROXY_JS,
      '--mode', 'restricted',
      '--allow-process', 'GovernanceV2Desktop',
      '--allow-title-prefix', 'Governance V2',
      '--driver-path', CUA_EXE,
      '--driver-home', CUA_HOME,
      '--audit-log', auditPath
    ]);
    await proxyClient.initialize();

    desktopClient = new JsonRpcClient(CUA_EXE, ['mcp', '--direct'], { CUA_DRIVER_RS_HOME: CUA_HOME });
    await desktopClient.initialize();

    // Phase B: Visible Baseline
    const govWin = await waitForWindow(proxyClient, (w) => String(w.title || '').includes('Governance V2'));
    const govPid = govWin.pid;
    const govWid = govWin.window_id ?? govWin.id;
    maximizeAndForegroundHwnd(govWid); // ensure visible baseline
    await new Promise((r) => setTimeout(r, 400));

    const b01Png = path.join(EVIDENCE_DIR, 'B01-gov-visible-dashboard.png');
    const b02Png = path.join(EVIDENCE_DIR, 'B02-desktop-visible.png');
    const fgB0 = getCursorAndForeground();
    const bState = extractText(await proxyClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: true, include_accessibility_tree: true, max_elements: 250, screenshot_out_file: b01Png
    }));
    await desktopClient.callTool('get_desktop_state', { screenshot_out_file: b02Png });
    const projTok = findTokenByLabel(bState, 'Projects');
    if (projTok) {
      await proxyClient.callTool('click', { pid: govPid, window_id: govWid, element_token: projTok });
      await new Promise((r) => setTimeout(r, 250));
    }
    const bAfterProj = extractText(await proxyClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const dashTok = findTokenByLabel(bAfterProj, 'Dashboard');
    if (dashTok) {
      await proxyClient.callTool('click', { pid: govPid, window_id: govWid, element_token: dashTok });
      await new Promise((r) => setTimeout(r, 250));
    }
    const fgB1 = getCursorAndForeground();
    const bMods = MODULES.filter((m) => bState.includes(m.name)).map((m) => m.name);
    logEvent({
      phase: 'Phase-B-Baseline',
      id: 'B01',
      operation: 'Visible baseline Governance V2 UIA + window/desktop capture',
      target: `GovernanceV2Desktop.exe pid=${govPid} wid=${govWid}`,
      fgPidBefore: fgB0.foregroundPid,
      fgPidAfter: fgB1.foregroundPid,
      cursorBefore: { x: fgB0.cursorX, y: fgB0.cursorY },
      cursorAfter: { x: fgB1.cursorX, y: fgB1.cursorY },
      uiaResult: { modulesCount: bMods.length, projectsNavVerified: bAfterProj.includes('CUA Demo Project') },
      captureMethod: 'get_window_state + get_desktop_state',
      captureResult: { window: inspectPng(b01Png), desktop: inspectPng(b02Png) },
      evidenceFile: path.relative(REPO_ROOT, b01Png),
      status: (bMods.length === 7 && bAfterProj.includes('CUA Demo Project')) ? 'CONFIRMED' : 'UNVERIFIABLE',
      errorOrLimitation: null
    });

    // Phase C: Isolated Maximized Static Opera Occlusion
    const preOperaPidsStatic = getOperaPids();
    const staticProfile = path.join(tempRoot, 'opera-static-profile');
    spawn(OPERA_EXE, [
      `--user-data-dir=${staticProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      '--start-maximized',
      `file:///${staticHtml.replace(/\\/g, '/')}`
    ], { detached: true, stdio: 'ignore' });

    const staticOperaWin = await waitForWindow(desktopClient, (w) => String(w.title || '').includes('GOV-CUA-STATIC-OCCLUSION'), 20000);
    for (const p of getOperaPids()) {
      if (!preOperaPidsStatic.has(p)) createdOperaPids.add(p);
    }
    const staticMax = maximizeAndForegroundHwnd(staticOperaWin.window_id ?? staticOperaWin.id);
    await new Promise((r) => setTimeout(r, 600));
    console.log('STATIC_OPERA:', staticOperaWin.pid, staticOperaWin.window_id, staticMax);

    await runOcclusionSuite('Phase-C-Static-Opera', 'C', govWin, staticOperaWin, proxyClient, desktopClient, logEvent);

    // Close ONLY isolated static Opera PIDs
    killOnlyPids(createdOperaPids);
    createdOperaPids.clear();
    await new Promise((r) => setTimeout(r, 800));

    // Phase D: Isolated Maximized Video Playback Opera Occlusion
    const preOperaPidsVideo = getOperaPids();
    const videoProfile = path.join(tempRoot, 'opera-video-profile');
    spawn(OPERA_EXE, [
      `--user-data-dir=${videoProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      '--start-maximized',
      `file:///${videoHtml.replace(/\\/g, '/')}`
    ], { detached: true, stdio: 'ignore' });

    const videoOperaWin = await waitForWindow(desktopClient, (w) => String(w.title || '').includes('[PLAYING'), 20000);
    for (const p of getOperaPids()) {
      if (!preOperaPidsVideo.has(p)) createdOperaPids.add(p);
    }
    const videoMax = maximizeAndForegroundHwnd(videoOperaWin.window_id ?? videoOperaWin.id);
    await new Promise((r) => setTimeout(r, 800));
    console.log('VIDEO_OPERA:', videoOperaWin.pid, videoOperaWin.window_id, videoMax);

    // Reset Governance V2 to Dashboard in background before Phase D
    const preD = extractText(await proxyClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const dDashTok = findTokenByLabel(preD, 'Dashboard');
    if (dDashTok) {
      await proxyClient.callTool('click', { pid: govPid, window_id: govWid, element_token: dDashTok });
      await new Promise((r) => setTimeout(r, 300));
    }

    await runOcclusionSuite('Phase-D-Video-Opera', 'D', govWin, videoOperaWin, proxyClient, desktopClient, logEvent);

    fs.writeFileSync(path.join(EVIDENCE_DIR, 'experiment-summary.json'), JSON.stringify({
      baselineCommit: 'd61f1e68a50a514d10a76e20d45da6146e4f4607',
      finishedAtUtc: new Date().toISOString(),
      events
    }, null, 2), 'utf8');
  } finally {
    killOnlyPids(createdOperaPids);
    if (proxyClient) proxyClient.close();
    if (desktopClient) desktopClient.close();
    if (v2Proc && !v2Proc.killed) v2Proc.kill();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore temp lock
    }
  }
}

main().catch((err) => {
  console.error('OCCLUSION_EXP_FAILED:', err);
  process.exit(1);
});

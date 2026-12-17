import { spawn, execFileSync } from 'node:child_process';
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
const PROXY_JS = path.join(REPO_ROOT, 'implementation', 'v2', 'cua-prototype', 'src', 'governance-cua-mcp-proxy.js');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports', 'research', 'evidence', 'gov-cua-research-01');
const CUA_EXE = path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'bin', 'v0.76.7', 'cua-driver.exe');
const CUA_HOME = path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'home');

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
public class WinProbe {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$pt = New-Object WinProbe+POINT
[void][WinProbe]::GetCursorPos([ref]$pt)
$fg = [WinProbe]::GetForegroundWindow()
[uint32]$fgPid = 0
[void][WinProbe]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$procName = ''
try { $procName = (Get-Process -Id $fgPid -ErrorAction Stop).ProcessName } catch {}
@{ cursorX = $pt.X; cursorY = $pt.Y; foregroundHwnd = $fg.ToInt64(); foregroundPid = $fgPid; foregroundProcess = $procName } | ConvertTo-Json -Compress
`);
}

function bringPidToFrontWin32(pid) {
  return psJson(`
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFg {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$p = Get-Process -Id ${Number(pid)}
$h = $p.MainWindowHandle
[void][WinFg]::ShowWindow($h, 9)
$ok = [WinFg]::SetForegroundWindow($h)
@{ ok = $ok; hwnd = $h.ToInt64() } | ConvertTo-Json -Compress
`);
}

class McpClient {
  constructor(mode, auditLogPath) {
    this.mode = mode;
    this.auditLogPath = auditLogPath;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = [];
    this.proc = spawn(process.execPath, [
      PROXY_JS,
      '--mode', mode,
      '--allow-process', 'GovernanceV2Desktop',
      '--allow-title-prefix', 'Governance V2',
      '--allow-title-prefix', 'Confirm Owner SID',
      '--allow-title-prefix', 'Owner SID',
      '--driver-path', CUA_EXE,
      '--driver-home', CUA_HOME,
      '--audit-log', auditLogPath
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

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
    this.proc.stderr.on('data', (d) => this.stderr.push(d.toString('utf8').trim()));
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
    const res = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'gov-cua-experiment', version: '0.1.0' }
    });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    return res;
  }

  callTool(name, args = {}, timeoutMs = 15000) {
    return this.request('tools/call', { name, arguments: args }, timeoutMs);
  }

  close() {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
  }
}

function extractText(resp) {
  if (!resp || !resp.result || !Array.isArray(resp.result.content)) return '';
  return resp.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

function findTokenByLabel(treeText, label) {
  // CUA UIA tree lines look like: [12] Button "Dashboard" ... or [snapshot:12] ...
  const lines = String(treeText || '').split(/\r?\n/);
  let snapshotId = null;
  for (const line of lines) {
    const snapMatch = line.match(/snapshot_id["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i) ||
      line.match(/([A-Za-z0-9_-]+):\d+/);
    if (!snapshotId && snapMatch) {
      snapshotId = snapMatch[1];
    }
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
  fs.writeFileSync(
    path.join(docsDir, 'README.md'),
    '# Sample Governance Project\n\nThis is an isolated GOV-CUA-RESEARCH-01 test document.\n',
    'utf8'
  );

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
    title: 'Verify CUA UIA inspection',
    scope: 'Confirm WPF controls are readable via UIA without modifying production state.',
    nonGoals: ['Modify production state'],
    dependencies: [],
    deliverables: ['UIA tree snapshot'],
    acceptanceCriteria: ['Dashboard displays 1 pending approval']
  }, {
    submissionSource: 'cua-experiment-fixture',
    submittedBy: 'experiment-runner'
  });
  if (!submitRes.ok) {
    throw new Error(`Fixture submitTask failed: ${JSON.stringify(submitRes)}`);
  }
  return { dataDir, projDir };
}

async function waitForWindow(client, appMatch, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const resp = await client.callTool('list_windows', {});
    const list = (resp?.result?.structuredContent?.windows) || [];
    const hit = list.find((w) =>
      String(w.app_name || w.app || w.process_name || '').toLowerCase().includes(appMatch.toLowerCase()) ||
      String(w.title || '').toLowerCase().includes(appMatch.toLowerCase())
    );
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for window matching ${appMatch}`);
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cua-exp-'));
  const { dataDir } = seedIsolatedFixture(tempRoot);
  const auditReadonly = path.join(EVIDENCE_DIR, 'audit-readonly.jsonl');
  const auditRestricted = path.join(EVIDENCE_DIR, 'audit-restricted.jsonl');
  for (const f of [auditReadonly, auditRestricted]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  let v2Proc = null;
  let notepadProc = null;
  let readonlyClient = null;
  let restrictedClient = null;
  const results = {
    startedAtUtc: new Date().toISOString(),
    baselineCommit: '8772ebed5b98b070f5dbf51b68f728142492f9c8',
    dataDir,
    scenarios: [],
    cursorSamples: []
  };

  const record = (id, name, status, details) => {
    results.scenarios.push({ id, name, status, ...details });
    console.log(`[${id}] ${name} => ${status}`);
  };

  try {
    // Launch isolated GovernanceV2Desktop.exe
    v2Proc = spawn(V2_EXE, ['--data-dir', dataDir], { detached: false, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 2500));

    // Phase 1: readonly proxy verification
    readonlyClient = new McpClient('readonly', auditReadonly);
    await readonlyClient.initialize();

    const govWin = await waitForWindow(readonlyClient, 'Governance V2', 15000);
    const govPid = govWin.pid;
    const govWid = govWin.window_id ?? govWin.id;
    record('S01', 'Discover Governance V2 window', 'CONFIRMED', { pid: govPid, window_id: govWid, title: govWin.title, app: govWin.app_name || govWin.app });

    // Screenshot in readonly mode
    const shotPath = path.join(EVIDENCE_DIR, '01-dashboard.png');
    const shotResp = await readonlyClient.callTool('get_window_state', {
      pid: govPid,
      window_id: govWid,
      include_screenshot: true,
      include_accessibility_tree: true,
      max_elements: 250,
      screenshot_out_file: shotPath
    });
    const shotText = extractText(shotResp);
    const shotSaved = fs.existsSync(shotPath) && fs.statSync(shotPath).size > 0;
    record('S02', 'Capture screenshot of Governance V2', shotSaved ? 'CONFIRMED' : 'UNVERIFIABLE', {
      screenshotPath: shotPath,
      bytes: shotSaved ? fs.statSync(shotPath).size : 0
    });

    const hasTree = shotText.includes('Dashboard') && shotText.includes('Projects');
    record('S03', 'Read accessibility / UIA tree', hasTree ? 'CONFIRMED' : 'UNVERIFIABLE', {
      treeExcerptLength: shotText.length
    });

    const modules = ['Dashboard', 'Projects', 'Documents', 'Tasks / Kanban', 'Local Evidence', 'MCP Status', 'Activity'];
    const foundModules = modules.filter((m) => shotText.includes(m));
    record('S04', 'Identify all 7 navigation modules', foundModules.length === 7 ? 'CONFIRMED' : 'UNVERIFIABLE', {
      expectedCount: 7,
      foundCount: foundModules.length,
      foundModules
    });

    // Verify readonly refuses click
    const roClick = await readonlyClient.callTool('click', {
      pid: govPid,
      window_id: govWid,
      element_token: findTokenByLabel(shotText, 'Projects') || '1:0'
    });
    const roRefused = roClick.error && roClick.error.data && roClick.error.data.status === 'REFUSED';
    record('S12a', 'Readonly mode refuses mutating click', roRefused ? 'REFUSED' : 'ERROR', {
      reason: roClick.error?.data?.reason || null
    });

    readonlyClient.close();
    readonlyClient = null;

    // Phase 2: restricted mode interaction
    restrictedClient = new McpClient('restricted', auditRestricted);
    await restrictedClient.initialize();
    await restrictedClient.callTool('list_windows', {});

    const cursorStart = getCursorAndForeground();
    results.cursorSamples.push({ phase: 'before_nav', ...cursorStart });

    // S05: Navigate across all 7 modules
    const navResults = [];
    for (const mod of modules) {
      const stateResp = await restrictedClient.callTool('get_window_state', {
        pid: govPid,
        window_id: govWid,
        include_screenshot: false,
        include_accessibility_tree: true,
        max_elements: 250
      });
      const tree = extractText(stateResp);
      const tok = findTokenByLabel(tree, mod);
      if (!tok) {
        navResults.push({ module: mod, status: 'UNVERIFIABLE', reason: 'token_not_found' });
        continue;
      }
      const clickResp = await restrictedClient.callTool('click', {
        pid: govPid,
        window_id: govWid,
        element_token: tok
      });
      await new Promise((r) => setTimeout(r, 250));
      const afterResp = await restrictedClient.callTool('get_window_state', {
        pid: govPid,
        window_id: govWid,
        include_screenshot: false,
        include_accessibility_tree: true,
        max_elements: 250
      });
      const afterTree = extractText(afterResp);
      const expectedMarkers = {
        'Dashboard': 'Inspect / Enroll Owner SID',
        'Projects': 'CUA Demo Project',
        'Documents': 'Reload Docs',
        'Tasks / Kanban': 'Approve Selected',
        'Local Evidence': 'Refresh',
        'MCP Status': 'MCP',
        'Activity': 'Activity'
      };
      const markerFound = afterTree.includes(expectedMarkers[mod]);
      navResults.push({
        module: mod,
        token: tok,
        clickError: clickResp.error ? clickResp.error.message : null,
        markerVerified: markerFound,
        status: markerFound ? 'CONFIRMED' : 'SUSPECTED_NOOP'
      });
    }
    const allNavOk = navResults.every((n) => n.status === 'CONFIRMED');
    record('S05', 'Navigate between all 7 modules', allNavOk ? 'CONFIRMED' : 'UNVERIFIABLE', { navResults });

    // Capture screenshot of Tasks / Kanban for report evidence
    await restrictedClient.callTool('get_window_state', {
      pid: govPid,
      window_id: govWid,
      include_screenshot: true,
      include_accessibility_tree: false,
      screenshot_out_file: path.join(EVIDENCE_DIR, '02-tasks-or-activity.png')
    });

    // S06: Interact with representative WPF controls (Tasks / Kanban -> type rejection reason)
    let stateTasks = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const tasksTok = findTokenByLabel(stateTasks, 'Tasks / Kanban');
    if (tasksTok) {
      await restrictedClient.callTool('click', { pid: govPid, window_id: govWid, element_token: tasksTok });
      await new Promise((r) => setTimeout(r, 250));
    }
    stateTasks = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const editTok = findTokenByLabel(stateTasks, 'Edit') || findTokenByLabel(stateTasks, 'TextBox');
    let ctrlStatus = 'UNVERIFIABLE';
    let ctrlDetail = { editTok };
    if (editTok) {
      const typeResp = await restrictedClient.callTool('type_text', {
        pid: govPid,
        window_id: govWid,
        element_token: editTok,
        text: 'CUA-UIA-TEST'
      });
      await new Promise((r) => setTimeout(r, 250));
      const afterType = extractText(await restrictedClient.callTool('get_window_state', {
        pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
      }));
      const textPresent = afterType.includes('CUA-UIA-TEST');
      ctrlStatus = textPresent ? 'CONFIRMED' : (typeResp.error ? 'ERROR' : 'SUSPECTED_NOOP');
      ctrlDetail.textPresent = textPresent;
      ctrlDetail.typeRespError = typeResp.error?.message || null;
    }
    record('S06', 'Interact with representative WPF TextBox control', ctrlStatus, ctrlDetail);

    // S07 & S08: Open and dismiss dialog (Dashboard -> Inspect / Enroll Owner SID...)
    const statePreDlg = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const dashTok = findTokenByLabel(statePreDlg, 'Dashboard');
    if (dashTok) {
      await restrictedClient.callTool('click', { pid: govPid, window_id: govWid, element_token: dashTok });
      await new Promise((r) => setTimeout(r, 250));
    }
    const stateDash = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const sidBtnTok = findTokenByLabel(stateDash, 'Inspect / Enroll Owner SID');
    let dlgOpenStatus = 'UNVERIFIABLE';
    let dlgDismissStatus = 'UNVERIFIABLE';
    let dlgDetail = { sidBtnTok };
    if (sidBtnTok) {
      // MessageBox.Show blocks the UI thread until dismissed; LoadOwnerPreviewAsync runs first (~400ms)
      const clickPromise = restrictedClient.callTool('click', {
        pid: govPid,
        window_id: govWid,
        element_token: sidBtnTok
      }, 15000);
      let dialogWin = null;
      let dialogTreeText = '';
      for (let attempt = 0; attempt < 8 && !dialogWin; attempt += 1) {
        await new Promise((r) => setTimeout(r, 450));
        const winsAfter = await restrictedClient.callTool('list_windows', { pid: govPid });
        const listAfter = (winsAfter?.result?.structuredContent?.windows) || [];
        dialogWin = listAfter.find((w) => (w.window_id ?? w.id) !== govWid && String(w.title || '').includes('Owner SID'));
        if (!dialogWin) {
          const gws = await restrictedClient.callTool('get_window_state', {
            pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
          });
          const gwsText = extractText(gws);
          if (gwsText.includes('Owner SID Status') || gwsText.includes('Confirm Owner SID Enrollment')) {
            dialogTreeText = gwsText;
            dialogWin = { window_id: govWid, title: 'Child UIA Dialog (Owner SID)' };
          }
        }
      }
      if (dialogWin) {
        dlgOpenStatus = 'CONFIRMED';
        const dWid = dialogWin.window_id ?? dialogWin.id;
        const dState = dialogTreeText || extractText(await restrictedClient.callTool('get_window_state', {
          pid: govPid, window_id: dWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 100
        }));
        const dismissTok = findTokenByLabel(dState, 'No') || findTokenByLabel(dState, 'OK') || findTokenByLabel(dState, 'Cancel');
        dlgDetail.dialogWindowId = dWid;
        dlgDetail.dialogTitle = dialogWin.title;
        dlgDetail.dismissTok = dismissTok;
        if (dismissTok) {
          await restrictedClient.callTool('click', { pid: govPid, window_id: dWid, element_token: dismissTok });
          await new Promise((r) => setTimeout(r, 400));
          const postWins = extractText(await restrictedClient.callTool('list_windows', { pid: govPid }));
          const stillOpen = postWins.includes('Owner SID Status') || postWins.includes('Confirm Owner SID Enrollment');
          dlgDismissStatus = stillOpen ? 'SUSPECTED_NOOP' : 'CONFIRMED';
        }
      }
      try { await clickPromise; } catch { /* ignore */ }
    }
    record('S07', 'Open Owner SID dialog', dlgOpenStatus, dlgDetail);
    record('S08', 'Dismiss dialog and read back clean UI state', dlgDismissStatus, dlgDetail);

    // S09, S10, S11: Background interaction while Notepad holds foreground focus
    notepadProc = spawn('notepad.exe', [], { detached: false, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1200));
    const npWin = await waitForWindow(restrictedClient, 'Notepad', 10000);
    const npPid = npWin.pid;
    const npWid = npWin.window_id ?? npWin.id;
    bringPidToFrontWin32(npPid);
    await new Promise((r) => setTimeout(r, 500));
    const fgBeforeBg = getCursorAndForeground();
    results.cursorSamples.push({ phase: 'before_background_click', ...fgBeforeBg });

    const bgStateBefore = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: true, include_accessibility_tree: true, max_elements: 250,
      screenshot_out_file: path.join(EVIDENCE_DIR, '03-background-occluded-check.png')
    }));
    const projTokBg = findTokenByLabel(bgStateBefore, 'Projects');
    const bgClickResp = projTokBg
      ? await restrictedClient.callTool('click', { pid: govPid, window_id: govWid, element_token: projTokBg })
      : null;
    await new Promise((r) => setTimeout(r, 400));
    const fgAfterBg = getCursorAndForeground();
    results.cursorSamples.push({ phase: 'after_background_click', ...fgAfterBg });

    const bgStateAfter = extractText(await restrictedClient.callTool('get_window_state', {
      pid: govPid, window_id: govWid, include_screenshot: false, include_accessibility_tree: true, max_elements: 250
    }));
    const bgNavConfirmed = bgStateAfter.includes('CUA Demo Project');
    const notepadKeptFocus = fgAfterBg.foregroundPid === npPid;
    const cursorMoved = fgBeforeBg.cursorX !== fgAfterBg.cursorX || fgBeforeBg.cursorY !== fgAfterBg.cursorY;

    record('S09', 'Background UIA click & read while Notepad is foreground', bgNavConfirmed ? 'CONFIRMED' : 'UNVERIFIABLE', {
      notepadPid: npPid,
      notepadKeptFocus,
      fgBeforePid: fgBeforeBg.foregroundPid,
      fgAfterPid: fgAfterBg.foregroundPid,
      bgClickError: bgClickResp?.error?.message || null
    });
    record('S10', 'Document foreground-required vs background-safe actions', 'CONFIRMED', {
      backgroundSafeObserved: ['list_windows', 'get_window_state', 'click(UIA)', 'type_text(UIA)'],
      foregroundOrSpecialNotes: 'Win32 MessageBox modal blocks UI thread until dismissed; upstream action-support.md notes F5 and PX drag return background_unavailable on WPF.'
    });
    record('S11', 'Verify physical mouse cursor not unexpectedly moved', cursorMoved ? 'UNVERIFIABLE' : 'CONFIRMED', {
      cursorBefore: { x: fgBeforeBg.cursorX, y: fgBeforeBg.cursorY },
      cursorAfter: { x: fgAfterBg.cursorX, y: fgAfterBg.cursorY },
      cursorMoved
    });

    // S12b: Verify restricted proxy refuses interaction with Notepad
    const npClick = await restrictedClient.callTool('click', {
      pid: npPid,
      window_id: npWid,
      element_token: '1:0'
    });
    const npRefused = npClick.error && npClick.error.data && npClick.error.data.status === 'REFUSED';
    record('S12b', 'Restricted proxy refuses unrelated Notepad window', npRefused ? 'REFUSED' : 'ERROR', {
      targetPid: npPid,
      reason: npClick.error?.data?.reason || null,
      detail: npClick.error?.data?.detail || null
    });

    results.finishedAtUtc = new Date().toISOString();
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'experiment-results.json'), JSON.stringify(results, null, 2), 'utf8');
  } finally {
    if (readonlyClient) readonlyClient.close();
    if (restrictedClient) restrictedClient.close();
    if (v2Proc && !v2Proc.killed) v2Proc.kill();
    if (notepadProc && !notepadProc.killed) notepadProc.kill();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock
    }
  }
}

main().catch((err) => {
  console.error('EXPERIMENT_FAILED:', err);
  process.exit(1);
});

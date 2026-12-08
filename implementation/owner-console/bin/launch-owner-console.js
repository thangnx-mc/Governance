#!/usr/bin/env node
// Owner Console Launcher (GOV-P2-3.0 C1 / GOV-P2-3.1-C1).
// 1. Starts Owner Console BFF (src/server.js) with zero bootstrap secrets in CLI args or env.
// 2. Retrieves single-use bootstrap code strictly over the CurrentUser-ACL Windows Named Pipe.
// 3. Opens Microsoft Edge App Mode with a clean URL (zero query params or secrets).
// 4. Displays the bootstrap code via a native Windows dialog (code passed over stdin, never CLI args).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const DEFAULT_EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SERVER_PATH = path.resolve(__dirname, '..', 'src', 'server.js');

function readBootstrapFromPipe(pipePath, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error('Timed out reading bootstrap code from Named Pipe.'));
    }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('data', (c) => {
      raw += c;
      if (raw.includes('\n')) {
        sock.end();
      }
    });
    sock.on('end', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(raw.trim());
        if (!parsed || parsed.ok !== true || typeof parsed.code !== 'string') {
          reject(new Error(parsed?.error || 'Named Pipe did not issue a valid bootstrap code.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON received from Named Pipe.'));
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function defaultOpenEdgeApp(url, edgeExe = DEFAULT_EDGE_EXE) {
  if (fs.existsSync(edgeExe)) {
    const child = spawn(edgeExe, [`--app=${url}`], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { mode: 'edge-app', pid: child.pid, url };
  }
  const fallback = spawn('cmd.exe', ['/c', 'start', '', url], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  fallback.unref();
  return { mode: 'default-browser-fallback', pid: fallback.pid, url };
}

function defaultShowNativeDialog(code, url) {
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$raw = [Console]::In.ReadToEnd()',
    '$data = $raw | ConvertFrom-Json',
    '$form = New-Object System.Windows.Forms.Form',
    '$form.Text = "Governance Owner Console - Bootstrap Code"',
    '$form.Size = New-Object System.Drawing.Size(440, 200)',
    '$form.StartPosition = "CenterScreen"',
    '$form.TopMost = $true',
    '$lbl = New-Object System.Windows.Forms.Label',
    '$lbl.Location = New-Object System.Drawing.Point(16, 16)',
    '$lbl.Size = New-Object System.Drawing.Size(390, 42)',
    '$lbl.Text = "Enter this single-use bootstrap code in Owner Console (" + $data.url + "). Expires in 60 seconds:"',
    '$form.Controls.Add($lbl)',
    '$tb = New-Object System.Windows.Forms.TextBox',
    '$tb.Location = New-Object System.Drawing.Point(16, 66)',
    '$tb.Size = New-Object System.Drawing.Size(390, 26)',
    '$tb.ReadOnly = $true',
    '$tb.Text = $data.code',
    '$form.Controls.Add($tb)',
    '$btnCopy = New-Object System.Windows.Forms.Button',
    '$btnCopy.Location = New-Object System.Drawing.Point(16, 108)',
    '$btnCopy.Size = New-Object System.Drawing.Size(120, 32)',
    '$btnCopy.Text = "Copy Code"',
    '$btnCopy.Add_Click({ [System.Windows.Forms.Clipboard]::SetText($tb.Text) })',
    '$form.Controls.Add($btnCopy)',
    '$btnOk = New-Object System.Windows.Forms.Button',
    '$btnOk.Location = New-Object System.Drawing.Point(286, 108)',
    '$btnOk.Size = New-Object System.Drawing.Size(120, 32)',
    '$btnOk.Text = "Close"',
    '$btnOk.Add_Click({ $form.Close() })',
    '$form.Controls.Add($btnOk)',
    '[void]$form.ShowDialog()',
  ].join('\n');

  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  child.stdin.write(JSON.stringify({ code, url }));
  child.stdin.end();
  return child;
}

async function launchOwnerConsole(options = {}) {
  const port = Number.isInteger(options.port) ? options.port : Number(process.env.OWNER_CONSOLE_PORT || 5762);
  const brokerPort = Number.isInteger(options.brokerPort) ? options.brokerPort : Number(process.env.BROKER_PORT || 5761);
  const openBrowser = typeof options.openBrowser === 'function' ? options.openBrowser : defaultOpenEdgeApp;
  const showDialog = typeof options.showDialog === 'function' ? options.showDialog : defaultShowNativeDialog;

  const env = {
    ...process.env,
    OWNER_CONSOLE_PORT: String(port),
    BROKER_PORT: String(brokerPort),
  };

  const serverProc = spawn(process.execPath, [SERVER_PATH], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const info = await new Promise((resolve, reject) => {
    let outBuf = '';
    let errBuf = '';
    const timer = setTimeout(() => {
      try { serverProc.kill(); } catch {}
      reject(new Error(`Owner Console startup timeout: ${errBuf || outBuf}`));
    }, 10000);

    serverProc.stdout.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      const m = /Owner Console listening on (http:\/\/127\.0\.0\.1:\d+) \(Broker target: [^;]+; pipe: ([^)]+)\)/.exec(outBuf);
      if (m) {
        clearTimeout(timer);
        resolve({ url: m[1], pipePath: m[2].trim() });
      }
    });
    serverProc.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    serverProc.on('error', (err) => { clearTimeout(timer); reject(err); });
    serverProc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Owner Console exited early (${code}): ${errBuf}`));
    });
  });

  try {
    const { code, expiresAt } = await readBootstrapFromPipe(info.pipePath);
    const browserLaunch = await openBrowser(info.url);
    const dialogProc = await showDialog(code, info.url);
    return {
      url: info.url,
      pipePath: info.pipePath,
      expiresAt,
      serverProc,
      browserLaunch,
      dialogProc,
    };
  } catch (err) {
    try { serverProc.kill(); } catch {}
    throw err;
  }
}

if (require.main === module) {
  launchOwnerConsole()
    .then((res) => {
      process.stdout.write(JSON.stringify({
        ok: true,
        url: res.url,
        browserMode: res.browserLaunch?.mode || 'unknown',
        serverPid: res.serverProc.pid,
      }) + '\n');
    })
    .catch((err) => {
      process.stderr.write(`Launcher failed: ${err.message}\n`);
      process.exit(1);
    });
}

module.exports = {
  readBootstrapFromPipe,
  defaultOpenEdgeApp,
  defaultShowNativeDialog,
  launchOwnerConsole,
};

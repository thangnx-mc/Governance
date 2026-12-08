const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { startBroker } = require('../../broker/src/broker');
const {
  LAUNCHER_LOCK_FILE,
  validateInstallation,
  checkNodeDependency,
  discoverEdgeExecutable,
  commandLineMatchesScript,
  shutdownLauncherOwnedResources,
  launchOwnerConsole,
} = require('../bin/launch-owner-console');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, raw }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('GOV-P2-3.4: Installation, Dependency, Version, and Edge Discovery Validation', async () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');

  // Valid installation check
  const valid = validateInstallation({ installRoot: repoRoot });
  assert.equal(valid.ok, true);
  assert.equal(valid.version, '0.1.0');
  assert.equal(valid.minNodeMajor, 20);

  // 7. Invalid installation path
  const badPath = validateInstallation({ installRoot: path.join(os.tmpdir(), 'nonexistent-gov-dir') });
  assert.equal(badPath.ok, false);
  assert.equal(badPath.code, 'INVALID_INSTALLATION_PATH');

  // 10. Invalid / mismatched application version
  const badVer = validateInstallation({ installRoot: repoRoot, expectedVersion: '9.9.9' });
  assert.equal(badVer.ok, false);
  assert.equal(badVer.code, 'APP_VERSION_MISMATCH');

  const tmpManifestDir = makeTempDir('gov-p2-3-4-ver-');
  try {
    const badManifest = path.join(tmpManifestDir, 'app-manifest.json');
    fs.writeFileSync(badManifest, JSON.stringify({ version: 'not-semver', minNodeMajor: 20 }), 'utf8');
    const invalidVer = validateInstallation({ installRoot: repoRoot, manifestPath: badManifest });
    assert.equal(invalidVer.ok, false);
    assert.equal(invalidVer.code, 'INVALID_APP_VERSION');
  } finally {
    fs.rmSync(tmpManifestDir, { recursive: true, force: true });
  }

  // 5. Missing / unsupported Node.js
  const noNode = checkNodeDependency(20, { nodeExecutable: 'C:\\missing\\node.exe', existsFn: () => false });
  assert.equal(noNode.ok, false);
  assert.equal(noNode.code, 'NODE_UNAVAILABLE');

  const oldNode = checkNodeDependency(20, { nodeVersion: '18.19.0', existsFn: () => true });
  assert.equal(oldNode.ok, false);
  assert.equal(oldNode.code, 'NODE_VERSION_UNSUPPORTED');

  const okNode = checkNodeDependency(20);
  assert.equal(okNode.ok, true);

  // 6. Missing Edge vs discovered Edge
  const noEdge = discoverEdgeExecutable({ existsFn: () => false, queryEdgeRegistryFn: () => null });
  assert.equal(noEdge.ok, false);
  assert.equal(noEdge.code, 'EDGE_NOT_FOUND');

  const regEdge = discoverEdgeExecutable({
    queryEdgeRegistryFn: () => 'C:\\CustomEdge\\msedge.exe',
    existsFn: (p) => p === 'C:\\CustomEdge\\msedge.exe',
  });
  assert.equal(regEdge.ok, true);
  assert.equal(regEdge.edgeExecutable, 'C:\\CustomEdge\\msedge.exe');
  assert.equal(regEdge.source, 'registry');
});

test('GOV-P2-3.4: Single-Instance Launch, Concurrent Double-Click, Focus Existing, Stale Lock Recovery, and Broker Isolation', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-launch-');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  const brokerStateDir = path.join(tmpRoot, 'broker-state');
  const consolePort = await getFreePort();
  const brokerPort = await getFreePort();

  // Start an isolated Broker to verify Launcher never touches or stops Broker (17, 35)
  const broker = await startBroker({
    port: brokerPort,
    stateDir: brokerStateDir,
    ownerToken: 'own_' + 'a'.repeat(43),
    token: 'wrk_' + 'b'.repeat(43),
    petToken: 'pet_' + 'c'.repeat(43),
  });

  let launchedUrl = null;
  let dialogCode = null;
  let focusCalls = 0;
  let browserOpenCalls = 0;
  let firstLaunchRes = null;

  try {
    // 1 & 4. Concurrent double-click behavior: one launches new, one focuses existing; single serverPid!
    const [r1, r2] = await Promise.all([
      launchOwnerConsole({
        port: consolePort,
        brokerPort,
        stateDir: brokerStateDir,
        runtimeDir,
        edgeExecutable: process.execPath, // stub existence check
        openBrowser: async (url) => {
          browserOpenCalls += 1;
          launchedUrl = url;
          return { mode: 'edge-app', pid: 55555, url };
        },
        focusWindow: async () => {
          focusCalls += 1;
          return true;
        },
        showDialog: async (code) => {
          dialogCode = code;
          return { pid: 66666 };
        },
      }),
      launchOwnerConsole({
        port: consolePort,
        brokerPort,
        stateDir: brokerStateDir,
        runtimeDir,
        edgeExecutable: process.execPath,
        openBrowser: async (url) => {
          browserOpenCalls += 1;
          launchedUrl = url;
          return { mode: 'edge-app', pid: 55556, url };
        },
        focusWindow: async () => {
          focusCalls += 1;
          return true;
        },
        showDialog: async (code) => {
          dialogCode = code;
          return { pid: 66667 };
        },
      }),
    ]);

    const modes = [r1.mode, r2.mode].sort();
    assert.deepEqual(modes, ['focused_existing', 'launched_new']);
    firstLaunchRes = r1.mode === 'launched_new' ? r1 : r2;
    const secondLaunchRes = r1.mode === 'focused_existing' ? r1 : r2;

    assert.equal(browserOpenCalls, 1);
    assert.equal(focusCalls, 1);
    assert.equal(secondLaunchRes.focusedWindow, true);
    assert.equal(secondLaunchRes.ownership.serverOwnedByLauncher, false);
    assert.equal(secondLaunchRes.ownership.serverPid, firstLaunchRes.ownership.serverPid);

    // 21-22. Clean URL with zero secrets
    assert.equal(launchedUrl, `http://127.0.0.1:${consolePort}`);
    assert.equal(launchedUrl.includes(dialogCode), false);
    assert.ok(typeof dialogCode === 'string' && dialogCode.length >= 16);

    // 2 & 3. Third launch when Owner Console & window already exist focuses existing without duplicate backend
    const r3 = await launchOwnerConsole({
      port: consolePort,
      brokerPort,
      runtimeDir,
      edgeExecutable: process.execPath,
      openBrowser: async () => { throw new Error('Should not open second browser when focusWindow succeeds'); },
      focusWindow: async (pid) => {
        assert.equal(pid, 55555);
        return true;
      },
      showDialog: async () => { throw new Error('Should not re-show dialog when focusing existing'); },
    });
    assert.equal(r3.mode, 'focused_existing');
    assert.equal(r3.ownership.serverPid, firstLaunchRes.ownership.serverPid);

    // 26. Session auth remains intact (unauthenticated /api/broker/status returns 401)
    const unauthApi = await httpGet(consolePort, '/api/broker/status');
    assert.equal(unauthApi.statusCode, 401);

    // 13-16. Shutdown refuses if PID was reused / wrong script; refuses if active window present
    const blockedActiveWin = await shutdownLauncherOwnedResources(firstLaunchRes.ownership, {
      hasActiveWindowFn: () => true,
      terminatePidFn: async () => { throw new Error('Must not terminate when active window present'); },
    });
    assert.equal(blockedActiveWin.ok, false);
    assert.equal(blockedActiveWin.code, 'ACTIVE_WINDOW_PRESENT');

    const blockedPidReuse = await shutdownLauncherOwnedResources(firstLaunchRes.ownership, {
      inspectProcessFn: async (pid) => ({
        status: 'FOUND',
        exists: true,
        pid,
        name: 'node.exe',
        executablePath: process.execPath,
        commandLine: 'node.exe unrelated-worker.js',
        ownerSid: 'S-1-5-21-TEST',
        creationDate: new Date().toISOString(),
      }),
      getCurrentUserSidFn: async () => 'S-1-5-21-TEST',
      terminatePidFn: async () => { throw new Error('Must not terminate unrelated Node process'); },
    });
    assert.equal(blockedPidReuse.ok, false);
    assert.equal(blockedPidReuse.code, 'PROCESS_IDENTITY_MISMATCH');

    // Clean shutdown of Launcher-owned server ONLY (must NOT stop Broker!)
    const shutRes = await shutdownLauncherOwnedResources(firstLaunchRes.ownership);
    assert.equal(shutRes.ok, true);
    assert.equal(shutRes.stoppedServer, true);
    assert.equal(fs.existsSync(path.join(runtimeDir, LAUNCHER_LOCK_FILE)), false);

    // 17. Broker must still be running and healthy!
    const brokerHealth = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: brokerPort,
        path: '/health',
        method: 'GET',
        headers: { host: `127.0.0.1:${brokerPort}`, authorization: `Bearer ${'own_' + 'a'.repeat(43)}` },
      }, (res) => resolve(res.statusCode));
      req.on('error', reject);
      req.end();
    });
    assert.equal(brokerHealth, 200);

    // 12 & 19. Stale launcher lock after crash (dead PID + closed port) is archived safely on next launch
    fs.writeFileSync(path.join(runtimeDir, LAUNCHER_LOCK_FILE), JSON.stringify({
      lockVersion: 1,
      serverPid: 999999,
      serverPort: consolePort,
      url: `http://127.0.0.1:${consolePort}`,
      startedAt: new Date(Date.now() - 60000).toISOString(),
    }), 'utf8');
    const rRecovered = await launchOwnerConsole({
      port: consolePort,
      brokerPort,
      stateDir: brokerStateDir,
      runtimeDir,
      edgeExecutable: process.execPath,
      openBrowser: async (url) => ({ mode: 'edge-app', pid: 55557, url }),
      showDialog: async () => ({ pid: 66668 }),
    });
    assert.equal(rRecovered.mode, 'launched_new');
    const staleBaks = fs.readdirSync(runtimeDir).filter((f) => f.startsWith('.launcher.lock.stale.'));
    assert.equal(staleBaks.length, 1);
    await shutdownLauncherOwnedResources(rRecovered.ownership);
  } finally {
    if (firstLaunchRes && firstLaunchRes.serverProc && firstLaunchRes.serverProc.exitCode === null) {
      try { firstLaunchRes.serverProc.kill(); } catch {}
    }
    await broker.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-3.4: Startup Timeout, Early Crash, Ambiguous Lock Refusal, and Packaging / Shortcut / Uninstall Verification', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-pkg-');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });

  try {
    // 19b. Ambiguous .launcher.lock (INSPECTION_FAILED) is never deleted.
    const lockPath = path.join(runtimeDir, LAUNCHER_LOCK_FILE);
    fs.writeFileSync(lockPath, JSON.stringify({ lockVersion: 1, serverPid: 12345, serverPort: 59999 }), 'utf8');
    await assert.rejects(
      () => launchOwnerConsole({
        runtimeDir,
        edgeExecutable: process.execPath,
        inspectProcessFn: async () => ({ status: 'INSPECTION_FAILED', exists: false, error: 'CIM denied' }),
      }),
      (err) => err.code === 'PROCESS_INSPECTION_FAILED'
    );
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(lockPath);

    // 8. Backend startup timeout
    const { EventEmitter } = require('node:events');
    await assert.rejects(
      () => launchOwnerConsole({
        runtimeDir,
        edgeExecutable: process.execPath,
        startupTimeoutMs: 150,
        spawnFn: () => {
          const fake = new EventEmitter();
          fake.pid = 77777;
          fake.stdout = new EventEmitter();
          fake.stderr = new EventEmitter();
          fake.kill = () => {};
          return fake;
        },
      }),
      (err) => err.code === 'BACKEND_START_TIMEOUT'
    );

    // 9 & 11. Backend early exit with token redaction in error message
    await assert.rejects(
      () => launchOwnerConsole({
        runtimeDir,
        edgeExecutable: process.execPath,
        spawnFn: () => {
          const fake = new EventEmitter();
          fake.pid = 77778;
          fake.stdout = new EventEmitter();
          fake.stderr = new EventEmitter();
          fake.kill = () => {};
          setImmediate(() => {
            fake.stderr.emit('data', Buffer.from('Fatal error own_ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678901234567'));
            fake.emit('exit', 1);
          });
          return fake;
        },
      }),
      (err) => err.code === 'BACKEND_EARLY_EXIT' && !err.message.includes('own_ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    );

    // Packaging verification: EXE PE subsystem === 2 (WindowsGUI), isolated install & uninstall preserve credentials
    const exePath = path.resolve(__dirname, '..', 'packaging', 'dist', 'GovernanceLauncher.exe');
    assert.equal(fs.existsSync(exePath), true, 'GovernanceLauncher.exe must exist');
    const exeBytes = fs.readFileSync(exePath);
    const peOffset = exeBytes.readInt32LE(0x3c);
    const subsystem = exeBytes.readUInt16LE(peOffset + 24 + 68);
    assert.equal(subsystem, 2, 'GovernanceLauncher.exe must be WindowsGUI subsystem (2)');

    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    const uninstallScript = path.resolve(__dirname, '..', 'packaging', 'uninstall-governance.ps1');
    const isolatedRoot = path.join(tmpRoot, 'GovInstallTest');
    const appDir = path.join(isolatedRoot, 'App');
    const desktopDir = path.join(isolatedRoot, 'Desktop');
    const startMenuDir = path.join(isolatedRoot, 'StartMenu');
    const fakeCredDir = path.join(isolatedRoot, 'credentials');
    fs.mkdirSync(fakeCredDir, { recursive: true });
    const fakeCredFile = path.join(fakeCredDir, 'pet-token.dpapi.json');
    fs.writeFileSync(fakeCredFile, '{"version":1,"preserve":true}', 'utf8');

    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    assert.equal(fs.existsSync(path.join(appDir, 'GovernanceLauncher.exe')), true);
    assert.equal(fs.existsSync(path.join(appDir, 'governance.ico')), true);
    assert.equal(fs.existsSync(path.join(desktopDir, 'Governance.lnk')), true);
    assert.equal(fs.existsSync(path.join(startMenuDir, 'Governance.lnk')), true);
    assert.equal(fs.readFileSync(fakeCredFile, 'utf8'), '{"version":1,"preserve":true}');

    // Inspect shortcut target & working directory
    const scInfo = JSON.parse(execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${path.join(desktopDir, 'Governance.lnk').replace(/'/g, "''")}'); @{ target = $s.TargetPath; wd = $s.WorkingDirectory; icon = $s.IconLocation } | ConvertTo-Json -Compress`,
    ], { encoding: 'utf8', windowsHide: true }).trim());
    assert.equal(scInfo.target.toLowerCase(), path.join(appDir, 'GovernanceLauncher.exe').toLowerCase());
    assert.equal(scInfo.wd.toLowerCase(), appDir.toLowerCase());

    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', uninstallScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    assert.equal(fs.existsSync(path.join(desktopDir, 'Governance.lnk')), false);
    assert.equal(fs.existsSync(appDir), false);
    // Credentials preserved across uninstall!
    assert.equal(fs.existsSync(fakeCredFile), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

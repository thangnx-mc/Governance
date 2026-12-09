const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { startBroker } = require('../../broker/src/broker');
const { inspectWindowsProcess, terminateProcessByPid } = require('../src/windows-inspect');
const {
  LAUNCHER_LOCK_FILE,
  validateInstallation,
  checkNodeDependency,
  discoverEdgeExecutable,
  commandLineMatchesScript,
  isVerifiedServerProcess,
  getCoordinatorCleanupBudgetMs,
  cleanupSpawnedServerOnAbort,
  shutdownLauncherOwnedResources,
  readBootstrapFromPipe,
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

    // 21-22. Clean URL with zero secrets, and no bootstrap dialog on normal startup (GOV-P2-4.1)
    assert.equal(launchedUrl, `http://127.0.0.1:${consolePort}`);
    assert.equal(dialogCode, null);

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
      autoStart: false,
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

test('GOV-P2-3.4-C1: Actual GovernanceLauncher.exe Startup Handshake, Long-Running Coordinator, Strict Identity, and Handshake Edge Cases', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  const brokerStateDir = path.join(tmpRoot, 'broker-state');
  const instrumentPath = path.join(tmpRoot, 'instrument.jsonl');
  const consolePort = await getFreePort();
  const brokerPort = await getFreePort();

  // C1-03: Strict isVerifiedServerProcess rejects wrong executable name / wrong path even when commandLine matches.
  const serverScript = path.resolve(__dirname, '..', 'src', 'server.js');
  const baseProc = {
    status: 'FOUND',
    exists: true,
    pid: 11111,
    name: path.basename(process.execPath),
    executablePath: process.execPath,
    commandLine: `"${process.execPath}" "${serverScript}"`,
    ownerSid: 'S-1-5-21-CURRENT',
    creationDate: new Date(Date.now() - 1000).toISOString(),
  };
  assert.equal(isVerifiedServerProcess(baseProc, { serverPid: 11111 }, serverScript, 'S-1-5-21-CURRENT', process.execPath).ok, true);
  assert.equal(
    isVerifiedServerProcess({ ...baseProc, name: 'evil.exe' }, { serverPid: 11111 }, serverScript, 'S-1-5-21-CURRENT', process.execPath).reason,
    'EXECUTABLE_NAME_MISMATCH'
  );
  assert.equal(
    isVerifiedServerProcess({ ...baseProc, executablePath: 'C:\\Temp\\evil\\node.exe' }, { serverPid: 11111 }, serverScript, 'S-1-5-21-CURRENT', process.execPath).reason,
    'EXECUTABLE_PATH_MISMATCH'
  );

  const broker = await startBroker({
    port: brokerPort,
    stateDir: brokerStateDir,
    ownerToken: 'own_' + 'a'.repeat(43),
    token: 'wrk_' + 'b'.repeat(43),
    petToken: 'pet_' + 'c'.repeat(43),
  });

  let spawnedLauncherPid = null;
  let spawnedServerPid = null;

  try {
    // Install into isolated temp AppDir.
    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');
    assert.equal(fs.existsSync(installedExe), true);

    // 1-12 (C1-04): Run the ACTUAL compiled GovernanceLauncher.exe!
    const startedAtMs = Date.now();
    execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_RUNTIME_DIR: runtimeDir,
        OWNER_CONSOLE_PORT: String(consolePort),
        BROKER_PORT: String(brokerPort),
        BROKER_STATE_DIR: brokerStateDir,
        GOVERNANCE_TEST_INSTRUMENT_PATH: instrumentPath,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS: '20000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 20000,
    });
    const elapsedMs = Date.now() - startedAtMs;
    assert.ok(elapsedMs < 19000, `EXE exited in ${elapsedMs}ms without blocking indefinitely`);

    // Verify .launcher.lock was written and both coordinator & server remain alive!
    const lockPath = path.join(runtimeDir, LAUNCHER_LOCK_FILE);
    assert.equal(fs.existsSync(lockPath), true);
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    spawnedLauncherPid = lock.launcherPid;
    spawnedServerPid = lock.serverPid;
    assert.ok(Number.isInteger(spawnedLauncherPid) && spawnedLauncherPid > 0);
    assert.ok(Number.isInteger(spawnedServerPid) && spawnedServerPid > 0);

    const coordProc = await inspectWindowsProcess(spawnedLauncherPid);
    assert.equal(coordProc.status, 'FOUND');
    assert.equal(coordProc.exists, true);

    const srvProc = await inspectWindowsProcess(spawnedServerPid);
    assert.equal(srvProc.status, 'FOUND');
    assert.equal(srvProc.exists, true);

    // Verify instrumented Edge App Mode launch (clean URL) and NO WinForms Bootstrap dialog on normal startup (GOV-P2-4.1).
    const events = fs.readFileSync(instrumentPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const edgeEvt = events.find((e) => e.event === 'edge_launch_attempted');
    const dialogEvt = events.find((e) => e.event === 'dialog_launched');
    assert.ok(edgeEvt && edgeEvt.url === `http://127.0.0.1:${consolePort}`);
    assert.equal(dialogEvt, undefined);

    // Verify Owner Console HTTP responds & unauthenticated API remains 401.
    const rootPage = await httpGet(consolePort, '/');
    assert.equal(rootPage.statusCode, 200);
    const unauthApi = await httpGet(consolePort, '/api/broker/status');
    assert.equal(unauthApi.statusCode, 401);

    // GOV-P2-4.1: Compiled GovernanceLauncher.exe armed one-time unlock -> POST /api/auth/launcher-exchange succeeds once.
    const exchRes = await new Promise((resolve, reject) => {
      const payload = '{}';
      const req = http.request({
        hostname: '127.0.0.1',
        port: consolePort,
        path: '/api/auth/launcher-exchange',
        method: 'POST',
        headers: {
          host: `127.0.0.1:${consolePort}`,
          origin: `http://127.0.0.1:${consolePort}`,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
        },
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: JSON.parse(body || '{}') }));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.equal(exchRes.statusCode, 200);
    assert.equal(exchRes.body.ok, true);
    assert.ok(typeof exchRes.body.csrfToken === 'string' && exchRes.body.csrfToken.length >= 16);
    const setCookie = Array.isArray(exchRes.headers['set-cookie']) ? exchRes.headers['set-cookie'][0] : exchRes.headers['set-cookie'];
    assert.ok(typeof setCookie === 'string' && setCookie.startsWith('gov_session=') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));

    // Replay of launcher-exchange must fail closed with 401.
    const replayRes = await new Promise((resolve, reject) => {
      const payload = '{}';
      const req = http.request({
        hostname: '127.0.0.1',
        port: consolePort,
        path: '/api/auth/launcher-exchange',
        method: 'POST',
        headers: {
          host: `127.0.0.1:${consolePort}`,
          origin: `http://127.0.0.1:${consolePort}`,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
        },
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode, body: JSON.parse(body || '{}') }));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.equal(replayRes.statusCode, 401);

    // Verify Broker is still running and untouched.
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

    // C1-05 (2, 3, 4, 7): Test GovernanceLauncher.exe handshake validation, early exit, timeout, and large output non-deadlock.
    const malformedScript = path.join(tmpRoot, 'malformed-coord.js');
    fs.writeFileSync(malformedScript, 'console.log("GOVERNANCE_LAUNCHER_READY {\\"ok\\":false}"); process.exit(2);\n', 'utf8');
    assert.throws(() => execFileSync(installedExe, [], {
      env: { ...process.env, GOVERNANCE_TEST_COORDINATOR_SCRIPT: malformedScript, GOVERNANCE_NO_ERROR_DIALOG: '1' },
      windowsHide: true,
      timeout: 8000,
    }));

    const timeoutScript = path.join(tmpRoot, 'timeout-coord.js');
    fs.writeFileSync(timeoutScript, 'setTimeout(() => process.exit(0), 1000);\n', 'utf8');
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: timeoutScript,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS: '300',
      },
      windowsHide: true,
      timeout: 8000,
    }));
    await new Promise((r) => setTimeout(r, 1100));

    const floodScript = path.join(tmpRoot, 'flood-coord.js');
    fs.writeFileSync(
      floodScript,
      [
        'for (let i = 0; i < 200; i++) {',
        '  process.stdout.write("DIAG_" + "X".repeat(512) + "\\n");',
        '  process.stderr.write("ERR_DIAG_" + "Y".repeat(512) + "\\n");',
        '}',
        'process.stdout.write("GOVERNANCE_LAUNCHER_READY " + JSON.stringify({ ok: true, pid: process.pid }) + "\\n");',
        'setTimeout(() => process.exit(0), 50);',
      ].join('\n'),
      'utf8'
    );
    execFileSync(installedExe, [], {
      env: { ...process.env, GOVERNANCE_TEST_COORDINATOR_SCRIPT: floodScript, GOVERNANCE_NO_ERROR_DIALOG: '1' },
      windowsHide: true,
      timeout: 10000,
    });
    await new Promise((r) => setTimeout(r, 350));
  } finally {
    // Clean up ONLY the verified test-owned server (+ its Named Pipe child) & coordinator processes.
    if (spawnedServerPid) {
      try { await terminateProcessByPid(spawnedServerPid); } catch {}
    }
    if (spawnedLauncherPid) {
      try { await terminateProcessByPid(spawnedLauncherPid); } catch {}
    }
    await broker.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Fallback for Windows transient handle / read-only attribute cleanup on temp dir.
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-3.4-C1-R1: Startup Timeout Cancellation (Pre/Post Backend Spawn) & Strict Handshake Identity', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-r1-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  const existingRuntimeDir = path.join(tmpRoot, 'existing-runtime');
  const brokerStateDir = path.join(tmpRoot, 'broker-state');
  const consolePort = await getFreePort();
  const existingConsolePort = await getFreePort();
  const brokerPort = await getFreePort();

  const broker = await startBroker({
    port: brokerPort,
    stateDir: brokerStateDir,
    ownerToken: 'own_' + 'a'.repeat(43),
    token: 'wrk_' + 'b'.repeat(43),
    petToken: 'pet_' + 'c'.repeat(43),
  });

  // Start an unrelated Node.js process and an existing Owner Console instance to verify neither is touched.
  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  let existingLaunch = null;

  try {
    existingLaunch = await launchOwnerConsole({
      port: existingConsolePort,
      brokerPort,
      runtimeDir: existingRuntimeDir,
      edgeExecutable: process.execPath,
      openBrowser: async (url) => ({ mode: 'existing-test-edge', pid: 44444, url }),
      showDialog: async () => ({ pid: 44445 }),
    });
    assert.equal(existingLaunch.mode, 'launched_new');

    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');

    // C1-R1-02: Strict Handshake Identity rejections (wrong PID, duplicate PID, wrong types, trailing data, malformed JSON).
    const badHandshakes = [
      'GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":9999999}\n',
      'GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":1,"pid":' + process.pid + '}\n',
      'GOVERNANCE_LAUNCHER_READY {"ok":"true","pid":123}\n',
      'GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":"123"}\n',
      'GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":12.5}\n',
      'GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":123} trailing\n',
      'GOVERNANCE_LAUNCHER_READY {not-json}\n',
    ];
    for (let i = 0; i < badHandshakes.length; i += 1) {
      const badScript = path.join(tmpRoot, `bad-hs-${i}.js`);
      const body = badHandshakes[i].replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
      fs.writeFileSync(badScript, `process.stdout.write('${body}'); setTimeout(() => process.exit(0), 50);\n`, 'utf8');
      assert.throws(() => execFileSync(installedExe, [], {
        env: { ...process.env, GOVERNANCE_TEST_COORDINATOR_SCRIPT: badScript, GOVERNANCE_NO_ERROR_DIALOG: '1' },
        windowsHide: true,
        stdio: 'ignore',
        timeout: 8000,
      }), `Expected handshake case ${i} to be rejected`);
    }

    // C1-R1-03 (Stage 1 - before backend spawn): Coordinator stays alive 60s unless cancelled; EXE times out and cancels exact coordinator PID.
    const preSpawnPidFile = path.join(tmpRoot, 'prespawn-pid.txt');
    const preSpawnScript = path.join(tmpRoot, 'prespawn-hang.js');
    fs.writeFileSync(preSpawnScript, [
      `const fs = require('node:fs');`,
      `fs.writeFileSync(${JSON.stringify(preSpawnPidFile)}, String(process.pid), 'utf8');`,
      `setInterval(() => {}, 60000);`,
      `process.stdin.on('data', (c) => { if (String(c).includes('GOVERNANCE_LAUNCHER_CANCEL')) process.exit(124); });`,
      `process.stdin.resume();`,
    ].join('\n'), 'utf8');

    const t0 = Date.now();
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: preSpawnScript,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS: '350',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '3000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    }));
    const tPreElapsed = Date.now() - t0;
    assert.ok(tPreElapsed < 4500, `Pre-spawn timeout+cancel took ${tPreElapsed}ms`);
    const prePid = Number(fs.readFileSync(preSpawnPidFile, 'utf8').trim());
    assert.ok(prePid > 0);
    const preCheck = await inspectWindowsProcess(prePid);
    assert.equal(preCheck.status, 'NOT_FOUND', 'Pre-spawn coordinator must no longer be alive after cancellation');

    // C1-R1-03 (Stage 2 - after backend spawn, before readiness): Real launchOwnerConsole spawns real server.js,
    // then stalls in openBrowser; EXE times out, cancels coordinator, and both coordinator & spawned server.js are terminated!
    const postSpawnInfoFile = path.join(tmpRoot, 'postspawn-info.json');
    const postSpawnScript = path.join(tmpRoot, 'postspawn-hang.js');
    const launcherModulePath = path.join(appDir, 'implementation', 'owner-console', 'bin', 'launch-owner-console.js');
    fs.writeFileSync(postSpawnScript, [
      `const fs = require('node:fs');`,
      `const { launchOwnerConsole, CANCEL_SIGNAL_LINE } = require(${JSON.stringify(launcherModulePath)});`,
      `const ac = new AbortController();`,
      `let buf = '';`,
      `process.stdin.on('data', (c) => {`,
      `  buf += c.toString('utf8');`,
      `  if (buf.includes(CANCEL_SIGNAL_LINE)) ac.abort();`,
      `});`,
      `process.stdin.resume();`,
      `launchOwnerConsole({`,
      `  signal: ac.signal,`,
      `  port: ${consolePort},`,
      `  brokerPort: ${brokerPort},`,
      `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  edgeExecutable: process.execPath,`,
      `  spawnFn: (...args) => {`,
      `    const child = require('node:child_process').spawn(...args);`,
      `    fs.writeFileSync(${JSON.stringify(postSpawnInfoFile)}, JSON.stringify({ coordPid: process.pid, serverPid: child.pid }), 'utf8');`,
      `    return child;`,
      `  },`,
      `  openBrowser: () => new Promise((resolve) => {`,
      `    // Deliberately hang until cancelled so coordinator remains alive past EXE timeout.`,
      `    ac.signal.addEventListener('abort', () => resolve({ mode: 'aborted' }), { once: true });`,
      `  }),`,
      `  showDialog: async () => ({ pid: null }),`,
      `}).then(() => process.exit(0)).catch(() => process.exit(1));`,
    ].join('\n'), 'utf8');

    const t1 = Date.now();
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: postSpawnScript,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS: '1500',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '4000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 12000,
    }));
    const tPostElapsed = Date.now() - t1;
    assert.ok(tPostElapsed < 8000, `Post-spawn timeout+cancel took ${tPostElapsed}ms`);

    const postInfo = JSON.parse(fs.readFileSync(postSpawnInfoFile, 'utf8'));
    assert.ok(postInfo.coordPid > 0 && postInfo.serverPid > 0);

    // Give Windows a brief moment to finalize process table cleanup, then verify BOTH are NOT_FOUND.
    await new Promise((r) => setTimeout(r, 250));
    const coordCheck = await inspectWindowsProcess(postInfo.coordPid);
    const serverCheck = await inspectWindowsProcess(postInfo.serverPid);
    assert.equal(coordCheck.status, 'NOT_FOUND', 'Cancelled coordinator must no longer be alive');
    assert.equal(serverCheck.status, 'NOT_FOUND', 'Spawned Owner Console backend must be terminated on cancellation');
    assert.equal(fs.existsSync(path.join(runtimeDir, LAUNCHER_LOCK_FILE)), false, 'Cancelled attempt lock must not remain');

    // Verify no delayed Owner Console startup occurs on consolePort.
    await assert.rejects(() => httpGet(consolePort, '/'));

    // Verify unrelated Node.js process, existing Owner Console, and Broker ALL remain alive!
    const unrelatedCheck = await inspectWindowsProcess(unrelatedNode.pid);
    assert.equal(unrelatedCheck.status, 'FOUND', 'Unrelated Node.js process must remain alive');

    const existingCheck = await inspectWindowsProcess(existingLaunch.ownership.serverPid);
    assert.equal(existingCheck.status, 'FOUND', 'Existing Owner Console backend must remain alive');
    const existingHttp = await httpGet(existingConsolePort, '/');
    assert.equal(existingHttp.statusCode, 200);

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
  } finally {
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    if (existingLaunch && existingLaunch.ownership) {
      try { await shutdownLauncherOwnedResources(existingLaunch.ownership); } catch {}
    }
    await broker.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-3.4-C1-R2: Unified Cancellation Deadline, Backend Termination Verification, and Unresponsive Coordinator Fallback', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-r2-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const consolePort = await getFreePort();
  const brokerPort = await getFreePort();

  // 1. Unified deadline budget check: coordinator cleanup budget is strictly < total cancel timeout.
  assert.equal(getCoordinatorCleanupBudgetMs({ cancelTimeoutMs: 10000 }), 7500);
  assert.ok(getCoordinatorCleanupBudgetMs({ cancelTimeoutMs: 2000 }) < 2000);

  // 2. Deliberately delayed backend termination (FOUND -> FOUND -> NOT_FOUND within budget) succeeds.
  let pollCountDelayed = 0;
  const fakeChild = { pid: 88881, exitCode: null, signalCode: null, kill: () => {} };
  const attemptPath = path.join(runtimeDir, `.launcher.attempt.${process.pid}.json`);
  fs.writeFileSync(attemptPath, JSON.stringify({ pid: process.pid, serverPid: 88881 }), 'utf8');
  const delayedRes = await cleanupSpawnedServerOnAbort(fakeChild, runtimeDir, {
    cancelTimeoutMs: 2000,
    terminatePidFn: async () => true,
    inspectProcessFn: async () => {
      pollCountDelayed += 1;
      return pollCountDelayed < 3
        ? { status: 'FOUND', exists: true, pid: 88881 }
        : { status: 'NOT_FOUND', exists: false, pid: 88881 };
    },
  });
  assert.equal(delayedRes.ok, true);
  assert.equal(delayedRes.backendVerifiedGone, true);
  assert.equal(fs.existsSync(attemptPath), false);

  // 3. Backend termination exceeding coordinator cleanup window fails closed with BACKEND_STILL_ALIVE and preserves ownership evidence.
  fs.writeFileSync(attemptPath, JSON.stringify({ pid: process.pid, serverPid: 88882 }), 'utf8');
  const stuckChild = { pid: 88882, exitCode: null, signalCode: null, kill: () => {} };
  const stuckRes = await cleanupSpawnedServerOnAbort(stuckChild, runtimeDir, {
    cancelTimeoutMs: 600,
    terminatePidFn: async () => true,
    inspectProcessFn: async () => ({ status: 'FOUND', exists: true, pid: 88882 }),
  });
  assert.equal(stuckRes.ok, false);
  assert.equal(stuckRes.code, 'BACKEND_STILL_ALIVE');
  assert.equal(stuckRes.backendVerifiedGone, false);
  assert.equal(fs.existsSync(attemptPath), true);
  fs.unlinkSync(attemptPath);

  // 6. Process inspection returning INSPECTION_FAILED is treated as unverified, never NOT_FOUND.
  fs.writeFileSync(attemptPath, JSON.stringify({ pid: process.pid, serverPid: 88883 }), 'utf8');
  const failInspectChild = { pid: 88883, exitCode: null, signalCode: null, kill: () => {} };
  const failInspectRes = await cleanupSpawnedServerOnAbort(failInspectChild, runtimeDir, {
    cancelTimeoutMs: 600,
    terminatePidFn: async () => true,
    inspectProcessFn: async () => ({ status: 'INSPECTION_FAILED', exists: false, pid: 88883, error: 'CIM denied' }),
  });
  assert.equal(failInspectRes.ok, false);
  assert.equal(failInspectRes.code, 'BACKEND_INSPECTION_FAILED');
  assert.equal(failInspectRes.backendVerifiedGone, false);
  assert.equal(fs.existsSync(attemptPath), true);
  fs.unlinkSync(attemptPath);

  // 4 & 5. Real GovernanceLauncher.exe with unresponsive coordinator that spawns a real server.js
  // and ignores GOVERNANCE_LAUNCHER_CANCEL: EXE kills coordinator after cancelTimeoutMs AND
  // independently verifies & terminates the orphaned server.js!
  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  let trackedServerPid = null;
  let trackedCoordPid = null;

  try {
    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');
    const serverScriptPath = path.join(appDir, 'implementation', 'owner-console', 'src', 'server.js');
    const spawnInfoFile = path.join(tmpRoot, 'unresponsive-spawn.json');
    const unresponsiveScript = path.join(tmpRoot, 'unresponsive-coord.js');
    fs.writeFileSync(unresponsiveScript, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const srv = spawn(process.execPath, [${JSON.stringify(serverScriptPath)}], {`,
      `  cwd: ${JSON.stringify(path.dirname(serverScriptPath))},`,
      `  env: { ...process.env, OWNER_CONSOLE_PORT: '${consolePort}', BROKER_PORT: '${brokerPort}' },`,
      `  windowsHide: true,`,
      `  stdio: ['ignore', 'pipe', 'pipe'],`,
      `});`,
      `fs.writeFileSync(${JSON.stringify(spawnInfoFile)}, JSON.stringify({ coordPid: process.pid, serverPid: srv.pid }), 'utf8');`,
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid,`,
      `  serverPid: srv.pid,`,
      `  nodeExecutable: process.execPath,`,
      `  serverPath: ${JSON.stringify(serverScriptPath)},`,
      `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `}) + '\\n');`,
      `// Deliberately ignore stdin cancel and hang for 60s.`,
      `setInterval(() => {}, 60000);`,
    ].join('\n'), 'utf8');

    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: unresponsiveScript,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS: '800',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '1000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 15000,
    }));

    const info = JSON.parse(fs.readFileSync(spawnInfoFile, 'utf8'));
    trackedCoordPid = info.coordPid;
    trackedServerPid = info.serverPid;

    const coordCheck = await inspectWindowsProcess(trackedCoordPid);
    const serverCheck = await inspectWindowsProcess(trackedServerPid);
    assert.equal(coordCheck.status, 'NOT_FOUND', 'Unresponsive coordinator must be terminated');
    assert.equal(serverCheck.status, 'NOT_FOUND', 'Orphaned server.js must be independently terminated by EXE fallback');

    const unrelatedCheck = await inspectWindowsProcess(unrelatedNode.pid);
    assert.equal(unrelatedCheck.status, 'FOUND', 'Unrelated Node.js process must remain alive');
  } finally {
    if (trackedServerPid) { try { await terminateProcessByPid(trackedServerPid); } catch {} }
    if (trackedCoordPid) { try { await terminateProcessByPid(trackedCoordPid); } catch {} }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-3.4-C1-R3: Early Coordinator Exit Cleanup, Bounded PowerShell Inspection, and Strict Two-Phase Backend Identity', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-r3-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const consolePort = await getFreePort();
  const brokerPort = await getFreePort();

  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  const trackedPidsToCleanup = [];

  try {
    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');
    const serverScriptPath = path.join(appDir, 'implementation', 'owner-console', 'src', 'server.js');

    // 1 & 2. Coordinator exits early (exit code 7) after spawning real server.js & emitting SPAWNED without READY:
    // EXE must NOT leave server.js orphaned; must independently clean it up and confirm NOT_FOUND!
    const earlySpawnInfo = path.join(tmpRoot, 'early-spawn.json');
    const earlyCoord = path.join(tmpRoot, 'early-exit-coord.js');
    fs.writeFileSync(earlyCoord, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const srv = spawn(process.execPath, [${JSON.stringify(serverScriptPath)}], {`,
      `  cwd: ${JSON.stringify(path.dirname(serverScriptPath))},`,
      `  env: { ...process.env, OWNER_CONSOLE_PORT: '${consolePort}', BROKER_PORT: '${brokerPort}' },`,
      `  windowsHide: true,`,
      `  stdio: ['ignore', 'pipe', 'pipe'],`,
      `});`,
      `fs.writeFileSync(${JSON.stringify(earlySpawnInfo)}, JSON.stringify({ coordPid: process.pid, serverPid: srv.pid }), 'utf8');`,
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid,`,
      `  serverPid: srv.pid,`,
      `  nodeExecutable: process.execPath,`,
      `  serverPath: ${JSON.stringify(serverScriptPath)},`,
      `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  startedAt: new Date().toISOString(),`,
      `}) + '\\n');`,
      `setTimeout(() => process.exit(7), 200);`,
    ].join('\n'), 'utf8');

    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: earlyCoord,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '8000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 15000,
    }));

    const earlyInfo = JSON.parse(fs.readFileSync(earlySpawnInfo, 'utf8'));
    trackedPidsToCleanup.push(earlyInfo.serverPid);
    const earlySrvCheck = await inspectWindowsProcess(earlyInfo.serverPid);
    assert.equal(earlySrvCheck.status, 'NOT_FOUND', 'Early-exit coordinator must not leave spawned server.js orphaned');

    // 3. Hung PowerShell/CIM inspection is bounded by the overall cleanup deadline and killed cleanly.
    const hungInspectPs = path.join(tmpRoot, 'hung-inspect.ps1');
    fs.writeFileSync(hungInspectPs, 'Start-Sleep -Seconds 30\n', 'utf8');
    const hungSrv = spawn(process.execPath, [serverScriptPath], {
      cwd: path.dirname(serverScriptPath),
      env: { ...process.env, OWNER_CONSOLE_PORT: String(await getFreePort()), BROKER_PORT: String(brokerPort) },
      windowsHide: true,
      stdio: 'ignore',
    });
    trackedPidsToCleanup.push(hungSrv.pid);

    const hungCoord = path.join(tmpRoot, 'hung-inspect-coord.js');
    fs.writeFileSync(hungCoord, [
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid,`,
      `  serverPid: ${hungSrv.pid},`,
      `  nodeExecutable: ${JSON.stringify(process.execPath)},`,
      `  serverPath: ${JSON.stringify(serverScriptPath)},`,
      `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  startedAt: new Date().toISOString(),`,
      `}) + '\\n');`,
      `setTimeout(() => process.exit(9), 100);`,
    ].join('\n'), 'utf8');

    const tHungStart = Date.now();
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: hungCoord,
        GOVERNANCE_TEST_INSPECT_SCRIPT: hungInspectPs,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '1200',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 6000,
    }));
    const tHungElapsed = Date.now() - tHungStart;
    assert.ok(tHungElapsed < 3500, `Hung PowerShell inspection was bounded (${tHungElapsed}ms)`);
    // hungSrv was NOT killed because inspection timed out (fail closed!).
    const hungSrvAlive = await inspectWindowsProcess(hungSrv.pid);
    assert.equal(hungSrvAlive.status, 'FOUND');
    await terminateProcessByPid(hungSrv.pid);

    // Helper for strict identity tests (4, 5, 6): uses unrelatedNode.pid as target PID and verifies EXE NEVER kills it!
    const runStrictCase = (psBodyLines, extraEnv = {}) => {
      const psFile = path.join(tmpRoot, `inspect-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`);
      fs.writeFileSync(psFile, psBodyLines.join('\n') + '\n', 'utf8');
      const coordFile = path.join(tmpRoot, `coord-${Date.now()}-${Math.random().toString(16).slice(2)}.js`);
      const attemptFile = path.join(runtimeDir, `.launcher.attempt.strict.json`);
      fs.writeFileSync(coordFile, [
        `const fs = require('node:fs');`,
        `fs.writeFileSync(${JSON.stringify(path.join(runtimeDir, '.launcher.attempt.' + 'PLACEHOLDER.json'))}.replace('PLACEHOLDER', String(process.pid)), '{}', 'utf8');`,
        `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
        `  pid: process.pid,`,
        `  serverPid: ${unrelatedNode.pid},`,
        `  nodeExecutable: ${JSON.stringify(process.execPath)},`,
        `  serverPath: ${JSON.stringify(serverScriptPath)},`,
        `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
        `  startedAt: new Date().toISOString(),`,
        `}) + '\\n');`,
        `setTimeout(() => process.exit(8), 50);`,
      ].join('\n'), 'utf8');

      assert.throws(() => execFileSync(installedExe, [], {
        env: {
          ...process.env,
          GOVERNANCE_TEST_COORDINATOR_SCRIPT: coordFile,
          GOVERNANCE_TEST_INSPECT_SCRIPT: psFile,
          GOVERNANCE_NO_ERROR_DIALOG: '1',
          GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '2500',
          ...extraEnv,
        },
        windowsHide: true,
        stdio: 'ignore',
        timeout: 8000,
      }));
      if (fs.existsSync(attemptFile)) fs.unlinkSync(attemptFile);
    };

    const currentSid = (await inspectWindowsProcess(unrelatedNode.pid)).ownerSid;
    const validFound = JSON.stringify({
      status: 'FOUND',
      pid: unrelatedNode.pid,
      name: path.basename(process.execPath),
      executablePath: process.execPath,
      commandLine: `"${process.execPath}" "${serverScriptPath}"`,
      ownerSid: currentSid,
      creationDate: new Date(Date.now() - 1000).toISOString(),
    });

    // 4. Initial inspection succeeds, reinspection returns INSPECTION_FAILED -> fails closed, unrelatedNode untouched.
    const counterFile4 = path.join(tmpRoot, 'c4.txt');
    runStrictCase([
      `$cf = '${counterFile4.replace(/'/g, "''")}'`,
      '$n = if (Test-Path $cf) { [int](Get-Content $cf) + 1 } else { 1 }',
      'Set-Content -Path $cf -Value $n',
      `if ($n -eq 1) { Write-Output '${validFound.replace(/'/g, "''")}'; exit 0 }`,
      'Write-Error "Simulated reinspection failure"; exit 1',
    ]);

    // 5. Backend identity changes between initial inspection and termination (CreationDate changed = PID reuse!) -> fails closed.
    const counterFile5 = path.join(tmpRoot, 'c5.txt');
    const reusedFound = JSON.stringify({
      ...JSON.parse(validFound),
      creationDate: new Date(Date.now() + 60000).toISOString(),
    });
    runStrictCase([
      `$cf = '${counterFile5.replace(/'/g, "''")}'`,
      '$n = if (Test-Path $cf) { [int](Get-Content $cf) + 1 } else { 1 }',
      'Set-Content -Path $cf -Value $n',
      `if ($n -eq 1) { Write-Output '${validFound.replace(/'/g, "''")}'; exit 0 }`,
      `Write-Output '${reusedFound.replace(/'/g, "''")}'; exit 0`,
    ]);

    // 6. Missing executablePath, commandLine, ownerSid, or creationDate -> fails closed.
    for (const field of ['executablePath', 'commandLine', 'ownerSid', 'creationDate']) {
      const incomplete = JSON.parse(validFound);
      delete incomplete[field];
      runStrictCase([`Write-Output '${JSON.stringify(incomplete).replace(/'/g, "''")}'; exit 0`]);
    }

    // 8. Verify unrelatedNode remained alive across ALL strict-identity fail-closed checks!
    const unrelatedFinal = await inspectWindowsProcess(unrelatedNode.pid);
    assert.equal(unrelatedFinal.status, 'FOUND', 'Unrelated Node.js must never be terminated on failed identity/reinspection');
  } finally {
    for (const p of trackedPidsToCleanup) {
      try { await terminateProcessByPid(p); } catch {}
    }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-3.4-C1-R4: Exact PID Evidence, Spawn-Time Identity Bounds, and Immediate Early-Exit Output Drain', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-r4-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const brokerPort = await getFreePort();

  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  const trackedPids = [];

  try {
    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');
    const serverScriptPath = path.join(appDir, 'implementation', 'owner-console', 'src', 'server.js');
    const currentSid = (await inspectWindowsProcess(unrelatedNode.pid)).ownerSid;
    const nowIso = new Date().toISOString();

    const runWithInspectObj = (inspectObj, startedAtOverride = nowIso) => {
      const psFile = path.join(tmpRoot, `r4-ps-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`);
      fs.writeFileSync(psFile, `Write-Output '${JSON.stringify(inspectObj).replace(/'/g, "''")}'; exit 0\n`, 'utf8');
      const coordFile = path.join(tmpRoot, `r4-coord-${Date.now()}-${Math.random().toString(16).slice(2)}.js`);
      fs.writeFileSync(coordFile, [
        `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
        `  pid: process.pid,`,
        `  serverPid: ${unrelatedNode.pid},`,
        `  nodeExecutable: ${JSON.stringify(process.execPath)},`,
        `  serverPath: ${JSON.stringify(serverScriptPath)},`,
        `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
        `  startedAt: ${JSON.stringify(startedAtOverride)},`,
        `}) + '\\n');`,
        `process.exit(5);`,
      ].join('\n'), 'utf8');

      assert.throws(() => execFileSync(installedExe, [], {
        env: {
          ...process.env,
          GOVERNANCE_TEST_COORDINATOR_SCRIPT: coordFile,
          GOVERNANCE_TEST_INSPECT_SCRIPT: psFile,
          GOVERNANCE_NO_ERROR_DIALOG: '1',
          GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '2500',
        },
        windowsHide: true,
        stdio: 'ignore',
        timeout: 8000,
      }));
    };

    const baseFound = {
      status: 'FOUND',
      pid: unrelatedNode.pid,
      name: path.basename(process.execPath),
      executablePath: process.execPath,
      commandLine: `"${process.execPath}" "${serverScriptPath}"`,
      ownerSid: currentSid,
      creationDate: nowIso,
    };

    // 1 & 2. Missing, null, string/malformed, and mismatched PID in FOUND response must fail closed.
    const noPid = { ...baseFound };
    delete noPid.pid;
    runWithInspectObj(noPid);
    runWithInspectObj({ ...baseFound, pid: null });
    runWithInspectObj({ ...baseFound, pid: String(unrelatedNode.pid) });
    runWithInspectObj({ ...baseFound, pid: unrelatedNode.pid + 10000 });

    // 3 & 4. CreationDate materially earlier (-60s) or later (+60s) than spawnedStartedAt must fail closed.
    runWithInspectObj({ ...baseFound, creationDate: new Date(Date.now() - 60000).toISOString() }, nowIso);
    runWithInspectObj({ ...baseFound, creationDate: new Date(Date.now() + 60000).toISOString() }, nowIso);

    // 9. Verify unrelatedNode remained alive across ALL invalid PID & CreationDate cases!
    const unrelatedAlive = await inspectWindowsProcess(unrelatedNode.pid);
    assert.equal(unrelatedAlive.status, 'FOUND', 'Unrelated Node.js must remain alive on all invalid PID/CreationDate checks');

    // 5, 6, 7, 8. Immediate early-exit (0ms delay after writing SPAWNED) repeated 5 times:
    // Every iteration must drain SPAWNED, accept valid CreationDate within ±5s tolerance, and terminate server.js!
    for (let iter = 0; iter < 5; iter += 1) {
      const iterPort = await getFreePort();
      const spawnFile = path.join(tmpRoot, `imm-spawn-${iter}.json`);
      const immCoord = path.join(tmpRoot, `imm-coord-${iter}.js`);
      fs.writeFileSync(immCoord, [
        `const fs = require('node:fs');`,
        `const { spawn } = require('node:child_process');`,
        `const srv = spawn(process.execPath, [${JSON.stringify(serverScriptPath)}], {`,
        `  cwd: ${JSON.stringify(path.dirname(serverScriptPath))},`,
        `  env: { ...process.env, OWNER_CONSOLE_PORT: '${iterPort}', BROKER_PORT: '${brokerPort}' },`,
        `  windowsHide: true,`,
        `  stdio: ['ignore', 'ignore', 'ignore'],`,
        `});`,
        `fs.writeFileSync(${JSON.stringify(spawnFile)}, JSON.stringify({ serverPid: srv.pid }), 'utf8');`,
        `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
        `  pid: process.pid,`,
        `  serverPid: srv.pid,`,
        `  nodeExecutable: process.execPath,`,
        `  serverPath: ${JSON.stringify(serverScriptPath)},`,
        `  runtimeDir: ${JSON.stringify(runtimeDir)},`,
        `  startedAt: new Date().toISOString(),`,
        `}) + '\\n', () => process.exit(6));`,
      ].join('\n'), 'utf8');

      assert.throws(() => execFileSync(installedExe, [], {
        env: {
          ...process.env,
          GOVERNANCE_TEST_COORDINATOR_SCRIPT: immCoord,
          GOVERNANCE_NO_ERROR_DIALOG: '1',
          GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '6000',
        },
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10000,
      }));

      const iterInfo = JSON.parse(fs.readFileSync(spawnFile, 'utf8'));
      trackedPids.push(iterInfo.serverPid);
      const srvCheck = await inspectWindowsProcess(iterInfo.serverPid);
      assert.equal(srvCheck.status, 'NOT_FOUND', `Iteration ${iter}: immediate early-exit must drain SPAWNED and terminate server.js`);
    }
  } finally {
    for (const p of trackedPids) {
      try { await terminateProcessByPid(p); } catch {}
    }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-3.4-C1-R5: Output Drain Completion Enforcement & Fail-Closed No-Orphan Handling', async () => {
  const tmpRoot = makeTempDir('gov-p2-3-4-c1-r5-');
  const appDir = path.join(tmpRoot, 'App');
  const desktopDir = path.join(tmpRoot, 'Desktop');
  const startMenuDir = path.join(tmpRoot, 'StartMenu');
  const runtimeDir = path.join(tmpRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const brokerPort = await getFreePort();

  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  const trackedPids = [];

  try {
    const installScript = path.resolve(__dirname, '..', 'packaging', 'install-governance.ps1');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript,
      '-InstallDir', appDir,
      '-DesktopDir', desktopDir,
      '-StartMenuDir', startMenuDir,
    ], { windowsHide: true });

    const installedExe = path.join(appDir, 'GovernanceLauncher.exe');
    const serverScriptPath = path.join(appDir, 'implementation', 'owner-console', 'src', 'server.js');

    // 2. Delayed stdout EOF after coordinator exit, with SPAWNED already received:
    // Grandchild holds stdout pipe open for 1200ms while coordinator exits; EXE bounds drain to 100ms and cleans up server.js!
    const delayedSpawnFile = path.join(tmpRoot, 'delayed-eof-spawn.json');
    const delayedCoord = path.join(tmpRoot, 'delayed-eof-coord.js');
    fs.writeFileSync(delayedCoord, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const holder = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 1200)'], {`,
      `  detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'ignore'],`,
      `});`,
      `holder.unref();`,
      `const srv = spawn(process.execPath, [${JSON.stringify(serverScriptPath)}], {`,
      `  cwd: ${JSON.stringify(path.dirname(serverScriptPath))},`,
      `  env: { ...process.env, OWNER_CONSOLE_PORT: '${await getFreePort()}', BROKER_PORT: '${brokerPort}' },`,
      `  windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'],`,
      `});`,
      `fs.writeFileSync(${JSON.stringify(delayedSpawnFile)}, JSON.stringify({ serverPid: srv.pid, holderPid: holder.pid }), 'utf8');`,
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid, serverPid: srv.pid, nodeExecutable: process.execPath,`,
      `  serverPath: ${JSON.stringify(serverScriptPath)}, runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  startedAt: new Date().toISOString(),`,
      `}) + '\\n', () => setTimeout(() => process.exit(4), 60));`,
    ].join('\n'), 'utf8');

    const t0 = Date.now();
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: delayedCoord,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_TEST_STDOUT_DRAIN_TIMEOUT_MS: '100',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '6000',
      },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 10000,
    }));
    const delayedInfo = JSON.parse(fs.readFileSync(delayedSpawnFile, 'utf8'));
    trackedPids.push(delayedInfo.serverPid, delayedInfo.holderPid);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal((await inspectWindowsProcess(delayedInfo.serverPid)).status, 'NOT_FOUND');

    // 3. Stdout drain timeout BEFORE SPAWNED is received: must fail closed with explicit stdout-drain-timeout error.
    const noSpawnHolderFile = path.join(tmpRoot, 'nospawn-holder.txt');
    const noSpawnCoord = path.join(tmpRoot, 'nospawn-timeout-coord.js');
    fs.writeFileSync(noSpawnCoord, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const holder = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 1200)'], {`,
      `  detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'ignore'],`,
      `});`,
      `holder.unref();`,
      `fs.writeFileSync(${JSON.stringify(noSpawnHolderFile)}, String(holder.pid), 'utf8');`,
      `process.exit(3);`,
    ].join('\n'), 'utf8');

    let noSpawnStderr = '';
    try {
      execFileSync(installedExe, [], {
        env: {
          ...process.env,
          GOVERNANCE_TEST_COORDINATOR_SCRIPT: noSpawnCoord,
          GOVERNANCE_NO_ERROR_DIALOG: '1',
          GOVERNANCE_TEST_STDOUT_DRAIN_TIMEOUT_MS: '100',
          GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '4000',
        },
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 8000,
      });
      assert.fail('Expected non-zero exit when stdout drain times out before SPAWNED');
    } catch (err) {
      noSpawnStderr = err && err.stderr ? err.stderr.toString('utf8') : '';
    }
    trackedPids.push(Number(fs.readFileSync(noSpawnHolderFile, 'utf8').trim()));
    assert.ok(noSpawnStderr.includes('stdout drain timed out before EOF'), `Unexpected stderr: ${noSpawnStderr}`);

    // 4. Incomplete process identity during fallback cleanup: unrelatedNode remains untouched & attempt metadata is preserved.
    const psIncomplete = path.join(tmpRoot, 'r5-incomplete.ps1');
    fs.writeFileSync(psIncomplete, `Write-Output '{"status":"FOUND","pid":${unrelatedNode.pid},"name":"node.exe"}'; exit 0\n`, 'utf8');
    const attemptInfoFile = path.join(tmpRoot, 'r5-attempt-path.txt');
    const incompleteCoord = path.join(tmpRoot, 'r5-incomplete-coord.js');
    fs.writeFileSync(incompleteCoord, [
      `const fs = require('node:fs');`,
      `const path = require('node:path');`,
      `const ap = path.join(${JSON.stringify(runtimeDir)}, '.launcher.attempt.' + process.pid + '.json');`,
      `fs.writeFileSync(ap, JSON.stringify({ pid: process.pid, serverPid: ${unrelatedNode.pid} }), 'utf8');`,
      `fs.writeFileSync(${JSON.stringify(attemptInfoFile)}, ap, 'utf8');`,
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid, serverPid: ${unrelatedNode.pid}, nodeExecutable: process.execPath,`,
      `  serverPath: ${JSON.stringify(serverScriptPath)}, runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  startedAt: new Date().toISOString(),`,
      `}) + '\\n', () => process.exit(5));`,
    ].join('\n'), 'utf8');
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: incompleteCoord,
        GOVERNANCE_TEST_INSPECT_SCRIPT: psIncomplete,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '2500',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    }));
    const savedAttemptPath = fs.readFileSync(attemptInfoFile, 'utf8').trim();
    assert.equal(fs.existsSync(savedAttemptPath), true, 'Attempt metadata must be preserved on incomplete identity');
    assert.equal((await inspectWindowsProcess(unrelatedNode.pid)).status, 'FOUND', 'Unrelated process must remain alive');

    // 5. Stderr drain timeout: no unbounded wait and backend cleanup still completes cleanly.
    const stderrSpawnFile = path.join(tmpRoot, 'stderr-timeout-spawn.json');
    const stderrCoord = path.join(tmpRoot, 'stderr-timeout-coord.js');
    fs.writeFileSync(stderrCoord, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const errHolder = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 1200)'], {`,
      `  detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],`,
      `});`,
      `errHolder.unref();`,
      `const srv = spawn(process.execPath, [${JSON.stringify(serverScriptPath)}], {`,
      `  cwd: ${JSON.stringify(path.dirname(serverScriptPath))},`,
      `  env: { ...process.env, OWNER_CONSOLE_PORT: '${await getFreePort()}', BROKER_PORT: '${brokerPort}' },`,
      `  windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'],`,
      `});`,
      `fs.writeFileSync(${JSON.stringify(stderrSpawnFile)}, JSON.stringify({ serverPid: srv.pid, holderPid: errHolder.pid }), 'utf8');`,
      `process.stdout.write('GOVERNANCE_LAUNCHER_SPAWNED ' + JSON.stringify({`,
      `  pid: process.pid, serverPid: srv.pid, nodeExecutable: process.execPath,`,
      `  serverPath: ${JSON.stringify(serverScriptPath)}, runtimeDir: ${JSON.stringify(runtimeDir)},`,
      `  startedAt: new Date().toISOString(),`,
      `}) + '\\n', () => setTimeout(() => process.exit(4), 60));`,
    ].join('\n'), 'utf8');

    const tErr0 = Date.now();
    assert.throws(() => execFileSync(installedExe, [], {
      env: {
        ...process.env,
        GOVERNANCE_TEST_COORDINATOR_SCRIPT: stderrCoord,
        GOVERNANCE_NO_ERROR_DIALOG: '1',
        GOVERNANCE_TEST_STDERR_DRAIN_TIMEOUT_MS: '100',
        GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS: '6000',
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 10000,
    }));
    const stderrInfo = JSON.parse(fs.readFileSync(stderrSpawnFile, 'utf8'));
    trackedPids.push(stderrInfo.serverPid, stderrInfo.holderPid);
    assert.ok(Date.now() - tErr0 < 5000);
    assert.equal((await inspectWindowsProcess(stderrInfo.serverPid)).status, 'NOT_FOUND');
  } finally {
    for (const p of trackedPids) {
      try { await terminateProcessByPid(p); } catch {}
    }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Remove-Item -Recurse -Force -LiteralPath '${tmpRoot.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`,
        ], { windowsHide: true });
      } catch {}
    }
  }
});

test('GOV-P2-4.1-C1: Operational Manual Bootstrap Fallback, Existing-Instance Fallback, Fail-Closed Dual Failure, and Post-Launch Exchange Recovery', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-1-c1-');
  const runtimeDir1 = path.join(tmpRoot, 'rt1');
  const runtimeDir2 = path.join(tmpRoot, 'rt2');
  fs.mkdirSync(runtimeDir1, { recursive: true });
  fs.mkdirSync(runtimeDir2, { recursive: true });
  const deadBrokerPort = await getFreePort();
  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: 'ignore',
    windowsHide: true,
  });

  const postJson = (port, reqPath, bodyObj = {}) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(bodyObj);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method: 'POST',
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: JSON.parse(raw || '{}') }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

  let res1 = null;
  let res3 = null;
  try {
    // 1 & 2. Arm fails -> legacy readBootstrapFromPipe succeeds -> Edge opens, dialog appears, backend stays alive, /api/auth/bootstrap works
    const port1 = await getFreePort();
    let dlgCode1 = null;
    let openedUrl1 = null;
    res1 = await launchOwnerConsole({
      port: port1,
      brokerPort: deadBrokerPort,
      runtimeDir: runtimeDir1,
      edgeExecutable: process.execPath,
      armLaunchUnlockOnPipe: async () => { throw new Error('Simulated arm failure'); },
      openBrowser: async (url) => { openedUrl1 = url; return { mode: 'edge-app', pid: 77771, url }; },
      showDialog: async (code) => { dlgCode1 = code; return { pid: 77772 }; },
    });
    assert.equal(res1.mode, 'launched_new');
    assert.equal(res1.authMode, 'manual_bootstrap_fallback');
    assert.equal(openedUrl1, `http://127.0.0.1:${port1}`);
    assert.ok(typeof dlgCode1 === 'string' && dlgCode1.length >= 16);
    assert.equal((await inspectWindowsProcess(res1.ownership.serverPid)).status, 'FOUND');

    const bootAuth1 = await postJson(port1, '/api/auth/bootstrap', { code: dlgCode1 });
    assert.equal(bootAuth1.statusCode, 200);
    assert.ok(bootAuth1.body.csrfToken);

    // 4. Existing-instance re-launch (focusWindow returns false) -> arm failure triggers usable manual fallback
    let dlgCode2 = null;
    const res2 = await launchOwnerConsole({
      port: port1,
      brokerPort: deadBrokerPort,
      runtimeDir: runtimeDir1,
      edgeExecutable: process.execPath,
      armLaunchUnlockOnPipe: async () => { throw new Error('Simulated re-arm failure'); },
      focusWindow: async () => false,
      openBrowser: async (url) => ({ mode: 'edge-app', pid: 77773, url }),
      showDialog: async (code) => { dlgCode2 = code; return { pid: 77774 }; },
    });
    assert.equal(res2.mode, 'focused_existing');
    assert.equal(res2.authMode, 'manual_bootstrap_fallback');
    assert.ok(typeof dlgCode2 === 'string' && dlgCode2.length >= 16);
    const bootAuth2 = await postJson(port1, '/api/auth/bootstrap', { code: dlgCode2 });
    assert.equal(bootAuth2.statusCode, 200);

    // Clean up res1 before next test
    await terminateProcessByPid(res1.ownership.serverPid);
    assert.equal((await inspectWindowsProcess(res1.ownership.serverPid)).status, 'NOT_FOUND');
    res1 = null;

    // 5. Post-launch exchange failure recovery: normal arm succeeds (no initial dialog), then UI requests Bootstrap dialog
    const port3 = await getFreePort();
    let postLaunchCode = null;
    let dialogEvents = 0;
    res3 = await launchOwnerConsole({
      port: port3,
      brokerPort: deadBrokerPort,
      runtimeDir: runtimeDir2,
      edgeExecutable: process.execPath,
      openBrowser: async (url) => ({ mode: 'edge-app', pid: 77775, url }),
      showDialog: async (code) => { dialogEvents += 1; postLaunchCode = code; return { pid: 77776 }; },
    });
    assert.equal(res3.authMode, 'launcher_armed');
    assert.equal(dialogEvents, 0);

    const reqDlg = await postJson(port3, '/api/auth/request-bootstrap-dialog', {});
    assert.equal(reqDlg.statusCode, 200);
    assert.equal(reqDlg.body.ok, true);
    assert.equal(reqDlg.body.code, undefined);
    for (let i = 0; i < 20 && !postLaunchCode; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(typeof postLaunchCode === 'string' && postLaunchCode.length >= 16);
    const bootAuth3 = await postJson(port3, '/api/auth/bootstrap', { code: postLaunchCode });
    assert.equal(bootAuth3.statusCode, 200);
    assert.ok(bootAuth3.body.csrfToken);

    await terminateProcessByPid(res3.ownership.serverPid);
    assert.equal((await inspectWindowsProcess(res3.ownership.serverPid)).status, 'NOT_FOUND');
    res3 = null;

    // 3. Both arming and legacy Bootstrap issuance fail -> fail closed & spawned backend verified NOT_FOUND
    const runtimeDir3 = path.join(tmpRoot, 'rt3');
    fs.mkdirSync(runtimeDir3, { recursive: true });
    const port4 = await getFreePort();
    let dualErr = null;
    try {
      await launchOwnerConsole({
        port: port4,
        brokerPort: deadBrokerPort,
        runtimeDir: runtimeDir3,
        edgeExecutable: process.execPath,
        armLaunchUnlockOnPipe: async () => { throw new Error('Simulated arm failure'); },
        readBootstrapFromPipe: async () => { throw new Error('Simulated pipe bootstrap failure'); },
        openBrowser: async () => { throw new Error('Should not open browser when both fail'); },
      });
    } catch (err) {
      dualErr = err;
    }
    assert.ok(dualErr && /Simulated pipe bootstrap failure/.test(dualErr.message));
    assert.ok(dualErr.cleanupResult && dualErr.cleanupResult.ok === true);
    assert.equal((await inspectWindowsProcess(dualErr.cleanupResult.serverPid)).status, 'NOT_FOUND');

    // 9. Unrelated process remains untouched
    assert.equal((await inspectWindowsProcess(unrelatedNode.pid)).status, 'FOUND');
  } finally {
    if (res1 && res1.ownership && res1.ownership.serverPid) {
      try { await terminateProcessByPid(res1.ownership.serverPid); } catch {}
    }
    if (res3 && res3.ownership && res3.ownership.serverPid) {
      try { await terminateProcessByPid(res3.ownership.serverPid); } catch {}
    }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.1-C1-R1: Early post-launch bootstrap dialog request before openBrowser() returns is captured without race', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-1-c1-r1-');
  const runtimeDir = path.join(tmpRoot, 'rt');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const deadBrokerPort = await getFreePort();
  const port = await getFreePort();
  const unrelatedNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: 'ignore',
    windowsHide: true,
  });

  const postJson = (reqPath, bodyObj = {}) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(bodyObj);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method: 'POST',
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: JSON.parse(raw || '{}') }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

  let launchRes = null;
  let pipeReadCalls = 0;
  let showDialogCalls = 0;
  let capturedCode = null;
  let raceRequestStatus = null;

  try {
    launchRes = await launchOwnerConsole({
      port,
      brokerPort: deadBrokerPort,
      runtimeDir,
      edgeExecutable: process.execPath,
      readBootstrapFromPipe: async (pipePath) => {
        pipeReadCalls += 1;
        return readBootstrapFromPipe(pipePath);
      },
      openBrowser: async (url) => {
        // Issue POST /api/auth/request-bootstrap-dialog BEFORE openBrowser() returns!
        const r = await postJson('/api/auth/request-bootstrap-dialog', {});
        raceRequestStatus = r.statusCode;
        // Wait inside openBrowser for the 750ms Named Pipe legacy read + showDialog callback.
        for (let i = 0; i < 30 && showDialogCalls === 0; i += 1) {
          await new Promise((res) => setTimeout(res, 100));
        }
        return { mode: 'edge-app', pid: 77790, url };
      },
      showDialog: async (code) => {
        showDialogCalls += 1;
        capturedCode = code;
        return { pid: 77791 };
      },
    });

    assert.equal(raceRequestStatus, 200);
    assert.equal(pipeReadCalls, 1);
    assert.equal(showDialogCalls, 1);
    assert.ok(typeof capturedCode === 'string' && capturedCode.length >= 16);

    const authRes = await postJson('/api/auth/bootstrap', { code: capturedCode });
    assert.equal(authRes.statusCode, 200);
    assert.ok(authRes.body.csrfToken);

    // Give event loop a brief moment to verify no duplicate dialog is launched.
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(showDialogCalls, 1);
    assert.equal((await inspectWindowsProcess(unrelatedNode.pid)).status, 'FOUND');
  } finally {
    if (launchRes && launchRes.ownership && launchRes.ownership.serverPid) {
      try { await terminateProcessByPid(launchRes.ownership.serverPid); } catch {}
    }
    if (unrelatedNode && unrelatedNode.pid) {
      try { await terminateProcessByPid(unrelatedNode.pid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const { startBroker } = require('../../broker/src/broker');
const { provisionRoleCredential, readAndDecryptRoleFile, getRoleCredentialPath } = require('../src/dpapi');
const {
  BROWSER_ADAPTERS,
  PAIRING_STATES,
  computeChromiumUnpackedExtensionId,
  detectInstalledBrowser,
  registerBrowserNativeMessaging,
  createBrowserPairingStore,
} = require('../src/browser-pairing');

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PACKAGES_CHROMIUM_DIR = path.join(REPO_ROOT, 'implementation', 'browser-extension', 'packages', 'chromium');
const HOST_ENTRY = path.join(REPO_ROOT, 'implementation', 'extension-host', 'src', 'host.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((e) => (e ? reject(e) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

async function readRegDefault(regKey) {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', regKey, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const m = /\(Default\)\s+REG_\w+\s+(.+)$/i.exec(line.trim());
      if (m) return { exists: true, value: m[1].trim() };
    }
    return { exists: false, value: null };
  } catch {
    return { exists: false, value: null };
  }
}

async function writeRegDefault(regKey, value) {
  await execFileAsync('reg.exe', ['add', regKey, '/ve', '/t', 'REG_SZ', '/d', value, '/f'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
}

async function deleteRegKey(regKey) {
  try {
    await execFileAsync('reg.exe', ['delete', regKey, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
  } catch {}
}

async function waitFor(fn, timeoutMs = 20000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function createIsolatedCredentials(credDir) {
  await fs.promises.mkdir(credDir, { recursive: true });
  const tokens = {};
  for (const role of ['owner', 'worker', 'pet', 'extension']) {
    await provisionRoleCredential(role, { dir: credDir });
    tokens[role] = await readAndDecryptRoleFile(role, getRoleCredentialPath(role, credDir));
  }
  return tokens;
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error(`CDP WebSocket connect timeout: ${wsUrl}`));
    }, 10000);

    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        send(method, params = {}, sessionId = undefined, timeoutMs = 20000) {
          const id = nextId++;
          return new Promise((res, rej) => {
            const reqTimer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP timeout for ${method} (${timeoutMs}ms)`));
            }, timeoutMs);
            pending.set(id, { res, rej, reqTimer });
            const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
            ws.send(JSON.stringify(payload));
          });
        },
        close() {
          for (const entry of pending.values()) {
            clearTimeout(entry.reqTimer);
            entry.rej(new Error('CDP client closed'));
          }
          pending.clear();
          try { ws.close(); } catch {}
        },
      });
    });

    ws.addEventListener('message', (evt) => {
      let msg;
      try {
        msg = JSON.parse(String(evt.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.reqTimer);
        if (msg.error) {
          entry.rej(new Error(`${msg.error.message || 'CDP error'} (${msg.error.code || 'ERR'})`));
        } else {
          entry.res(msg.result);
        }
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`CDP WebSocket error: ${err?.message || 'unknown'}`));
    });
  });
}

async function launchIsolatedBrowser(exePath, profileDir, extDir) {
  const defaultDir = path.join(profileDir, 'Default');
  await fs.promises.mkdir(defaultDir, { recursive: true });
  const prefsPath = path.join(defaultDir, 'Preferences');
  if (!fs.existsSync(prefsPath)) {
    fs.writeFileSync(prefsPath, JSON.stringify({ extensions: { ui: { developer_mode: true } } }), 'utf8');
  }
  const devToolsFile = path.join(profileDir, 'DevToolsActivePort');
  try { if (fs.existsSync(devToolsFile)) fs.unlinkSync(devToolsFile); } catch {}

  const child = spawn(
    exePath,
    [
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      'about:blank',
    ],
    {
      stdio: 'ignore',
      windowsHide: true,
    }
  );

  const wsUrl = await waitFor(() => {
    if (!fs.existsSync(devToolsFile)) return null;
    const lines = fs.readFileSync(devToolsFile, 'utf8').trim().split(/\r?\n/);
    if (lines.length < 2) return null;
    const port = Number(lines[0].trim());
    const wsPath = lines[1].trim();
    if (!Number.isInteger(port) || port <= 0 || !wsPath.startsWith('/')) return null;
    return `ws://127.0.0.1:${port}${wsPath}`;
  }, 15000, 150, `DevToolsActivePort for ${path.basename(exePath)}`);

  const cdp = await createCdpClient(wsUrl);
  return { child, cdp };
}

async function ensureExtensionLoadedAndGetWorker(cdp, expectedExtId, extDir) {
  await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  const findSw = async (id) => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return (targetInfos || []).find(
      (t) => t.type === 'service_worker' && typeof t.url === 'string' && t.url.startsWith(`chrome-extension://${id}/`)
    ) || null;
  };

  try {
    return await waitFor(() => findSw(expectedExtId), 2500, 150, 'initial extension service_worker');
  } catch {
    // Modern Chromium ignores --load-extension; load unpacked via CDP and wake dormant worker if needed.
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: extDir });
    const loadedId = loaded?.id || expectedExtId;
    try {
      return await waitFor(() => findSw(loadedId), 3000, 150, 'CDP-loaded extension service_worker');
    } catch {
      // Opening an extension URL wakes a dormant MV3 Service Worker after browser restart.
      const wakeTarget = await cdp.send('Target.createTarget', {
        url: `chrome-extension://${loadedId}/src/popup.html`,
      }).catch(() => null);
      try {
        return await waitFor(() => findSw(loadedId), 10000, 200, 'started extension service_worker');
      } catch (err) {
        let wakeDiag = '';
        if (wakeTarget?.targetId) {
          try {
            const { sessionId: wsess } = await cdp.send('Target.attachToTarget', { targetId: wakeTarget.targetId, flatten: true });
            const ev = await cdp.send('Runtime.evaluate', {
              expression: 'document.getElementById("notice-body")?.textContent || document.body?.innerText || ""',
              returnByValue: true,
            }, wsess);
            wakeDiag = ev?.result?.value || '';
          } catch {}
        }
        const { targetInfos: finalTargets } = await cdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
        throw new Error(`${err.message} (loadedId=${loadedId}, wakeDiag=${JSON.stringify(wakeDiag)}, targets=${JSON.stringify((finalTargets || []).map((t) => ({ type: t.type, url: t.url })))})`);
      } finally {
        if (wakeTarget?.targetId) {
          await cdp.send('Target.closeTarget', { targetId: wakeTarget.targetId }).catch(() => {});
        }
      }
    }
  }
}

async function reloadExtensionAndGetNewWorker(cdp, extId, prevTargetId, extDir) {
  await cdp.send('Extensions.uninstall', { id: extId }).catch(() => {});
  await waitFor(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return !(targetInfos || []).some((t) => t.targetId === prevTargetId);
  }, 5000, 100, 'previous service_worker unload');
  return ensureExtensionLoadedAndGetWorker(cdp, extId, extDir);
}

async function closeBrowserGracefully(browser) {
  if (!browser) return;
  try {
    await browser.cdp.send('Browser.close');
  } catch {}
  try { browser.cdp.close(); } catch {}
  await new Promise((resolve) => {
    if (browser.child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      try { browser.child.kill(); } catch {}
      resolve();
    }, 5000);
    browser.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe('GOV-P2-4.7-C2-R1-C1: Live Browser Runtime Verification (Installed Browsers)', () => {
  test('Edge & Opera GX real browser runtime: load, worker, native host, pairing, persistence, restart, reload, host failure recovery & policy isolation', { timeout: 420000 }, async () => {
    if (process.platform !== 'win32') return;

    const installedEdge = await detectInstalledBrowser('edge');
    const installedOpera = await detectInstalledBrowser('opera_gx');
    const installedChrome = await detectInstalledBrowser('chrome');
    const installedFirefox = await detectInstalledBrowser('firefox');

    // Verify Chrome & Firefox absence honestly on this machine
    assert.equal(installedEdge.installed, true, 'Expected Microsoft Edge to be installed');
    assert.equal(installedOpera.installed, true, 'Expected Opera GX to be installed');
    assert.equal(installedChrome.installed, false, 'Chrome should be detected as not installed');
    assert.equal(installedFirefox.installed, false, 'Firefox should be detected as not installed');

    const keysToSnapshot = [
      BROWSER_ADAPTERS.edge.registryKey,
      BROWSER_ADAPTERS.chrome.registryKey,
      BROWSER_ADAPTERS.opera_gx.registryKey,
      ...BROWSER_ADAPTERS.opera_gx.extraRegistryKeys,
      BROWSER_ADAPTERS.firefox.registryKey,
    ];
    const regSnapshot = new Map();
    for (const k of keysToSnapshot) {
      regSnapshot.set(k, await readRegDefault(k));
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-live-browser-'));
    const credDir = path.join(tmp, 'Governance', 'credentials');
    const stateDir = path.join(tmp, 'broker-state');
    const pairingDir = path.join(tmp, 'pairings');
    const manifestDir = path.join(tmp, 'manifests');
    const launcherPath = path.join(tmp, 'host-wrapper.cmd');
    const failOnceFlag = path.join(tmp, 'fail-once.flag');

    let broker = null;
    let activeBrowser = null;

    try {
      const tokens = await createIsolatedCredentials(credDir);
      const port = await getFreePort();
      broker = await startBroker({
        port,
        stateDir,
        token: tokens.worker,
        ownerToken: tokens.owner,
        petToken: tokens.pet,
        extensionToken: tokens.extension,
      });

      const hostErrLog = path.join(tmp, 'host-stderr.log');
      const hostInvLog = path.join(tmp, 'host-invocations.log');
      const wrapperScript = [
        '@echo off',
        'setlocal',
        `echo %DATE% %TIME% ARGS=%* >> "${hostInvLog}" 2>nul`,
        `if exist "${failOnceFlag}" (`,
        `  del /f /q "${failOnceFlag}" >nul 2>&1`,
        '  exit /b 1',
        ')',
        `set LOCALAPPDATA=${tmp}`,
        `set BROKER_PORT=${broker.port}`,
        `set GOVERNANCE_PAIRING_DIR=${pairingDir}`,
        `set GOVERNANCE_MANIFEST_DIR=${manifestDir}`,
        `"${process.execPath}" "${HOST_ENTRY}" %*`,
      ].join('\r\n');
      fs.writeFileSync(launcherPath, wrapperScript, 'utf8');

      const extId = computeChromiumUnpackedExtensionId(PACKAGES_CHROMIUM_DIR);
      const store = createBrowserPairingStore({
        pairingDir,
        manifestDir,
        launcherPath,
        extensionDirs: [PACKAGES_CHROMIUM_DIR],
        expectedExtensionIds: [extId],
        autoMigrateExistingEdge: false,
      });

      for (const [browserId, exePath] of [
        ['edge', installedEdge.executablePath],
        ['opera_gx', installedOpera.executablePath],
      ]) {
        const profileDir = path.join(tmp, `profile-${browserId}`);
        console.log(`[live] ${browserId}: starting`);
        const nm = await registerBrowserNativeMessaging(browserId, {
          manifestDir,
          launcherPath,
          extensionDirs: [PACKAGES_CHROMIUM_DIR],
          expectedExtensionIds: [extId],
        });
        assert.equal(nm.status, 'VERIFIED_OK', `${browserId} Native Messaging registration must be VERIFIED_OK`);

        // 1. Launch isolated real browser & verify extension package loads without manifest errors + worker starts
        activeBrowser = await launchIsolatedBrowser(exePath, profileDir, PACKAGES_CHROMIUM_DIR);
        const sw1 = await ensureExtensionLoadedAndGetWorker(activeBrowser.cdp, extId, PACKAGES_CHROMIUM_DIR);
        assert.ok(sw1 && sw1.targetId, `${browserId} service worker must start`);

        // Inspect browser Preferences for install_warnings on extId if written
        const prefsPath = path.join(profileDir, 'Default', 'Preferences');
        if (fs.existsSync(prefsPath)) {
          const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
          const extSettings = prefs?.extensions?.settings?.[extId];
          if (extSettings && Array.isArray(extSettings.install_warnings)) {
            assert.equal(extSettings.install_warnings.length, 0, `${browserId} extension must load without manifest warnings: ${JSON.stringify(extSettings.install_warnings)}`);
          }
        }

        // Initial state must be UNPAIRED before Owner approves
        const beforePair = await store.resolveBrowserStatus(browserId);
        assert.equal(beforePair.pairingState, PAIRING_STATES.UNPAIRED, `${browserId} must start UNPAIRED`);

        // 2. Owner approves first-time pairing -> extension discovers challenge -> host verifies browser identity -> PAIRED_CONNECTED
        const started = await store.startPairing(browserId);
        assert.equal(started.pairingState, PAIRING_STATES.PAIRING_PENDING);

        let pairedStatus;
        try {
          pairedStatus = await waitFor(async () => {
            const st = await store.resolveBrowserStatus(browserId);
            return st.pairingState === PAIRING_STATES.PAIRED_CONNECTED ? st : null;
          }, 30000, 500, `${browserId} auto-pairing completion`);
        } catch (err) {
          const logText = fs.existsSync(hostErrLog) ? fs.readFileSync(hostErrLog, 'utf8') : '(no host-stderr.log)';
          const invText = fs.existsSync(hostInvLog) ? fs.readFileSync(hostInvLog, 'utf8') : '(no host-invocations.log)';
          const stNow = await store.resolveBrowserStatus(browserId);
          throw new Error(`${err.message} | status=${JSON.stringify(stNow)} | inv=${invText} | hostLog=${logText}`);
        }
        assert.equal(pairedStatus.paired, true);
        assert.ok(pairedStatus.pairedAt, `${browserId} pairing must persist pairedAt`);
        console.log(`[live] ${browserId}: step 2 PAIRED_CONNECTED verified`);

        // 3. Browser close -> PAIRED_OFFLINE; Browser restart -> automatic reconnect to PAIRED_CONNECTED without re-pairing
        await closeBrowserGracefully(activeBrowser);
        activeBrowser = null;

        const offlineStatus = await waitFor(async () => {
          const st = await store.resolveBrowserStatus(browserId);
          return st.pairingState === PAIRING_STATES.PAIRED_OFFLINE ? st : null;
        }, 10000, 150, `${browserId} PAIRED_OFFLINE after browser close`);
        assert.equal(offlineStatus.paired, true);

        activeBrowser = await launchIsolatedBrowser(exePath, profileDir, PACKAGES_CHROMIUM_DIR);
        const sw2 = await ensureExtensionLoadedAndGetWorker(activeBrowser.cdp, extId, PACKAGES_CHROMIUM_DIR);
        assert.ok(sw2 && sw2.targetId, `${browserId} service worker must be active after restart`);

        const reconnectedAfterRestart = await waitFor(async () => {
          const st = await store.resolveBrowserStatus(browserId);
          return st.pairingState === PAIRING_STATES.PAIRED_CONNECTED ? st : null;
        }, 20000, 200, `${browserId} automatic reconnect after browser restart`);
        assert.equal(reconnectedAfterRestart.connected, true);
        console.log(`[live] ${browserId}: step 3 browser restart reconnect verified`);

        // 4. Extension reload (`chrome.runtime.reload()`) -> automatic reconnect
        const sw3 = await reloadExtensionAndGetNewWorker(activeBrowser.cdp, extId, sw2.targetId, PACKAGES_CHROMIUM_DIR);
        assert.ok(sw3.targetId);

        await waitFor(async () => {
          const st = await store.resolveBrowserStatus(browserId);
          return st.pairingState === PAIRING_STATES.PAIRED_CONNECTED ? st : null;
        }, 20000, 200, `${browserId} reconnect after extension reload`);

        // 5. Temporary Host failure -> next spawn fails once (fail-once.flag), then extension recovers automatically via backoff
        fs.writeFileSync(failOnceFlag, '1', 'utf8');
        const sw4 = await reloadExtensionAndGetNewWorker(activeBrowser.cdp, extId, sw3.targetId, PACKAGES_CHROMIUM_DIR);
        assert.ok(sw4.targetId);

        await waitFor(() => !fs.existsSync(failOnceFlag), 15000, 150, `${browserId} fail-once.flag consumed by failed host attempt`);
        await waitFor(async () => {
          const st = await store.resolveBrowserStatus(browserId);
          return st.pairingState === PAIRING_STATES.PAIRED_CONNECTED ? st : null;
        }, 25000, 250, `${browserId} recovery after temporary Host failure`);
        console.log(`[live] ${browserId}: step 4-5 reload + host failure recovery verified`);

        // 6. Tab-sender isolation + PET & Extension policy independence against live connected extension
        const { targetId: tabPopupId } = await activeBrowser.cdp.send('Target.createTarget', {
          url: `chrome-extension://${extId}/src/popup.html`,
        });
        const { sessionId: tabPopupSession } = await activeBrowser.cdp.send('Target.attachToTarget', {
          targetId: tabPopupId,
          flatten: true,
        });
        await waitFor(async () => {
          const ev = await activeBrowser.cdp.send('Runtime.evaluate', {
            expression: 'document.getElementById("notice-body")?.textContent || ""',
            returnByValue: true,
          }, tabPopupSession);
          return /External or tab senders are forbidden/i.test(ev?.result?.value || '');
        }, 8000, 150, `${browserId} rejects tab-opened popup sender`);

        const sw5 = await ensureExtensionLoadedAndGetWorker(activeBrowser.cdp, extId, PACKAGES_CHROMIUM_DIR);
        const { sessionId: swSession3 } = await activeBrowser.cdp.send('Target.attachToTarget', { targetId: sw5.targetId, flatten: true });
        const queryViaNativePort = async (op) => {
          const ev = await activeBrowser.cdp.send('Runtime.evaluate', {
            expression: `(async () => {
              try {
                return await new Promise((resolve, reject) => {
                  const p = chrome.runtime.connectNative('com.governance.broker_bridge');
                  const timer = setTimeout(() => { try { p.disconnect(); } catch {} reject(new Error('Native port timeout')); }, 15000);
                  p.onMessage.addListener((msg) => {
                    clearTimeout(timer);
                    try { p.disconnect(); } catch {}
                    resolve(msg);
                  });
                  p.onDisconnect.addListener(() => {
                    clearTimeout(timer);
                    reject(new Error(chrome.runtime.lastError?.message || 'Disconnected'));
                  });
                  p.postMessage({ id: 'live-' + Date.now(), op: ${JSON.stringify(op)}, params: {} });
                });
              } catch (err) {
                return { ok: false, evalError: err && err.message ? err.message : String(err) };
              }
            })()`,
            awaitPromise: true,
            returnByValue: true,
          }, swSession3);
          if (ev?.exceptionDetails) {
            throw new Error(`CDP Runtime.evaluate exception for ${op}: ${JSON.stringify(ev.exceptionDetails)}`);
          }
          if (!ev?.result || typeof ev.result.value === 'undefined') {
            throw new Error(`CDP Runtime.evaluate returned unexpected result for ${op}: ${JSON.stringify(ev)}`);
          }
          return ev.result.value;
        };

        // PET OFF -> Extension tasks.list still succeeds and pairing remains PAIRED_CONNECTED
        broker.store.setPetPolicy(false, 'owner');
        const tasksPetOff = await queryViaNativePort('tasks.list');
        assert.equal(tasksPetOff.ok, true, `${browserId} tasks.list must succeed while PET is OFF; got: ${JSON.stringify(tasksPetOff)}`);
        const statusPetOff = await queryViaNativePort('pairing.status');
        assert.equal(statusPetOff.ok, true, `${browserId} pairing.status must succeed while PET is OFF; got: ${JSON.stringify(statusPetOff)}`);
        assert.equal(statusPetOff.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
        assert.equal(statusPetOff.data.petEnabled, false);
        console.log(`[live] ${browserId}: step 6a PET OFF isolation verified`);

        // Extension OFF -> tasks.list returns EXTENSION_DISABLED, while pairing remains PAIRED_CONNECTED
        broker.store.setExtensionPolicy(false, 'owner');
        const tasksExtOff = await queryViaNativePort('tasks.list');
        assert.equal(tasksExtOff.ok, false);
        assert.equal(tasksExtOff.error.code, 'EXTENSION_DISABLED');
        const statusExtOff = await queryViaNativePort('pairing.status');
        assert.equal(statusExtOff.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
        assert.equal(statusExtOff.data.extensionPolicyEnabled, false);
        console.log(`[live] ${browserId}: step 6b Extension OFF enforcement verified`);

        // Re-enabling Extension restores tasks.list immediately without re-pairing
        broker.store.setExtensionPolicy(true, 'owner');
        broker.store.setPetPolicy(true, 'owner');
        const tasksRestored = await queryViaNativePort('tasks.list');
        assert.equal(tasksRestored.ok, true, `${browserId} tasks.list must recover immediately when Extension is re-enabled; got: ${JSON.stringify(tasksRestored)}`);
        // Re-assert live presence via pairing.status (check returned state before the short-lived query port disconnects)
        const statusRestored = await queryViaNativePort('pairing.status');
        assert.equal(statusRestored.ok, true, `${browserId} pairing.status must succeed after restore`);
        assert.equal(statusRestored.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
        assert.equal(statusRestored.data.extensionPolicyEnabled, true);
        assert.equal(statusRestored.data.petEnabled, true);
        console.log(`[live] ${browserId}: step 6 tab isolation + PET/Extension policy isolation verified`);

        await closeBrowserGracefully(activeBrowser);
        activeBrowser = null;
      }
    } finally {
      if (activeBrowser) await closeBrowserGracefully(activeBrowser);
      if (broker) await broker.close();
      for (const [k, snap] of regSnapshot.entries()) {
        if (snap.exists && snap.value) {
          await writeRegDefault(k, snap.value);
        } else {
          await deleteRegKey(k);
        }
      }
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch (rmErr) {
        console.warn(`[live] cleanup warning: ${rmErr && rmErr.message ? rmErr.message : rmErr}`);
      }
    }
  });
});

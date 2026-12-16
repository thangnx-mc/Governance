const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  BROWSER_ADAPTERS,
  FIREFOX_GECKO_ID,
  PAIRING_STATES,
  computeChromiumUnpackedExtensionId,
  getDefaultExtensionPaths,
  isValidGovernanceExtensionDir,
  resolveExpectedExtensionIds,
  buildNativeMessagingManifest,
  registerBrowserNativeMessaging,
  unregisterBrowserNativeMessaging,
  rollbackC2R1Registrations,
  inspectBrowserNativeMessaging,
  detectCallerBrowserIdentity,
  createBrowserPairingStore,
} = require('../src/browser-pairing');
const { createHostHandler } = require('../src/host');
const { startBroker } = require('../../broker/src/broker');

function createMockRegistry() {
  const map = new Map();
  return {
    map,
    readRegistryFn: async (key) => (map.has(key) ? { status: 'FOUND', value: map.get(key) } : { status: 'NOT_REGISTERED', value: null }),
    writeRegistryFn: async (key, val) => { map.set(key, val); },
    deleteRegistryFn: async (key) => { map.delete(key); },
  };
}

function makeFakeDpapiEnv() {
  return {
    protectFn: async (plain, entropy) => Buffer.from(`${entropy}::${plain}`, 'utf8').toString('base64'),
    unprotectFn: async (b64, entropy) => {
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const prefix = `${entropy}::`;
      if (!decoded.startsWith(prefix)) throw new Error('DPAPI entropy mismatch.');
      return decoded.slice(prefix.length);
    },
    applyAclFn: async () => true,
    verifyAclFn: async () => true,
  };
}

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

describe('GOV-P2-4.7-C2-R1: Multi-Browser Adapters, Persistent Pairing & Isolation', () => {
  test('1. Pairing lifecycle: Owner-approved pairing, challenge expiry, single-use replay rejection, wrong browser/extension, cancellation, corruption', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-1-'));
    const reg = createMockRegistry();
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');
    const extDir = path.join(tmp, 'ext');
    fs.mkdirSync(extDir, { recursive: true });
    const expectedChromeId = computeChromiumUnpackedExtensionId(extDir);

    let nowMs = 1_700_000_000_000;
    const store = createBrowserPairingStore({
      pairingDir: path.join(tmp, 'pairings'),
      manifestDir: path.join(tmp, 'manifests'),
      launcherPath,
      extensionDirs: [extDir],
      expectedExtensionIds: [expectedChromeId],
      ...reg,
      ...fakeDpapi,
      nowFn: () => nowMs,
      challengeTtlMs: 5000,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async (id) => ({ installed: id === 'chrome' || id === 'edge', executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
    });

    try {
      // Initial state: UNPAIRED
      const initChrome = await store.resolveBrowserStatus('chrome');
      assert.equal(initChrome.pairingState, PAIRING_STATES.UNPAIRED);
      assert.equal(initChrome.paired, false);

      // Owner clicks Connect -> PAIRING_PENDING
      const started = await store.startPairing('chrome');
      assert.equal(started.ok, true);
      assert.equal(started.pairingState, PAIRING_STATES.PAIRING_PENDING);

      // Wrong extension identity is rejected and invalidates challenge
      await assert.rejects(
        () => store.discoverPendingChallenge({ browserId: 'chrome', extensionId: 'pppppppppppppppppppppppppppppppp' }),
        (e) => e.code === 'EXTENSION_IDENTITY_MISMATCH'
      );
      assert.equal((await store.resolveBrowserStatus('chrome')).pairingState, PAIRING_STATES.UNPAIRED);

      // Start again, then test expiry
      await store.startPairing('chrome');
      nowMs += 6000;
      const expiredDiscovery = await store.discoverPendingChallenge({ browserId: 'chrome', extensionId: expectedChromeId });
      assert.equal(expiredDiscovery, null);
      assert.equal((await store.resolveBrowserStatus('chrome')).pairingState, PAIRING_STATES.UNPAIRED);

      // Start again, test cancellation
      await store.startPairing('chrome');
      assert.equal((await store.resolveBrowserStatus('chrome')).pairingState, PAIRING_STATES.PAIRING_PENDING);
      await store.cancelPairing('chrome');
      assert.equal((await store.resolveBrowserStatus('chrome')).pairingState, PAIRING_STATES.UNPAIRED);

      // Owner-approved pairing succeeds, and replay is rejected
      await store.startPairing('chrome');
      const challenge = await store.discoverPendingChallenge({ browserId: 'chrome', extensionId: expectedChromeId });
      assert.ok(challenge && challenge.challengeId && challenge.nonce);

      // Wrong browser ID cannot complete Chrome's challenge
      await assert.rejects(
        () => store.completePairing({ browserId: 'edge', extensionId: expectedChromeId, challengeId: challenge.challengeId, nonce: challenge.nonce }),
        (e) => e.code === 'CHALLENGE_NOT_FOUND'
      );

      const completed = await store.completePairing({
        browserId: 'chrome',
        extensionId: expectedChromeId,
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
        hostPid: process.pid,
      });
      assert.equal(completed.ok, true);
      assert.equal(completed.pairingState, PAIRING_STATES.PAIRED_CONNECTED);

      // Replay with exact same challenge/nonce fails closed
      await assert.rejects(
        () => store.completePairing({ browserId: 'chrome', extensionId: expectedChromeId, challengeId: challenge.challengeId, nonce: challenge.nonce }),
        (e) => e.code === 'CHALLENGE_NOT_FOUND'
      );

      // Corrupt pairing file fails closed with PAIRING_INVALID
      fs.writeFileSync(path.join(tmp, 'pairings', 'browser-pairings.dpapi.json'), '{"version":1,"corrupt":true}', 'utf8');
      const corruptStatus = await store.resolveBrowserStatus('chrome');
      assert.equal(corruptStatus.pairingState, PAIRING_STATES.PAIRING_INVALID);
      assert.equal(corruptStatus.recoveryAction, 'REPAIR');

      // Repair resets corrupt store; forgetBrowser removes cleanly
      await store.repairBrowser('chrome');
      assert.equal((await store.resolveBrowserStatus('chrome')).pairingState, PAIRING_STATES.UNPAIRED);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('2. OS caller verification rejects non-browser ancestors and family mismatches fail-closed', async () => {
    const edgeOk = await detectCallerBrowserIdentity({
      argv: ['chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/'],
      startPid: 999,
      inspectAncestorsFn: async () => [
        { pid: 999, parentPid: 500, name: 'node.exe', executablePath: 'C:\\Program Files\\nodejs\\node.exe' },
        { pid: 500, parentPid: 100, name: 'msedge.exe', executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
      ],
    });
    assert.equal(edgeOk.mode, 'browser');
    assert.equal(edgeOk.browserId, 'edge');
    assert.equal(edgeOk.browserPid, 500);

    const ffMismatch = await detectCallerBrowserIdentity({
      argv: ['chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/'],
      startPid: 999,
      inspectAncestorsFn: async () => [
        { pid: 999, parentPid: 600, name: 'node.exe' },
        { pid: 600, parentPid: 100, name: 'firefox.exe', executablePath: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' },
      ],
    });
    assert.equal(ffMismatch.mode, 'unverified');

    const rogueProcess = await detectCallerBrowserIdentity({
      argv: ['chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/'],
      startPid: 999,
      inspectAncestorsFn: async () => [
        { pid: 999, parentPid: 700, name: 'powershell.exe', executablePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
      ],
    });
    assert.equal(rogueProcess.mode, 'unverified');
  });

  test('3. Multi-browser coexistence (Edge, Chrome, Opera GX shared key, Firefox) & independent removal/repair', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-multi-'));
    const reg = createMockRegistry();
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');
    const manifestDir = path.join(tmp, 'manifests');

    const edgeNm = await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, expectedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], ...reg });
    const chromeNm = await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], ...reg });
    const operaNm = await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: ['cccccccccccccccccccccccccccccccc'], ...reg });
    const ffNm = await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });

    assert.equal(edgeNm.status, 'VERIFIED_OK');
    assert.equal(chromeNm.status, 'VERIFIED_OK');
    assert.equal(operaNm.status, 'VERIFIED_OK');
    assert.equal(ffNm.status, 'VERIFIED_OK');

    // Chrome shared HKCU key should point to chromium-shared.json with union of Chrome + Opera GX IDs
    const sharedKeyVal = reg.map.get('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.governance.broker_bridge');
    assert.match(sharedKeyVal, /chromium-shared\.json$/);
    const sharedJson = JSON.parse(fs.readFileSync(sharedKeyVal, 'utf8'));
    assert.deepEqual(sharedJson.allowed_origins.sort(), [
      'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/',
      'chrome-extension://cccccccccccccccccccccccccccccccc/',
    ]);

    // Firefox manifest uses allowed_extensions, NOT allowed_origins
    const ffJson = JSON.parse(fs.readFileSync(ffNm.manifestPath, 'utf8'));
    assert.deepEqual(ffJson.allowed_extensions, [FIREFOX_GECKO_ID]);
    assert.equal(ffJson.allowed_origins, undefined);

    // Unregistering Chrome must preserve Opera GX (repointing Chrome HKCU key to opera_gx manifest)
    await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...reg });
    const operaAfterChromeRemoved = await inspectBrowserNativeMessaging('opera_gx', { manifestDir, expectedExtensionIds: ['cccccccccccccccccccccccccccccccc'], ...reg });
    assert.equal(operaAfterChromeRemoved.status, 'VERIFIED_OK');
    assert.match(reg.map.get('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.governance.broker_bridge'), /opera_gx\.json$/);

    // Pairings persist independently and removing one browser's registration leaves others paired & connected
    const store = createBrowserPairingStore({
      pairingDir: path.join(tmp, 'pairings'),
      manifestDir,
      launcherPath,
      expectedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'cccccccccccccccccccccccccccccccc', FIREFOX_GECKO_ID],
      ...reg,
      ...fakeDpapi,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
    });

    await store.startPairing('edge');
    const cEdge = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    await store.completePairing({ browserId: 'edge', extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', challengeId: cEdge.challengeId, nonce: cEdge.nonce, hostPid: process.pid });

    await store.startPairing('firefox');
    const cFf = await store.discoverPendingChallenge({ browserId: 'firefox', extensionId: FIREFOX_GECKO_ID });
    await store.completePairing({ browserId: 'firefox', extensionId: FIREFOX_GECKO_ID, challengeId: cFf.challengeId, nonce: cFf.nonce, hostPid: process.pid });

    // Break Edge registry key -> Edge becomes REPAIR_REQUIRED while Firefox stays PAIRED_CONNECTED
    reg.map.delete('HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.governance.broker_bridge');
    assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.REPAIR_REQUIRED);
    assert.equal((await store.resolveBrowserStatus('firefox')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);

    // Repair restores Edge without requiring re-pairing!
    await store.repairBrowser('edge');
    assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);

    // Forget Firefox removes Firefox while Edge remains paired & connected
    await store.forgetBrowser('firefox');
    assert.equal((await store.resolveBrowserStatus('firefox')).pairingState, PAIRING_STATES.UNPAIRED);
    assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('4. End-to-end host.js + real Broker: persistence across restarts, offline/reconnect, policy isolation (PET OFF vs EXT OFF)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-e2e-'));
    const stateDir = path.join(tmp, 'broker-state');
    const reg = createMockRegistry();
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');
    const extId = 'dddddddddddddddddddddddddddddddd';

    const OWNER_TOKEN = 'own_pairing_e2e_token_0123456789abcdef';
    const WORKER_TOKEN = 'wrk_pairing_e2e_token_0123456789abcdef';
    const PET_TOKEN = 'pet_pairing_e2e_token_0123456789abcdef';
    const EXT_TOKEN = 'ext_pairing_e2e_token_0123456789abcdef';

    let port = await getFreePort();
    let broker = await startBroker({ port, stateDir, token: WORKER_TOKEN, ownerToken: OWNER_TOKEN, petToken: PET_TOKEN, extensionToken: EXT_TOKEN });

    let liveHostPid = process.pid;
    const store1 = createBrowserPairingStore({
      pairingDir: path.join(tmp, 'pairings'),
      manifestDir: path.join(tmp, 'manifests'),
      launcherPath,
      expectedExtensionIds: [extId],
      ...reg,
      ...fakeDpapi,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === liveHostPid ? 'FOUND' : 'NOT_FOUND', exists: pid === liveHostPid }),
    });

    try {
      const host = createHostHandler({
        port: broker.port,
        credentialProvider: { role: 'extension', getToken: async () => EXT_TOKEN },
        pairingStore: store1,
        callerIdentity: { mode: 'browser', browserId: 'opera_gx', extensionId: extId, browserPid: 4242 },
      });

      // Unpaired Opera GX cannot list tasks or events (fail closed)
      const unpairedTasks = await host.handleMessage({ id: 't1', op: 'tasks.list' });
      assert.equal(unpairedTasks.ok, false);
      assert.equal(unpairedTasks.error.code, 'BROWSER_NOT_PAIRED');

      // Start pairing -> extension discovers challenge -> completes pairing
      await store1.startPairing('opera_gx');
      const ps1 = await host.handleMessage({ id: 'p1', op: 'pairing.status' });
      assert.equal(ps1.ok, true);
      assert.equal(ps1.data.pairingState, PAIRING_STATES.PAIRING_PENDING);
      assert.ok(ps1.data.pendingChallenge?.challengeId);

      const comp = await host.handleMessage({
        id: 'p2',
        op: 'pairing.complete',
        params: { challengeId: ps1.data.pendingChallenge.challengeId, nonce: ps1.data.pendingChallenge.nonce },
      });
      assert.equal(comp.ok, true);
      assert.equal(comp.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);

      // Now tasks.list succeeds
      assert.equal((await host.handleMessage({ id: 't2', op: 'tasks.list' })).ok, true);

      // Simulate browser close -> presence cleared -> PAIRED_OFFLINE (NOT UNPAIRED!)
      await store1.clearPresence('opera_gx', process.pid);
      assert.equal((await store1.resolveBrowserStatus('opera_gx')).pairingState, PAIRING_STATES.PAIRED_OFFLINE);

      // Simulate Desktop & Broker restart: new store instance loads persisted DPAPI pairing without re-pairing
      await broker.close();
      port = await getFreePort();
      broker = await startBroker({ port, stateDir, token: WORKER_TOKEN, ownerToken: OWNER_TOKEN, petToken: PET_TOKEN, extensionToken: EXT_TOKEN });

      const store2 = createBrowserPairingStore({
        pairingDir: path.join(tmp, 'pairings'),
        manifestDir: path.join(tmp, 'manifests'),
        launcherPath,
        expectedExtensionIds: [extId],
        ...reg,
        ...fakeDpapi,
        autoMigrateExistingEdge: false,
        detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
        inspectProcessFn: async (pid) => ({ status: pid === liveHostPid ? 'FOUND' : 'NOT_FOUND', exists: pid === liveHostPid }),
      });

      const hostAfterRestart = createHostHandler({
        port: broker.port,
        credentialProvider: { role: 'extension', getToken: async () => EXT_TOKEN },
        pairingStore: store2,
        callerIdentity: { mode: 'browser', browserId: 'opera_gx', extensionId: extId, browserPid: 5555 },
      });

      const psAfterRestart = await hostAfterRestart.handleMessage({ id: 'p3', op: 'pairing.status' });
      assert.equal(psAfterRestart.ok, true);
      assert.equal(psAfterRestart.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      assert.equal(psAfterRestart.data.pendingChallenge, undefined);

      // Turning Extension policy OFF preserves pairing; turning it ON restores immediately without re-pairing
      broker.store.setExtensionPolicy(false, 'owner');
      const psExtOff = await hostAfterRestart.handleMessage({ id: 'p4', op: 'pairing.status' });
      assert.equal(psExtOff.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      assert.equal(psExtOff.data.extensionPolicyEnabled, false);
      const tasksExtOff = await hostAfterRestart.handleMessage({ id: 't3', op: 'tasks.list' });
      assert.equal(tasksExtOff.ok, false);
      assert.equal(tasksExtOff.error.code, 'EXTENSION_DISABLED');

      broker.store.setExtensionPolicy(true, 'owner');
      assert.equal((await hostAfterRestart.handleMessage({ id: 't4', op: 'tasks.list' })).ok, true);

      // Turning PET policy OFF does not affect Extension pairing or Extension tasks.list
      broker.store.setPetPolicy(false, 'owner');
      const psPetOff = await hostAfterRestart.handleMessage({ id: 'p5', op: 'pairing.status' });
      assert.equal(psPetOff.data.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      assert.equal(psPetOff.data.petEnabled, false);
      assert.equal((await hostAfterRestart.handleMessage({ id: 't5', op: 'tasks.list' })).ok, true);
    } finally {
      if (broker) await broker.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('5. C2-R1-C1: Chrome/Opera shared-key isolation, C2-R1 -> C2 rollback, stale .pairings.lock recovery, and Firefox argv/release metadata', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-c1-'));
    const reg = createMockRegistry();
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');
    const manifestDir = path.join(tmp, 'manifests');
    const pairingDir = path.join(tmp, 'pairings');

    try {
      // Seed pre-existing C2 Edge registration + unrelated third-party Native Messaging registration
      await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, expectedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], ...reg });
      reg.map.set('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.other.unrelated', 'C:\\Other\\host.json');

      // Registering ONLY Opera GX must NOT cause inspectBrowserNativeMessaging('chrome') to report VERIFIED_OK
      await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: ['cccccccccccccccccccccccccccccccc'], ...reg });
      const chromeWhileOperaOnly = await inspectBrowserNativeMessaging('chrome', { manifestDir, expectedExtensionIds: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], ...reg });
      assert.equal(chromeWhileOperaOnly.status, 'NOT_REGISTERED');

      // Register Chrome + Firefox as well
      await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], ...reg });
      await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });
      assert.equal((await inspectBrowserNativeMessaging('chrome', { manifestDir, expectedExtensionIds: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], ...reg })).status, 'VERIFIED_OK');
      assert.equal((await inspectBrowserNativeMessaging('opera_gx', { manifestDir, expectedExtensionIds: ['cccccccccccccccccccccccccccccccc'], ...reg })).status, 'VERIFIED_OK');

      // Seed pairings for Edge (pre-existing) + Opera GX + Firefox
      const store = createBrowserPairingStore({
        pairingDir,
        manifestDir,
        launcherPath,
        expectedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'cccccccccccccccccccccccccccccccc', FIREFOX_GECKO_ID],
        ...reg,
        ...fakeDpapi,
        autoMigrateExistingEdge: false,
        detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
        inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
      });
      await store.startPairing('edge');
      const ce = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
      await store.completePairing({ browserId: 'edge', extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', challengeId: ce.challengeId, nonce: ce.nonce, hostPid: process.pid });

      await store.startPairing('opera_gx');
      const co = await store.discoverPendingChallenge({ browserId: 'opera_gx', extensionId: 'cccccccccccccccccccccccccccccccc' });
      await store.completePairing({ browserId: 'opera_gx', extensionId: 'cccccccccccccccccccccccccccccccc', challengeId: co.challengeId, nonce: co.nonce, hostPid: process.pid });

      // Rollback C2-R1 -> C2: removes chrome, opera_gx, firefox registrations & non-Edge pairings while preserving Edge & unrelated keys
      const rb = await rollbackC2R1Registrations({
        manifestDir,
        pairingDir,
        launcherPath,
        expectedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'cccccccccccccccccccccccccccccccc', FIREFOX_GECKO_ID],
        ...reg,
        ...fakeDpapi,
      });
      assert.equal(rb.ok, true);
      assert.equal(rb.preservedEdge, true);
      assert.equal(reg.map.has('HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.governance.broker_bridge'), true);
      assert.equal(reg.map.has('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.other.unrelated'), true);
      assert.equal(reg.map.has('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.governance.broker_bridge'), false);
      assert.equal(reg.map.has('HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.governance.broker_bridge'), false);
      assert.equal(reg.map.has('HKCU\\Software\\Opera Software\\Opera GX Stable\\NativeMessagingHosts\\com.governance.broker_bridge'), false);
      assert.equal(reg.map.has('HKCU\\Software\\Mozilla\\NativeMessagingHosts\\com.governance.broker_bridge'), false);
      assert.equal(fs.existsSync(path.join(manifestDir, 'com.governance.broker_bridge.edge.json')), true);
      assert.equal(fs.existsSync(path.join(manifestDir, 'com.governance.broker_bridge.opera_gx.json')), false);
      assert.equal(fs.existsSync(path.join(manifestDir, 'com.governance.broker_bridge.firefox.json')), false);
      assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      assert.equal((await store.resolveBrowserStatus('opera_gx')).pairingState, PAIRING_STATES.UNPAIRED);

      // Crash-safe stale .pairings.lock recovery (dead-PID lock)
      const lockPath = path.join(pairingDir, '.pairings.lock');
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAtMs: Date.now() - 5000 }), 'utf8');
      const stalePastMs = new Date(Date.now() - 5000);
      fs.utimesSync(lockPath, stalePastMs, stalePastMs);
      const afterStaleLock = await store.resolveBrowserStatus('edge');
      assert.equal(afterStaleLock.pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      assert.equal(fs.existsSync(lockPath), false);

      // Firefox Windows Native Messaging argv ([manifestJsonPath, geckoId]) + explicit release limitation metadata
      const ffCaller = await detectCallerBrowserIdentity({
        argv: ['C:\\Users\\test\\AppData\\Local\\Governance\\native-messaging\\com.governance.broker_bridge.firefox.json', FIREFOX_GECKO_ID],
        startPid: 999,
        inspectAncestorsFn: async () => [
          { pid: 999, parentPid: 800, name: 'node.exe' },
          { pid: 800, parentPid: 700, name: 'cmd.exe' },
          { pid: 700, parentPid: 100, name: 'firefox.exe', executablePath: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' },
        ],
      });
      assert.equal(ffCaller.mode, 'browser');
      assert.equal(ffCaller.browserId, 'firefox');
      assert.equal(ffCaller.extensionId, FIREFOX_GECKO_ID);
      assert.equal(BROWSER_ADAPTERS.firefox.requiresSignedPackageForReleasePersistence, true);
      assert.equal(BROWSER_ADAPTERS.firefox.temporaryUnpackedSurvivesRestart, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('6. C2-R1-C2: Rollback preserves pre-existing Opera GX/Chrome/Firefox keys, fails closed on missing/malformed ledger, and is idempotent', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-c2-'));
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');

    const edgeKey = BROWSER_ADAPTERS.edge.registryKey;
    const chromeSharedKey = BROWSER_ADAPTERS.chrome.registryKey;
    const operaPrimaryKey = BROWSER_ADAPTERS.opera_gx.registryKey;
    const operaExtraKey = BROWSER_ADAPTERS.opera_gx.extraRegistryKeys[0];
    const firefoxKey = BROWSER_ADAPTERS.firefox.registryKey;
    const unrelatedKey = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.other.unrelated';
    const unrelatedOperaKey = 'HKCU\\Software\\Opera Software\\Opera GX Stable\\NativeMessagingHosts\\com.other.unrelated';

    const edgeId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const chromeId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const operaId = 'cccccccccccccccccccccccccccccccc';

    const makeStore = (pairingDir, manifestDir, reg) => createBrowserPairingStore({
      pairingDir,
      manifestDir,
      launcherPath,
      expectedExtensionIds: [edgeId, chromeId, operaId, FIREFOX_GECKO_ID],
      ...reg,
      ...fakeDpapi,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
    });

    try {
      // Scenario A: Pre-existing Opera GX primary + additional key, Chrome shared key, Firefox key, Edge + pairing, and unrelated keys
      {
        const dir = path.join(tmp, 'case-a');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();

        const preOperaPrimary = path.join(dir, 'pre-existing-opera-primary.json');
        const preOperaExtra = path.join(dir, 'pre-existing-opera-extra.json');
        const preChromeShared = path.join(dir, 'pre-existing-chrome-shared.json');
        const preFirefox = path.join(dir, 'pre-existing-firefox.json');
        const unrelatedVal = 'C:\\Other\\unrelated.json';
        const unrelatedOperaVal = 'C:\\Other\\unrelated-opera.json';

        reg.map.set(operaPrimaryKey, preOperaPrimary);
        reg.map.set(operaExtraKey, preOperaExtra);
        reg.map.set(chromeSharedKey, preChromeShared);
        reg.map.set(firefoxKey, preFirefox);
        reg.map.set(unrelatedKey, unrelatedVal);
        reg.map.set(unrelatedOperaKey, unrelatedOperaVal);

        // Pre-existing Edge registration + pairing
        await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, expectedExtensionIds: [edgeId], ...reg });
        const edgeManifestVal = reg.map.get(edgeKey);
        const store = makeStore(pairingDir, manifestDir, reg);
        await store.startPairing('edge');
        const ce = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: edgeId });
        await store.completePairing({ browserId: 'edge', extensionId: edgeId, challengeId: ce.challengeId, nonce: ce.nonce, hostPid: process.pid });

        // Register Opera GX, Chrome, and Firefox (overwriting pre-existing keys in mock registry)
        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });

        // Confirm coexistence created shared union manifest
        const sharedManifestPath = path.join(manifestDir, 'com.governance.broker_bridge.chromium-shared.json');
        assert.equal(fs.existsSync(sharedManifestPath), true);
        assert.equal(reg.map.get(chromeSharedKey), sharedManifestPath);

        // Independent unregister of Chrome leaves Opera GX registered on shared key
        await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...reg });
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.opera_gx.json'));
        assert.equal(reg.map.get(operaExtraKey), path.join(manifestDir, 'com.governance.broker_bridge.opera_gx.json'));

        // Re-register Chrome so rollback cleans up all three (chrome, opera_gx, firefox)
        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });

        const rb1 = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb1.ok, true);
        assert.equal(rb1.idempotentNoOp, false);
        assert.equal(rb1.preservedEdge, true);

        // Pre-existing keys restored EXACTLY
        assert.equal(reg.map.get(operaPrimaryKey), preOperaPrimary);
        assert.equal(reg.map.get(operaExtraKey), preOperaExtra);
        assert.equal(reg.map.get(chromeSharedKey), preChromeShared);
        assert.equal(reg.map.get(firefoxKey), preFirefox);

        // Edge registration + pairing unchanged
        assert.equal(reg.map.get(edgeKey), edgeManifestVal);
        assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);

        // Unrelated keys untouched
        assert.equal(reg.map.get(unrelatedKey), unrelatedVal);
        assert.equal(reg.map.get(unrelatedOperaKey), unrelatedOperaVal);

        // Repeated rollback is safe & idempotent (leaves restored pre-existing keys & Edge intact)
        const rb2 = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb2.ok, true);
        assert.equal(rb2.idempotentNoOp, true);
        assert.equal(reg.map.get(operaPrimaryKey), preOperaPrimary);
        assert.equal(reg.map.get(operaExtraKey), preOperaExtra);
        assert.equal(reg.map.get(chromeSharedKey), preChromeShared);
        assert.equal(reg.map.get(firefoxKey), preFirefox);
        assert.equal(reg.map.get(edgeKey), edgeManifestVal);
        assert.equal(reg.map.get(unrelatedKey), unrelatedVal);
      }

      // Scenario B: Newly created Opera GX additional key IS removed by rollback, while pre-existing unregistered Firefox key is untouched
      {
        const dir = path.join(tmp, 'case-b');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();

        const preFirefox = 'C:\\ExistingFirefox\\host.json';
        reg.map.set(firefoxKey, preFirefox);

        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        assert.equal(reg.map.has(operaExtraKey), true);
        assert.equal(reg.map.has(operaPrimaryKey), true);
        assert.equal(reg.map.has(chromeSharedKey), true);

        const rb = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb.ok, true);
        assert.equal(reg.map.has(operaExtraKey), false);
        assert.equal(reg.map.has(operaPrimaryKey), false);
        assert.equal(reg.map.has(chromeSharedKey), false);
        assert.equal(reg.map.get(firefoxKey), preFirefox);
      }

      // Scenario C: Missing ledger fails closed (never deletes unverified pre-existing keys)
      {
        const dir = path.join(tmp, 'case-c');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();

        const preOperaExtra = 'C:\\Legacy\\opera-extra.json';
        const preChrome = 'C:\\Legacy\\chrome.json';
        const preFirefox = 'C:\\Legacy\\firefox.json';
        reg.map.set(operaExtraKey, preOperaExtra);
        reg.map.set(chromeSharedKey, preChrome);
        reg.map.set(firefoxKey, preFirefox);

        const rb = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb.ok, true);
        assert.equal(rb.idempotentNoOp, true);
        assert.equal(reg.map.get(operaExtraKey), preOperaExtra);
        assert.equal(reg.map.get(chromeSharedKey), preChrome);
        assert.equal(reg.map.get(firefoxKey), preFirefox);
      }

      // Scenario D: Malformed/corrupt ledger JSON fails closed (never deletes or modifies any keys)
      {
        const dir = path.join(tmp, 'case-d');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        fs.mkdirSync(manifestDir, { recursive: true });
        fs.writeFileSync(path.join(manifestDir, 'registration-state.json'), '{not-valid-json', 'utf8');

        const preOperaExtra = 'C:\\Legacy\\opera-extra.json';
        const preChrome = 'C:\\Legacy\\chrome.json';
        const preFirefox = 'C:\\Legacy\\firefox.json';
        const preEdge = 'C:\\Legacy\\edge.json';
        reg.map.set(operaExtraKey, preOperaExtra);
        reg.map.set(chromeSharedKey, preChrome);
        reg.map.set(firefoxKey, preFirefox);
        reg.map.set(edgeKey, preEdge);

        const rb = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb.ok, false);
        assert.equal(rb.code, 'LEDGER_MALFORMED');
        assert.equal(reg.map.get(operaExtraKey), preOperaExtra);
        assert.equal(reg.map.get(chromeSharedKey), preChrome);
        assert.equal(reg.map.get(firefoxKey), preFirefox);
        assert.equal(reg.map.get(edgeKey), preEdge);
      }

      // Scenario E: Firefox release documentation metadata accuracy
      assert.match(BROWSER_ADAPTERS.firefox.releaseLimitation, /Release and Beta/i);
      assert.match(BROWSER_ADAPTERS.firefox.releaseLimitation, /Developer Edition.*Nightly.*ESR/i);
      assert.match(BROWSER_ADAPTERS.firefox.releaseLimitation, /xpinstall\.signatures\.required=false/i);
      assert.match(BROWSER_ADAPTERS.firefox.releaseLimitation, /Mozilla-signed \.xpi/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('7. C2-R1-C3: Conditional restoration protects third-party modifications and UNKNOWN inspection across unregister and rollback', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-c3-'));
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');

    const edgeKey = BROWSER_ADAPTERS.edge.registryKey;
    const chromeSharedKey = BROWSER_ADAPTERS.chrome.registryKey;
    const operaPrimaryKey = BROWSER_ADAPTERS.opera_gx.registryKey;
    const operaExtraKey = BROWSER_ADAPTERS.opera_gx.extraRegistryKeys[0];
    const firefoxKey = BROWSER_ADAPTERS.firefox.registryKey;

    const edgeId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const chromeId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const operaId = 'cccccccccccccccccccccccccccccccc';

    const makeStore = (pairingDir, manifestDir, reg) => createBrowserPairingStore({
      pairingDir,
      manifestDir,
      launcherPath,
      expectedExtensionIds: [edgeId, chromeId, operaId, FIREFOX_GECKO_ID],
      ...reg,
      ...fakeDpapi,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
    });

    try {
      // Case 1 & 8: Original -> C2-R1 -> rollback restores original; Edge registration & pairing unchanged
      for (const mode of ['unregister', 'rollback']) {
        const dir = path.join(tmp, `c1-${mode}`);
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const original = 'C:\\Vendor\\original-firefox.json';
        reg.map.set(firefoxKey, original);

        await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, expectedExtensionIds: [edgeId], ...reg });
        const edgeVal = reg.map.get(edgeKey);
        const store = makeStore(pairingDir, manifestDir, reg);
        await store.startPairing('edge');
        const ce = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: edgeId });
        await store.completePairing({ browserId: 'edge', extensionId: edgeId, challengeId: ce.challengeId, nonce: ce.nonce, hostPid: process.pid });

        await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });
        const res = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('firefox', { manifestDir, launcherPath, ...reg })
          : await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });

        assert.equal(res.ok, true);
        assert.ok(res.restoredKeys.includes(firefoxKey), `${mode} must restore original Firefox key`);
        assert.equal(reg.map.get(firefoxKey), original);
        assert.equal(reg.map.get(edgeKey), edgeVal);
        assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      }

      // Case 2: Original -> C2-R1 -> third-party value -> preserves third-party value (SKIPPED_EXTERNAL_MODIFICATION)
      for (const mode of ['unregister', 'rollback']) {
        const dir = path.join(tmp, `c2-${mode}`);
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const original = 'C:\\Vendor\\original-opera-extra.json';
        const thirdParty = 'C:\\ThirdParty\\replacement-opera-extra.json';
        reg.map.set(operaExtraKey, original);

        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        // Third-party application overwrites key AFTER Governance registration
        reg.map.set(operaExtraKey, thirdParty);

        const res = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, ...reg })
          : await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });

        assert.equal(res.ok, true);
        assert.equal(reg.map.get(operaExtraKey), thirdParty, `${mode} must preserve third-party modification`);
        assert.ok(res.skippedExternalKeys.includes(operaExtraKey));
        assert.ok(res.skippedKeys.includes(operaExtraKey));
      }

      // Case 3: Original -> C2-R1 -> registry inspection returns UNKNOWN -> does not overwrite (SKIPPED_UNVERIFIED)
      for (const mode of ['unregister', 'rollback']) {
        const dir = path.join(tmp, `c3-${mode}`);
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const original = 'C:\\Vendor\\original-ff.json';
        reg.map.set(firefoxKey, original);

        await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });
        const afterRegisterVal = reg.map.get(firefoxKey);
        let writeCalls = 0;
        const unknownIo = {
          readRegistryFn: async (k) => (k === firefoxKey ? { status: 'UNKNOWN', value: null, error: 'simulated read failure' } : reg.readRegistryFn(k)),
          writeRegistryFn: async (k, v) => { writeCalls += 1; return reg.writeRegistryFn(k, v); },
          deleteRegistryFn: reg.deleteRegistryFn,
        };

        const res = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('firefox', { manifestDir, launcherPath, ...unknownIo })
          : await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...unknownIo, ...fakeDpapi });

        assert.equal(res.ok, true);
        assert.equal(writeCalls, 0, `${mode} must not write when inspection returns UNKNOWN`);
        assert.equal(reg.map.get(firefoxKey), afterRegisterVal);
        assert.ok(res.skippedUnverifiedKeys.includes(firefoxKey));
        assert.ok(res.skippedKeys.includes(firefoxKey));
      }

      // Case 4: Already restored to original -> idempotent ALREADY_RESTORED with zero writes
      for (const mode of ['unregister', 'rollback']) {
        const dir = path.join(tmp, `c4-${mode}`);
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const original = 'C:\\Vendor\\original-ff.json';
        reg.map.set(firefoxKey, original);

        await registerBrowserNativeMessaging('firefox', { manifestDir, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...reg });
        // Restore key externally before unregister/rollback
        reg.map.set(firefoxKey, original);
        let writeCalls = 0;
        const spyIo = {
          readRegistryFn: reg.readRegistryFn,
          writeRegistryFn: async (k, v) => { writeCalls += 1; return reg.writeRegistryFn(k, v); },
          deleteRegistryFn: reg.deleteRegistryFn,
        };

        const res = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('firefox', { manifestDir, launcherPath, ...spyIo })
          : await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...spyIo, ...fakeDpapi });

        assert.equal(res.ok, true);
        assert.equal(writeCalls, 0, `${mode} must not rewrite an already-restored key`);
        assert.equal(reg.map.get(firefoxKey), original);
        assert.ok(res.alreadyRestoredKeys.includes(firefoxKey));
      }

      // Case 5 & 6: Newly created key removed on rollback/unregister; if modified by third party, preserved!
      for (const mode of ['unregister', 'rollback']) {
        const dirNew = path.join(tmp, `c5-${mode}`);
        const manifestDirNew = path.join(dirNew, 'manifests');
        const pairingDirNew = path.join(dirNew, 'pairings');
        const regNew = createMockRegistry();
        await registerBrowserNativeMessaging('firefox', { manifestDir: manifestDirNew, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...regNew });
        const resNew = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('firefox', { manifestDir: manifestDirNew, launcherPath, ...regNew })
          : await rollbackC2R1Registrations({ manifestDir: manifestDirNew, pairingDir: pairingDirNew, launcherPath, ...regNew, ...fakeDpapi });
        assert.equal(resNew.ok, true);
        assert.ok(resNew.deletedKeys.includes(firefoxKey));
        assert.equal(regNew.map.has(firefoxKey), false);

        const dirExt = path.join(tmp, `c6-${mode}`);
        const manifestDirExt = path.join(dirExt, 'manifests');
        const pairingDirExt = path.join(dirExt, 'pairings');
        const regExt = createMockRegistry();
        const thirdParty = 'C:\\ThirdParty\\claimed-new-key.json';
        await registerBrowserNativeMessaging('firefox', { manifestDir: manifestDirExt, launcherPath, expectedExtensionIds: [FIREFOX_GECKO_ID], ...regExt });
        regExt.map.set(firefoxKey, thirdParty);

        const resExt = mode === 'unregister'
          ? await unregisterBrowserNativeMessaging('firefox', { manifestDir: manifestDirExt, launcherPath, ...regExt })
          : await rollbackC2R1Registrations({ manifestDir: manifestDirExt, pairingDir: pairingDirExt, launcherPath, ...regExt, ...fakeDpapi });
        assert.equal(resExt.ok, true);
        assert.equal(regExt.map.get(firefoxKey), thirdParty, `${mode} must preserve newly created key later claimed by third party`);
        assert.ok(resExt.skippedExternalKeys.includes(firefoxKey));
        assert.ok(resExt.skippedKeys.includes(firefoxKey));
      }

      // Case 7: Chrome + Opera GX shared key coexistence and external mutation protection on shared key
      {
        const dir = path.join(tmp, 'c7-shared');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const originalShared = 'C:\\Vendor\\original-chrome-shared.json';
        reg.map.set(chromeSharedKey, originalShared);

        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        const sharedManifestPath = path.join(manifestDir, 'com.governance.broker_bridge.chromium-shared.json');
        assert.equal(reg.map.get(chromeSharedKey), sharedManifestPath);

        // Unregister Opera GX alone -> Chrome remains active on shared key
        await unregisterBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, ...reg });
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.chrome.json'));

        // Third party takes over shared Chrome key -> final rollback preserves third-party value
        const thirdPartyShared = 'C:\\ThirdParty\\new-chrome-shared.json';
        reg.map.set(chromeSharedKey, thirdPartyShared);
        const rb = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        assert.equal(rb.ok, true);
        assert.equal(reg.map.get(chromeSharedKey), thirdPartyShared);
        assert.ok(rb.skippedExternalKeys.includes(chromeSharedKey));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('8. C2-R1-C4: Shared Chromium registry transitions protect against external mutations, UNKNOWN inspection, and missing/malformed ledger', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-c4-'));
    const fakeDpapi = makeFakeDpapiEnv();
    const launcherPath = path.join(tmp, 'governance-broker-host.cmd');
    fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');

    const edgeKey = BROWSER_ADAPTERS.edge.registryKey;
    const chromeSharedKey = BROWSER_ADAPTERS.chrome.registryKey;
    const operaPrimaryKey = BROWSER_ADAPTERS.opera_gx.registryKey;
    const operaExtraKey = BROWSER_ADAPTERS.opera_gx.extraRegistryKeys[0];

    const edgeId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const chromeId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const operaId = 'cccccccccccccccccccccccccccccccc';

    const makeStore = (pairingDir, manifestDir, reg) => createBrowserPairingStore({
      pairingDir,
      manifestDir,
      launcherPath,
      expectedExtensionIds: [edgeId, chromeId, operaId, FIREFOX_GECKO_ID],
      ...reg,
      ...fakeDpapi,
      autoMigrateExistingEdge: false,
      detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
      inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
    });

    try {
      // 1, 2, 3, 10: Chrome + Opera GX active; third party replaces shared key -> unregister Chrome, unregister Opera GX, and full rollback ALL preserve third-party value
      for (const action of ['unregister-chrome', 'unregister-opera', 'rollback']) {
        const dir = path.join(tmp, `ext-${action}`);
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const originalShared = 'C:\\Vendor\\orig-shared.json';
        const thirdPartyShared = 'C:\\ThirdParty\\hijacked-shared.json';
        reg.map.set(chromeSharedKey, originalShared);

        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.chromium-shared.json'));

        // Third party modifies shared key between registration and unregister/rollback
        reg.map.set(chromeSharedKey, thirdPartyShared);

        let res;
        if (action === 'unregister-chrome') {
          res = await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...reg });
        } else if (action === 'unregister-opera') {
          res = await unregisterBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, ...reg });
        } else {
          res = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...reg, ...fakeDpapi });
        }

        assert.equal(res.ok, true);
        assert.equal(reg.map.get(chromeSharedKey), thirdPartyShared, `${action} must preserve third-party shared key`);
        assert.ok(res.skippedExternalKeys.includes(chromeSharedKey), `${action} must report skippedExternalKeys`);
        assert.ok(res.skippedKeys.includes(chromeSharedKey), `${action} must report skippedKeys`);
      }

      // 4, 5, 6, 8, 9: Normal Chrome/Opera GX transitions, original restoration, idempotency, and Edge preservation
      {
        const dir = path.join(tmp, 'normal-transitions');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();
        const originalShared = 'C:\\Vendor\\orig-chrome-shared.json';
        reg.map.set(chromeSharedKey, originalShared);

        await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, expectedExtensionIds: [edgeId], ...reg });
        const edgeVal = reg.map.get(edgeKey);
        const store = makeStore(pairingDir, manifestDir, reg);
        await store.startPairing('edge');
        const ce = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: edgeId });
        await store.completePairing({ browserId: 'edge', extensionId: edgeId, challengeId: ce.challengeId, nonce: ce.nonce, hostPid: process.pid });

        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });

        // (4) Normal Chrome unregister while Opera GX remains active -> UPDATED to opera_gx.json
        const uChrome = await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...reg });
        assert.equal(uChrome.ok, true);
        assert.ok(uChrome.updatedKeys.includes(chromeSharedKey));
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.opera_gx.json'));
        assert.equal(reg.map.has(operaPrimaryKey), true);
        assert.equal(reg.map.has(operaExtraKey), true);

        // Re-register Chrome, then (5) normal Opera GX unregister while Chrome remains active -> UPDATED to chrome.json
        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.chromium-shared.json'));
        const uOpera = await unregisterBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, ...reg });
        assert.equal(uOpera.ok, true);
        assert.ok(uOpera.updatedKeys.includes(chromeSharedKey));
        assert.equal(reg.map.get(chromeSharedKey), path.join(manifestDir, 'com.governance.broker_bridge.chrome.json'));
        assert.equal(reg.map.has(operaPrimaryKey), false);
        assert.equal(reg.map.has(operaExtraKey), false);

        // (6) Final Chrome unregister restores exact original shared key value
        const uChromeFinal = await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...reg });
        assert.equal(uChromeFinal.ok, true);
        assert.ok(uChromeFinal.restoredKeys.includes(chromeSharedKey));
        assert.equal(reg.map.get(chromeSharedKey), originalShared);

        // (8) Repeated unregister / rollback is idempotent with zero writes
        let writeCalls = 0;
        const spyIo = {
          readRegistryFn: reg.readRegistryFn,
          writeRegistryFn: async (k, v) => { writeCalls += 1; return reg.writeRegistryFn(k, v); },
          deleteRegistryFn: reg.deleteRegistryFn,
        };
        const uAgain = await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...spyIo });
        assert.equal(uAgain.ok, true);
        assert.ok(uAgain.alreadyRestoredKeys.includes(chromeSharedKey));
        const rbAgain = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...spyIo, ...fakeDpapi });
        assert.equal(rbAgain.ok, true);
        assert.deepEqual(rbAgain.removedBrowsers, []);
        const rbThird = await rollbackC2R1Registrations({ manifestDir, pairingDir, launcherPath, ...spyIo, ...fakeDpapi });
        assert.equal(rbThird.ok, true);
        assert.equal(rbThird.idempotentNoOp, true);
        assert.equal(writeCalls, 0);

        // (9) Edge registration and pairing remain unchanged
        assert.equal(reg.map.get(edgeKey), edgeVal);
        assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);
      }

      // 7: UNKNOWN registry inspection on shared key -> zero writes or deletes (SKIPPED_UNVERIFIED)
      {
        const dir = path.join(tmp, 'unknown-shared');
        const manifestDir = path.join(dir, 'manifests');
        const pairingDir = path.join(dir, 'pairings');
        const reg = createMockRegistry();

        await registerBrowserNativeMessaging('chrome', { manifestDir, launcherPath, expectedExtensionIds: [chromeId], ...reg });
        await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, expectedExtensionIds: [operaId], ...reg });
        const valBefore = reg.map.get(chromeSharedKey);
        let writeCalls = 0;
        let deleteCalls = 0;
        const unknownIo = {
          readRegistryFn: async (k) => (k === chromeSharedKey ? { status: 'UNKNOWN', value: null, error: 'simulated read failure' } : reg.readRegistryFn(k)),
          writeRegistryFn: async (k, v) => { writeCalls += 1; return reg.writeRegistryFn(k, v); },
          deleteRegistryFn: async (k) => { deleteCalls += 1; return reg.deleteRegistryFn(k); },
        };

        const uChrome = await unregisterBrowserNativeMessaging('chrome', { manifestDir, launcherPath, ...unknownIo });
        assert.equal(uChrome.ok, true);
        assert.ok(uChrome.skippedUnverifiedKeys.includes(chromeSharedKey));
        assert.equal(writeCalls, 0);
        assert.equal(deleteCalls, 0);
        assert.equal(reg.map.get(chromeSharedKey), valBefore);
      }

      // 11: Missing or malformed ownership ledger fails closed (zero writes or deletes)
      {
        const dirMissing = path.join(tmp, 'ledger-missing');
        const manifestDirMissing = path.join(dirMissing, 'manifests');
        const regMissing = createMockRegistry();
        const thirdParty = 'C:\\ThirdParty\\shared.json';
        regMissing.map.set(chromeSharedKey, thirdParty);
        const uMissing = await unregisterBrowserNativeMessaging('chrome', { manifestDir: manifestDirMissing, launcherPath, ...regMissing });
        assert.equal(uMissing.ok, false);
        assert.equal(uMissing.code, 'LEDGER_MISSING');
        assert.ok(uMissing.skippedUnverifiedKeys.includes(chromeSharedKey));
        assert.equal(regMissing.map.get(chromeSharedKey), thirdParty);

        const dirMalformed = path.join(tmp, 'ledger-malformed');
        const manifestDirMalformed = path.join(dirMalformed, 'manifests');
        fs.mkdirSync(manifestDirMalformed, { recursive: true });
        fs.writeFileSync(path.join(manifestDirMalformed, 'registration-state.json'), '{"schemaVersion":2,"preExistingKeys":"bad"}', 'utf8');
        const regMalformed = createMockRegistry();
        regMalformed.map.set(chromeSharedKey, thirdParty);
        await assert.rejects(
          () => unregisterBrowserNativeMessaging('chrome', { manifestDir: manifestDirMalformed, launcherPath, ...regMalformed }),
          (err) => err && err.code === 'LEDGER_MALFORMED'
        );
        assert.equal(regMalformed.map.get(chromeSharedKey), thirdParty);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('9. C2-R1-C5: Extension path discovery from install-metadata/Edge manifest authorizes both Edge and Opera GX IDs and rejects invalid IDs/dirs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-pair-c5-'));
    const fakeDpapi = makeFakeDpapiEnv();
    const repoRoot = path.join(tmp, 'repo');
    const repoExt = path.join(repoRoot, 'implementation', 'browser-extension');
    const repoChromium = path.join(repoExt, 'packages', 'chromium');
    const desktopRoot = path.join(tmp, 'installed-desktop');
    const manifestDir = path.join(tmp, 'manifests');
    const pairingDir = path.join(tmp, 'pairings');
    const bogusDir = path.join(tmp, 'not-governance-ext');
    const launcherPath = path.join(repoRoot, 'implementation', 'extension-host', 'bin', 'governance-broker-host.cmd');

    const validManifest = JSON.stringify({
      manifest_version: 3,
      name: 'Governance Broker Bridge',
      version: '1.0.0',
      permissions: ['nativeMessaging'],
      background: { service_worker: 'src/background.js', type: 'module' },
    });

    try {
      fs.mkdirSync(repoChromium, { recursive: true });
      fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
      fs.mkdirSync(desktopRoot, { recursive: true });
      fs.mkdirSync(manifestDir, { recursive: true });
      fs.mkdirSync(bogusDir, { recursive: true });
      fs.writeFileSync(launcherPath, '@echo off\n', 'utf8');
      fs.writeFileSync(path.join(repoExt, 'manifest.json'), validManifest, 'utf8');
      fs.writeFileSync(path.join(repoChromium, 'manifest.json'), validManifest, 'utf8');
      fs.writeFileSync(path.join(bogusDir, 'manifest.json'), JSON.stringify({
        manifest_version: 3,
        name: 'Some Unrelated Extension',
        version: '1.0.0',
        permissions: ['nativeMessaging'],
        background: { service_worker: 'bg.js' },
      }), 'utf8');

      // Non-Governance directory must fail validation and never be authorized
      assert.equal(isValidGovernanceExtensionDir(repoExt), true);
      assert.equal(isValidGovernanceExtensionDir(repoChromium), true);
      assert.equal(isValidGovernanceExtensionDir(bogusDir), false);

      // Invalid/malformed explicit Extension IDs fail closed
      assert.throws(
        () => resolveExpectedExtensionIds('opera_gx', { expectedExtensionIds: ['not-a-valid-id'] }),
        (err) => err && err.code === 'INVALID_EXTENSION_ID'
      );
      assert.throws(
        () => resolveExpectedExtensionIds('opera_gx', { expectedExtensionIds: ['chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/'] }),
        (err) => err && err.code === 'INVALID_EXTENSION_ID'
      );

      // Discovery via install-metadata.json finds both repo extension dirs even when desktopRoot differs
      const metaPath = path.join(desktopRoot, 'install-metadata.json');
      fs.writeFileSync(metaPath, JSON.stringify({ sourceRepoRoot: repoRoot }), 'utf8');
      const discovered = getDefaultExtensionPaths({ desktopInstallDir: desktopRoot, installMetadataPath: metaPath, manifestDir });
      assert.ok(discovered.includes(repoExt));
      assert.ok(discovered.includes(repoChromium));

      const edgeExtId = computeChromiumUnpackedExtensionId(repoExt);
      const operaExtId = computeChromiumUnpackedExtensionId(repoChromium);
      const bogusExtId = computeChromiumUnpackedExtensionId(bogusDir);
      const derivedIds = resolveExpectedExtensionIds('opera_gx', {
        extensionDirs: [repoExt, repoChromium, bogusDir],
      });
      assert.ok(derivedIds.includes(edgeExtId));
      assert.ok(derivedIds.includes(operaExtId));
      assert.equal(derivedIds.includes(bogusExtId), false, 'Unrelated extension dir must never be authorized');

      // Registering Edge and Opera GX authorizes both IDs simultaneously; unregistering one preserves the other
      const reg = createMockRegistry();
      const edgeNm = await registerBrowserNativeMessaging('edge', { manifestDir, launcherPath, extensionDirs: [repoExt, repoChromium], ...reg });
      const operaNm = await registerBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, extensionDirs: [repoExt, repoChromium], ...reg });
      assert.equal(edgeNm.status, 'VERIFIED_OK');
      assert.equal(operaNm.status, 'VERIFIED_OK');
      assert.ok(edgeNm.allowedExtensionIds.includes(edgeExtId));
      assert.ok(operaNm.allowedExtensionIds.includes(operaExtId));
      assert.ok(operaNm.allowedExtensionIds.includes(edgeExtId));

      // Fallback discovery via existing Edge manifest path when install-metadata.json is absent
      fs.unlinkSync(metaPath);
      const fromEdgeManifest = getDefaultExtensionPaths({ desktopInstallDir: desktopRoot, installMetadataPath: metaPath, manifestDir });
      assert.ok(fromEdgeManifest.includes(repoExt));
      assert.ok(fromEdgeManifest.includes(repoChromium));

      // Unregistering Opera GX preserves Edge registration and existing Edge pairing
      const store = createBrowserPairingStore({
        pairingDir,
        manifestDir,
        launcherPath,
        extensionDirs: [repoExt, repoChromium],
        ...reg,
        ...fakeDpapi,
        autoMigrateExistingEdge: false,
        detectInstalledFn: async () => ({ installed: true, executablePath: 'mock.exe' }),
        inspectProcessFn: async (pid) => ({ status: pid === process.pid ? 'FOUND' : 'NOT_FOUND', exists: pid === process.pid }),
      });
      await store.startPairing('edge');
      const ce = await store.discoverPendingChallenge({ browserId: 'edge', extensionId: edgeExtId });
      await store.completePairing({ browserId: 'edge', extensionId: edgeExtId, challengeId: ce.challengeId, nonce: ce.nonce, hostPid: process.pid });

      await unregisterBrowserNativeMessaging('opera_gx', { manifestDir, launcherPath, ...reg });
      assert.equal((await inspectBrowserNativeMessaging('edge', { manifestDir, extensionDirs: [repoExt, repoChromium], ...reg })).status, 'VERIFIED_OK');
      assert.equal((await store.resolveBrowserStatus('edge')).pairingState, PAIRING_STATES.PAIRED_CONNECTED);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

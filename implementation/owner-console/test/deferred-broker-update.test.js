const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const { createBrokerSupervisor, LIFECYCLE_STATES } = require('../src/broker-supervisor');
const { ROLE_CONFIGS } = require('../../extension-host/src/dpapi');

const INSTALLER_SCRIPT = path.resolve(__dirname, '..', '..', 'desktop', 'packaging', 'install-desktop.ps1');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function buildMockRepo(repoRoot, versionTag) {
  const distDir = path.join(repoRoot, 'implementation', 'desktop', 'packaging', 'dist');
  for (const bin of [
    'GovernanceHost.exe', 'GovernanceHost.dll', 'GovernanceHost.runtimeconfig.json', 'GovernanceHost.deps.json',
    'GovernanceConsole.exe', 'GovernanceConsole.dll', 'GovernanceConsole.runtimeconfig.json', 'GovernanceConsole.deps.json',
    'Governance.Client.dll',
  ]) {
    writeText(path.join(distDir, bin), `BINARY:${bin}:${versionTag}`);
  }
  writeText(path.join(repoRoot, 'implementation', 'owner-console', 'packaging', 'governance.ico'), `ICO:${versionTag}`);
  for (const f of ['server.js', 'auth.js', 'broker-supervisor.js', 'broker-client.js', 'autostart-coordinator.js', 'bridge-probes.js', 'windows-inspect.js', 'sanitize.js']) {
    writeText(path.join(repoRoot, 'implementation', 'owner-console', 'src', f), `// ${f} ${versionTag}\n`);
  }
  for (const f of ['broker.js', 'broker-mcp.js', 'store.js', 'webhook.js']) {
    writeText(path.join(repoRoot, 'implementation', 'broker', 'src', f), `// ${f} ${versionTag}\n`);
  }
  for (const f of ['dpapi.js', 'browser-pairing.js', 'host.js']) {
    writeText(path.join(repoRoot, 'implementation', 'extension-host', 'src', f), `// ${f} ${versionTag}\n`);
  }
  writeText(path.join(repoRoot, 'implementation', 'browser-extension', 'packages', 'chromium', 'manifest.json'), JSON.stringify({ manifest_version: 3, name: `Governance ${versionTag}` }));
}

async function runInstaller(installDir, repoRoot, extraArgs = []) {
  const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const cmdParts = [
    '&',
    psQuote(INSTALLER_SCRIPT),
    '-InstallDir', psQuote(installDir),
    '-RepoRootOverride', psQuote(repoRoot),
    '-CreateDesktopShortcut:$false',
    '-CreateStartMenuShortcut:$false',
    ...extraArgs.map((a) => (a.startsWith('-') ? a : psQuote(a))),
  ];
  const res = await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `${cmdParts.join(' ')}; exit $LASTEXITCODE`], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  });
  return res;
}

function makeFakeSupervisorEnv({ installDir, credDir, brokerScript, stateDir, port = 15999 }) {
  let activePid = null;
  let portOpen = false;
  let healthOk = true;
  let spawnCount = 0;
  const fakeCreds = {};

  const supervisor = createBrokerSupervisor({
    brokerPort: port,
    brokerRepoRoot: path.join(installDir, 'implementation', 'broker'),
    desktopInstallDir: installDir,
    installerScriptPath: INSTALLER_SCRIPT,
    brokerEntryScript: brokerScript,
    brokerCwd: path.join(installDir, 'implementation', 'broker'),
    stateDir,
    credentialDir: credDir,
    credentialsCacheTtlMs: 0,
    statusCacheTtlMs: 0,
    startTimeoutMs: 1200,
    shutdownTimeoutMs: 1200,
    verifyAclsBatchFn: async (paths) => paths.map((p) => ({ ok: true, filePath: p })),
    verifyAclFn: async () => ({ ok: true }),
    unprotectFn: async (cipher) => {
      const text = Buffer.from(cipher, 'base64').toString('utf8');
      const prefix = text.slice(0, 4);
      const body = crypto.createHash('sha256').update(prefix).digest('base64url');
      return `${prefix}${body}`;
    },
    getCurrentUserSidFn: async () => 'S-1-5-21-TEST',
    checkTcpPortFn: async () => portOpen,
    inspectTcpListenerPidFn: async () => (portOpen ? activePid : null),
    inspectProcessFn: async (pid) => (
      activePid && pid === activePid
        ? { status: 'FOUND', exists: true, pid: activePid, name: 'node.exe', executablePath: process.execPath, commandLine: `${process.execPath} ${brokerScript}`, ownerSid: 'S-1-5-21-TEST', creationDate: '2026-12-16T00:00:00.000Z' }
        : { status: 'NOT_FOUND', exists: false }
    ),
    spawnFn: () => {
      spawnCount += 1;
      const newPid = 40000 + spawnCount;
      activePid = newPid;
      portOpen = healthOk;
      if (healthOk) {
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, '.broker.lock'), JSON.stringify({
          lockVersion: 1,
          pid: newPid,
          port,
          startedAt: '2026-12-16T00:00:00.000Z',
          creationDate: '2026-12-16T00:00:00.000Z',
          stateDir,
          hostId: 'test',
        }), 'utf8');
      }
      const handlers = {};
      const fakeChild = {
        pid: newPid,
        exitCode: null,
        signalCode: null,
        stdout: { resume() {} },
        stderr: { setEncoding() {}, on() {} },
        once(ev, fn) { handlers[ev] = fn; },
        _exit(code = 0) {
          this.exitCode = code;
          activePid = null;
          portOpen = false;
          try { fs.unlinkSync(path.join(stateDir, '.broker.lock')); } catch {}
          if (handlers.exit) handlers.exit(code, null);
        },
      };
      fakeCreds.lastChild = fakeChild;
      return fakeChild;
    },
    brokerClient: {
      async getHealth() {
        return healthOk
          ? { ok: true, data: { ok: true, paused: false, count: 0 } }
          : { ok: false, error: 'Simulated Broker health failure' };
      },
      async postShutdown() {
        if (fakeCreds.lastChild) {
          setTimeout(() => fakeCreds.lastChild._exit(0), 30);
        }
        return { ok: true };
      },
    },
  });

  return {
    supervisor,
    setHealthOk: (val) => { healthOk = val; },
    getSpawnCount: () => spawnCount,
    getActivePid: () => activePid,
  };
}

function seedRoleFiles(credDir) {
  fs.mkdirSync(credDir, { recursive: true });
  const hashes = {};
  for (const [role, prefix] of [['owner', 'own_'], ['worker', 'wrk_'], ['pet', 'pet_'], ['extension', 'ext_']]) {
    const p = path.join(credDir, `${role}-token.dpapi.json`);
    const body = JSON.stringify({
      version: 1,
      scope: 'CurrentUser',
      role,
      entropyTag: ROLE_CONFIGS[role].entropyTag,
      keyId: `${role}-1`,
      ciphertextBase64: Buffer.from(`${prefix}0123456789abcdef0123456789abcdef0123456789ab`).toString('base64'),
    });
    fs.writeFileSync(p, body, 'utf8');
    hashes[role] = sha256File(p);
  }
  return hashes;
}

describe('GOV-P2-4.7-C2-R1-C6-R1: Deferred Broker Update Lifecycle in Broker Supervisor', () => {
  test('1. Broker stays alive while pending; active Broker blocks update; normal stop & restart apply, verify hashes, and preserve credentials/state', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-def-brk-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');
    const credDir = path.join(tmp, 'credentials');
    const stateDir = path.join(installDir, 'implementation', 'broker', 'state');
    const brokerScript = path.join(installDir, 'implementation', 'broker', 'src', 'broker.js');

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');
      await runInstaller(installDir, repoV1);
      const credHashes = seedRoleFiles(credDir);
      const stateTaskFile = path.join(stateDir, 'tasks.json');
      writeText(stateTaskFile, '{"tasks":[{"id":"keep-1"}]}');
      const stateHash = sha256File(stateTaskFile);

      const env = makeFakeSupervisorEnv({ installDir, credDir, brokerScript, stateDir });
      const startRes = await env.supervisor.startBrokerProcess({ confirm: true });
      assert.equal(startRes.ok, true, `startRes failed: ${JSON.stringify(startRes)}`);
      const pid1 = env.getActivePid();
      assert.ok(pid1);

      // Install v2 while Broker is simulated active -> Broker stays alive, update is staged
      await runInstaller(installDir, repoV2, ['-SimulateBrokerRunning']);
      const v1BrokerHash = sha256File(path.join(repoV1, 'implementation', 'broker', 'src', 'broker.js'));
      const v2BrokerHash = sha256File(path.join(repoV2, 'implementation', 'broker', 'src', 'broker.js'));
      assert.equal(sha256File(brokerScript), v1BrokerHash);
      assert.equal(env.getActivePid(), pid1, 'Broker must remain alive while update is pending');

      // Cannot apply while Broker is still active
      const blocked = await env.supervisor.applyPendingBrokerUpdateIfReady({ deferCleanup: false });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'BROKER_STILL_ACTIVE');
      assert.equal(sha256File(brokerScript), v1BrokerHash);

      // Normal restart through existing lifecycle owner applies pending update -> restarts -> clears metadata
      const restartRes = await env.supervisor.restartBrokerProcess({ confirm: true });
      assert.equal(restartRes.ok, true);
      assert.equal(env.getSpawnCount(), 2, 'Exactly one restart spawn (no duplicate Broker)');
      assert.notEqual(env.getActivePid(), pid1);
      assert.equal(sha256File(brokerScript), v2BrokerHash);
      assert.equal(fs.existsSync(path.join(installDir, '.pending-updates', 'broker', 'pending-update.json')), false);

      // Repeated processing is idempotent
      const idem = await env.supervisor.applyPendingBrokerUpdateIfReady({ deferCleanup: false });
      assert.equal(idem.ok, true);
      assert.equal(idem.applied, false);

      // Normal stop also applies a staged update when Broker exits cleanly
      const repoV3 = path.join(tmp, 'repo-v3');
      buildMockRepo(repoV3, 'v3');
      await runInstaller(installDir, repoV3, ['-SimulateBrokerRunning']);
      const v3BrokerHash = sha256File(path.join(repoV3, 'implementation', 'broker', 'src', 'broker.js'));
      assert.equal(sha256File(brokerScript), v2BrokerHash);

      const stopRes = await env.supervisor.stopBrokerProcess({ confirm: true });
      assert.equal(stopRes.ok, true);
      assert.equal(sha256File(brokerScript), v3BrokerHash);
      assert.equal(fs.existsSync(path.join(installDir, '.pending-updates', 'broker', 'pending-update.json')), false);
      assert.equal(env.getSpawnCount(), 2, 'Stop must not spawn a duplicate Broker');

      // Credentials & Broker state remained untouched
      for (const [role, hash] of Object.entries(credHashes)) {
        assert.equal(sha256File(path.join(credDir, `${role}-token.dpapi.json`)), hash);
      }
      assert.equal(sha256File(stateTaskFile), stateHash);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  test('2. Health failure after deferred update preserves recovery data & prevents infinite retry loop', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-def-health-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');
    const credDir = path.join(tmp, 'credentials');
    const stateDir = path.join(installDir, 'implementation', 'broker', 'state');
    const brokerScript = path.join(installDir, 'implementation', 'broker', 'src', 'broker.js');

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');
      await runInstaller(installDir, repoV1);
      seedRoleFiles(credDir);

      // Stage v2 while stopped? Stage with SimulateBrokerRunning so .pending-updates\broker exists
      await runInstaller(installDir, repoV2, ['-SimulateBrokerRunning']);

      const env = makeFakeSupervisorEnv({ installDir, credDir, brokerScript, stateDir, port: 15998 });
      env.setHealthOk(false);

      const startFail = await env.supervisor.startBrokerProcess({ confirm: true });
      assert.equal(startFail.ok, false);

      // Recovery data & pending-update manifest MUST be preserved when Broker /health fails
      const pendingManifestPath = path.join(installDir, '.pending-updates', 'broker', 'pending-update.json');
      assert.equal(fs.existsSync(pendingManifestPath), true, 'Pending update dir must be preserved on health failure');
      const meta = JSON.parse(fs.readFileSync(pendingManifestPath, 'utf8'));
      assert.equal(meta.status, 'APPLIED_PENDING_HEALTH');
      assert.ok(meta.backupDir && fs.existsSync(meta.backupDir), 'Transaction backup must be preserved on health failure');

      // Retrying startBrokerProcess must NOT loop indefinitely on the failed deferred update
      const retryRes = await env.supervisor.startBrokerProcess({ confirm: true });
      assert.equal(retryRes.ok, false);
      assert.equal(retryRes.code, 'DEFERRED_UPDATE_RETRY_EXHAUSTED');

      // Interrupted deferred update journal left on disk is recovered cleanly on next installer run
      const journalPath = path.join(installDir, '.install-transaction.json');
      writeText(journalPath, JSON.stringify({
        schemaVersion: 1,
        txId: 'tx-interrupted-test',
        status: 'PROMOTING',
        installDir,
        stageDir: null,
        backupDir: meta.backupDir,
        entries: [],
      }));
      const recoverApply = await runInstaller(installDir, repoV2, ['-ApplyPendingBrokerOnly']);
      assert.match(recoverApply.stdout, /Previous incomplete transaction rolled back cleanly/);
      assert.equal(fs.existsSync(journalPath), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

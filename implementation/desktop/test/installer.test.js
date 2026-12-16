const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const INSTALLER_SCRIPT = path.resolve(__dirname, '..', 'packaging', 'install-desktop.ps1');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function buildMockRepo(repoRoot, versionTag) {
  const distDir = path.join(repoRoot, 'implementation', 'desktop', 'packaging', 'dist');
  const requiredBins = [
    'GovernanceHost.exe',
    'GovernanceHost.dll',
    'GovernanceHost.runtimeconfig.json',
    'GovernanceHost.deps.json',
    'GovernanceConsole.exe',
    'GovernanceConsole.dll',
    'GovernanceConsole.runtimeconfig.json',
    'GovernanceConsole.deps.json',
    'Governance.Client.dll',
  ];
  for (const bin of requiredBins) {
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

const REQUIRED_INSTALLED_MANIFEST = [
  'GovernanceHost.exe',
  'GovernanceHost.dll',
  'GovernanceHost.runtimeconfig.json',
  'GovernanceHost.deps.json',
  'GovernanceConsole.exe',
  'GovernanceConsole.dll',
  'GovernanceConsole.runtimeconfig.json',
  'GovernanceConsole.deps.json',
  'Governance.Client.dll',
  'governance.ico',
  'install-metadata.json',
  'implementation/owner-console/src/server.js',
  'implementation/owner-console/src/auth.js',
  'implementation/owner-console/src/broker-supervisor.js',
  'implementation/owner-console/src/broker-client.js',
  'implementation/owner-console/src/autostart-coordinator.js',
  'implementation/owner-console/src/bridge-probes.js',
  'implementation/owner-console/src/windows-inspect.js',
  'implementation/owner-console/src/sanitize.js',
  'implementation/extension-host/src/dpapi.js',
  'implementation/extension-host/src/browser-pairing.js',
  'implementation/extension-host/src/host.js',
  'implementation/broker/src/broker.js',
  'implementation/broker/src/broker-mcp.js',
  'implementation/broker/src/store.js',
  'implementation/broker/src/webhook.js',
  'implementation/browser-extension/packages/chromium/manifest.json',
];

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
  const args = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-Command', `${cmdParts.join(' ')}; exit $LASTEXITCODE`,
  ];
  try {
    const res = await execFileAsync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || '',
    };
  }
}

describe('GOV-P2-4.7-C2-R1-C6: Broker-Safe Transactional Desktop Installer', () => {
  test('1-4, 9-12: Live Broker lock allows Desktop update, defers Broker update, applies after Broker exit, preserves unowned/state/credentials, is idempotent', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-inst-live-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');
    let brokerProc = null;

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');

      // Initial v1 install (no Broker running)
      const r1 = await runInstaller(installDir, repoV1);
      assert.equal(r1.exitCode, 0, `v1 install failed: ${r1.stderr}`);
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), sha256File(path.join(repoV1, 'implementation', 'desktop', 'packaging', 'dist', 'GovernanceHost.exe')));
      assert.equal(sha256File(path.join(installDir, 'implementation', 'broker', 'src', 'broker.js')), sha256File(path.join(repoV1, 'implementation', 'broker', 'src', 'broker.js')));

      // Seed unowned file, credentials file, and Broker state file inside/beside install
      const unownedPath = path.join(installDir, 'custom-owner-note.txt');
      writeText(unownedPath, 'UNOWNED_KEEP_ME');
      const unownedHash = sha256File(unownedPath);

      const brokerStateFile = path.join(installDir, 'implementation', 'broker', 'state', 'tasks.json');
      writeText(brokerStateFile, '{"tasks":[{"id":"t1"}]}');
      const brokerStateHash = sha256File(brokerStateFile);

      const credFile = path.join(installDir, 'implementation', 'broker', 'owner-token.dpapi.json');
      writeText(credFile, '{"ciphertextBase64":"KEEP"}');
      const credHash = sha256File(credFile);

      // Start a real child process holding an open exclusive handle inside Desktop\implementation\broker
      const holdScript = path.join(installDir, 'implementation', 'broker', 'src', 'broker.js');
      const lockHolderCode = `
        const fs = require('fs');
        const fd = fs.openSync(process.argv[1], 'r+');
        console.log('LOCKED');
        process.stdin.resume();
        process.stdin.on('end', () => { try { fs.closeSync(fd); } catch {} process.exit(0); });
      `;
      brokerProc = spawn(process.execPath, ['-e', lockHolderCode, holdScript], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Lock holder did not start')), 5000);
        brokerProc.stdout.on('data', (d) => {
          if (String(d).includes('LOCKED')) { clearTimeout(timer); resolve(); }
        });
        brokerProc.on('error', reject);
      });

      // (1, 2, 3, 12) Upgrade to v2 while Broker holds open handle -> Desktop updates, Broker stays alive, Broker update is staged!
      const v1BrokerHash = sha256File(holdScript);
      const v2BrokerSrcHash = sha256File(path.join(repoV2, 'implementation', 'broker', 'src', 'broker.js'));
      assert.notEqual(v1BrokerHash, v2BrokerSrcHash);

      const r2 = await runInstaller(installDir, repoV2);
      assert.equal(r2.exitCode, 0, `v2 install while Broker running must succeed: ${r2.stderr}`);
      assert.equal(brokerProc.exitCode, null, 'Live Broker process must NOT be terminated by installer');

      // Desktop binaries & non-Broker files updated to v2
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), sha256File(path.join(repoV2, 'implementation', 'desktop', 'packaging', 'dist', 'GovernanceHost.exe')));
      assert.equal(sha256File(path.join(installDir, 'implementation', 'extension-host', 'src', 'browser-pairing.js')), sha256File(path.join(repoV2, 'implementation', 'extension-host', 'src', 'browser-pairing.js')));

      // Live Broker file remained at v1; deferred Broker update staged with matching SHA256
      assert.equal(sha256File(holdScript), v1BrokerHash);
      const pendingManifestPath = path.join(installDir, '.pending-updates', 'broker', 'pending-update.json');
      assert.equal(fs.existsSync(pendingManifestPath), true);
      const pendingMeta = JSON.parse(fs.readFileSync(pendingManifestPath, 'utf8'));
      assert.equal(pendingMeta.status, 'PENDING_BROKER_EXIT');
      assert.equal(pendingMeta.files['src\\broker.js'], v2BrokerSrcHash);
      assert.equal(sha256File(path.join(installDir, '.pending-updates', 'broker', 'payload', 'src', 'broker.js')), v2BrokerSrcHash);

      // Unowned file, Broker state, and credential untouched
      assert.equal(sha256File(unownedPath), unownedHash);
      assert.equal(sha256File(brokerStateFile), brokerStateHash);
      assert.equal(sha256File(credFile), credHash);

      // (4) Broker exits normally -> -ApplyPendingBrokerOnly applies deferred Broker update cleanly
      await new Promise((resolve) => {
        brokerProc.once('exit', resolve);
        brokerProc.stdin.end();
      });
      brokerProc = null;

      const rApply = await runInstaller(installDir, repoV2, ['-ApplyPendingBrokerOnly']);
      assert.equal(rApply.exitCode, 0, `ApplyPendingBrokerOnly failed: ${rApply.stderr}`);
      assert.equal(sha256File(holdScript), v2BrokerSrcHash);
      assert.equal(fs.existsSync(pendingManifestPath), false, 'Pending Broker update dir must be cleared after apply');

      // (11) Repeated installer execution is idempotent
      const rRepeat = await runInstaller(installDir, repoV2);
      assert.equal(rRepeat.exitCode, 0, `Repeated install failed: ${rRepeat.stderr}`);
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), sha256File(path.join(repoV2, 'implementation', 'desktop', 'packaging', 'dist', 'GovernanceHost.exe')));
      assert.equal(sha256File(holdScript), v2BrokerSrcHash);
      assert.equal(sha256File(unownedPath), unownedHash);
      assert.equal(sha256File(brokerStateFile), brokerStateHash);
    } finally {
      if (brokerProc && brokerProc.exitCode === null) {
        try { brokerProc.kill(); } catch {}
      }
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  test('5-8: Transactional rollback recovers from backup fault, partial promotion fault, validation fault, and interrupted journal', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-inst-tx-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');
      // Add a new file only in v2 to verify rollback removes newly created files too
      writeText(path.join(repoV2, 'implementation', 'owner-console', 'src', 'new-v2-only.js'), '// v2 only\n');

      assert.equal((await runInstaller(installDir, repoV1)).exitCode, 0);
      const unownedPath = path.join(installDir, 'unowned.txt');
      writeText(unownedPath, 'UNOWNED_DATA');

      const v1HostHash = sha256File(path.join(installDir, 'GovernanceHost.exe'));
      const v1ConsoleHash = sha256File(path.join(installDir, 'GovernanceConsole.exe'));
      const v1ServerHash = sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js'));
      const v1PairingHash = sha256File(path.join(installDir, 'implementation', 'extension-host', 'src', 'browser-pairing.js'));
      const unownedHash = sha256File(unownedPath);

      const assertAllV1Intact = () => {
        assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), v1HostHash);
        assert.equal(sha256File(path.join(installDir, 'GovernanceConsole.exe')), v1ConsoleHash);
        assert.equal(sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js')), v1ServerHash);
        assert.equal(sha256File(path.join(installDir, 'implementation', 'extension-host', 'src', 'browser-pairing.js')), v1PairingHash);
        assert.equal(sha256File(unownedPath), unownedHash);
        assert.equal(fs.existsSync(path.join(installDir, 'implementation', 'owner-console', 'src', 'new-v2-only.js')), false);
        assert.equal(fs.existsSync(path.join(installDir, '.install-transaction.json')), false);
      };

      // (5) Failure during backup
      const fBackup = await runInstaller(installDir, repoV2, ['-FaultInject', 'DuringBackup']);
      assert.notEqual(fBackup.exitCode, 0);
      assertAllV1Intact();

      // (6) Failure after partial promotion
      const fPromote = await runInstaller(installDir, repoV2, ['-FaultInject', 'MidPromote']);
      assert.notEqual(fPromote.exitCode, 0);
      assertAllV1Intact();

      // (7) Failure during validation
      const fValid = await runInstaller(installDir, repoV2, ['-FaultInject', 'DuringValidation']);
      assert.notEqual(fValid.exitCode, 0);
      assertAllV1Intact();

      // (8) Process interruption mid-promote leaves journal -> next installer invocation recovers & completes cleanly
      const fInterrupt = await runInstaller(installDir, repoV2, ['-FaultInject', 'InterruptMidPromote']);
      assert.equal(fInterrupt.exitCode, 99);
      assert.equal(fs.existsSync(path.join(installDir, '.install-transaction.json')), true, 'Interrupted run must leave journal for recovery');

      // Recover by running installer again (with Simulated fault? No, clean rerun recovers journal then installs v2!)
      const rRecover = await runInstaller(installDir, repoV2);
      assert.equal(rRecover.exitCode, 0, `Recovery rerun failed: ${rRecover.stderr}`);
      assert.match(rRecover.stdout, /Previous incomplete transaction rolled back cleanly/);
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), sha256File(path.join(repoV2, 'implementation', 'desktop', 'packaging', 'dist', 'GovernanceHost.exe')));
      assert.equal(fs.existsSync(path.join(installDir, 'implementation', 'owner-console', 'src', 'new-v2-only.js')), true);
      assert.equal(sha256File(unownedPath), unownedHash);
      assert.equal(fs.existsSync(path.join(installDir, '.install-transaction.json')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  test('C6-R1: Atomic journal replacement preserves valid journal and recovers cleanly across all 6 fault-injection points', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-inst-journal-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');
      assert.equal((await runInstaller(installDir, repoV1)).exitCode, 0);

      const v1HostHash = sha256File(path.join(installDir, 'GovernanceHost.exe'));
      const v1ServerHash = sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js'));
      const v2HostHash = sha256File(path.join(repoV2, 'implementation', 'desktop', 'packaging', 'dist', 'GovernanceHost.exe'));
      const v2ServerHash = sha256File(path.join(repoV2, 'implementation', 'owner-console', 'src', 'server.js'));
      const journalPath = path.join(installDir, '.install-transaction.json');

      const assertNoOrphanJournalTemps = () => {
        const files = fs.readdirSync(installDir);
        assert.equal(files.some((f) => f.includes('.install-transaction.json.tmp.') || f.includes('.install-transaction.json.prev.')), false, 'Temp/prev journal files must be cleaned up');
      };

      // 1-4: TempWriteFail, BeforeReplace, ReplaceFail, AfterReplace -> rollback restores v1 cleanly
      for (const fault of ['TempWriteFail', 'BeforeReplace', 'ReplaceFail', 'AfterReplace']) {
        const res = await runInstaller(installDir, repoV2, ['-JournalFaultInject', fault]);
        assert.notEqual(res.exitCode, 0, `${fault} must fail`);
        assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), v1HostHash, `${fault} must restore v1 Host`);
        assert.equal(sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js')), v1ServerHash, `${fault} must restore v1 server.js`);
        assert.equal(fs.existsSync(journalPath), false, `${fault} must complete rollback and remove journal`);
        assertNoOrphanJournalTemps();
      }

      // 5-6: Process interruption during journal replacement -> previous valid BACKING_UP journal remains intact & valid JSON -> next run recovers and installs v2
      const resInt = await runInstaller(installDir, repoV2, ['-JournalFaultInject', 'InterruptDuringUpdate']);
      assert.equal(resInt.exitCode, 98);
      assert.equal(fs.existsSync(journalPath), true, 'Previous valid journal must be preserved on interruption');
      const preservedJournal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      assert.equal(preservedJournal.status, 'BACKING_UP', 'Previous valid BACKING_UP journal must remain intact and valid JSON');
      assert.ok(Array.isArray(preservedJournal.entries) && preservedJournal.entries.length > 0);
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), v1HostHash);

      const resRecover = await runInstaller(installDir, repoV2);
      assert.equal(resRecover.exitCode, 0, `Recovery after InterruptDuringUpdate failed: ${resRecover.stderr}`);
      assert.match(resRecover.stdout, /Previous incomplete transaction rolled back cleanly/);
      assert.equal(sha256File(path.join(installDir, 'GovernanceHost.exe')), v2HostHash);
      assert.equal(sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js')), v2ServerHash);
      assert.equal(fs.existsSync(journalPath), false);
      assertNoOrphanJournalTemps();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  test('C6-R2: Complete manifest verification, missing Broker seeding while Broker active, and rollback on layout failure', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-inst-c6r2-'));
    const repoV1 = path.join(tmp, 'repo-v1');
    const repoV2 = path.join(tmp, 'repo-v2');
    const installDir = path.join(tmp, 'Desktop');
    let brokerProc = null;

    try {
      buildMockRepo(repoV1, 'v1');
      buildMockRepo(repoV2, 'v2');

      // 1. Fresh install validates every required Host/Core runtime file in REQUIRED_INSTALLED_MANIFEST
      const r1 = await runInstaller(installDir, repoV1);
      assert.equal(r1.exitCode, 0, `v1 install failed: ${r1.stderr}`);
      for (const rel of REQUIRED_INSTALLED_MANIFEST) {
        assert.equal(fs.existsSync(path.join(installDir, rel)), true, `Missing required installed file: ${rel}`);
      }

      // 2. Rollback preserves v1 when layout validation fails (MissingCoreAfterPromote)
      const v1DpapiHash = sha256File(path.join(installDir, 'implementation', 'extension-host', 'src', 'dpapi.js'));
      const v1ServerHash = sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js'));
      const rLayoutFail = await runInstaller(installDir, repoV2, ['-FaultInject', 'MissingCoreAfterPromote']);
      assert.notEqual(rLayoutFail.exitCode, 0, 'MissingCoreAfterPromote must fail');
      assert.match(rLayoutFail.stderr + rLayoutFail.stdout, /missing required Governance Core files/i);
      assert.equal(sha256File(path.join(installDir, 'implementation', 'extension-host', 'src', 'dpapi.js')), v1DpapiHash);
      assert.equal(sha256File(path.join(installDir, 'implementation', 'owner-console', 'src', 'server.js')), v1ServerHash);

      // 3. Simulate live Broker holding open handle on broker-mcp.js while broker.js is missing on disk
      const holdScript = path.join(installDir, 'implementation', 'broker', 'src', 'broker-mcp.js');
      const v1McpHash = sha256File(holdScript);
      const lockHolderCode = `
        const fs = require('fs');
        const fd = fs.openSync(process.argv[1], 'r+');
        console.log('LOCKED');
        process.stdin.resume();
        process.stdin.on('end', () => { try { fs.closeSync(fd); } catch {} process.exit(0); });
      `;
      brokerProc = spawn(process.execPath, ['-e', lockHolderCode, holdScript], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Lock holder did not start')), 5000);
        brokerProc.stdout.on('data', (d) => {
          if (String(d).includes('LOCKED')) { clearTimeout(timer); resolve(); }
        });
        brokerProc.on('error', reject);
      });

      // Remove broker.js to reproduce the exact C6-R2 damaged state while Broker remains alive
      fs.unlinkSync(path.join(installDir, 'implementation', 'broker', 'src', 'broker.js'));
      assert.equal(fs.existsSync(path.join(installDir, 'implementation', 'broker', 'src', 'broker.js')), false);

      // 3a. Prove seeded Broker file is journaled and rolled back cleanly on post-promote failure (no untracked partial files)
      const rSeedRollback = await runInstaller(installDir, repoV2, ['-FaultInject', 'MissingCoreAfterPromote']);
      assert.notEqual(rSeedRollback.exitCode, 0, 'MissingCoreAfterPromote while Broker active must fail');
      assert.equal(brokerProc.exitCode, null, 'Live Broker must remain alive during failed deployment rollback');
      assert.equal(sha256File(holdScript), v1McpHash, 'Existing live Broker file must NOT be overwritten on rollback');
      assert.equal(fs.existsSync(path.join(installDir, 'implementation', 'broker', 'src', 'broker.js')), false, 'Seeded broker.js must be rolled back cleanly');
      assert.equal(fs.existsSync(path.join(installDir, '.install-transaction.json')), false, 'Transaction journal must be cleaned up after rollback');

      // 3b. Run v2 installer while Broker is alive:
      // - Must NOT kill Broker or overwrite live broker-mcp.js
      // - Must seed missing broker.js so Host Core-file validation passes
      // - Must stage .pending-updates/broker/ for deferred Broker upgrade
      const r2 = await runInstaller(installDir, repoV2);
      assert.equal(r2.exitCode, 0, `v2 install while Broker active failed: ${r2.stderr}`);
      assert.equal(brokerProc.exitCode, null, 'Live Broker must remain alive during deployment');
      assert.equal(sha256File(holdScript), v1McpHash, 'Existing live Broker file must NOT be overwritten');
      assert.equal(fs.existsSync(path.join(installDir, 'implementation', 'broker', 'src', 'broker.js')), true, 'Missing broker.js must be safely seeded');
      for (const rel of REQUIRED_INSTALLED_MANIFEST) {
        assert.equal(fs.existsSync(path.join(installDir, rel)), true, `Missing required installed file after live-Broker deploy: ${rel}`);
      }
      assert.equal(fs.existsSync(path.join(installDir, '.pending-updates', 'broker', 'pending-update.json')), true);

      brokerProc.stdin.end();
      await new Promise((resolve) => brokerProc.on('exit', resolve));
      brokerProc = null;
    } finally {
      if (brokerProc && brokerProc.exitCode === null) {
        try { brokerProc.kill(); } catch {}
      }
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

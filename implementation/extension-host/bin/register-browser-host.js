#!/usr/bin/env node
// Multi-browser Native Messaging registration helper for Governance:
//   node register-browser-host.js <edge|chrome|opera_gx|firefox|all> <status|register|repair|unregister>
// Outputs safe JSON status only (never secrets).

const {
  BROWSER_IDS,
  detectInstalledBrowser,
  inspectBrowserNativeMessaging,
  registerBrowserNativeMessaging,
  unregisterBrowserNativeMessaging,
  rollbackC2R1Registrations,
} = require('../src/browser-pairing');

async function handleBrowser(browserId, cmd) {
  if (cmd === 'status') {
    const [inst, nm] = await Promise.all([
      detectInstalledBrowser(browserId),
      inspectBrowserNativeMessaging(browserId),
    ]);
    return { browserId, installed: inst.installed, executablePath: inst.executablePath, ...nm };
  }
  if (cmd === 'register' || cmd === 'repair') {
    const nm = await registerBrowserNativeMessaging(browserId);
    return { ok: nm.status === 'VERIFIED_OK', ...nm };
  }
  if (cmd === 'unregister') {
    return unregisterBrowserNativeMessaging(browserId);
  }
  throw new Error(`Unsupported command: ${cmd}`);
}

async function main() {
  const target = process.argv[2];
  const cmd = process.argv[3];
  if (target === 'c2r1' && cmd === 'rollback') {
    const res = await rollbackC2R1Registrations();
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }
  const validCmds = new Set(['status', 'register', 'repair', 'unregister']);
  if (!target || !cmd || !validCmds.has(cmd)) {
    process.stderr.write('Usage: node register-browser-host.js <edge|chrome|opera_gx|firefox|all> <status|register|repair|unregister>\n       node register-browser-host.js c2r1 rollback\n');
    process.exit(2);
    return;
  }

  const targets = target === 'all' ? BROWSER_IDS : [target];
  const results = [];
  for (const id of targets) {
    results.push(await handleBrowser(id, cmd));
  }
  process.stdout.write(JSON.stringify(targets.length === 1 ? results[0] : { ok: true, browsers: results }, null, 2) + '\n');
}

main().catch((err) => {
  process.stderr.write(JSON.stringify({ ok: false, code: err.code || 'ERROR', message: err.message }) + '\n');
  process.exit(1);
});

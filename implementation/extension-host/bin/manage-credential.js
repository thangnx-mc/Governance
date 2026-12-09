#!/usr/bin/env node
// Role-aware CLI helper for Governance DPAPI credential lifecycle:
//   node manage-credential.js <owner|worker|pet|extension> <provision|rotate|revoke|status> [--dir <dir>] [--file <path>]
// Never prints secret token or ciphertext values; outputs only safe status JSON.

const {
  provisionRoleCredential,
  rotateRoleCredential,
  revokeRoleCredential,
  inspectRoleCredential,
} = require('../src/dpapi');

function parseArgs(argv) {
  const role = argv[0];
  const cmd = argv[1];
  let filePath;
  let dir;
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) {
      filePath = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--dir' && argv[i + 1]) {
      dir = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Unsupported argument: ${argv[i]}`);
    }
  }
  return { role, cmd, filePath, dir };
}

async function main() {
  const { role, cmd, filePath, dir } = parseArgs(process.argv.slice(2));
  const opts = { filePath, dir };
  let res;
  if (cmd === 'provision') {
    res = await provisionRoleCredential(role, opts);
  } else if (cmd === 'rotate') {
    res = await rotateRoleCredential(role, opts);
  } else if (cmd === 'revoke') {
    res = await revokeRoleCredential(role, opts);
  } else if (cmd === 'status') {
    res = await inspectRoleCredential(role, opts);
  } else {
    process.stderr.write('Usage: node manage-credential.js <owner|worker|pet|extension> <provision|rotate|revoke|status> [--dir <dir>] [--file <path>]\n');
    process.exit(2);
    return;
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  process.exit(res.ok || cmd === 'revoke' ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(JSON.stringify({ ok: false, code: err.code || 'ERROR', message: err.message }) + '\n');
  process.exit(1);
});

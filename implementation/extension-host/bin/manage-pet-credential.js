#!/usr/bin/env node
// CLI helper for PET credential lifecycle (provision | rotate | revoke | status).
// Never prints secret token values; outputs only safe status JSON.

const {
  provisionPetCredential,
  rotatePetCredential,
  revokePetCredential,
  inspectPetCredential,
} = require('../src/dpapi');

function parseArgs(argv) {
  const cmd = argv[0];
  let filePath;
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) {
      filePath = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Unsupported argument: ${argv[i]}`);
    }
  }
  return { cmd, filePath };
}

async function main() {
  const { cmd, filePath } = parseArgs(process.argv.slice(2));
  let res;
  if (cmd === 'provision') {
    res = await provisionPetCredential({ filePath });
  } else if (cmd === 'rotate') {
    res = await rotatePetCredential({ filePath });
  } else if (cmd === 'revoke') {
    res = await revokePetCredential({ filePath });
  } else if (cmd === 'status') {
    res = await inspectPetCredential({ filePath });
  } else {
    process.stderr.write('Usage: node manage-pet-credential.js <provision|rotate|revoke|status> [--file <path>]\n');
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

#!/usr/bin/env node
// Starts the Governance Broker with the DPAPI-encrypted PET credential loaded into
// the Broker process only (never exposed to Edge or Native Messaging Host environments).
// BROKER_API_TOKEN and BROKER_OWNER_TOKEN continue to be supplied via Broker's normal env.

const { startBroker } = require('../src/broker');
const { createDpapiCredentialProvider } = require('../../extension-host/src/credential-provider');

function parseArgs(argv) {
  let petFile;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--pet-file' && argv[i + 1]) {
      petFile = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Unsupported argument: ${argv[i]}`);
    }
  }
  return { petFile };
}

async function main() {
  const { petFile } = parseArgs(process.argv.slice(2));
  const provider = createDpapiCredentialProvider(petFile ? { filePath: petFile } : {});
  let petToken;
  try {
    petToken = await provider.getToken();
  } catch (err) {
    process.stderr.write(`Broker startup aborted (${err.code || 'CREDENTIAL_ERROR'}): ${err.message}\n`);
    process.exit(1);
    return;
  }

  const broker = await startBroker({ petToken });
  process.stderr.write(`Broker listening on http://127.0.0.1:${broker.port} (PET auth via DPAPI)\n`);
  const shutdown = () => broker.close().then(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write(`Broker startup failed: ${err.message}\n`);
  process.exit(1);
});

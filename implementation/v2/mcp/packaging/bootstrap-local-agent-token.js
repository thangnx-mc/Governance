'use strict';

// Governance V2 Local Agent Bearer Token Bootstrap (GOV-P1-OWNER-DEPLOYMENT-RUNBOOK-HARDENING-01)
// Generates a 256-bit random bearer token, stores it via DPAPI CurrentUser + restrictive NTFS ACL,
// verifies decryption + ACL without printing the plaintext token, and prints only its SHA-256 hash
// for interactive `wrangler secret put LOCAL_AGENT_TOKEN_HASH`.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  saveDpapiAgentToken,
  loadDpapiAgentToken,
} = require('../src/local-agent-client');

function resolveDefaultTokenFilePath(env = process.env) {
  const localAppData = env && typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  if (!localAppData || !path.isAbsolute(localAppData)) {
    const err = new Error('INVALID_LOCALAPPDATA: Absolute LOCALAPPDATA environment variable is required.');
    err.code = 'INVALID_LOCALAPPDATA';
    throw err;
  }
  return path.join(localAppData, 'Governance', 'v2', 'local-agent-token.dpapi.json');
}

function sha256HexLower(plainText) {
  return crypto.createHash('sha256').update(plainText, 'utf8').digest('hex').toLowerCase();
}

function bootstrapLocalAgentToken({
  tokenFilePath = null,
  force = false,
  verifyOnly = false,
  dpapiOps = null,
  aclOps = null,
  env = process.env,
} = {}) {
  const targetPath = tokenFilePath || resolveDefaultTokenFilePath(env);
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) {
    const err = new Error('INVALID_TOKEN_PATH: tokenFilePath must be an absolute path.');
    err.code = 'INVALID_TOKEN_PATH';
    throw err;
  }

  if (verifyOnly) {
    const loaded = loadDpapiAgentToken(targetPath, { dpapiOps, aclOps });
    return {
      ok: true,
      mode: 'verify',
      tokenFilePath: targetPath,
      sha256Hex: sha256HexLower(loaded),
      verified: true,
    };
  }

  if (fs.existsSync(targetPath) && force !== true) {
    const err = new Error(`TOKEN_FILE_EXISTS: ${path.basename(targetPath)} already exists. Pass --force to rotate.`);
    err.code = 'TOKEN_FILE_EXISTS';
    throw err;
  }

  const plainToken = crypto.randomBytes(32).toString('base64url');
  const expectedHash = sha256HexLower(plainToken);

  saveDpapiAgentToken(targetPath, plainToken, { dpapiOps, aclOps });
  const verifiedToken = loadDpapiAgentToken(targetPath, { dpapiOps, aclOps });
  const actualHash = sha256HexLower(verifiedToken);
  if (actualHash !== expectedHash) {
    const err = new Error('TOKEN_VERIFY_MISMATCH: Decrypted DPAPI token hash mismatch.');
    err.code = 'TOKEN_VERIFY_MISMATCH';
    throw err;
  }

  return {
    ok: true,
    mode: 'provision',
    tokenFilePath: targetPath,
    sha256Hex: expectedHash,
    verified: true,
  };
}

function parseCliArgs(argv) {
  const out = { force: false, verifyOnly: false, tokenFilePath: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--force') out.force = true;
    else if (a === '--verify-only') out.verifyOnly = true;
    else if (a === '--token-file' && argv[i + 1]) out.tokenFilePath = argv[++i];
  }
  return out;
}

if (require.main === module) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    const res = bootstrapLocalAgentToken(cli);
    console.log(`TOKEN_FILE=${res.tokenFilePath}`);
    console.log(`MODE=${res.mode}`);
    console.log(`DPAPI_AND_ACL_VERIFIED=${res.verified}`);
    console.log(`LOCAL_AGENT_TOKEN_HASH=${res.sha256Hex}`);
  } catch (err) {
    console.error(`BOOTSTRAP_FAILED: ${err && err.code ? err.code : 'ERROR'}: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  resolveDefaultTokenFilePath,
  sha256HexLower,
  bootstrapLocalAgentToken,
};

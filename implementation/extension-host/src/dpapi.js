// Windows DPAPI (CurrentUser) encryption, decryption, NTFS ACL hardening, and PET credential lifecycle.
// Note: DPAPI CurrentUser protects against plaintext disk/Registry/env exposure and other Windows users,
// but is NOT an isolation boundary against malicious processes running under the same Windows user.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DPAPI_ENVELOPE_VERSION = 1;
const DPAPI_SCOPE = 'CurrentUser';
const DPAPI_ENTROPY_TAG = 'Governance.Broker.PetToken.v1';
const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

class CredentialProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CredentialProviderError';
    this.code = code;
  }
}

function getDefaultPetCredentialDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Governance', 'credentials');
}

function getDefaultPetCredentialPath() {
  return path.join(getDefaultPetCredentialDir(), 'pet-token.dpapi.json');
}

function runPowerShellStdin(script, stdinPayload) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const outChunks = [];
    const errChunks = [];
    let settled = false;

    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (err) => done(err));
    child.on('close', (code) => {
      const stdout = Buffer.concat(outChunks).toString('utf8').trim();
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      if (code !== 0) {
        done(new Error(stderr || `PowerShell exited with code ${code}`));
        return;
      }
      done(null, stdout);
    });

    child.stdin.on('error', () => {});
    if (stdinPayload !== undefined && stdinPayload !== null) {
      child.stdin.write(stdinPayload, 'utf8');
    }
    child.stdin.end();
  });
}

async function dpapiProtect(plaintext, entropyTag = DPAPI_ENTROPY_TAG) {
  if (typeof plaintext !== 'string' || !plaintext.trim()) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Cannot encrypt empty PET credential.');
  }
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd()',
    '$inputObj = $raw | ConvertFrom-Json',
    '$plainBytes = [System.Text.Encoding]::UTF8.GetBytes($inputObj.plaintext)',
    '$entropyBytes = [System.Text.Encoding]::UTF8.GetBytes($inputObj.entropy)',
    '$enc = [System.Security.Cryptography.ProtectedData]::Protect($plainBytes, $entropyBytes, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('\n');

  const payload = JSON.stringify({ plaintext, entropy: entropyTag });
  try {
    const b64 = await runPowerShellStdin(script, payload);
    if (!b64 || !BASE64_RE.test(b64)) {
      throw new Error('Unexpected DPAPI protect output.');
    }
    return b64;
  } catch (err) {
    throw new CredentialProviderError('DPAPI_PROTECT_FAILED', `Failed to encrypt PET credential: ${err.message}`);
  }
}

async function dpapiUnprotect(ciphertextBase64, entropyTag = DPAPI_ENTROPY_TAG) {
  if (typeof ciphertextBase64 !== 'string' || !ciphertextBase64 || !BASE64_RE.test(ciphertextBase64)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'PET credential ciphertext is malformed.');
  }
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd()',
    '$inputObj = $raw | ConvertFrom-Json',
    '$cipherBytes = [Convert]::FromBase64String($inputObj.ciphertextBase64)',
    '$entropyBytes = [System.Text.Encoding]::UTF8.GetBytes($inputObj.entropy)',
    '$plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect($cipherBytes, $entropyBytes, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($plainBytes))',
  ].join('\n');

  const payload = JSON.stringify({ ciphertextBase64, entropy: entropyTag });
  try {
    const plaintext = await runPowerShellStdin(script, payload);
    if (typeof plaintext !== 'string' || !plaintext.trim()) {
      throw new Error('Decrypted credential was empty.');
    }
    return plaintext.trim();
  } catch {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Failed to decrypt PET credential.');
  }
}

async function applyRestrictiveAcl(targetPath) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$p = [Console]::In.ReadToEnd().Trim()',
    '$item = Get-Item -LiteralPath $p -Force',
    '$isDir = $item.PSIsContainer',
    '$acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)',
    '$acl.SetAccessRuleProtection($true, $false)',
    'foreach ($r in @($acl.Access)) { [void]$acl.RemoveAccessRule($r) }',
    '$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$sysSid = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")',
    'if ($isDir) {',
    '  $inh = [System.Security.AccessControl.InheritanceFlags]"ContainerInherit,ObjectInherit"',
    '  $prop = [System.Security.AccessControl.PropagationFlags]::None',
    '  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inh, $prop, [System.Security.AccessControl.AccessControlType]::Allow)))',
    '  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inh, $prop, [System.Security.AccessControl.AccessControlType]::Allow)))',
    '} else {',
    '  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)))',
    '  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)))',
    '}',
    '$item.SetAccessControl($acl)',
    '[Console]::Out.Write("OK")',
  ].join('\n');

  try {
    await runPowerShellStdin(script, targetPath);
  } catch (err) {
    throw new CredentialProviderError('ACL_ERROR', `Failed to apply restrictive NTFS ACL: ${err.message}`);
  }
}

async function verifyRestrictiveAcl(targetPath) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$p = [Console]::In.ReadToEnd().Trim()',
    '$acl = (Get-Item -LiteralPath $p -Force).GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)',
    '$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$sysSid = "S-1-5-18"',
    '$fullRight = [System.Security.AccessControl.FileSystemRights]::FullControl',
    '$sids = @()',
    '$bad = @()',
    'foreach ($r in $acl.Access) {',
    '  $sid = $r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value',
    '  if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { $bad += "NonAllow:$sid" }',
    '  elseif ($sid -ne $userSid -and $sid -ne $sysSid) { $bad += "UnexpectedSid:$sid" }',
    '  elseif (($r.FileSystemRights -band $fullRight) -ne $fullRight) { $bad += "InsufficientRights:$sid" }',
    '  elseif ($sids -contains $sid) { $bad += "DuplicateRule:$sid" }',
    '  else { $sids += $sid }',
    '}',
    '$ok = $acl.AreAccessRulesProtected -and ($bad.Count -eq 0) -and ($sids.Count -eq 2) -and ($sids -contains $userSid) -and ($sids -contains $sysSid)',
    '$out = @{ ok = $ok; protected = $acl.AreAccessRulesProtected; allowedSids = @($sids | Select-Object -Unique); bad = $bad } | ConvertTo-Json -Compress',
    '[Console]::Out.Write($out)',
  ].join('\n');

  let result;
  try {
    const raw = await runPowerShellStdin(script, targetPath);
    result = JSON.parse(raw);
  } catch (err) {
    throw new CredentialProviderError('ACL_VERIFICATION_FAILED', `Failed to verify NTFS ACL: ${err.message}`);
  }
  if (!result || result.ok !== true) {
    throw new CredentialProviderError(
      'ACL_VERIFICATION_FAILED',
      `NTFS ACL policy check failed on ${targetPath}.`
    );
  }
  return result;
}

function validateEnvelope(parsed, expectedEntropyTag = DPAPI_ENTROPY_TAG) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'PET credential envelope must be a JSON object.');
  }
  if (parsed.version !== DPAPI_ENVELOPE_VERSION) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Unsupported PET credential envelope version.');
  }
  if (parsed.scope !== DPAPI_SCOPE) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Unsupported PET credential protection scope.');
  }
  if (typeof parsed.entropyTag !== 'string' || parsed.entropyTag !== expectedEntropyTag) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid PET credential entropy tag.');
  }
  if (typeof parsed.keyId !== 'string' || !KEY_ID_RE.test(parsed.keyId)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid PET credential keyId.');
  }
  if (typeof parsed.ciphertextBase64 !== 'string' || !parsed.ciphertextBase64 || !BASE64_RE.test(parsed.ciphertextBase64)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid PET credential ciphertext format.');
  }
  return parsed;
}

function generatePetToken() {
  return `pet_${crypto.randomBytes(32).toString('base64url')}`;
}

function generateKeyId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  return `pet-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

async function writeEncryptedCredential({ filePath, entropyTag = DPAPI_ENTROPY_TAG, overwrite = false }) {
  const targetPath = filePath || getDefaultPetCredentialPath();
  const dirPath = path.dirname(targetPath);
  const lockPath = `${targetPath}.lock`;

  if (!overwrite && fs.existsSync(targetPath)) {
    throw new CredentialProviderError(
      'CREDENTIAL_ALREADY_EXISTS',
      'PET credential already exists; use rotate to replace it.'
    );
  }

  await fs.promises.mkdir(dirPath, { recursive: true });

  let lockHandle;
  try {
    lockHandle = await fs.promises.open(lockPath, 'wx');
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      throw new CredentialProviderError(
        'CREDENTIAL_ALREADY_EXISTS',
        overwrite
          ? 'PET credential rotation is already in progress.'
          : 'PET credential already exists or provisioning is already in progress.'
      );
    }
    throw err;
  }

  try {
    if (!overwrite && fs.existsSync(targetPath)) {
      throw new CredentialProviderError(
        'CREDENTIAL_ALREADY_EXISTS',
        'PET credential already exists; use rotate to replace it.'
      );
    }

    await applyRestrictiveAcl(dirPath);
    await verifyRestrictiveAcl(dirPath);

    const token = generatePetToken();
    const keyId = generateKeyId();
    const ciphertextBase64 = await dpapiProtect(token, entropyTag);
    const envelope = {
      version: DPAPI_ENVELOPE_VERSION,
      scope: DPAPI_SCOPE,
      entropyTag,
      keyId,
      createdAt: new Date().toISOString(),
      ciphertextBase64,
    };

    const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fs.promises.writeFile(tmpPath, JSON.stringify(envelope, null, 2) + '\n', 'utf8');
      await applyRestrictiveAcl(tmpPath);
      await verifyRestrictiveAcl(tmpPath);
      await fs.promises.rename(tmpPath, targetPath);
      await verifyRestrictiveAcl(targetPath);
    } catch (err) {
      try { await fs.promises.unlink(tmpPath); } catch {}
      throw err;
    }

    return {
      ok: true,
      operation: overwrite ? 'rotate' : 'provision',
      keyId,
      filePath: targetPath,
    };
  } finally {
    try { await lockHandle.close(); } catch {}
    try { await fs.promises.unlink(lockPath); } catch {}
  }
}

async function provisionPetCredential(options = {}) {
  return writeEncryptedCredential({ ...options, overwrite: false });
}

async function rotatePetCredential(options = {}) {
  return writeEncryptedCredential({ ...options, overwrite: true });
}

async function revokePetCredential(options = {}) {
  const targetPath = options.filePath || getDefaultPetCredentialPath();
  try {
    await fs.promises.unlink(targetPath);
    return {
      ok: true,
      operation: 'revoke',
      localFileDeleted: true,
      revoked: true,
      serverSideRevocationRequired: true,
      note: 'Local credential file deleted. Already-running Broker and Host sessions retain in-memory tokens until Broker is restarted without PET credential (or with a replacement) and Host cache is invalidated/restarted.',
      filePath: targetPath,
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: true,
        operation: 'revoke',
        localFileDeleted: false,
        revoked: false,
        status: 'CREDENTIAL_NOT_PROVISIONED',
        serverSideRevocationRequired: true,
        note: 'Local credential file was not present. Restart Broker without PET credential if an active Broker still holds a previously loaded token.',
        filePath: targetPath,
      };
    }
    throw err;
  }
}

async function inspectPetCredential(options = {}) {
  const targetPath = options.filePath || getDefaultPetCredentialPath();
  let raw;
  try {
    raw = await fs.promises.readFile(targetPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, status: 'CREDENTIAL_NOT_PROVISIONED', filePath: targetPath };
    }
    return { ok: false, status: 'CREDENTIAL_CORRUPT', filePath: targetPath };
  }
  try {
    const parsed = validateEnvelope(JSON.parse(raw), options.entropyTag || DPAPI_ENTROPY_TAG);
    return {
      ok: true,
      status: 'PROVISIONED',
      keyId: parsed.keyId,
      createdAt: parsed.createdAt || null,
      filePath: targetPath,
    };
  } catch {
    return { ok: false, status: 'CREDENTIAL_CORRUPT', filePath: targetPath };
  }
}

module.exports = {
  DPAPI_ENVELOPE_VERSION,
  DPAPI_SCOPE,
  DPAPI_ENTROPY_TAG,
  CredentialProviderError,
  getDefaultPetCredentialDir,
  getDefaultPetCredentialPath,
  dpapiProtect,
  dpapiUnprotect,
  applyRestrictiveAcl,
  verifyRestrictiveAcl,
  validateEnvelope,
  provisionPetCredential,
  rotatePetCredential,
  revokePetCredential,
  inspectPetCredential,
};

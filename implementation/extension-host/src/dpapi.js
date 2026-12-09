// Windows DPAPI (CurrentUser) encryption, decryption, NTFS ACL hardening, and multi-role credential lifecycle.
// Supports independent owner, worker, pet, and extension credentials under %LOCALAPPDATA%\Governance\credentials\.
// Note: DPAPI CurrentUser protects against plaintext disk/Registry/env exposure and other Windows users,
// but is NOT an isolation boundary against malicious processes running under the same Windows user.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DPAPI_ENVELOPE_VERSION = 1;
const DPAPI_SCOPE = 'CurrentUser';
const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_32_RE = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_MAX_COLLISION_RETRIES = 5;
const DEFAULT_STORE_LOCK_TIMEOUT_MS = 20000;
const STORE_LOCK_POLL_MS = 25;

const ROLE_CONFIGS = Object.freeze({
  owner: Object.freeze({
    role: 'owner',
    fileName: 'owner-token.dpapi.json',
    entropyTag: 'Governance.Broker.OwnerToken.v1',
    tokenPrefix: 'own_',
    keyIdPrefix: 'own',
  }),
  worker: Object.freeze({
    role: 'worker',
    fileName: 'worker-token.dpapi.json',
    entropyTag: 'Governance.Broker.WorkerToken.v1',
    tokenPrefix: 'wrk_',
    keyIdPrefix: 'wrk',
  }),
  pet: Object.freeze({
    role: 'pet',
    fileName: 'pet-token.dpapi.json',
    entropyTag: 'Governance.Broker.PetToken.v1',
    tokenPrefix: 'pet_',
    keyIdPrefix: 'pet',
  }),
  extension: Object.freeze({
    role: 'extension',
    fileName: 'extension-token.dpapi.json',
    entropyTag: 'Governance.Broker.ExtensionToken.v1',
    tokenPrefix: 'ext_',
    keyIdPrefix: 'ext',
  }),
});

const DPAPI_ENTROPY_TAG = ROLE_CONFIGS.pet.entropyTag;

class CredentialProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CredentialProviderError';
    this.code = code;
  }
}

function resolveRoleConfig(role) {
  if (typeof role !== 'string' || !Object.prototype.hasOwnProperty.call(ROLE_CONFIGS, role)) {
    throw new CredentialProviderError('INVALID_ROLE', `Unsupported credential role: ${String(role || '')}`);
  }
  return ROLE_CONFIGS[role];
}

function getDefaultCredentialDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Governance', 'credentials');
}

function getDefaultPetCredentialDir() {
  return getDefaultCredentialDir();
}

function getRoleCredentialPath(role, baseDir) {
  const cfg = resolveRoleConfig(role);
  const dir = typeof baseDir === 'string' && baseDir.trim() ? baseDir.trim() : getDefaultCredentialDir();
  return path.join(dir, cfg.fileName);
}

function getDefaultPetCredentialPath() {
  return getRoleCredentialPath('pet');
}

function getDefaultExtensionCredentialPath() {
  return getRoleCredentialPath('extension');
}

function validateRoleTokenFormat(role, token) {
  const cfg = resolveRoleConfig(role);
  if (typeof token !== 'string') {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `Invalid ${role} credential type.`);
  }
  if (!token.startsWith(cfg.tokenPrefix)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `Invalid ${role} credential prefix.`);
  }
  const body = token.slice(cfg.tokenPrefix.length);
  if (!BASE64URL_32_RE.test(body)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `Invalid ${role} credential format or length.`);
  }
  const decoded = Buffer.from(body, 'base64url');
  if (decoded.length !== 32 || decoded.toString('base64url') !== body) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `Invalid ${role} credential 32-byte Base64URL encoding.`);
  }
  return token;
}

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function tokensEqualConstantTime(tokenA, tokenB) {
  const digestA = sha256Digest(tokenA);
  const digestB = sha256Digest(tokenB);
  return crypto.timingSafeEqual(digestA, digestB);
}

function assertPairwiseDistinctTokens(roleTokens) {
  const roles = Object.keys(ROLE_CONFIGS);
  const present = {};
  for (const role of roles) {
    if (roleTokens[role] !== undefined && roleTokens[role] !== null) {
      present[role] = validateRoleTokenFormat(role, roleTokens[role]);
    }
  }
  for (let i = 0; i < roles.length; i += 1) {
    for (let j = i + 1; j < roles.length; j += 1) {
      const r1 = roles[i];
      const r2 = roles[j];
      if (present[r1] !== undefined && present[r2] !== undefined) {
        if (tokensEqualConstantTime(present[r1], present[r2])) {
          throw new CredentialProviderError(
            'CREDENTIAL_COLLISION',
            `Role credentials must be pairwise distinct (${r1} collides with ${r2}).`
          );
        }
      }
    }
  }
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
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Cannot encrypt empty credential.');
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
    throw new CredentialProviderError('DPAPI_PROTECT_FAILED', `Failed to encrypt credential: ${err.message}`);
  }
}

async function dpapiUnprotect(ciphertextBase64, entropyTag = DPAPI_ENTROPY_TAG) {
  if (typeof ciphertextBase64 !== 'string' || !ciphertextBase64 || !BASE64_RE.test(ciphertextBase64)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Credential ciphertext is malformed.');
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
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Failed to decrypt credential.');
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
    '  elseif ($r.FileSystemRights -ne $fullRight) { $bad += "UnexpectedRights:$sid" }',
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

async function verifyRestrictiveAclsBatch(targetPaths) {
  if (!Array.isArray(targetPaths) || targetPaths.length === 0) {
    return {};
  }
  const uniquePaths = Array.from(new Set(targetPaths.filter((p) => typeof p === 'string' && p.trim())));
  if (uniquePaths.length === 0) {
    return {};
  }

  const script = [
    '$ErrorActionPreference = "Stop"',
    '$raw = [Console]::In.ReadToEnd()',
    '$inputObj = $raw | ConvertFrom-Json',
    '$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$sysSid = "S-1-5-18"',
    '$fullRight = [System.Security.AccessControl.FileSystemRights]::FullControl',
    '$results = @{}',
    'foreach ($p in @($inputObj.paths)) {',
    '  if ([string]::IsNullOrWhiteSpace($p)) { continue }',
    '  try {',
    '    $acl = (Get-Item -LiteralPath $p -Force).GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)',
    '    $sids = @()',
    '    $bad = @()',
    '    foreach ($r in $acl.Access) {',
    '      $sid = $r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value',
    '      if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { $bad += "NonAllow:$sid" }',
    '      elseif ($sid -ne $userSid -and $sid -ne $sysSid) { $bad += "UnexpectedSid:$sid" }',
    '      elseif ($r.FileSystemRights -ne $fullRight) { $bad += "UnexpectedRights:$sid" }',
    '      elseif ($sids -contains $sid) { $bad += "DuplicateRule:$sid" }',
    '      else { $sids += $sid }',
    '    }',
    '    $ok = $acl.AreAccessRulesProtected -and ($bad.Count -eq 0) -and ($sids.Count -eq 2) -and ($sids -contains $userSid) -and ($sids -contains $sysSid)',
    '    $results[$p] = @{ ok = $ok; protected = $acl.AreAccessRulesProtected; allowedSids = @($sids | Select-Object -Unique); bad = $bad }',
    '  } catch {',
    '    $results[$p] = @{ ok = $false; error = $_.Exception.Message }',
    '  }',
    '}',
    '$results | ConvertTo-Json -Compress -Depth 4',
  ].join('\n');

  const out = {};
  try {
    const raw = await runPowerShellStdin(script, JSON.stringify({ paths: uniquePaths }));
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Unexpected batch ACL verification output.');
    }
    for (const p of uniquePaths) {
      const entry = Object.prototype.hasOwnProperty.call(parsed, p) ? parsed[p] : null;
      if (entry && entry.ok === true) {
        out[p] = entry;
      } else {
        out[p] = {
          ok: false,
          error: (entry && entry.error) || `NTFS ACL policy check failed on ${p}.`,
        };
      }
    }
  } catch (err) {
    const msg = err && err.message ? err.message : 'Batch ACL verification failed.';
    for (const p of uniquePaths) {
      out[p] = { ok: false, error: msg };
    }
  }
  return out;
}

function validateEnvelope(parsed, expectedEntropyTag = DPAPI_ENTROPY_TAG) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Credential envelope must be a JSON object.');
  }
  if (parsed.version !== DPAPI_ENVELOPE_VERSION) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Unsupported credential envelope version.');
  }
  if (parsed.scope !== DPAPI_SCOPE) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Unsupported credential protection scope.');
  }
  if (typeof parsed.entropyTag !== 'string' || parsed.entropyTag !== expectedEntropyTag) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid credential entropy tag.');
  }
  if (typeof parsed.keyId !== 'string' || !KEY_ID_RE.test(parsed.keyId)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid credential keyId.');
  }
  if (typeof parsed.ciphertextBase64 !== 'string' || !parsed.ciphertextBase64 || !BASE64_RE.test(parsed.ciphertextBase64)) {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Invalid credential ciphertext format.');
  }
  return parsed;
}

function generateTokenForRole(role) {
  const cfg = resolveRoleConfig(role);
  return `${cfg.tokenPrefix}${crypto.randomBytes(32).toString('base64url')}`;
}

function generateKeyIdForRole(role) {
  const cfg = resolveRoleConfig(role);
  const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  return `${cfg.keyIdPrefix}-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

async function readAndDecryptRoleFile(role, filePath, unprotectFn = dpapiUnprotect) {
  const cfg = resolveRoleConfig(role);
  let raw;
  try {
    raw = await fs.promises.readFile(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new CredentialProviderError('CREDENTIAL_NOT_PROVISIONED', `${role} credential is not provisioned.`);
    }
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `Unable to read ${role} credential file.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CredentialProviderError('CREDENTIAL_CORRUPT', `${role} credential file contains invalid JSON.`);
  }

  const envelope = validateEnvelope(parsed, cfg.entropyTag);
  const decrypted = await unprotectFn(envelope.ciphertextBase64, cfg.entropyTag);
  return validateRoleTokenFormat(role, decrypted);
}

async function loadExistingSiblingTokens(targetRole, dirPath, unprotectFn = dpapiUnprotect) {
  const siblings = {};
  for (const role of Object.keys(ROLE_CONFIGS)) {
    if (role === targetRole) continue;
    const siblingPath = getRoleCredentialPath(role, dirPath);
    try {
      siblings[role] = await readAndDecryptRoleFile(role, siblingPath, unprotectFn);
    } catch (err) {
      if (err && err.code === 'CREDENTIAL_NOT_PROVISIONED') {
        continue;
      }
      // Fail closed if any existing sibling credential is corrupt or unreadable.
      throw new CredentialProviderError(
        'CREDENTIAL_CORRUPT',
        `Cannot verify distinctness: existing ${role} credential is unreadable or corrupt.`
      );
    }
  }
  assertPairwiseDistinctTokens(siblings);
  return siblings;
}

async function generateDistinctTokenForRole(role, siblingTokens, options = {}) {
  const maxRetries = Number.isInteger(options.maxCollisionRetries) && options.maxCollisionRetries > 0
    ? options.maxCollisionRetries
    : DEFAULT_MAX_COLLISION_RETRIES;
  const genFn = typeof options.generateTokenFn === 'function'
    ? () => options.generateTokenFn(role)
    : () => generateTokenForRole(role);

  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const candidate = genFn();
    let collidedWith = null;
    if (typeof candidate === 'string') {
      for (const [sibRole, sibTok] of Object.entries(siblingTokens || {})) {
        if (typeof sibTok === 'string' && tokensEqualConstantTime(candidate, sibTok)) {
          collidedWith = sibRole;
        }
      }
    }
    if (collidedWith) {
      continue;
    }
    const validated = validateRoleTokenFormat(role, candidate);
    assertPairwiseDistinctTokens({ ...siblingTokens, [role]: validated });
    return validated;
  }

  throw new CredentialProviderError(
    'CREDENTIAL_COLLISION',
    `Unable to generate a distinct ${role} credential after ${maxRetries} attempts.`
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireStoreLock(dirPath, meta, timeoutMs = DEFAULT_STORE_LOCK_TIMEOUT_MS) {
  const lockPath = path.join(dirPath, '.credentials.lock');
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const handle = await fs.promises.open(lockPath, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ ...meta, pid: process.pid, acquiredAt: new Date().toISOString() }) + '\n', 'utf8');
      } catch {}
      return { handle, lockPath };
    } catch (err) {
      // On Windows NTFS, opening a lockfile in DeletePending state with 'wx' returns EPERM.
      if (!err || (err.code !== 'EEXIST' && err.code !== 'EPERM')) {
        throw err;
      }
      if (Date.now() >= deadline) {
        throw new CredentialProviderError(
          'CREDENTIAL_LOCK_TIMEOUT',
          'Timed out waiting for credential store lock; failing closed without removing existing lock.'
        );
      }
      await sleep(STORE_LOCK_POLL_MS);
    }
  }
}

async function releaseStoreLock(lock) {
  if (!lock) return;
  try { await lock.handle.close(); } catch {}
  try { await fs.promises.unlink(lock.lockPath); } catch {}
}

async function writeEncryptedRoleCredential(role, options = {}) {
  const cfg = resolveRoleConfig(role);
  const overwrite = Boolean(options.overwrite);
  const targetPath = typeof options.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : getRoleCredentialPath(role, options.dir);
  const dirPath = path.dirname(targetPath);
  const lockTimeoutMs = Number.isInteger(options.lockTimeoutMs) && options.lockTimeoutMs > 0
    ? options.lockTimeoutMs
    : DEFAULT_STORE_LOCK_TIMEOUT_MS;

  if (!overwrite && fs.existsSync(targetPath)) {
    throw new CredentialProviderError(
      'CREDENTIAL_ALREADY_EXISTS',
      `${role} credential already exists; use rotate to replace it.`
    );
  }

  await fs.promises.mkdir(dirPath, { recursive: true });
  const storeLock = await acquireStoreLock(dirPath, { role, operation: overwrite ? 'rotate' : 'provision' }, lockTimeoutMs);

  try {
    if (!overwrite && fs.existsSync(targetPath)) {
      throw new CredentialProviderError(
        'CREDENTIAL_ALREADY_EXISTS',
        `${role} credential already exists; use rotate to replace it.`
      );
    }

    await applyRestrictiveAcl(dirPath);
    await verifyRestrictiveAcl(dirPath);

    const siblingTokens = await loadExistingSiblingTokens(role, dirPath);
    const token = await generateDistinctTokenForRole(role, siblingTokens, options);
    const keyId = generateKeyIdForRole(role);
    const ciphertextBase64 = await dpapiProtect(token, cfg.entropyTag);
    const envelope = {
      version: DPAPI_ENVELOPE_VERSION,
      scope: DPAPI_SCOPE,
      entropyTag: cfg.entropyTag,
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
      role,
      operation: overwrite ? 'rotate' : 'provision',
      keyId,
      filePath: targetPath,
    };
  } finally {
    await releaseStoreLock(storeLock);
  }
}

async function provisionRoleCredential(role, options = {}) {
  return writeEncryptedRoleCredential(role, { ...options, overwrite: false });
}

async function rotateRoleCredential(role, options = {}) {
  return writeEncryptedRoleCredential(role, { ...options, overwrite: true });
}

async function revokeRoleCredential(role, options = {}) {
  resolveRoleConfig(role);
  const targetPath = typeof options.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : getRoleCredentialPath(role, options.dir);
  try {
    await fs.promises.unlink(targetPath);
    return {
      ok: true,
      role,
      operation: 'revoke',
      localFileDeleted: true,
      revoked: true,
      serverSideRevocationRequired: true,
      note: 'Local credential file deleted. Already-running Broker and client sessions retain in-memory tokens until Broker is restarted without this role credential (or with a replacement) and client caches are invalidated/restarted.',
      filePath: targetPath,
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: true,
        role,
        operation: 'revoke',
        localFileDeleted: false,
        revoked: false,
        status: 'CREDENTIAL_NOT_PROVISIONED',
        serverSideRevocationRequired: true,
        note: 'Local credential file was not present. Restart Broker without this role credential if an active Broker still holds a previously loaded token.',
        filePath: targetPath,
      };
    }
    throw err;
  }
}

async function inspectRoleCredential(role, options = {}) {
  const cfg = resolveRoleConfig(role);
  const targetPath = typeof options.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : getRoleCredentialPath(role, options.dir);
  let raw;
  try {
    raw = await fs.promises.readFile(targetPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, role, status: 'CREDENTIAL_NOT_PROVISIONED', filePath: targetPath };
    }
    return { ok: false, role, status: 'CREDENTIAL_CORRUPT', filePath: targetPath };
  }
  try {
    const parsed = validateEnvelope(JSON.parse(raw), cfg.entropyTag);
    return {
      ok: true,
      role,
      status: 'PROVISIONED',
      keyId: parsed.keyId,
      createdAt: parsed.createdAt || null,
      filePath: targetPath,
    };
  } catch {
    return { ok: false, role, status: 'CREDENTIAL_CORRUPT', filePath: targetPath };
  }
}

// Backward-compatible PET wrappers
function provisionPetCredential(options = {}) {
  return provisionRoleCredential('pet', options);
}

function rotatePetCredential(options = {}) {
  return rotateRoleCredential('pet', options);
}

function revokePetCredential(options = {}) {
  return revokeRoleCredential('pet', options);
}

function inspectPetCredential(options = {}) {
  return inspectRoleCredential('pet', options);
}

module.exports = {
  DPAPI_ENVELOPE_VERSION,
  DPAPI_SCOPE,
  DPAPI_ENTROPY_TAG,
  ROLE_CONFIGS,
  CredentialProviderError,
  resolveRoleConfig,
  getDefaultCredentialDir,
  getDefaultPetCredentialDir,
  getRoleCredentialPath,
  getDefaultPetCredentialPath,
  getDefaultExtensionCredentialPath,
  validateRoleTokenFormat,
  tokensEqualConstantTime,
  assertPairwiseDistinctTokens,
  dpapiProtect,
  dpapiUnprotect,
  applyRestrictiveAcl,
  verifyRestrictiveAcl,
  verifyRestrictiveAclsBatch,
  validateEnvelope,
  readAndDecryptRoleFile,
  provisionRoleCredential,
  rotateRoleCredential,
  revokeRoleCredential,
  inspectRoleCredential,
  provisionPetCredential,
  rotatePetCredential,
  revokePetCredential,
  inspectPetCredential,
};

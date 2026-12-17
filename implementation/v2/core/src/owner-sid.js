// Governance v2 Owner Windows SID Bootstrap & Local Approval Authority (GOV-P1-1 / R6)
// Implements Configured Owner Windows SID trust boundary without a mandatory login screen.
// Same-account processes share the OS SID; CurrentUser + SYSTEM ACLs defend against OTHER OS users only.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomic } = require('./core-store');

const SID_RE = /^S-1-\d+(?:-\d+)+$/;
const OWNER_POLICY_SCHEMA_VERSION = 1;
const SAME_ACCOUNT_TRUST_LIMITATION =
  'Windows SID identifies the enrolled Windows account only, not Governance Desktop process origin or verified human identity; same-account processes share this trust boundary.';
const UI_CONFIRMATION_API_LIMITATION =
  'Caller-supplied confirm: true is an API precondition only and is not proof of actual Governance Desktop UI confirmation until GOV-P1-5 is implemented.';

class OwnerSidError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OwnerSidError';
    this.code = code;
  }
}

function getDefaultWindowsPrincipal() {
  if (process.platform !== 'win32') {
    throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Windows SID inspection is only supported on win32.');
  }
  const script = [
    "$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()",
    "$obj = [ordered]@{ account = $id.Name; sid = $id.User.Value }",
    "$obj | ConvertTo-Json -Compress",
  ].join('; ');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (res.status !== 0 || !res.stdout) {
    throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Failed to query current Windows account SID.');
  }
  let parsed;
  try {
    parsed = JSON.parse(res.stdout.trim());
  } catch {
    throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Malformed Windows identity output.');
  }
  if (!parsed || typeof parsed.sid !== 'string' || !SID_RE.test(parsed.sid.trim())) {
    throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Current Windows SID was missing or malformed.');
  }
  return {
    account: typeof parsed.account === 'string' && parsed.account.trim() ? parsed.account.trim() : 'UNKNOWN_ACCOUNT',
    sid: parsed.sid.trim(),
  };
}

function applyAndVerifyRestrictiveAcl(filePath, ownerSid) {
  if (process.platform !== 'win32') {
    return { ok: true };
  }
  const script = `
    $ErrorActionPreference = 'Stop'
    $p = '${String(filePath).replace(/'/g, "''")}'
    $ownerSid = New-Object System.Security.Principal.SecurityIdentifier('${String(ownerSid).replace(/'/g, "''")}')
    $sysSid = New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($ownerSid)
    $r1 = New-Object System.Security.AccessControl.FileSystemAccessRule($ownerSid, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)
    $r2 = New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($r1)
    $acl.AddAccessRule($r2)
    Set-Acl -LiteralPath $p -AclObject $acl
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (res.status !== 0) {
    throw new OwnerSidError('OWNER_POLICY_ACL_INVALID', `Failed to apply restrictive NTFS ACL: ${(res.stderr || '').trim()}`);
  }
  return verifyRestrictiveAcl(filePath, ownerSid);
}

function inspectWindowsAcl(filePath) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $p = '${String(filePath).replace(/'/g, "''")}'
    $acl = Get-Acl -LiteralPath $p
    $fileOwnerSid = try { $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value } catch { $null }
    $fullMask = [int][System.Security.AccessControl.FileSystemRights]::FullControl
    $rules = @($acl.Access | ForEach-Object {
      $sid = try { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $_.IdentityReference.Value }
      $rightsInt = [int]$_.FileSystemRights
      [ordered]@{
        sid = $sid
        type = $_.AccessControlType.ToString()
        rights = $_.FileSystemRights.ToString()
        rightsInt = $rightsInt
        hasFullControl = (($rightsInt -band $fullMask) -eq $fullMask)
        isInherited = [bool]$_.IsInherited
      }
    })
    [ordered]@{
      fileOwnerSid = $fileOwnerSid
      areAccessRulesProtected = [bool]$acl.AreAccessRulesProtected
      rules = $rules
    } | ConvertTo-Json -Depth 4 -Compress
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (res.status !== 0 || !res.stdout) {
    return { ok: false, reason: 'Failed to inspect owner-policy.json ACL.' };
  }
  try {
    return { ok: true, info: JSON.parse(res.stdout.trim()) };
  } catch {
    return { ok: false, reason: 'Malformed ACL inspection output.' };
  }
}

function verifyRestrictiveAcl(filePath, expectedOwnerSid, options = {}) {
  if (process.platform !== 'win32' && typeof options.inspectAclFn !== 'function') {
    return { ok: true };
  }
  if (!expectedOwnerSid || !SID_RE.test(expectedOwnerSid)) {
    return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: 'Invalid expectedOwnerSid for ACL check.' };
  }
  const inspectResult = typeof options.inspectAclFn === 'function'
    ? options.inspectAclFn(filePath)
    : inspectWindowsAcl(filePath);
  if (!inspectResult || inspectResult.ok !== true || !inspectResult.info) {
    return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: (inspectResult && inspectResult.reason) || 'Failed to inspect owner-policy.json ACL.' };
  }
  const info = inspectResult.info;
  if (typeof info.fileOwnerSid !== 'string' || !SID_RE.test(info.fileOwnerSid)) {
    return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: 'Unable to verify filesystem owner SID on owner-policy.json.' };
  }
  if (info.fileOwnerSid !== expectedOwnerSid) {
    return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: `Unexpected file owner SID ${info.fileOwnerSid}; expected ${expectedOwnerSid}.` };
  }
  if (!info || info.areAccessRulesProtected !== true || !Array.isArray(info.rules) || info.rules.length === 0) {
    return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: 'ACL inheritance is not disabled or rules are empty.' };
  }
  const allowedSids = new Set([expectedOwnerSid, 'S-1-5-18']);
  let hasOwnerFullControl = false;
  let hasSystemFullControl = false;

  for (const r of info.rules) {
    if (r.isInherited === true) {
      return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: 'Inherited ACL rules are prohibited on owner-policy.json.' };
    }
    if (r.type !== 'Allow') {
      return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: `Non-Allow ACL rule (${String(r.type)}) is prohibited.` };
    }
    if (!allowedSids.has(r.sid)) {
      return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: `Unexpected ACL rule for SID ${String(r.sid)}.` };
    }
    if (r.hasFullControl !== true) {
      return { ok: false, code: 'OWNER_POLICY_ACL_INVALID', reason: `Insufficient ACL rights (${String(r.rights)}) for SID ${String(r.sid)}; FullControl required.` };
    }
    if (r.sid === expectedOwnerSid) hasOwnerFullControl = true;
    if (r.sid === 'S-1-5-18') hasSystemFullControl = true;
  }

  if (!hasOwnerFullControl || !hasSystemFullControl) {
    return {
      ok: false,
      code: 'OWNER_POLICY_ACL_INVALID',
      reason: `Missing required FullControl ACL entry (ownerPresent=${hasOwnerFullControl}, systemPresent=${hasSystemFullControl}).`,
    };
  }
  return { ok: true };
}

function createOwnerSidManager(coreStore, options = {}) {
  const policyPath = path.resolve(options.policyPath || coreStore.paths.ownerPolicy);
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => new Date().toISOString();
  const getCurrentPrincipalFn = typeof options.getCurrentPrincipalFn === 'function'
    ? options.getCurrentPrincipalFn
    : getDefaultWindowsPrincipal;
  const applyAclFn = typeof options.applyAclFn === 'function'
    ? options.applyAclFn
    : applyAndVerifyRestrictiveAcl;
  const verifyAclFn = typeof options.verifyAclFn === 'function'
    ? options.verifyAclFn
    : verifyRestrictiveAcl;

  function prepareEnrollmentPreview() {
    const current = getCurrentPrincipalFn();
    if (!current || typeof current.sid !== 'string' || !SID_RE.test(current.sid)) {
      throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Unable to verify current Windows account SID.');
    }
    return {
      account: current.account,
      sid: current.sid,
      policyPath,
      alreadyEnrolled: fs.existsSync(policyPath),
      trustLimitation: SAME_ACCOUNT_TRUST_LIMITATION,
    };
  }

  // API LIMITATION: caller-supplied `confirm: true` is a precondition only, not proof of
  // actual Governance Desktop UI confirmation until GOV-P1-5 Desktop confirmation UI is implemented.
  function enrollOwnerSid({ confirm, expectedSid, allowReenroll = false } = {}) {
    if (confirm !== true) {
      throw new OwnerSidError('CONFIRMATION_REQUIRED', 'Explicit Owner confirmation (confirm: true) is required for SID enrollment.');
    }
    const current = getCurrentPrincipalFn();
    if (!current || typeof current.sid !== 'string' || !SID_RE.test(current.sid)) {
      throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Unable to verify current Windows account SID.');
    }
    if (typeof expectedSid !== 'string' || expectedSid.trim() !== current.sid) {
      throw new OwnerSidError('OWNER_SID_MISMATCH', 'Confirmed expectedSid does not match the current Windows account SID.');
    }

    return coreStore.withLock(() => {
      if (fs.existsSync(policyPath) && allowReenroll !== true) {
        throw new OwnerSidError('OWNER_ALREADY_ENROLLED', 'ownerWindowsSid is already enrolled; explicit re-enrollment is required.');
      }

      const policy = {
        schemaVersion: OWNER_POLICY_SCHEMA_VERSION,
        ownerWindowsSid: current.sid,
        enrolledAccountHint: current.account,
        enrolledAtUtc: nowFn(),
        trustBoundaryNote: SAME_ACCOUNT_TRUST_LIMITATION,
      };
      writeJsonAtomic(policyPath, policy);
      const aclRes = applyAclFn(policyPath, current.sid);
      if (!aclRes || aclRes.ok !== true) {
        throw new OwnerSidError('OWNER_POLICY_ACL_INVALID', (aclRes && aclRes.reason) || 'Owner policy ACL verification failed.');
      }

      coreStore.appendAudit('owner_sid_enrolled', {
        enrolledPrincipal: `windows-sid:${current.sid}`,
        allowReenroll: Boolean(allowReenroll),
      });

      return {
        ok: true,
        ownerWindowsSid: current.sid,
        enrolledAccountHint: current.account,
        policyPath,
        trustLimitation: SAME_ACCOUNT_TRUST_LIMITATION,
        apiConfirmationLimitation: UI_CONFIRMATION_API_LIMITATION,
      };
    });
  }

  function readEnrolledPolicy() {
    if (!fs.existsSync(policyPath)) {
      throw new OwnerSidError('OWNER_NOT_ENROLLED', 'Owner Windows SID has not been enrolled.');
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    } catch {
      throw new OwnerSidError('OWNER_POLICY_INVALID', 'owner-policy.json contains invalid JSON.');
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.schemaVersion !== OWNER_POLICY_SCHEMA_VERSION ||
      typeof parsed.ownerWindowsSid !== 'string' ||
      !SID_RE.test(parsed.ownerWindowsSid)
    ) {
      throw new OwnerSidError('OWNER_POLICY_INVALID', 'owner-policy.json schema or ownerWindowsSid is invalid.');
    }
    const aclRes = verifyAclFn(policyPath, parsed.ownerWindowsSid);
    if (!aclRes || aclRes.ok !== true) {
      throw new OwnerSidError('OWNER_POLICY_ACL_INVALID', (aclRes && aclRes.reason) || 'owner-policy.json ACL is invalid.');
    }
    return parsed;
  }

  function verifyLocalApprovalPrincipal() {
    const policy = readEnrolledPolicy();
    const current = getCurrentPrincipalFn();
    if (!current || typeof current.sid !== 'string' || !SID_RE.test(current.sid)) {
      throw new OwnerSidError('OWNER_SID_UNVERIFIED', 'Current Windows SID could not be verified.');
    }
    if (current.sid !== policy.ownerWindowsSid) {
      throw new OwnerSidError(
        'OWNER_SID_MISMATCH',
        `Current Windows SID (${current.sid}) does not match enrolled ownerWindowsSid.`
      );
    }
    return {
      ok: true,
      approvalSource: 'owner-desktop',
      approvedPrincipal: `windows-sid:${current.sid}`,
      approvedBy: 'UNKNOWN_ACTOR',
      humanIdentityVerified: false,
      trustLimitation: SAME_ACCOUNT_TRUST_LIMITATION,
    };
  }

  return {
    policyPath,
    prepareEnrollmentPreview,
    enrollOwnerSid,
    readEnrolledPolicy,
    verifyLocalApprovalPrincipal,
  };
}

module.exports = {
  SID_RE,
  OWNER_POLICY_SCHEMA_VERSION,
  SAME_ACCOUNT_TRUST_LIMITATION,
  UI_CONFIRMATION_API_LIMITATION,
  OwnerSidError,
  getDefaultWindowsPrincipal,
  applyAndVerifyRestrictiveAcl,
  verifyRestrictiveAcl,
  createOwnerSidManager,
};

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../atomic-file.ts';
import { resolveSystemExecutable, withSafeChildEnv } from './windows-executables.ts';

/**
 * Scoped Windows native helper for DPAPI (CurrentUser) encryption/decryption
 * and Owner-only NTFS ACLs (Owner + SYSTEM FullControl, protected inheritance).
 */

export interface DpapiEnvelope {
  schema: 'governance.dpapi.v1';
  scope: 'CurrentUser';
  ciphertextBase64: string;
  updatedAtUtc: string;
}

function runPowerShellJson<T>(script: string, envExtra?: Record<string, string>, stdinInput?: string): T {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const stdout = execFileSync(
    resolveSystemExecutable('powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      input: stdinInput,
      encoding: 'utf8',
      env: withSafeChildEnv({ ...process.env, ...envExtra }),
      windowsHide: true,
    },
  );
  return JSON.parse(stdout.trim()) as T;
}

export function dpapiProtectCurrentUser(plaintext: string): string {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $rawInput = [Console]::In.ReadToEnd()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($rawInput)
    $enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Convert]::ToBase64String($enc) | ConvertTo-Json -Compress
  `;
  return runPowerShellJson<string>(script, undefined, plaintext);
}

export function dpapiUnprotectCurrentUser(ciphertextBase64: string): string {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $rawInput = [Console]::In.ReadToEnd()
    $enc = [Convert]::FromBase64String($rawInput.Trim())
    $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [System.Text.Encoding]::UTF8.GetString($dec) | ConvertTo-Json -Compress
  `;
  return runPowerShellJson<string>(script, undefined, ciphertextBase64);
}

export function applyOwnerOnlyNtfsAcl(targetPath: string): void {
  const script = `
    $ErrorActionPreference = 'Stop'
    $p = $env:GOV_ACL_PATH
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $sys = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
    $isDir = Test-Path -LiteralPath $p -PathType Container
    if ($isDir) {
      $acl = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]'Access,Owner')
      $acl.SetOwner($me)
      $acl.SetAccessRuleProtection($true, $false)
      foreach ($rule in @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
        [void]$acl.RemoveAccessRule($rule)
      }
      $inh = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
      $prop = [System.Security.AccessControl.PropagationFlags]::None
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', $inh, $prop, 'Allow')))
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sys, 'FullControl', $inh, $prop, 'Allow')))
      [System.IO.Directory]::SetAccessControl($p, $acl)
    } else {
      $acl = [System.IO.File]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]'Access,Owner')
      $acl.SetOwner($me)
      $acl.SetAccessRuleProtection($true, $false)
      foreach ($rule in @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
        [void]$acl.RemoveAccessRule($rule)
      }
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'Allow')))
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sys, 'FullControl', 'Allow')))
      [System.IO.File]::SetAccessControl($p, $acl)
    }
    @{ ok = $true } | ConvertTo-Json -Compress
  `;
  runPowerShellJson<{ ok: boolean }>(script, { GOV_ACL_PATH: path.resolve(targetPath) });
}

export function verifyOwnerOnlyNtfsAcl(targetPath: string): { verified: boolean; reason: string } {
  const script = `
    $p = $env:GOV_ACL_PATH
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $sys = 'S-1-5-18'
    $acl = Get-Acl -LiteralPath $p
    $ownerSid = $acl.Owner
    try {
      $ownerSid = (New-Object System.Security.Principal.NTAccount($acl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value
    } catch {}
    $rules = @($acl.Access | ForEach-Object {
      $sidVal = $_.IdentityReference.Value
      try {
        $sidVal = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
      } catch {}
      @{
        sid = $sidVal
        type = $_.AccessControlType.ToString()
        rights = $_.FileSystemRights.ToString()
        inherited = $_.IsInherited
      }
    })
    @{
      protected = $acl.AreAccessRulesProtected
      ownerMatches = ($ownerSid -eq $me)
      me = $me
      rules = $rules
    } | ConvertTo-Json -Depth 4 -Compress
  `;
  const info = runPowerShellJson<{
    protected: boolean;
    ownerMatches: boolean;
    me: string;
    rules: Array<{ sid: string; type: string; rights: string; inherited: boolean }>;
  }>(script, { GOV_ACL_PATH: path.resolve(targetPath) });

  if (!info.protected) return { verified: false, reason: 'INHERITANCE_NOT_PROTECTED' };
  if (!info.ownerMatches) return { verified: false, reason: 'OWNER_SID_MISMATCH' };

  const allowedSids = new Set([info.me, 'S-1-5-18']);
  let hasOwnerFull = false;
  let hasSystemFull = false;

  for (const r of info.rules) {
    if (r.inherited || r.type !== 'Allow' || !allowedSids.has(r.sid)) {
      return { verified: false, reason: `UNEXPECTED_OR_DENY_ACE (${r.sid}/${r.type})` };
    }
    if (!r.rights.includes('FullControl')) {
      return { verified: false, reason: `INSUFFICIENT_RIGHTS (${r.sid}/${r.rights})` };
    }
    if (r.sid === info.me) hasOwnerFull = true;
    if (r.sid === 'S-1-5-18') hasSystemFull = true;
  }

  if (!hasOwnerFull || !hasSystemFull) {
    return { verified: false, reason: 'MISSING_REQUIRED_OWNER_OR_SYSTEM_ACE' };
  }
  return { verified: true, reason: 'VERIFIED' };
}

export function writeSecretDpapiFile(secretPath: string, plaintext: string): void {
  const dir = path.dirname(secretPath);
  fs.mkdirSync(dir, { recursive: true });
  applyOwnerOnlyNtfsAcl(dir);
  const dirAclCheck = verifyOwnerOnlyNtfsAcl(dir);
  if (!dirAclCheck.verified) {
    throw new Error(`SECRET_DIR_ACL_VERIFICATION_FAILED: ${dirAclCheck.reason}`);
  }
  const envelope: DpapiEnvelope = {
    schema: 'governance.dpapi.v1',
    scope: 'CurrentUser',
    ciphertextBase64: dpapiProtectCurrentUser(plaintext),
    updatedAtUtc: new Date().toISOString(),
  };
  writeFileAtomic(secretPath, JSON.stringify(envelope, null, 2));
  applyOwnerOnlyNtfsAcl(secretPath);
  const aclCheck = verifyOwnerOnlyNtfsAcl(secretPath);
  if (!aclCheck.verified) {
    throw new Error(`SECRET_ACL_VERIFICATION_FAILED: ${aclCheck.reason}`);
  }
}

export function readSecretDpapiFile(secretPath: string): string {
  const aclCheck = verifyOwnerOnlyNtfsAcl(secretPath);
  if (!aclCheck.verified) {
    throw new Error(`SECRET_ACL_VERIFICATION_FAILED: ${aclCheck.reason}`);
  }
  const parsed = JSON.parse(fs.readFileSync(secretPath, 'utf8')) as Partial<DpapiEnvelope> | null;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.schema !== 'governance.dpapi.v1' ||
    parsed.scope !== 'CurrentUser' ||
    typeof parsed.ciphertextBase64 !== 'string' ||
    parsed.ciphertextBase64.length === 0
  ) {
    throw new Error('INVALID_DPAPI_ENVELOPE');
  }
  return dpapiUnprotectCurrentUser(parsed.ciphertextBase64);
}

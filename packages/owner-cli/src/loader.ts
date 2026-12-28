import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeManifestHash,
  readSecretDpapiFile,
  type ValidationManifest,
} from '@governance/core';

/**
 * Read-only Owner approval loader for MCP / runtime processes (T10).
 * - Contains ZERO approval-creation or HMAC-signing APIs.
 * - Verifies HMAC-SHA256 using the DPAPI (CurrentUser) protected key.
 * - Limitation: Another process running under the same Windows user account
 *   can access CurrentUser DPAPI and forge approvals (acceptable for single-user V1).
 */

export const APPROVAL_SCHEMA = 'governance.owner-approval.v1' as const;

export interface WorkspaceApprovalPayload {
  schema: typeof APPROVAL_SCHEMA;
  kind: 'WORKSPACE_ROOTS';
  workspaceId: string;
  name: string;
  canonicalRootPath: string;
  allowedReadRoots: string[];
  allowedDocRoots: string[];
  approvedAtUtc: string;
}

export interface SignedWorkspaceApproval extends WorkspaceApprovalPayload {
  hmacHex: string;
}

export interface ValidationProfileApprovalPayload {
  schema: typeof APPROVAL_SCHEMA;
  kind: 'VALIDATION_PROFILE';
  manifest: ValidationManifest;
  approvedAtUtc: string;
}

export interface SignedValidationProfileApproval extends ValidationProfileApprovalPayload {
  hmacHex: string;
}

export interface OAuthPairingGrantPayload {
  schema: typeof APPROVAL_SCHEMA;
  kind: 'OAUTH_PAIRING';
  pairingId: string;
  codeHashHex: string;
  createdAtMs: number;
  expiresAtMs: number;
  maxAttempts: number;
}

export interface SignedOAuthPairingGrant extends OAuthPairingGrantPayload {
  hmacHex: string;
}

export function getApprovalPaths(dataDir: string) {
  const resolved = path.resolve(dataDir);
  return {
    dataDir: resolved,
    hmacKeyPath: path.join(resolved, 'secrets', 'owner-approval-hmac.dpapi.json'),
    approvalsDir: path.join(resolved, 'approvals'),
    workspacesDir: path.join(resolved, 'approvals', 'workspaces'),
    profilesDir: path.join(resolved, 'approvals', 'profiles'),
    pairingDir: path.join(resolved, 'approvals', 'pairing'),
  };
}

export type ApprovalPayload =
  | WorkspaceApprovalPayload
  | ValidationProfileApprovalPayload
  | OAuthPairingGrantPayload;

export function canonicalApprovalBytes(payload: ApprovalPayload): Buffer {
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

function computeHmacHex(keyHex: string, payload: ApprovalPayload): string {
  const key = Buffer.from(keyHex, 'hex');
  return crypto.createHmac('sha256', key).update(canonicalApprovalBytes(payload)).digest('hex');
}

function verifyHmacHex(keyHex: string, payload: ApprovalPayload, hmacHex: unknown): boolean {
  if (typeof hmacHex !== 'string' || !/^[0-9a-f]{64}$/i.test(hmacHex)) {
    return false;
  }
  const expected = Buffer.from(computeHmacHex(keyHex, payload), 'hex');
  const actual = Buffer.from(hmacHex.toLowerCase(), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function readHmacKey(dataDir: string): string {
  const { hmacKeyPath } = getApprovalPaths(dataDir);
  if (!fs.existsSync(hmacKeyPath)) {
    throw new Error('OWNER_APPROVAL_KEY_NOT_FOUND');
  }
  const keyHex = readSecretDpapiFile(hmacKeyPath).trim();
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw new Error('OWNER_APPROVAL_KEY_INVALID');
  }
  return keyHex;
}

export function loadVerifiedWorkspaceApproval(dataDir: string, workspaceId: string): WorkspaceApprovalPayload {
  if (!/^[A-Za-z0-9_-]+$/.test(workspaceId)) {
    throw new Error(`INVALID_WORKSPACE_ID: ${workspaceId}`);
  }
  const { workspacesDir } = getApprovalPaths(dataDir);
  const filePath = path.join(workspacesDir, `${workspaceId}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`OWNER_APPROVAL_NOT_FOUND: workspace:${workspaceId}`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<SignedWorkspaceApproval> | null;
  if (
    !raw ||
    raw.schema !== APPROVAL_SCHEMA ||
    raw.kind !== 'WORKSPACE_ROOTS' ||
    raw.workspaceId !== workspaceId ||
    typeof raw.name !== 'string' ||
    typeof raw.canonicalRootPath !== 'string' ||
    !Array.isArray(raw.allowedReadRoots) ||
    !Array.isArray(raw.allowedDocRoots) ||
    typeof raw.approvedAtUtc !== 'string'
  ) {
    throw new Error(`OWNER_APPROVAL_MALFORMED: workspace:${workspaceId}`);
  }
  const payload: WorkspaceApprovalPayload = {
    schema: raw.schema,
    kind: raw.kind,
    workspaceId: raw.workspaceId,
    name: raw.name,
    canonicalRootPath: raw.canonicalRootPath,
    allowedReadRoots: raw.allowedReadRoots,
    allowedDocRoots: raw.allowedDocRoots,
    approvedAtUtc: raw.approvedAtUtc,
  };
  const keyHex = readHmacKey(dataDir);
  if (!verifyHmacHex(keyHex, payload, raw.hmacHex)) {
    throw new Error(`OWNER_APPROVAL_HMAC_INVALID: workspace:${workspaceId}`);
  }
  return payload;
}

export function loadAllVerifiedWorkspaceApprovals(dataDir: string): WorkspaceApprovalPayload[] {
  const { workspacesDir } = getApprovalPaths(dataDir);
  if (!fs.existsSync(workspacesDir)) {
    return [];
  }
  const files = fs.readdirSync(workspacesDir).filter((f) => f.endsWith('.json')).sort();
  return files.map((f) => loadVerifiedWorkspaceApproval(dataDir, f.slice(0, -'.json'.length)));
}

export function loadVerifiedValidationManifest(dataDir: string, profileId: string): ValidationManifest {
  if (!/^[A-Za-z0-9_.-]+$/.test(profileId)) {
    throw new Error(`INVALID_PROFILE_ID: ${profileId}`);
  }
  const { profilesDir } = getApprovalPaths(dataDir);
  const filePath = path.join(profilesDir, `${profileId}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`OWNER_APPROVAL_NOT_FOUND: profile:${profileId}`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<SignedValidationProfileApproval> | null;
  if (
    !raw ||
    raw.schema !== APPROVAL_SCHEMA ||
    raw.kind !== 'VALIDATION_PROFILE' ||
    !raw.manifest ||
    raw.manifest.profileId !== profileId ||
    typeof raw.approvedAtUtc !== 'string'
  ) {
    throw new Error(`OWNER_APPROVAL_MALFORMED: profile:${profileId}`);
  }
  const payload: ValidationProfileApprovalPayload = {
    schema: raw.schema,
    kind: raw.kind,
    manifest: raw.manifest,
    approvedAtUtc: raw.approvedAtUtc,
  };
  const keyHex = readHmacKey(dataDir);
  if (!verifyHmacHex(keyHex, payload, raw.hmacHex)) {
    throw new Error(`OWNER_APPROVAL_HMAC_INVALID: profile:${profileId}`);
  }
  const expectedHash = computeManifestHash({
    profileId: raw.manifest.profileId,
    profileVersion: raw.manifest.profileVersion,
    executable: raw.manifest.executable,
    args: raw.manifest.args,
    cwd: raw.manifest.cwd,
    envAllowlist: raw.manifest.envAllowlist,
    timeoutMs: raw.manifest.timeoutMs,
    maxOutputBytes: raw.manifest.maxOutputBytes,
  });
  if (
    typeof raw.manifest.manifestHash !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(raw.manifest.manifestHash) ||
    !crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(raw.manifest.manifestHash.toLowerCase(), 'hex'))
  ) {
    throw new Error(`OWNER_APPROVAL_MANIFEST_HASH_MISMATCH: profile:${profileId}`);
  }
  return raw.manifest;
}

export function loadAllVerifiedValidationManifests(dataDir: string): ValidationManifest[] {
  const { profilesDir } = getApprovalPaths(dataDir);
  if (!fs.existsSync(profilesDir)) {
    return [];
  }
  const files = fs.readdirSync(profilesDir).filter((f) => f.endsWith('.json')).sort();
  return files.map((f) => loadVerifiedValidationManifest(dataDir, f.slice(0, -'.json'.length)));
}

export function loadVerifiedOAuthPairingGrants(dataDir: string): OAuthPairingGrantPayload[] {
  const { pairingDir } = getApprovalPaths(dataDir);
  if (!fs.existsSync(pairingDir)) {
    return [];
  }
  const keyHex = readHmacKey(dataDir);
  const files = fs.readdirSync(pairingDir).filter((f) => f.endsWith('.json')).sort();
  const grants: OAuthPairingGrantPayload[] = [];
  for (const f of files) {
    const pairingId = f.slice(0, -'.json'.length);
    if (!/^[A-Za-z0-9_-]+$/.test(pairingId)) {
      throw new Error(`INVALID_PAIRING_ID: ${pairingId}`);
    }
    const raw = JSON.parse(
      fs.readFileSync(path.join(pairingDir, f), 'utf8'),
    ) as Partial<SignedOAuthPairingGrant> | null;
    if (
      !raw ||
      raw.schema !== APPROVAL_SCHEMA ||
      raw.kind !== 'OAUTH_PAIRING' ||
      raw.pairingId !== pairingId ||
      typeof raw.codeHashHex !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(raw.codeHashHex) ||
      typeof raw.createdAtMs !== 'number' ||
      typeof raw.expiresAtMs !== 'number' ||
      typeof raw.maxAttempts !== 'number' ||
      !Number.isFinite(raw.maxAttempts) ||
      raw.maxAttempts < 1
    ) {
      throw new Error(`OWNER_APPROVAL_MALFORMED: pairing:${pairingId}`);
    }
    const payload: OAuthPairingGrantPayload = {
      schema: raw.schema,
      kind: raw.kind,
      pairingId: raw.pairingId,
      codeHashHex: raw.codeHashHex.toLowerCase(),
      createdAtMs: raw.createdAtMs,
      expiresAtMs: raw.expiresAtMs,
      maxAttempts: raw.maxAttempts,
    };
    if (!verifyHmacHex(keyHex, payload, raw.hmacHex)) {
      throw new Error(`OWNER_APPROVAL_HMAC_INVALID: pairing:${pairingId}`);
    }
    grants.push(payload);
  }
  return grants;
}

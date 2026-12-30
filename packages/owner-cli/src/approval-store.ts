import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeManifestHash,
  isDeniedSecretEnvKey,
  readSecretDpapiFile,
  sha256Hex,
  writeFileAtomic,
  writeSecretDpapiFile,
  type ValidationManifest,
} from '@governance/core';
import {
  APPROVAL_SCHEMA,
  canonicalApprovalBytes,
  getApprovalPaths,
  type ApprovalPayload,
  type OAuthPairingGrantPayload,
  type SignedOAuthPairingGrant,
  type SignedValidationProfileApproval,
  type SignedWorkspaceApproval,
  type ValidationProfileApprovalPayload,
  type WorkspaceApprovalPayload,
} from './loader.ts';

/**
 * Interactive Owner CLI approval writer (T10).
 * - Requires an interactive TTY (`stdin.isTTY && stdout.isTTY`); non-TTY invocations fail closed.
 * - Signs approval records with HMAC-SHA256 using a key protected by Windows DPAPI (CurrentUser).
 * - Limitation: Any other process running under the same Windows user account can access
 *   CurrentUser DPAPI and forge approvals (documented for single-user local desktop V1).
 */

export interface TtyContext {
  stdinIsTty: boolean;
  stdoutIsTty: boolean;
}

export function assertInteractiveTty(tty: TtyContext = {
  stdinIsTty: Boolean(process.stdin.isTTY),
  stdoutIsTty: Boolean(process.stdout.isTTY),
}): void {
  if (!tty.stdinIsTty || !tty.stdoutIsTty) {
    throw new Error('OWNER_CLI_TTY_REQUIRED: owner approval commands require an interactive TTY');
  }
}

function ensureHmacKey(dataDir: string): string {
  const { hmacKeyPath } = getApprovalPaths(dataDir);
  if (fs.existsSync(hmacKeyPath)) {
    const existing = readSecretDpapiFile(hmacKeyPath).trim();
    if (!/^[0-9a-f]{64}$/i.test(existing)) {
      throw new Error('OWNER_APPROVAL_KEY_INVALID');
    }
    return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  writeSecretDpapiFile(hmacKeyPath, generated);
  return generated;
}

function signPayload(keyHex: string, payload: ApprovalPayload): string {
  const key = Buffer.from(keyHex, 'hex');
  return crypto.createHmac('sha256', key).update(canonicalApprovalBytes(payload)).digest('hex');
}

export function approveWorkspaceRoots(
  params: {
    dataDir: string;
    workspaceId: string;
    name: string;
    rootPath: string;
    allowedReadRoots?: string[];
    allowedDocRoots?: string[];
  },
  tty?: TtyContext,
): SignedWorkspaceApproval {
  assertInteractiveTty(tty);
  if (!/^[A-Za-z0-9_-]+$/.test(params.workspaceId)) {
    throw new Error(`INVALID_WORKSPACE_ID: ${params.workspaceId}`);
  }
  const canonicalRootPath = fs.realpathSync(path.resolve(params.rootPath));
  const payload: WorkspaceApprovalPayload = {
    schema: APPROVAL_SCHEMA,
    kind: 'WORKSPACE_ROOTS',
    workspaceId: params.workspaceId,
    name: params.name.trim() || params.workspaceId,
    canonicalRootPath,
    allowedReadRoots: params.allowedReadRoots ?? ['.'],
    allowedDocRoots: params.allowedDocRoots ?? ['docs'],
    approvedAtUtc: new Date().toISOString(),
  };
  const keyHex = ensureHmacKey(params.dataDir);
  const signed: SignedWorkspaceApproval = {
    ...payload,
    hmacHex: signPayload(keyHex, payload),
  };
  const { workspacesDir } = getApprovalPaths(params.dataDir);
  fs.mkdirSync(workspacesDir, { recursive: true });
  writeFileAtomic(path.join(workspacesDir, `${params.workspaceId}.json`), JSON.stringify(signed, null, 2));
  return signed;
}

export function approveValidationManifest(
  params: {
    dataDir: string;
    manifest: Omit<ValidationManifest, 'manifestHash'> & { manifestHash?: string };
  },
  tty?: TtyContext,
): SignedValidationProfileApproval {
  assertInteractiveTty(tty);
  const m = params.manifest;
  if (!m || !/^[A-Za-z0-9_.-]+$/.test(m.profileId)) {
    throw new Error(`INVALID_PROFILE_ID: ${m?.profileId ?? 'unknown'}`);
  }
  if (!m.profileVersion?.trim() || !m.executable?.trim() || !m.cwd?.trim() || !Array.isArray(m.args) || !Array.isArray(m.envAllowlist)) {
    throw new Error(`INVALID_VALIDATION_MANIFEST: ${m.profileId}`);
  }
  for (const key of m.envAllowlist) {
    if (isDeniedSecretEnvKey(key)) {
      throw new Error(`SECRET_ENV_KEY_DENIED: ${key}`);
    }
  }
  const expectedHash = computeManifestHash({
    profileId: m.profileId,
    profileVersion: m.profileVersion,
    executable: m.executable,
    args: m.args,
    cwd: m.cwd,
    envAllowlist: m.envAllowlist,
    timeoutMs: m.timeoutMs,
    maxOutputBytes: m.maxOutputBytes,
  });
  if (m.manifestHash && m.manifestHash.toLowerCase() !== expectedHash) {
    throw new Error(`MANIFEST_HASH_MISMATCH: ${m.profileId}`);
  }
  const fullManifest: ValidationManifest = {
    ...m,
    manifestHash: expectedHash,
  };
  const payload: ValidationProfileApprovalPayload = {
    schema: APPROVAL_SCHEMA,
    kind: 'VALIDATION_PROFILE',
    manifest: fullManifest,
    approvedAtUtc: new Date().toISOString(),
  };
  const keyHex = ensureHmacKey(params.dataDir);
  const signed: SignedValidationProfileApproval = {
    ...payload,
    hmacHex: signPayload(keyHex, payload),
  };
  const { profilesDir } = getApprovalPaths(params.dataDir);
  fs.mkdirSync(profilesDir, { recursive: true });
  writeFileAtomic(path.join(profilesDir, `${fullManifest.profileId}.json`), JSON.stringify(signed, null, 2));
  return signed;
}

export function createOAuthPairingCode(
  params: {
    dataDir: string;
    ttlMs?: number;
    maxAttempts?: number;
    nowMs?: number;
  },
  tty?: TtyContext,
): {
  pairingId: string;
  pairingCode: string;
  expiresAtUtc: string;
  maxAttempts: number;
} {
  assertInteractiveTty(tty);
  const createdAtMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? 5 * 60_000;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 5 * 60_000) {
    throw new Error('INVALID_PAIRING_TTL_MS');
  }
  const maxAttempts = params.maxAttempts ?? 5;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new Error('INVALID_PAIRING_MAX_ATTEMPTS');
  }
  const pairingId = `pair_${crypto.randomUUID()}`;
  const pairingCode = crypto.randomBytes(24).toString('base64url');
  const codeHashHex = sha256Hex(pairingCode);
  const expiresAtMs = createdAtMs + ttlMs;
  const payload: OAuthPairingGrantPayload = {
    schema: APPROVAL_SCHEMA,
    kind: 'OAUTH_PAIRING',
    pairingId,
    codeHashHex,
    createdAtMs,
    expiresAtMs,
    maxAttempts,
  };
  const keyHex = ensureHmacKey(params.dataDir);
  const signed: SignedOAuthPairingGrant = {
    ...payload,
    hmacHex: signPayload(keyHex, payload),
  };
  const { pairingDir } = getApprovalPaths(params.dataDir);
  fs.mkdirSync(pairingDir, { recursive: true });
  writeFileAtomic(path.join(pairingDir, `${pairingId}.json`), JSON.stringify(signed, null, 2));
  return {
    pairingId,
    pairingCode,
    expiresAtUtc: new Date(expiresAtMs).toISOString(),
    maxAttempts,
  };
}

export function revokeWorkspaceApproval(
  params: {
    dataDir: string;
    workspaceId: string;
  },
  tty?: TtyContext,
): { removed: boolean; workspaceId: string } {
  assertInteractiveTty(tty);
  if (!/^[A-Za-z0-9_-]+$/.test(params.workspaceId)) {
    throw new Error(`INVALID_WORKSPACE_ID: ${params.workspaceId}`);
  }
  const { workspacesDir } = getApprovalPaths(params.dataDir);
  const filePath = path.join(workspacesDir, `${params.workspaceId}.json`);
  if (!fs.existsSync(filePath)) {
    return { removed: false, workspaceId: params.workspaceId };
  }
  fs.unlinkSync(filePath);
  return { removed: true, workspaceId: params.workspaceId };
}

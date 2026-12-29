import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSecretDpapiFile, writeFileAtomic, writeSecretDpapiFile } from '@governance/core';

export interface BrokerBridgeDescriptor {
  readonly url: string;
  readonly pid: number;
  readonly startedAtUtc: string;
}

const BRIDGE_SECRET_REL = path.join('secrets', 'broker-bridge.dpapi.json');
const BRIDGE_DESCRIPTOR_NAME = 'broker-app-bridge.json';
const MAX_CLOCK_SKEW_MS = 30_000;

/**
 * Resolves the shared App<->Broker bridge directory.
 * Production defaults to %LOCALAPPDATA%\Governance\bridge so Desktop App and MCP Server share one channel.
 * Tests using os.tmpdir() or GOVERNANCE_BRIDGE_DIR stay isolated from live %LOCALAPPDATA%\Governance.
 */
export function resolveBridgeDir(dataDir?: string): string {
  const override = process.env.GOVERNANCE_BRIDGE_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (dataDir) {
    const resolved = path.resolve(dataDir);
    const tmp = path.resolve(os.tmpdir());
    const cmpResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const cmpTmp = process.platform === 'win32' ? tmp.toLowerCase() : tmp;
    if (cmpResolved.startsWith(cmpTmp)) {
      return path.join(resolved, 'bridge');
    }
  }
  const localAppData = process.env.LOCALAPPDATA || process.cwd();
  return path.join(localAppData, 'Governance', 'bridge');
}

export function getBridgeSecretPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), BRIDGE_SECRET_REL);
}

export function getBridgeDescriptorPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), BRIDGE_DESCRIPTOR_NAME);
}

export function ensureBridgeSecret(dataDir: string): string {
  const secretPath = getBridgeSecretPath(dataDir);
  if (fs.existsSync(secretPath)) {
    return readSecretDpapiFile(secretPath);
  }
  const secret = crypto.randomBytes(32).toString('hex');
  writeSecretDpapiFile(secretPath, secret);
  return secret;
}

export function readBridgeSecret(dataDir: string): string {
  return readSecretDpapiFile(getBridgeSecretPath(dataDir));
}

export function writeBridgeDescriptor(dataDir: string, descriptor: BrokerBridgeDescriptor): void {
  writeFileAtomic(getBridgeDescriptorPath(dataDir), JSON.stringify(descriptor, null, 2));
}

export function readBridgeDescriptor(dataDir: string): BrokerBridgeDescriptor | null {
  const descPath = getBridgeDescriptorPath(dataDir);
  if (!fs.existsSync(descPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(descPath, 'utf8')) as Partial<BrokerBridgeDescriptor> | null;
    if (
      !parsed ||
      typeof parsed.url !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.startedAtUtc !== 'string'
    ) {
      return null;
    }
    const u = new URL(parsed.url);
    if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') {
      return null;
    }
    return { url: parsed.url, pid: parsed.pid, startedAtUtc: parsed.startedAtUtc };
  } catch {
    return null;
  }
}

export function removeBridgeDescriptor(dataDir: string): void {
  fs.rmSync(getBridgeDescriptorPath(dataDir), { force: true });
}

export function signBridgeRequest(
  secret: string,
  timestampMs: number,
  nonce: string,
  bodyStr: string,
): string {
  const bodyHash = crypto.createHash('sha256').update(bodyStr, 'utf8').digest('hex');
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestampMs}.${nonce}.${bodyHash}`, 'utf8')
    .digest('hex');
}

export function verifyBridgeRequest(input: {
  secret: string;
  timestampHeader: string | undefined;
  nonceHeader: string | undefined;
  signatureHeader: string | undefined;
  bodyStr: string;
  seenNonces: Map<string, number>;
  nowMs?: number;
}): { ok: true } | { ok: false; reason: string } {
  const nowMs = input.nowMs ?? Date.now();
  const ts = Number(input.timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'TIMESTAMP_OUT_OF_WINDOW' };
  }
  const nonce = input.nonceHeader?.trim() ?? '';
  if (!nonce || nonce.length < 16 || nonce.length > 128) {
    return { ok: false, reason: 'INVALID_NONCE' };
  }
  for (const [k, exp] of input.seenNonces.entries()) {
    if (exp < nowMs - MAX_CLOCK_SKEW_MS) {
      input.seenNonces.delete(k);
    }
  }
  if (input.seenNonces.has(nonce)) {
    return { ok: false, reason: 'NONCE_REPLAYED' };
  }
  const sig = input.signatureHeader?.trim() ?? '';
  const expected = signBridgeRequest(input.secret, ts, nonce, input.bodyStr);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'HMAC_SIGNATURE_MISMATCH' };
  }
  input.seenNonces.set(nonce, nowMs);
  return { ok: true };
}

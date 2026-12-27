import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './atomic-file.ts';
import {
  withCrossProcessLockFile,
  writeAllSync,
  type CrossProcessLockOptions,
} from './atomic-file.internal.ts';
import { SecretRedactor } from './redaction.ts';
import { trustedApply } from './trusted-invocation.internal.ts';
import type { AuditEvent, EvidenceRecord } from './types.ts';

export type AuditLockOptions = Pick<CrossProcessLockOptions, 'timeoutMs' | 'staleAfterMs'>;

const redactValueTrusted = SecretRedactor.prototype.redactValue;

/**
 * Append-only security audit log (audit/security-audit.jsonl) and
 * immutable no-clobber execution evidence store (evidence/<id>.json) (Component 17).
 * - Crash-safe cross-process lockfile serializes appends AND readers (readAuditEvents / verifyAuditChain)
 *   so readers never observe partial lines and orphan locks are recovered only after corroborated dead PID.
 * - Evidence creation uses temp file + fs.linkSync (`EEXIST` fail-closed).
 */

export class AuditAndEvidenceStore {
  readonly #auditFilePath: string;
  readonly #auditLockPath: string;
  readonly #evidenceDir: string;
  readonly #redactor: SecretRedactor;

  constructor(dataDir: string, redactor?: SecretRedactor) {
    this.#auditFilePath = path.join(dataDir, 'audit', 'security-audit.jsonl');
    this.#auditLockPath = `${this.#auditFilePath}.lock`;
    this.#evidenceDir = path.join(dataDir, 'evidence');
    this.#redactor = redactor ?? new SecretRedactor();
    fs.mkdirSync(path.dirname(this.#auditFilePath), { recursive: true });
    fs.mkdirSync(this.#evidenceDir, { recursive: true });
    Object.freeze(this);
  }

  #withAuditLock<T>(fn: () => T, options?: AuditLockOptions): T {
    const safeOptions: CrossProcessLockOptions | undefined = options
      ? { timeoutMs: options.timeoutMs, staleAfterMs: options.staleAfterMs }
      : undefined;
    return withCrossProcessLockFile(this.#auditLockPath, fn, safeOptions);
  }

  #readAndVerifyAuditUnlocked(): { valid: boolean; count: number; lastHash: string; error?: string } {
    if (!fs.existsSync(this.#auditFilePath)) {
      return { valid: true, count: 0, lastHash: 'GENESIS' };
    }
    const raw = fs.readFileSync(this.#auditFilePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let expectedPrev = 'GENESIS';
    for (let i = 0; i < lines.length; i++) {
      let parsed: AuditEvent;
      try {
        parsed = JSON.parse(lines[i]) as AuditEvent;
      } catch {
        return { valid: false, count: i, lastHash: expectedPrev, error: `INVALID_JSON_AT_INDEX_${i}` };
      }
      if (parsed.prevHash !== expectedPrev) {
        return { valid: false, count: i, lastHash: expectedPrev, error: `PREV_HASH_MISMATCH_AT_INDEX_${i}` };
      }
      const { entryHash, ...withoutHash } = parsed;
      const recomputed = sha256Hex(JSON.stringify(withoutHash));
      if (!entryHash || entryHash !== recomputed) {
        return { valid: false, count: i, lastHash: expectedPrev, error: `ENTRY_HASH_MISMATCH_AT_INDEX_${i}` };
      }
      expectedPrev = entryHash;
    }
    return { valid: true, count: lines.length, lastHash: expectedPrev };
  }

  appendAudit(
    event: Omit<AuditEvent, 'eventId' | 'timestampUtc'> & { eventId?: string; timestampUtc?: string },
    lockOptions?: AuditLockOptions,
  ): AuditEvent {
    return this.#withAuditLock(() => {
      const check = this.#readAndVerifyAuditUnlocked();
      if (!check.valid) {
        throw new Error(`AUDIT_CHAIN_CORRUPTED_BEFORE_APPEND: ${check.error}`);
      }
      const full: AuditEvent = {
        eventId: event.eventId ?? `aud_${crypto.randomUUID()}`,
        timestampUtc: event.timestampUtc ?? new Date().toISOString(),
        correlationId: event.correlationId,
        actor: event.actor,
        role: event.role,
        eventType: event.eventType,
        decision: event.decision,
        matchedRuleId: event.matchedRuleId,
        outcome: event.outcome,
        details: event.details,
      };
      const sanitized = trustedApply(redactValueTrusted, this.#redactor, [full]) as AuditEvent;
      const withPrev: AuditEvent = { ...sanitized, prevHash: check.lastHash };
      const entryHash = sha256Hex(JSON.stringify(withPrev));
      const chained: AuditEvent = { ...withPrev, entryHash };
      const lineBuf = Buffer.from(JSON.stringify(chained) + '\n', 'utf8');
      const fd = fs.openSync(this.#auditFilePath, 'a');
      try {
        writeAllSync(fd, lineBuf);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      return chained;
    }, lockOptions);
  }

  readAuditEvents(lockOptions?: AuditLockOptions): AuditEvent[] {
    return this.#withAuditLock(() => {
      if (!fs.existsSync(this.#auditFilePath)) return [];
      const lines = fs.readFileSync(this.#auditFilePath, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.map((line) => JSON.parse(line) as AuditEvent);
    }, lockOptions);
  }

  verifyAuditChain(lockOptions?: AuditLockOptions): { valid: boolean; count: number; error?: string } {
    return this.#withAuditLock(() => {
      const res = this.#readAndVerifyAuditUnlocked();
      return res.error ? { valid: res.valid, count: res.count, error: res.error } : { valid: res.valid, count: res.count };
    }, lockOptions);
  }

  writeEvidence(record: Omit<EvidenceRecord, 'evidenceId' | 'timestampUtc'> & { evidenceId?: string; timestampUtc?: string }): EvidenceRecord {
    const evidenceId = record.evidenceId ?? `ev_${crypto.randomUUID()}`;
    if (!/^[A-Za-z0-9_-]+$/.test(evidenceId)) {
      throw new Error(`INVALID_EVIDENCE_ID: ${evidenceId}`);
    }
    const outPath = path.join(this.#evidenceDir, `${evidenceId}.json`);
    const full: EvidenceRecord = {
      evidenceId,
      producedByRole: record.producedByRole,
      executionPath: record.executionPath,
      sessionId: record.sessionId ?? null,
      correlationId: record.correlationId,
      timestampUtc: record.timestampUtc ?? new Date().toISOString(),
      integrityStatus: record.integrityStatus,
      payload: record.payload,
    };
    const sanitized = trustedApply(redactValueTrusted, this.#redactor, [full]) as EvidenceRecord;
    const tmpPath = path.join(
      this.#evidenceDir,
      `.${evidenceId}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
    );
    const fd = fs.openSync(tmpPath, 'wx');
    let closed = false;
    try {
      writeAllSync(fd, Buffer.from(JSON.stringify(sanitized, null, 2), 'utf8'));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      closed = true;
      try {
        fs.linkSync(tmpPath, outPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error(`EVIDENCE_ALREADY_EXISTS_IMMUTABLE: ${evidenceId}`);
        }
        throw err;
      }
      return sanitized;
    } finally {
      if (!closed) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    }
  }

  getEvidence(evidenceId: string): EvidenceRecord | null {
    if (!/^[A-Za-z0-9_-]+$/.test(evidenceId)) {
      throw new Error(`INVALID_EVIDENCE_ID: ${evidenceId}`);
    }
    const target = path.join(this.#evidenceDir, `${evidenceId}.json`);
    if (!fs.existsSync(target)) return null;
    return JSON.parse(fs.readFileSync(target, 'utf8')) as EvidenceRecord;
  }
}

Object.freeze(AuditAndEvidenceStore.prototype);
Object.freeze(AuditAndEvidenceStore);

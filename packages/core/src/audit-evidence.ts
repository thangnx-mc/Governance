import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex, writeFileAtomic } from './atomic-file.ts';
import { SecretRedactor } from './redaction.ts';
import type { AuditEvent, EvidenceRecord } from './types.ts';

/**
 * Append-only security audit log (audit/security-audit.jsonl) and
 * structured execution evidence store (evidence/<id>.json) (Component 17).
 */

export class AuditAndEvidenceStore {
  private readonly auditFilePath: string;
  private readonly evidenceDir: string;
  private readonly redactor: SecretRedactor;

  constructor(dataDir: string, redactor?: SecretRedactor) {
    this.auditFilePath = path.join(dataDir, 'audit', 'security-audit.jsonl');
    this.evidenceDir = path.join(dataDir, 'evidence');
    this.redactor = redactor ?? new SecretRedactor();
    fs.mkdirSync(path.dirname(this.auditFilePath), { recursive: true });
    fs.mkdirSync(this.evidenceDir, { recursive: true });
  }

  private getLastAuditHash(): string {
    if (!fs.existsSync(this.auditFilePath)) return 'GENESIS';
    const raw = fs.readFileSync(this.auditFilePath, 'utf8').trim();
    if (!raw) return 'GENESIS';
    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return 'GENESIS';
    const last = JSON.parse(lines[lines.length - 1]) as AuditEvent;
    return last.entryHash ?? 'GENESIS';
  }

  appendAudit(event: Omit<AuditEvent, 'eventId' | 'timestampUtc'> & { eventId?: string; timestampUtc?: string }): AuditEvent {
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
    const sanitized = this.redactor.redactValue(full);
    const prevHash = this.getLastAuditHash();
    const withPrev: AuditEvent = { ...sanitized, prevHash };
    const entryHash = sha256Hex(JSON.stringify(withPrev));
    const chained: AuditEvent = { ...withPrev, entryHash };
    fs.appendFileSync(this.auditFilePath, JSON.stringify(chained) + '\n', { encoding: 'utf8' });
    return chained;
  }

  readAuditEvents(): AuditEvent[] {
    if (!fs.existsSync(this.auditFilePath)) return [];
    const lines = fs.readFileSync(this.auditFilePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.map((line) => JSON.parse(line) as AuditEvent);
  }

  verifyAuditChain(): { valid: boolean; count: number; error?: string } {
    if (!fs.existsSync(this.auditFilePath)) return { valid: true, count: 0 };
    const lines = fs.readFileSync(this.auditFilePath, 'utf8').split(/\r?\n/).filter(Boolean);
    let expectedPrev = 'GENESIS';
    for (let i = 0; i < lines.length; i++) {
      let parsed: AuditEvent;
      try {
        parsed = JSON.parse(lines[i]) as AuditEvent;
      } catch {
        return { valid: false, count: i, error: `INVALID_JSON_AT_INDEX_${i}` };
      }
      if (parsed.prevHash !== expectedPrev) {
        return { valid: false, count: i, error: `PREV_HASH_MISMATCH_AT_INDEX_${i}` };
      }
      const { entryHash, ...withoutHash } = parsed;
      const recomputed = sha256Hex(JSON.stringify(withoutHash));
      if (!entryHash || entryHash !== recomputed) {
        return { valid: false, count: i, error: `ENTRY_HASH_MISMATCH_AT_INDEX_${i}` };
      }
      expectedPrev = entryHash;
    }
    return { valid: true, count: lines.length };
  }

  writeEvidence(record: Omit<EvidenceRecord, 'evidenceId' | 'timestampUtc'> & { evidenceId?: string; timestampUtc?: string }): EvidenceRecord {
    const evidenceId = record.evidenceId ?? `ev_${crypto.randomUUID()}`;
    if (!/^[A-Za-z0-9_-]+$/.test(evidenceId)) {
      throw new Error(`INVALID_EVIDENCE_ID: ${evidenceId}`);
    }
    const outPath = path.join(this.evidenceDir, `${evidenceId}.json`);
    if (fs.existsSync(outPath)) {
      throw new Error(`EVIDENCE_ALREADY_EXISTS_IMMUTABLE: ${evidenceId}`);
    }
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
    const sanitized = this.redactor.redactValue(full);
    writeFileAtomic(outPath, JSON.stringify(sanitized, null, 2));
    return sanitized;
  }

  getEvidence(evidenceId: string): EvidenceRecord | null {
    if (!/^[A-Za-z0-9_-]+$/.test(evidenceId)) {
      throw new Error(`INVALID_EVIDENCE_ID: ${evidenceId}`);
    }
    const target = path.join(this.evidenceDir, `${evidenceId}.json`);
    if (!fs.existsSync(target)) return null;
    return JSON.parse(fs.readFileSync(target, 'utf8')) as EvidenceRecord;
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.ts';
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
    fs.appendFileSync(this.auditFilePath, JSON.stringify(sanitized) + '\n', { encoding: 'utf8' });
    return sanitized;
  }

  readAuditEvents(): AuditEvent[] {
    if (!fs.existsSync(this.auditFilePath)) return [];
    const lines = fs.readFileSync(this.auditFilePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.map((line) => JSON.parse(line) as AuditEvent);
  }

  writeEvidence(record: Omit<EvidenceRecord, 'evidenceId' | 'timestampUtc'> & { evidenceId?: string; timestampUtc?: string }): EvidenceRecord {
    const full: EvidenceRecord = {
      evidenceId: record.evidenceId ?? `ev_${crypto.randomUUID()}`,
      producedByRole: record.producedByRole,
      executionPath: record.executionPath,
      sessionId: record.sessionId ?? null,
      correlationId: record.correlationId,
      timestampUtc: record.timestampUtc ?? new Date().toISOString(),
      integrityStatus: record.integrityStatus,
      payload: record.payload,
    };
    const sanitized = this.redactor.redactValue(full);
    const outPath = path.join(this.evidenceDir, `${sanitized.evidenceId}.json`);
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

import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { FileOwnershipLockManager } from './file-ownership-lock.ts';
import { ValidationProfileRegistry } from './native/windows-job-runner.ts';
import { PermissionSettingsStore } from './permission-engine.ts';
import { SecretRedactor } from './redaction.ts';
import { GovernanceStorage } from './storage.ts';

/**
 * Application Core composition root (Component 2).
 */

export class GovernanceCoreHost {
  readonly dataDir: string;
  readonly redactor: SecretRedactor;
  readonly storage: GovernanceStorage;
  readonly settings: PermissionSettingsStore;
  readonly auditEvidence: AuditAndEvidenceStore;
  readonly locks: FileOwnershipLockManager;
  readonly validationRegistry: ValidationProfileRegistry;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.redactor = new SecretRedactor();
    this.storage = new GovernanceStorage(path.join(this.dataDir, 'governance.db'));
    this.settings = new PermissionSettingsStore(this.dataDir);
    this.auditEvidence = new AuditAndEvidenceStore(this.dataDir, this.redactor);
    this.locks = new FileOwnershipLockManager(this.storage);
    this.validationRegistry = new ValidationProfileRegistry(this.redactor);
  }

  reconcileOnStartup(): { sessionsReconciled: number; commandsReconciled: number } {
    return this.storage.reconcileInterruptedOnStartup();
  }

  shutdown(): void {
    this.storage.close();
  }
}

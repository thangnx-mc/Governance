import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { FileOwnershipLockManager } from './file-ownership-lock.ts';
import { ValidationProfileRegistry } from './native/windows-job-runner.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel } from './owner-authority.ts';
import { PermissionSettingsStore } from './permission-engine.ts';
import { SecretRedactor } from './redaction.ts';
import { GovernanceStorage } from './storage.ts';

/**
 * Application Core composition root (Component 2).
 * Phase 0 defaults to DisabledOwnerApprovalChannel (fail-closed) until an
 * authenticated Owner interaction boundary is wired in Phases 1/3/4.
 */

export class GovernanceCoreHost {
  readonly dataDir: string;
  readonly #ownerApprovalChannel: OwnerApprovalChannel;
  readonly redactor: SecretRedactor;
  readonly storage: GovernanceStorage;
  readonly settings: PermissionSettingsStore;
  readonly auditEvidence: AuditAndEvidenceStore;
  readonly locks: FileOwnershipLockManager;
  readonly validationRegistry: ValidationProfileRegistry;

  constructor(dataDir: string, options?: { ownerApprovalChannel?: OwnerApprovalChannel }) {
    this.dataDir = path.resolve(dataDir);
    this.#ownerApprovalChannel = options?.ownerApprovalChannel ?? new DisabledOwnerApprovalChannel();
    this.redactor = new SecretRedactor();
    this.storage = new GovernanceStorage(path.join(this.dataDir, 'governance.db'));
    this.settings = new PermissionSettingsStore(this.dataDir);
    this.auditEvidence = new AuditAndEvidenceStore(this.dataDir, this.redactor);
    this.locks = new FileOwnershipLockManager(this.storage, undefined, this.#ownerApprovalChannel, this.auditEvidence);
    this.validationRegistry = new ValidationProfileRegistry(this.#ownerApprovalChannel, this.redactor, this.auditEvidence);
  }

  reconcileOnStartup() {
    return this.storage.reconcileInterruptedOnStartup();
  }

  shutdown(): void {
    this.#ownerApprovalChannel.shutdown();
    this.storage.close();
  }
}

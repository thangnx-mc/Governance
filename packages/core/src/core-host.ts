import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { FileOwnershipLockManager } from './file-ownership-lock.ts';
import { ValidationProfileRegistry } from './native/windows-job-runner.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel } from './owner-authority.ts';
import { PermissionSettingsStore, evaluatePermissionWithSettings } from './permission-engine.ts';
import { SecretRedactor } from './redaction.ts';
import { GovernanceStorage } from './storage.ts';
import type { PolicyEvaluationInput, PolicyEvaluationResult } from './types.ts';

/**
 * Application Core composition root (Component 2).
 * Phase 0 defaults to DisabledOwnerApprovalChannel (fail-closed) and does NOT
 * accept caller-injected approval channels in its public constructor (TB-01).
 */

export class GovernanceCoreHost {
  readonly dataDir: string;
  readonly redactor: SecretRedactor;
  readonly storage: GovernanceStorage;
  readonly auditEvidence: AuditAndEvidenceStore;
  readonly settings: PermissionSettingsStore;
  readonly locks: FileOwnershipLockManager;
  readonly validationRegistry: ValidationProfileRegistry;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.redactor = new SecretRedactor();
    this.storage = new GovernanceStorage(path.join(this.dataDir, 'governance.db'));
    this.auditEvidence = new AuditAndEvidenceStore(this.dataDir, this.redactor);
    this.settings = new PermissionSettingsStore(this.dataDir, this.auditEvidence);
    this.locks = new FileOwnershipLockManager(this.storage, undefined, this.auditEvidence);
    this.validationRegistry = new ValidationProfileRegistry(this.redactor, this.auditEvidence);
  }

  reconcileOnStartup() {
    return this.storage.reconcileInterruptedOnStartup();
  }

  /**
   * Host-bound policy evaluation: always reads Owner Permission Ceiling and Kill Switch
   * strictly from `this.settings` in `this.dataDir` (never a caller-supplied store or ceiling).
   */
  evaluatePermission(
    input: Omit<PolicyEvaluationInput, 'killSwitchActive' | 'ceiling'>,
  ): PolicyEvaluationResult {
    return evaluatePermissionWithSettings(this.settings, input);
  }

  shutdown(): void {
    this.#approvalChannel.shutdown();
    this.storage.close();
  }
}

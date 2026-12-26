import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { FileOwnershipLockManager } from './file-ownership-lock.ts';
import { ValidationProfileRegistry } from './native/windows-job-runner.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel, type OwnerAuthorizationToken } from './owner-authority.ts';
import {
  PermissionSettingsStore,
  evaluatePermissionWithSettings,
  resetSessionToGlobalDefault as resetSessionPermissionToGlobalDefault,
  type GlobalSettings,
} from './permission-engine.ts';
import { SecretRedactor } from './redaction.ts';
import { GovernanceStorage } from './storage.ts';
import type {
  PermissionMode,
  PermissionModeSource,
  PolicyEvaluationInput,
  PolicyEvaluationResult,
} from './types.ts';

/**
 * Application Core composition root (Component 2).
 * - Phase 0 defaults to DisabledOwnerApprovalChannel (fail-closed) and does NOT
 *   accept caller-injected approval channels in its public constructor (TB-01).
 * - Security-critical trust anchors (`#settings`, `#approvalChannel`, etc.) are stored
 *   in ECMAScript private fields and `this` is frozen (`Object.freeze(this)`) so
 *   runtime assignment or `Object.defineProperty()` cannot substitute them (TB-07).
 */

export class GovernanceCoreHost {
  readonly dataDir: string;
  readonly redactor: SecretRedactor;
  readonly storage: GovernanceStorage;
  readonly auditEvidence: AuditAndEvidenceStore;
  readonly locks: FileOwnershipLockManager;
  readonly validationRegistry: ValidationProfileRegistry;
  readonly #dataDir: string;
  readonly #redactor: SecretRedactor;
  readonly #storage: GovernanceStorage;
  readonly #auditEvidence: AuditAndEvidenceStore;
  readonly #settings: PermissionSettingsStore;
  readonly #locks: FileOwnershipLockManager;
  readonly #validationRegistry: ValidationProfileRegistry;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();

  constructor(dataDir: string) {
    this.#dataDir = path.resolve(dataDir);
    this.#redactor = new SecretRedactor();
    this.#storage = new GovernanceStorage(path.join(this.#dataDir, 'governance.db'));
    this.#auditEvidence = new AuditAndEvidenceStore(this.#dataDir, this.#redactor);
    this.#settings = new PermissionSettingsStore(this.#dataDir, this.#auditEvidence);
    this.#locks = new FileOwnershipLockManager(this.#storage, undefined, this.#auditEvidence);
    this.#validationRegistry = new ValidationProfileRegistry(this.#redactor, this.#auditEvidence);

    this.dataDir = this.#dataDir;
    this.redactor = this.#redactor;
    this.storage = this.#storage;
    this.auditEvidence = this.#auditEvidence;
    this.locks = this.#locks;
    this.validationRegistry = this.#validationRegistry;
    Object.freeze(this);
  }

  reconcileOnStartup() {
    return this.#storage.reconcileInterruptedOnStartup();
  }

  readSettings(): GlobalSettings {
    return this.#settings.read();
  }

  setGlobalDefaultPermissionMode(mode: PermissionMode): GlobalSettings {
    return this.#settings.setGlobalDefaultPermissionMode(mode);
  }

  setOwnerPermissionCeiling(
    mode: PermissionMode,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    return this.#settings.setOwnerPermissionCeiling(mode, authToken, options);
  }

  setKillSwitch(
    active: boolean,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    return this.#settings.setKillSwitch(active, authToken, options);
  }

  resetSessionToGlobalDefault(
    sessionId: string,
  ): { permissionMode: PermissionMode; permissionModeSource: PermissionModeSource } {
    return resetSessionPermissionToGlobalDefault(this.#storage, this.#settings, sessionId);
  }

  /**
   * Host-bound policy evaluation: always reads Owner Permission Ceiling and Kill Switch
   * strictly from `this.#settings` in `this.#dataDir` (never a public property,
   * caller-supplied store, or caller-supplied ceiling).
   */
  evaluatePermission(
    input: Omit<PolicyEvaluationInput, 'killSwitchActive' | 'ceiling'>,
  ): PolicyEvaluationResult {
    return evaluatePermissionWithSettings(this.#settings, input);
  }

  shutdown(): void {
    this.#approvalChannel.shutdown();
    this.#storage.close();
  }
}

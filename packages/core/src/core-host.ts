import path from 'node:path';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { FileOwnershipLockManager } from './file-ownership-lock.ts';
import { ValidationProfileRegistry, runBoundedValidationProfile, type JobRunResult } from './native/windows-job-runner.ts';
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
 * Narrow, frozen public facades exposed by GovernanceCoreHost (TB-08).
 * Internal service instances remain exclusively in ECMAScript `#private` fields;
 * public consumers receive separate `Object.freeze()` facade objects with no raw
 * database handles, internal maps, or mutable service references.
 */
export type GovernanceStorageFacade = Readonly<
  Pick<
    GovernanceStorage,
    | 'registerWorkspace'
    | 'getWorkspace'
    | 'createSession'
    | 'getSession'
    | 'updateSessionPermissionMode'
    | 'recordCommandStart'
    | 'recordCommandFinish'
    | 'getCommandExecution'
    | 'reconcileInterruptedOnStartup'
  >
>;

export type GovernanceAuditFacade = Readonly<
  Pick<
    AuditAndEvidenceStore,
    'appendAudit' | 'readAuditEvents' | 'verifyAuditChain' | 'writeEvidence' | 'getEvidence'
  >
>;

export type GovernanceLocksFacade = Readonly<
  Pick<FileOwnershipLockManager, 'acquire' | 'release' | 'recoverStaleLock'>
>;

export type GovernanceRedactorFacade = Readonly<
  Pick<SecretRedactor, 'registerSecret' | 'redactString' | 'redactValue'>
>;

export type GovernanceValidationRegistryFacade = Readonly<
  Pick<ValidationProfileRegistry, 'registerApprovedManifest' | 'resolveAndVerify'>
>;

/**
 * Application Core composition root (Component 2).
 * - Phase 0 defaults to DisabledOwnerApprovalChannel (fail-closed) and does NOT
 *   accept caller-injected approval channels in its public constructor (TB-01).
 * - Security-critical trust anchors (`#settings`, `#approvalChannel`, `#storage`,
 *   `#auditEvidence`, `#locks`, `#validationRegistry`, `#redactor`) are stored in
 *   ECMAScript private fields, public service references are frozen narrow facades,
 *   and `this` is frozen (`Object.freeze(this)`) (TB-07 & TB-08).
 */
export class GovernanceCoreHost {
  readonly dataDir: string;
  readonly redactor: GovernanceRedactorFacade;
  readonly storage: GovernanceStorageFacade;
  readonly auditEvidence: GovernanceAuditFacade;
  readonly locks: GovernanceLocksFacade;
  readonly validationRegistry: GovernanceValidationRegistryFacade;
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
    this.redactor = Object.freeze({
      registerSecret: (secret: string) => this.#redactor.registerSecret(secret),
      redactString: (input: string) => this.#redactor.redactString(input),
      redactValue: <T>(value: T) => this.#redactor.redactValue(value),
    });
    this.storage = Object.freeze({
      registerWorkspace: (ws) => this.#storage.registerWorkspace(ws),
      getWorkspace: (workspaceId) => this.#storage.getWorkspace(workspaceId),
      createSession: (session) => this.#storage.createSession(session),
      getSession: (sessionId) => this.#storage.getSession(sessionId),
      updateSessionPermissionMode: (sessionId, mode, source) =>
        this.#storage.updateSessionPermissionMode(sessionId, mode, source),
      recordCommandStart: (cmd) => this.#storage.recordCommandStart(cmd),
      recordCommandFinish: (params) => this.#storage.recordCommandFinish(params),
      getCommandExecution: (executionId) => this.#storage.getCommandExecution(executionId),
      reconcileInterruptedOnStartup: (livenessProbe) =>
        this.#storage.reconcileInterruptedOnStartup(livenessProbe),
    });
    this.auditEvidence = Object.freeze({
      appendAudit: (event, options) => this.#auditEvidence.appendAudit(event, options),
      readAuditEvents: (options) => this.#auditEvidence.readAuditEvents(options),
      verifyAuditChain: (options) => this.#auditEvidence.verifyAuditChain(options),
      writeEvidence: (record) => this.#auditEvidence.writeEvidence(record),
      getEvidence: (evidenceId) => this.#auditEvidence.getEvidence(evidenceId),
    });
    this.locks = Object.freeze({
      acquire: (params) => this.#locks.acquire(params),
      release: (params) => this.#locks.release(params),
      recoverStaleLock: (params) => this.#locks.recoverStaleLock(params),
    });
    this.validationRegistry = Object.freeze({
      registerApprovedManifest: (manifest, authToken, options) =>
        this.#validationRegistry.registerApprovedManifest(manifest, authToken, options),
      resolveAndVerify: (profileId) => this.#validationRegistry.resolveAndVerify(profileId),
    });
    Object.freeze(this);
  }

  reconcileOnStartup() {
    return this.#storage.reconcileInterruptedOnStartup();
  }

  runValidationProfile(profileId: string): JobRunResult {
    return runBoundedValidationProfile(this.#validationRegistry, profileId);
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

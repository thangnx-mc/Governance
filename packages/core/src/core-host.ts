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
import { trustedApply } from './trusted-invocation.internal.ts';
import type {
  PermissionMode,
  PermissionModeSource,
  PolicyEvaluationInput,
  PolicyEvaluationResult,
} from './types.ts';

/**
 * Narrow, frozen public facades exposed by GovernanceCoreHost (TB-08 / TB-09 / TB-10).
 * Internal service instances remain exclusively in ECMAScript `#private` fields;
 * public consumers receive separate `Object.freeze()` facade objects with no raw
 * database handles, internal maps, caller-controlled liveness probes, or mutable
 * service references. All facade and host methods invoke captured trusted prototype
 * methods via `trustedApply(fn, this.#service, [...])` (zero dynamic prototype dispatch).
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

const redactorMethods = Object.freeze({
  registerSecret: SecretRedactor.prototype.registerSecret,
  redactString: SecretRedactor.prototype.redactString,
  redactValue: SecretRedactor.prototype.redactValue,
});

const storageMethods = Object.freeze({
  registerWorkspace: GovernanceStorage.prototype.registerWorkspace,
  getWorkspace: GovernanceStorage.prototype.getWorkspace,
  createSession: GovernanceStorage.prototype.createSession,
  getSession: GovernanceStorage.prototype.getSession,
  updateSessionPermissionMode: GovernanceStorage.prototype.updateSessionPermissionMode,
  recordCommandStart: GovernanceStorage.prototype.recordCommandStart,
  recordCommandFinish: GovernanceStorage.prototype.recordCommandFinish,
  getCommandExecution: GovernanceStorage.prototype.getCommandExecution,
  reconcileInterruptedOnStartup: GovernanceStorage.prototype.reconcileInterruptedOnStartup,
  close: GovernanceStorage.prototype.close,
});

const auditMethods = Object.freeze({
  appendAudit: AuditAndEvidenceStore.prototype.appendAudit,
  readAuditEvents: AuditAndEvidenceStore.prototype.readAuditEvents,
  verifyAuditChain: AuditAndEvidenceStore.prototype.verifyAuditChain,
  writeEvidence: AuditAndEvidenceStore.prototype.writeEvidence,
  getEvidence: AuditAndEvidenceStore.prototype.getEvidence,
});

const lockMethods = Object.freeze({
  acquire: FileOwnershipLockManager.prototype.acquire,
  release: FileOwnershipLockManager.prototype.release,
  recoverStaleLock: FileOwnershipLockManager.prototype.recoverStaleLock,
});

const settingsMethods = Object.freeze({
  read: PermissionSettingsStore.prototype.read,
  setGlobalDefaultPermissionMode: PermissionSettingsStore.prototype.setGlobalDefaultPermissionMode,
  setOwnerPermissionCeiling: PermissionSettingsStore.prototype.setOwnerPermissionCeiling,
  setKillSwitch: PermissionSettingsStore.prototype.setKillSwitch,
});

const validationRegistryMethods = Object.freeze({
  registerApprovedManifest: ValidationProfileRegistry.prototype.registerApprovedManifest,
  resolveAndVerify: ValidationProfileRegistry.prototype.resolveAndVerify,
});

const approvalChannelMethods = Object.freeze({
  shutdown: DisabledOwnerApprovalChannel.prototype.shutdown,
});

/**
 * Application Core composition root (Component 2).
 * - Phase 0 defaults to DisabledOwnerApprovalChannel (fail-closed) and does NOT
 *   accept caller-injected approval channels in its public constructor (TB-01).
 * - Security-critical trust anchors (`#settings`, `#approvalChannel`, `#storage`,
 *   `#auditEvidence`, `#locks`, `#validationRegistry`, `#redactor`) are stored in
 *   ECMAScript private fields, public service references are frozen narrow facades,
 *   and `this`, `GovernanceCoreHost.prototype`, and `GovernanceCoreHost` are frozen (TB-07–TB-09).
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
      registerSecret: (secret: string) => trustedApply(redactorMethods.registerSecret, this.#redactor, [secret]),
      redactString: (input: string) => trustedApply(redactorMethods.redactString, this.#redactor, [input]),
      redactValue: <T>(value: T) => trustedApply(redactorMethods.redactValue, this.#redactor, [value]) as T,
    });
    this.storage = Object.freeze({
      registerWorkspace: (ws) => trustedApply(storageMethods.registerWorkspace, this.#storage, [ws]),
      getWorkspace: (workspaceId) => trustedApply(storageMethods.getWorkspace, this.#storage, [workspaceId]),
      createSession: (session) => trustedApply(storageMethods.createSession, this.#storage, [session]),
      getSession: (sessionId) => trustedApply(storageMethods.getSession, this.#storage, [sessionId]),
      updateSessionPermissionMode: (sessionId, mode, source) =>
        trustedApply(storageMethods.updateSessionPermissionMode, this.#storage, [sessionId, mode, source]),
      recordCommandStart: (cmd) => trustedApply(storageMethods.recordCommandStart, this.#storage, [cmd]),
      recordCommandFinish: (params) => trustedApply(storageMethods.recordCommandFinish, this.#storage, [params]),
      getCommandExecution: (executionId) => trustedApply(storageMethods.getCommandExecution, this.#storage, [executionId]),
    });
    this.auditEvidence = Object.freeze({
      appendAudit: (event, options) =>
        trustedApply(auditMethods.appendAudit, this.#auditEvidence, [
          event,
          options ? { timeoutMs: options.timeoutMs, staleAfterMs: options.staleAfterMs } : undefined,
        ]),
      readAuditEvents: (options) =>
        trustedApply(auditMethods.readAuditEvents, this.#auditEvidence, [
          options ? { timeoutMs: options.timeoutMs, staleAfterMs: options.staleAfterMs } : undefined,
        ]),
      verifyAuditChain: (options) =>
        trustedApply(auditMethods.verifyAuditChain, this.#auditEvidence, [
          options ? { timeoutMs: options.timeoutMs, staleAfterMs: options.staleAfterMs } : undefined,
        ]),
      writeEvidence: (record) => trustedApply(auditMethods.writeEvidence, this.#auditEvidence, [record]),
      getEvidence: (evidenceId) => trustedApply(auditMethods.getEvidence, this.#auditEvidence, [evidenceId]),
    });
    this.locks = Object.freeze({
      acquire: (params) => trustedApply(lockMethods.acquire, this.#locks, [params]),
      release: (params) => trustedApply(lockMethods.release, this.#locks, [params]),
      recoverStaleLock: (params) => trustedApply(lockMethods.recoverStaleLock, this.#locks, [params]),
    });
    this.validationRegistry = Object.freeze({
      registerApprovedManifest: (manifest, authToken, options) =>
        trustedApply(validationRegistryMethods.registerApprovedManifest, this.#validationRegistry, [
          manifest,
          authToken,
          options,
        ]),
      resolveAndVerify: (profileId) =>
        trustedApply(validationRegistryMethods.resolveAndVerify, this.#validationRegistry, [profileId]),
    });
    Object.freeze(this);
  }

  reconcileOnStartup() {
    return trustedApply(storageMethods.reconcileInterruptedOnStartup, this.#storage, []);
  }

  runValidationProfile(profileId: string): JobRunResult {
    return runBoundedValidationProfile(this.#validationRegistry, profileId);
  }

  readSettings(): GlobalSettings {
    return trustedApply(settingsMethods.read, this.#settings, []);
  }

  setGlobalDefaultPermissionMode(mode: PermissionMode): GlobalSettings {
    return trustedApply(settingsMethods.setGlobalDefaultPermissionMode, this.#settings, [mode]);
  }

  setOwnerPermissionCeiling(
    mode: PermissionMode,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    return trustedApply(settingsMethods.setOwnerPermissionCeiling, this.#settings, [mode, authToken, options]);
  }

  setKillSwitch(
    active: boolean,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    return trustedApply(settingsMethods.setKillSwitch, this.#settings, [active, authToken, options]);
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
    trustedApply(approvalChannelMethods.shutdown, this.#approvalChannel, []);
    trustedApply(storageMethods.close, this.#storage, []);
  }
}

Object.freeze(GovernanceCoreHost.prototype);
Object.freeze(GovernanceCoreHost);

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.ts';
import { withCrossProcessLockFile } from './atomic-file.internal.ts';
import { AuditAndEvidenceStore } from './audit-evidence.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel, type OwnerAuthorizationToken } from './owner-authority.ts';
import { GovernanceStorage } from './storage.ts';
import { trustedApply, trustedGetPrototypeOf } from './trusted-invocation.internal.ts';
import type {
  ActionCategory,
  PermissionMode,
  PermissionModeSource,
  PolicyEvaluationInput,
  PolicyEvaluationResult,
} from './types.ts';

/**
 * Fail-closed Permission Engine & Two-Level Permission Mode Persistence (Component 16, ODD-04).
 * - Global Default (`AUTO` on first install) lives in settings.json.
 * - Per-Chat Override lives per session in governance.db.
 * - `TURBO` minimizes interruptions for workspace work, but NEVER bypasses security boundaries.
 */

const MODE_RANK: Record<PermissionMode, number> = {
  REVIEW: 0,
  AUTO: 1,
  TURBO: 2,
};

const NEVER_AUTO_IN_TURBO: ReadonlySet<ActionCategory> = new Set([
  'ARBITRARY_SHELL',
  'DESTRUCTIVE_GIT',
  'DEPLOYMENT_OR_PUBLISH',
  'PRODUCTION_CHANGE',
  'SECURITY_POLICY_CHANGE',
  'PRIVILEGE_ESCALATION',
]);

const VALID_CATEGORIES: ReadonlySet<ActionCategory> = new Set([
  'READ_FILE',
  'DOC_MUTATION',
  'VALIDATION_PROFILE',
  'WORKSPACE_SOURCE_EDIT',
  'APPROVED_BUILD_TEST',
  'ARBITRARY_SHELL',
  'DESTRUCTIVE_GIT',
  'DEPLOYMENT_OR_PUBLISH',
  'PRODUCTION_CHANGE',
  'SECURITY_POLICY_CHANGE',
  'PRIVILEGE_ESCALATION',
]);

export function isValidPermissionMode(value: unknown): value is PermissionMode {
  return value === 'REVIEW' || value === 'AUTO' || value === 'TURBO';
}

export interface GlobalSettings {
  globalDefaultPermissionMode: PermissionMode;
  ownerPermissionCeiling: PermissionMode;
  killSwitchActive: boolean;
}

export class PermissionSettingsStore {
  readonly #settingsPath: string;
  readonly #settingsLockPath: string;
  readonly #auditStore: AuditAndEvidenceStore | null;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();

  constructor(dataDir: string, auditStore?: AuditAndEvidenceStore) {
    this.#settingsPath = path.join(dataDir, 'settings.json');
    this.#settingsLockPath = `${this.#settingsPath}.lock`;
    this.#auditStore = auditStore ?? null;
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(this.#settingsPath)) {
      // Conservative fail-closed Owner ceiling ('REVIEW') until Owner explicitly sets ceiling (OD-P0-CEILING-DEFAULT)
      const initial: GlobalSettings = {
        globalDefaultPermissionMode: 'AUTO',
        ownerPermissionCeiling: 'REVIEW',
        killSwitchActive: false,
      };
      writeFileAtomic(this.#settingsPath, JSON.stringify(initial, null, 2));
    }
    Object.freeze(this);
  }

  read(): GlobalSettings {
    const parsed = JSON.parse(fs.readFileSync(this.#settingsPath, 'utf8')) as Partial<GlobalSettings> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !isValidPermissionMode(parsed.globalDefaultPermissionMode) ||
      !isValidPermissionMode(parsed.ownerPermissionCeiling) ||
      typeof parsed.killSwitchActive !== 'boolean'
    ) {
      throw new Error('INVALID_PERMISSION_SETTINGS');
    }
    return {
      globalDefaultPermissionMode: parsed.globalDefaultPermissionMode,
      ownerPermissionCeiling: parsed.ownerPermissionCeiling,
      killSwitchActive: parsed.killSwitchActive,
    };
  }

  setGlobalDefaultPermissionMode(mode: PermissionMode): GlobalSettings {
    if (!isValidPermissionMode(mode)) {
      throw new Error(`INVALID_PERMISSION_MODE: ${String(mode)}`);
    }
    return withCrossProcessLockFile(this.#settingsLockPath, () => {
      const current = trustedApply(readSettingsTrusted, this, []);
      const updated: GlobalSettings = { ...current, globalDefaultPermissionMode: mode };
      writeFileAtomic(this.#settingsPath, JSON.stringify(updated, null, 2));
      return updated;
    });
  }

  setOwnerPermissionCeiling(
    mode: PermissionMode,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    if (!isValidPermissionMode(mode)) {
      throw new Error(`INVALID_PERMISSION_CEILING: ${String(mode)}`);
    }
    const approvalChannel = this.#approvalChannel;
    const targetId = `settings:owner_permission_ceiling:${mode}`;
    let expiresAtMs: number;
    try {
      expiresAtMs = trustedApply(verifyApprovalTrusted, approvalChannel, [
        authToken,
        {
          scope: 'OWNER_CEILING_UPDATE',
          targetId,
          sessionId: options?.sessionId,
          nowMs: options?.nowMs,
        },
      ]);
    } catch (err) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `ceiling_${mode}`,
            actor: 'settings-store',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: err instanceof Error ? err.message : String(err),
            details: { scope: 'OWNER_CEILING_UPDATE', targetId },
          },
        ]);
      }
      throw err;
    }

    return withCrossProcessLockFile(this.#settingsLockPath, () => {
      const current = trustedApply(readSettingsTrusted, this, []);
      const updated: GlobalSettings = { ...current, ownerPermissionCeiling: mode };
      writeFileAtomic(this.#settingsPath, JSON.stringify(updated, null, 2));
      trustedApply(consumeApprovalTrusted, approvalChannel, [authToken.tokenId, expiresAtMs, options?.nowMs]);
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `ceiling_${mode}`,
            actor: 'owner-channel',
            role: 'OWNER',
            eventType: 'OWNER_APPROVAL_GRANTED',
            decision: 'ALLOW',
            outcome: `OWNER_CEILING_UPDATE:${mode}`,
            details: { tokenId: authToken.tokenId, channelId: approvalChannel.channelId },
          },
        ]);
      }
      return updated;
    });
  }

  setKillSwitch(
    active: boolean,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): GlobalSettings {
    if (typeof active !== 'boolean') {
      throw new Error('INVALID_KILL_SWITCH_VALUE');
    }
    const approvalChannel = this.#approvalChannel;
    const targetId = `settings:kill_switch:${active ? 'ACTIVATE' : 'REVOKE'}`;
    let expiresAtMs: number;
    try {
      expiresAtMs = trustedApply(verifyApprovalTrusted, approvalChannel, [
        authToken,
        {
          scope: 'KILL_SWITCH_UPDATE',
          targetId,
          sessionId: options?.sessionId,
          nowMs: options?.nowMs,
        },
      ]);
    } catch (err) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `kill_switch_${String(active)}`,
            actor: 'settings-store',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: err instanceof Error ? err.message : String(err),
            details: { scope: 'KILL_SWITCH_UPDATE', targetId },
          },
        ]);
      }
      throw err;
    }

    return withCrossProcessLockFile(this.#settingsLockPath, () => {
      const current = trustedApply(readSettingsTrusted, this, []);
      const updated: GlobalSettings = { ...current, killSwitchActive: active };
      writeFileAtomic(this.#settingsPath, JSON.stringify(updated, null, 2));
      trustedApply(consumeApprovalTrusted, approvalChannel, [authToken.tokenId, expiresAtMs, options?.nowMs]);
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `kill_switch_${String(active)}`,
            actor: 'owner-channel',
            role: 'OWNER',
            eventType: 'OWNER_APPROVAL_GRANTED',
            decision: 'ALLOW',
            outcome: `KILL_SWITCH_UPDATE:${String(active)}`,
            details: { tokenId: authToken.tokenId, channelId: approvalChannel.channelId },
          },
        ]);
      }
      return updated;
    });
  }
}

const readSettingsTrusted = PermissionSettingsStore.prototype.read;
const updateSessionPermissionModeTrusted = GovernanceStorage.prototype.updateSessionPermissionMode;
const appendAuditTrusted = AuditAndEvidenceStore.prototype.appendAudit;
const verifyApprovalTrusted = DisabledOwnerApprovalChannel.prototype.verify;
const consumeApprovalTrusted = DisabledOwnerApprovalChannel.prototype.consume;

Object.freeze(PermissionSettingsStore.prototype);
Object.freeze(PermissionSettingsStore);

export function resolveEffectiveMode(requested: PermissionMode, ceiling?: PermissionMode): PermissionMode {
  if (!ceiling) return requested;
  return MODE_RANK[requested] <= MODE_RANK[ceiling] ? requested : ceiling;
}

function evaluatePermission(input: PolicyEvaluationInput): PolicyEvaluationResult {
  if (!input || !input.action || !input.action.trim()) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: 'Action must be non-empty' };
  }
  if (!VALID_CATEGORIES.has(input.category)) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: `Unknown action category: ${String(input.category)}` };
  }
  if (!isValidPermissionMode(input.mode)) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: `Invalid permission mode: ${String(input.mode)}` };
  }
  if (!isValidPermissionMode(input.ceiling)) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: `Invalid or missing permission ceiling: ${String(input.ceiling)}` };
  }
  if (input.killSwitchActive !== undefined && typeof input.killSwitchActive !== 'boolean') {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: 'Invalid killSwitchActive value' };
  }
  if (input.killSwitchActive) {
    return { decision: 'DENY', matchedRuleId: 'KILL_SWITCH', reason: 'Owner Kill Switch is active' };
  }

  const rules = input.rules ?? [];

  // 1. Immutable DENY rules always win regardless of mode or ceiling
  for (const r of rules) {
    if (r.immutable && r.effect === 'DENY' && r.actionPattern === input.action) {
      return { decision: 'DENY', matchedRuleId: r.ruleId, reason: r.reason ?? 'Immutable DENY rule' };
    }
  }

  // 2. Explicit DENY rules win before boundary ASK prompts
  for (const r of rules) {
    if (r.effect === 'DENY' && r.actionPattern === input.action) {
      return { decision: 'DENY', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit DENY rule' };
    }
  }

  // 3. Hard security boundaries that Turbo can NEVER bypass
  if (NEVER_AUTO_IN_TURBO.has(input.category)) {
    if (input.category === 'PRIVILEGE_ESCALATION' || input.category === 'SECURITY_POLICY_CHANGE') {
      return { decision: 'DENY', matchedRuleId: 'BOUNDARY_DENY', reason: `${input.category} denied by security boundary` };
    }
    return {
      decision: 'ASK',
      matchedRuleId: 'BOUNDARY_ASK',
      reason: `${input.category} requires explicit Owner approval (never implicitly authorized by Turbo)`,
    };
  }

  // 4. Explicit ASK rules
  for (const r of rules) {
    if (r.effect === 'ASK' && r.actionPattern === input.action) {
      return { decision: 'ASK', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit ASK rule' };
    }
  }

  // 5. Hard Owner Permission Ceiling (explicit ALLOW must NEVER bypass ceiling)
  const effectiveMode = resolveEffectiveMode(input.mode, input.ceiling);
  if (
    input.ceiling === 'REVIEW' &&
    (input.category === 'WORKSPACE_SOURCE_EDIT' || input.category === 'APPROVED_BUILD_TEST')
  ) {
    return {
      decision: 'ASK',
      matchedRuleId: 'OWNER_CEILING_REVIEW_ENFORCED',
      reason: 'Owner Permission Ceiling (REVIEW) requires confirmation and cannot be bypassed by ALLOW rules',
    };
  }

  // 6. Explicit ALLOW rules (bounded by ceiling above)
  for (const r of rules) {
    if (r.effect === 'ALLOW' && r.actionPattern === input.action) {
      return { decision: 'ALLOW', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit ALLOW rule' };
    }
  }

  // 7. Mode-based evaluation for bounded categories
  if (input.category === 'READ_FILE' || input.category === 'DOC_MUTATION' || input.category === 'VALIDATION_PROFILE') {
    return { decision: 'ALLOW', matchedRuleId: null, reason: `${input.category} policy-auto-approved` };
  }

  if (input.category === 'WORKSPACE_SOURCE_EDIT' || input.category === 'APPROVED_BUILD_TEST') {
    if (effectiveMode === 'REVIEW') {
      return { decision: 'ASK', matchedRuleId: null, reason: 'REVIEW mode requires confirmation' };
    }
    if (effectiveMode === 'AUTO' || effectiveMode === 'TURBO') {
      return { decision: 'ALLOW', matchedRuleId: null, reason: `${effectiveMode} mode permits workspace action` };
    }
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: 'Invalid effective permission mode' };
  }

  // 8. Fail-closed default DENY for unknown actions/categories
  return { decision: 'DENY', matchedRuleId: null, reason: 'Fail-closed default DENY' };
}

export function evaluatePermissionWithSettings(
  settingsStore: PermissionSettingsStore,
  input: Omit<PolicyEvaluationInput, 'killSwitchActive' | 'ceiling'>,
): PolicyEvaluationResult {
  if (
    !(settingsStore instanceof PermissionSettingsStore) ||
    trustedGetPrototypeOf(settingsStore) !== PermissionSettingsStore.prototype
  ) {
    return {
      decision: 'DENY',
      matchedRuleId: 'INVALID_SETTINGS_STORE_FAIL_CLOSED',
      reason: 'PermissionSettingsStore instance required; failing closed',
    };
  }
  let settings: GlobalSettings;
  try {
    settings = trustedApply(readSettingsTrusted, settingsStore, []);
  } catch {
    return {
      decision: 'DENY',
      matchedRuleId: 'SETTINGS_UNAVAILABLE_FAIL_CLOSED',
      reason: 'Permission settings unavailable or corrupted; failing closed',
    };
  }
  return evaluatePermission({
    ...input,
    ceiling: settings.ownerPermissionCeiling,
    killSwitchActive: settings.killSwitchActive,
  });
}

export function resetSessionToGlobalDefault(
  storage: GovernanceStorage,
  settingsStore: PermissionSettingsStore,
  sessionId: string,
): { permissionMode: PermissionMode; permissionModeSource: PermissionModeSource } {
  if (
    !(settingsStore instanceof PermissionSettingsStore) ||
    trustedGetPrototypeOf(settingsStore) !== PermissionSettingsStore.prototype
  ) {
    throw new Error('INVALID_SETTINGS_STORE_FAIL_CLOSED');
  }
  if (!(storage instanceof GovernanceStorage) || trustedGetPrototypeOf(storage) !== GovernanceStorage.prototype) {
    throw new Error('INVALID_STORAGE_INSTANCE');
  }
  const globalMode = trustedApply(readSettingsTrusted, settingsStore, []).globalDefaultPermissionMode;
  trustedApply(updateSessionPermissionModeTrusted, storage, [sessionId, globalMode, 'INHERITED_DEFAULT']);
  return { permissionMode: globalMode, permissionModeSource: 'INHERITED_DEFAULT' };
}

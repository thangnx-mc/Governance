import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.ts';
import type { GovernanceStorage } from './storage.ts';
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

export function isValidPermissionMode(value: unknown): value is PermissionMode {
  return value === 'REVIEW' || value === 'AUTO' || value === 'TURBO';
}

export interface GlobalSettings {
  globalDefaultPermissionMode: PermissionMode;
  killSwitchActive: boolean;
}

export class PermissionSettingsStore {
  private readonly settingsPath: string;

  constructor(dataDir: string) {
    this.settingsPath = path.join(dataDir, 'settings.json');
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(this.settingsPath)) {
      const initial: GlobalSettings = {
        globalDefaultPermissionMode: 'AUTO',
        killSwitchActive: false,
      };
      writeFileAtomic(this.settingsPath, JSON.stringify(initial, null, 2));
    }
  }

  read(): GlobalSettings {
    const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<GlobalSettings> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !isValidPermissionMode(parsed.globalDefaultPermissionMode) ||
      typeof parsed.killSwitchActive !== 'boolean'
    ) {
      throw new Error('INVALID_PERMISSION_SETTINGS');
    }
    return {
      globalDefaultPermissionMode: parsed.globalDefaultPermissionMode,
      killSwitchActive: parsed.killSwitchActive,
    };
  }

  setGlobalDefaultPermissionMode(mode: PermissionMode): GlobalSettings {
    if (!isValidPermissionMode(mode)) {
      throw new Error(`INVALID_PERMISSION_MODE: ${String(mode)}`);
    }
    const current = this.read();
    const updated: GlobalSettings = { ...current, globalDefaultPermissionMode: mode };
    writeFileAtomic(this.settingsPath, JSON.stringify(updated, null, 2));
    return updated;
  }

  setKillSwitch(active: boolean): GlobalSettings {
    const current = this.read();
    const updated: GlobalSettings = { ...current, killSwitchActive: active };
    writeFileAtomic(this.settingsPath, JSON.stringify(updated, null, 2));
    return updated;
  }
}

export function resolveEffectiveMode(requested: PermissionMode, ceiling?: PermissionMode): PermissionMode {
  if (!ceiling) return requested;
  return MODE_RANK[requested] <= MODE_RANK[ceiling] ? requested : ceiling;
}

export function evaluatePermission(input: PolicyEvaluationInput): PolicyEvaluationResult {
  if (!input.action || !input.action.trim()) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: 'Action must be non-empty' };
  }
  if (!isValidPermissionMode(input.mode)) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: `Invalid permission mode: ${String(input.mode)}` };
  }
  if (input.ceiling !== undefined && !isValidPermissionMode(input.ceiling)) {
    return { decision: 'DENY', matchedRuleId: 'INVALID_POLICY_INPUT', reason: `Invalid permission ceiling: ${String(input.ceiling)}` };
  }
  if (input.killSwitchActive) {
    return { decision: 'DENY', matchedRuleId: 'KILL_SWITCH', reason: 'Owner Kill Switch is active' };
  }

  const rules = input.rules ?? [];

  // 1. Immutable DENY rules always win regardless of mode
  for (const r of rules) {
    if (r.immutable && r.effect === 'DENY' && r.actionPattern === input.action) {
      return { decision: 'DENY', matchedRuleId: r.ruleId, reason: r.reason ?? 'Immutable DENY rule' };
    }
  }

  // 2. Hard security boundaries that Turbo can NEVER bypass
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

  // 3. Explicit non-immutable DENY / ASK / ALLOW rules
  for (const r of rules) {
    if (r.effect === 'DENY' && r.actionPattern === input.action) {
      return { decision: 'DENY', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit DENY rule' };
    }
  }
  for (const r of rules) {
    if (r.effect === 'ASK' && r.actionPattern === input.action) {
      return { decision: 'ASK', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit ASK rule' };
    }
  }
  for (const r of rules) {
    if (r.effect === 'ALLOW' && r.actionPattern === input.action) {
      return { decision: 'ALLOW', matchedRuleId: r.ruleId, reason: r.reason ?? 'Explicit ALLOW rule' };
    }
  }

  const effectiveMode = resolveEffectiveMode(input.mode, input.ceiling);

  // 4. Mode-based evaluation for bounded categories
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

  // 5. Fail-closed default DENY for unknown actions/categories
  return { decision: 'DENY', matchedRuleId: null, reason: 'Fail-closed default DENY' };
}

export function resetSessionToGlobalDefault(
  storage: GovernanceStorage,
  settingsStore: PermissionSettingsStore,
  sessionId: string,
): { permissionMode: PermissionMode; permissionModeSource: PermissionModeSource } {
  const globalMode = settingsStore.read().globalDefaultPermissionMode;
  storage.updateSessionPermissionMode(sessionId, globalMode, 'INHERITED_DEFAULT');
  return { permissionMode: globalMode, permissionModeSource: 'INHERITED_DEFAULT' };
}

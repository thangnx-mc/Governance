import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuditAndEvidenceStore,
  buildSanitizedChildEnv,
  resolveConfinedPath,
  resolveSystemExecutable,
  SecretRedactor,
  withSafeChildEnv,
  writeFileAtomic,
} from '@governance/core';
import type {
  GatewayExecutionResponse,
  GatewayRequestAction,
  GatewayStatusResponse,
  PendingApprovalSummary,
} from '../shared/ipc-schema.ts';
import type { DesktopStore } from './desktop-store.ts';

export type GatewayActor = 'RENDERER_IPC' | 'MODEL' | 'EXECUTOR' | 'USER';
export type GatewayInternalAction = GatewayRequestAction & {
  readonly actor: GatewayActor;
  readonly worktreeRoot?: string;
};

interface PendingApprovalRecord {
  readonly approvalId: string;
  readonly actionHash: string;
  readonly action: GatewayInternalAction;
  readonly resolvedExecutable: string | null;
  readonly confinedCwd: string | null;
  readonly summary: string;
  readonly detail: string;
  readonly expiresAtMs: number;
  readonly expiresAtUtc: string;
  consumed: boolean;
  cancelledByKillSwitch: boolean;
}

interface ActiveProcessEntry {
  readonly pid: number;
  readonly child: ChildProcess;
  terminatedByKillSwitch: boolean;
}

const DEFAULT_APPROVAL_TTL_MS = 60_000;
const MAX_OUTPUT_BYTES = 128 * 1024;
const SAFE_PATH_ENV = ['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];

const ALWAYS_ASK_EXTENSIONS = new Set([
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.mjs',
  '.cjs',
  '.wsf',
  '.wsh',
  '.sh',
]);

const ALWAYS_ASK_BASENAMES = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ash',
  'wsl',
  'node',
  'deno',
  'bun',
  'python',
  'python3',
  'py',
  'perl',
  'ruby',
  'php',
  'lua',
  'cscript',
  'wscript',
  'mshta',
  'rundll32',
  'regsvr32',
  'certutil',
  'bitsadmin',
  'curl',
  'wget',
]);

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinDir(dirCanonical: string, targetCanonical: string): boolean {
  const dirKey = normalizePathKey(dirCanonical);
  const targetKey = normalizePathKey(targetCanonical);
  if (targetKey === dirKey) return true;
  const prefix = dirKey.endsWith(path.sep) ? dirKey : dirKey + path.sep;
  return targetKey.startsWith(prefix);
}

function normalizeRelPathForRule(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
}

function matchesNormalizedPathRule(normRelPath: string, rules: readonly string[]): string | null {
  const baseName = normRelPath.split('/').pop() ?? normRelPath;
  for (const rawRule of rules) {
    const normRule = normalizeRelPathForRule(rawRule.trim());
    if (!normRule) continue;
    if (normRelPath === normRule || normRelPath.startsWith(`${normRule}/`)) {
      return rawRule;
    }
    if (!normRule.includes('/') && baseName === normRule) {
      return rawRule;
    }
  }
  return null;
}

function isAlwaysAskExecutable(resolvedExe: string): boolean {
  const ext = path.extname(resolvedExe).toLowerCase();
  if (ALWAYS_ASK_EXTENSIONS.has(ext)) {
    return true;
  }
  const baseNoExt = path.basename(resolvedExe, ext).toLowerCase();
  return ALWAYS_ASK_BASENAMES.has(baseNoExt);
}

function resolveExecutableFromSystemPath(
  executable: string,
  projectRootCanonical: string,
): { resolved: string | null; reason?: string; insideProjectRoot?: boolean } {
  const trimmed = executable.trim();
  if (!trimmed) {
    return { resolved: null, reason: 'EMPTY_EXECUTABLE' };
  }

  // Reject relative paths (e.g. ./foo, dir/foo, ../foo): never resolve from cwd or project root.
  if (!path.isAbsolute(trimmed) && (trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.'))) {
    return { resolved: null, reason: 'RELATIVE_EXECUTABLE_BLOCKED' };
  }

  if (path.isAbsolute(trimmed)) {
    try {
      const st = fs.lstatSync(trimmed);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { resolved: null, reason: 'EXECUTABLE_NOT_REGULAR_FILE' };
      }
      const real = fs.realpathSync(trimmed);
      const insideProjectRoot = isWithinDir(projectRootCanonical, real);
      return { resolved: real, insideProjectRoot };
    } catch {
      return { resolved: null, reason: 'EXECUTABLE_NOT_FOUND' };
    }
  }

  // Bare command name: search ONLY system PATH directories, explicitly skipping cwd/projectRoot.
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const pathExts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  const hasExt = path.extname(trimmed).length > 0;
  const candidateNames = hasExt ? [trimmed] : pathExts.map((ext) => `${trimmed}${ext}`);

  for (const dir of pathDirs) {
    if (dir === '.' || dir === '..') continue;
    let realDir: string;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (isWithinDir(projectRootCanonical, realDir)) {
      continue;
    }
    for (const name of candidateNames) {
      const full = path.join(realDir, name);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const realExe = fs.realpathSync(full);
        if (isWithinDir(projectRootCanonical, realExe)) continue;
        return { resolved: realExe, insideProjectRoot: false };
      } catch {
        continue;
      }
    }
  }

  return { resolved: null, reason: 'EXECUTABLE_NOT_FOUND' };
}

function parseAllowRuleTokens(rawRule: string): string[] | null {
  const trimmed = rawRule.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === 'string')) {
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return trimmed.split(/\s+/).filter(Boolean);
}

function matchesCommandAllowRule(
  resolvedExe: string,
  args: readonly string[],
  allowRules: readonly string[],
  projectRootCanonical: string,
): boolean {
  if (isAlwaysAskExecutable(resolvedExe)) {
    return false;
  }
  const exeKey = normalizePathKey(resolvedExe);

  for (const rawRule of allowRules) {
    const tokens = parseAllowRuleTokens(rawRule);
    if (!tokens || tokens.length === 0) continue;
    const ruleExeRes = resolveExecutableFromSystemPath(tokens[0]!, projectRootCanonical);
    if (!ruleExeRes.resolved || ruleExeRes.insideProjectRoot || isAlwaysAskExecutable(ruleExeRes.resolved)) {
      continue;
    }
    if (normalizePathKey(ruleExeRes.resolved) !== exeKey) {
      continue;
    }
    const ruleArgs = tokens.slice(1);
    if (ruleArgs.length !== args.length) {
      continue;
    }
    if (ruleArgs.every((tok, idx) => tok === args[idx])) {
      return true;
    }
  }
  return false;
}

function stripWinExeExt(name: string): string {
  return name.replace(/\.(?:exe|cmd|bat|com)$/i, '');
}

function matchesOrderedTokenSubsequence(args: readonly string[], ruleArgs: readonly string[]): boolean {
  if (ruleArgs.length === 0) return true;
  let rIdx = 0;
  for (const arg of args) {
    if (arg.toLowerCase() === ruleArgs[rIdx]!.toLowerCase()) {
      rIdx++;
      if (rIdx === ruleArgs.length) {
        return true;
      }
    }
  }
  return false;
}

function matchesCommandPolicyRule(
  resolvedExe: string | null,
  rawExecutable: string,
  args: readonly string[],
  rules: readonly string[],
  options: { allowSingleTokenArgSubstring?: boolean } = {},
): string | null {
  const candidates = new Set<string>();
  if (resolvedExe) {
    candidates.add(stripWinExeExt(resolvedExe).toLowerCase());
    candidates.add(stripWinExeExt(path.basename(resolvedExe)).toLowerCase());
  }
  candidates.add(stripWinExeExt(rawExecutable).toLowerCase());
  candidates.add(stripWinExeExt(path.basename(rawExecutable)).toLowerCase());

  for (const rawRule of rules) {
    const tokens = parseAllowRuleTokens(rawRule);
    if (!tokens || tokens.length === 0) continue;
    const ruleExeNorm = stripWinExeExt(tokens[0]!).toLowerCase();
    const ruleExeBaseNorm = stripWinExeExt(path.basename(tokens[0]!)).toLowerCase();
    if (candidates.has(ruleExeNorm) || candidates.has(ruleExeBaseNorm)) {
      const ruleArgs = tokens.slice(1);
      if (matchesOrderedTokenSubsequence(args, ruleArgs)) {
        return rawRule;
      }
    }
    if (
      options.allowSingleTokenArgSubstring &&
      tokens.length === 1 &&
      args.some((a) => a.toLowerCase().includes(ruleExeNorm))
    ) {
      return rawRule;
    }
  }
  return null;
}

function buildLineDiff(oldText: string, newText: string): string {
  const oldLines = oldText === '' ? [] : oldText.split(/\r?\n/);
  const newLines = newText === '' ? [] : newText.split(/\r?\n/);
  const out: string[] = [];
  for (const line of oldLines) {
    out.push(`-${line}`);
  }
  for (const line of newLines) {
    out.push(`+${line}`);
  }
  return out.join('\n');
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcessTreeWindows(pid: number, child: ChildProcess): void {
  if (process.platform === 'win32') {
    try {
      execFileSync(resolveSystemExecutable('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        env: withSafeChildEnv(process.env),
      });
    } catch {
      // Fallback below
    }
  }
  if (isPidAlive(pid)) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

/**
 * Single Execution Gateway choke point for desktop file writes and command executions (T40/T40R).
 */
export class ExecutionGateway {
  readonly #store: DesktopStore;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor = new SecretRedactor();
  readonly #pendingApprovals = new Map<string, PendingApprovalRecord>();
  readonly #activeProcesses = new Map<string, ActiveProcessEntry>();
  readonly #killSwitchListeners = new Set<() => void>();
  readonly #onKillSwitchActivated?: () => string[];
  #killSwitchActive = false;

  constructor(store: DesktopStore, options?: { onKillSwitchActivated?: () => string[] }) {
    this.#store = store;
    this.#audit = new AuditAndEvidenceStore(store.dataDir, this.#redactor);
    this.#onKillSwitchActivated = options?.onKillSwitchActivated;
  }

  onKillSwitch(listener: () => void): () => void {
    this.#killSwitchListeners.add(listener);
    return () => {
      this.#killSwitchListeners.delete(listener);
    };
  }

  getStatus(): GatewayStatusResponse {
    const activePids: number[] = [];
    for (const entry of this.#activeProcesses.values()) {
      if (isPidAlive(entry.pid)) {
        activePids.push(entry.pid);
      }
    }
    let pendingCount = 0;
    const now = Date.now();
    for (const p of this.#pendingApprovals.values()) {
      if (!p.consumed && p.expiresAtMs >= now) {
        pendingCount++;
      }
    }
    return {
      ok: true,
      killSwitchActive: this.#killSwitchActive,
      activePids,
      pendingApprovalsCount: pendingCount,
    };
  }

  listPendingApprovals(): PendingApprovalSummary[] {
    const now = Date.now();
    const list: PendingApprovalSummary[] = [];
    for (const p of this.#pendingApprovals.values()) {
      if (p.consumed || p.expiresAtMs < now) continue;
      list.push({
        approvalId: p.approvalId,
        actionHash: p.actionHash,
        kind: p.action.kind,
        projectId: p.action.projectId,
        sessionId: p.action.sessionId,
        actor: p.action.actor,
        summary: p.summary,
        detail: p.detail,
        expiresAtUtc: p.expiresAtUtc,
      });
    }
    return list;
  }

  getPendingApproval(approvalId: string): PendingApprovalSummary | null {
    const p = this.#pendingApprovals.get(approvalId);
    if (!p || p.consumed || p.expiresAtMs < Date.now()) {
      return null;
    }
    return {
      approvalId: p.approvalId,
      actionHash: p.actionHash,
      kind: p.action.kind,
      projectId: p.action.projectId,
      sessionId: p.action.sessionId,
      actor: p.action.actor,
      summary: p.summary,
      detail: p.detail,
      expiresAtUtc: p.expiresAtUtc,
    };
  }

  activateKillSwitch(reason: string): GatewayStatusResponse {
    this.#killSwitchActive = true;
    const killedPids: number[] = [];
    for (const [execId, entry] of this.#activeProcesses.entries()) {
      entry.terminatedByKillSwitch = true;
      killProcessTreeWindows(entry.pid, entry.child);
      killedPids.push(entry.pid);
      this.#activeProcesses.delete(execId);
    }

    let cancelledApprovals = 0;
    for (const pending of this.#pendingApprovals.values()) {
      if (!pending.consumed) {
        pending.consumed = true;
        pending.cancelledByKillSwitch = true;
        cancelledApprovals++;
      }
    }

    const stoppedChatSessions = this.#onKillSwitchActivated ? this.#onKillSwitchActivated() : [];
    for (const listener of this.#killSwitchListeners) {
      try {
        listener();
      } catch {
        // Ignore listener error during kill switch broadcast.
      }
    }

    this.#audit.appendAudit({
      correlationId: `kill_${crypto.randomUUID()}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'COMMAND_CANCELLED',
      decision: 'DENY',
      outcome: 'KILL_SWITCH_ACTIVATED',
      details: {
        reason: this.#redactor.redactString(reason),
        killedPids,
        cancelledApprovals,
        stoppedChatSessions,
      },
    });

    return this.getStatus();
  }

  resetKillSwitch(): GatewayStatusResponse {
    this.#killSwitchActive = false;
    this.#audit.appendAudit({
      correlationId: `kill_reset_${crypto.randomUUID()}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'KILL_SWITCH_RESET',
    });
    return this.getStatus();
  }

  closeAll(): void {
    for (const [execId, entry] of this.#activeProcesses.entries()) {
      entry.terminatedByKillSwitch = true;
      killProcessTreeWindows(entry.pid, entry.child);
      this.#activeProcesses.delete(execId);
    }
  }

  #computeActionHash(action: GatewayInternalAction): string {
    const canonical =
      action.kind === 'WRITE_FILE'
        ? {
            kind: action.kind,
            projectId: action.projectId,
            sessionId: action.sessionId,
            relativePath: action.relativePath,
            content: action.content,
            actor: action.actor,
          }
        : {
            kind: action.kind,
            projectId: action.projectId,
            sessionId: action.sessionId,
            executable: action.executable,
            args: action.args ?? [],
            cwdRelative: action.cwdRelative ?? '',
            timeoutMs: action.timeoutMs ?? 30_000,
            actor: action.actor,
          };
    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  #evaluateAndPrepare(action: GatewayInternalAction): {
    decision: 'ALLOW' | 'ASK' | 'DENY';
    code: string;
    reason: string;
    resolvedExecutable: string | null;
    confinedCwd: string | null;
    summary: string;
    detail: string;
  } {
    const fallbackSummary =
      action.kind === 'WRITE_FILE'
        ? this.#redactor.redactString(`WRITE_FILE ${action.relativePath}`)
        : this.#redactor.redactString(`RUN_COMMAND ${action.executable}`);

    if (this.#killSwitchActive) {
      return {
        decision: 'DENY',
        code: 'KILL_SWITCH_ACTIVE',
        reason: 'Execution blocked: Kill Switch is active',
        resolvedExecutable: null,
        confinedCwd: null,
        summary: fallbackSummary,
        detail: fallbackSummary,
      };
    }

    const project = this.#store.getProjectById(action.projectId);
    if (!project) {
      return {
        decision: 'DENY',
        code: 'PROJECT_NOT_FOUND',
        reason: `Project not found: ${action.projectId}`,
        resolvedExecutable: null,
        confinedCwd: null,
        summary: fallbackSummary,
        detail: fallbackSummary,
      };
    }

    // Item 2: sessionId must exist and belong to projectId
    const session = this.#store.getSessionById(action.sessionId);
    if (!session) {
      return {
        decision: 'DENY',
        code: 'SESSION_NOT_FOUND',
        reason: `Session not found: ${action.sessionId}`,
        resolvedExecutable: null,
        confinedCwd: null,
        summary: fallbackSummary,
        detail: fallbackSummary,
      };
    }
    if (session.projectId !== action.projectId) {
      return {
        decision: 'DENY',
        code: 'SESSION_PROJECT_MISMATCH',
        reason: `Session ${action.sessionId} does not belong to project ${action.projectId}`,
        resolvedExecutable: null,
        confinedCwd: null,
        summary: fallbackSummary,
        detail: fallbackSummary,
      };
    }

    let canonicalRoot = fs.realpathSync(project.canonicalPath);
    if (action.worktreeRoot) {
      const worktreesBase = path.resolve(this.#store.dataDir, 'worktrees');
      try {
        const confinedWorktree = resolveConfinedPath(
          path.relative(worktreesBase, action.worktreeRoot),
          { canonicalRootPath: fs.existsSync(worktreesBase) ? fs.realpathSync(worktreesBase) : worktreesBase, mustExist: true },
        );
        canonicalRoot = fs.realpathSync(confinedWorktree);
      } catch (err) {
        return {
          decision: 'DENY',
          code: 'WORKTREE_CONFINEMENT_DENIED',
          reason: err instanceof Error ? err.message : String(err),
          resolvedExecutable: null,
          confinedCwd: null,
          summary: fallbackSummary,
          detail: fallbackSummary,
        };
      }
    }
    const policy = this.#store.getProjectPolicy(action.projectId);
    const effectiveMode = session.permissionMode;

    if (action.kind === 'WRITE_FILE') {
      // Item 3: confine path safely; confinement errors return DENY instead of throwing
      let confinedTarget: string;
      try {
        confinedTarget = resolveConfinedPath(action.relativePath, {
          canonicalRootPath: canonicalRoot,
          mustExist: false,
        });
      } catch (err) {
        return {
          decision: 'DENY',
          code: 'PATH_CONFINEMENT_DENIED',
          reason: err instanceof Error ? err.message : String(err),
          resolvedExecutable: null,
          confinedCwd: null,
          summary: fallbackSummary,
          detail: fallbackSummary,
        };
      }

      const relForward = path.relative(canonicalRoot, confinedTarget).replace(/\\/g, '/');
      const normRel = normalizeRelPathForRule(relForward);
      const existingContent = fs.existsSync(confinedTarget)
        ? fs.readFileSync(confinedTarget, 'utf8')
        : '';
      const diffText = this.#redactor.redactString(buildLineDiff(existingContent, action.content));
      const summary = this.#redactor.redactString(
        `WRITE_FILE ${relForward} (${Buffer.byteLength(action.content, 'utf8')} bytes)`,
      );
      const detail = `Target: ${relForward}\nDiff:\n${diffText}`;

      const matchedDeny = matchesNormalizedPathRule(normRel, policy.denyRules);
      if (matchedDeny) {
        return {
          decision: 'DENY',
          code: 'DENIED_BY_POLICY',
          reason: `Blocked by immutable project deny rule: ${matchedDeny}`,
          resolvedExecutable: null,
          confinedCwd: null,
          summary,
          detail,
        };
      }

      const matchedAsk = matchesNormalizedPathRule(normRel, policy.askRules);
      if (matchedAsk || effectiveMode === 'REVIEW') {
        return {
          decision: 'ASK',
          code: 'APPROVAL_REQUIRED',
          reason: matchedAsk
            ? `Project ask rule requires Owner approval: ${matchedAsk}`
            : 'REVIEW mode requires Owner approval before writing files',
          resolvedExecutable: null,
          confinedCwd: null,
          summary,
          detail,
        };
      }

      return {
        decision: 'ALLOW',
        code: 'ALLOWED_BY_POLICY',
        reason: `Workspace file write allowed in ${effectiveMode} mode`,
        resolvedExecutable: null,
        confinedCwd: null,
        summary,
        detail,
      };
    }

    // RUN_COMMAND
    let confinedCwd = canonicalRoot;
    if (action.cwdRelative && action.cwdRelative.trim().length > 0) {
      try {
        confinedCwd = resolveConfinedPath(action.cwdRelative, {
          canonicalRootPath: canonicalRoot,
          mustExist: true,
        });
      } catch (err) {
        return {
          decision: 'DENY',
          code: 'PATH_CONFINEMENT_DENIED',
          reason: err instanceof Error ? err.message : String(err),
          resolvedExecutable: null,
          confinedCwd: null,
          summary: fallbackSummary,
          detail: fallbackSummary,
        };
      }
    }

    const args = action.args ?? [];
    const exeRes = resolveExecutableFromSystemPath(action.executable, canonicalRoot);
    const resolvedExe = exeRes.resolved;
    const summary = this.#redactor.redactString(
      `RUN_COMMAND ${resolvedExe ?? action.executable} ${args.join(' ')}`.trim(),
    );
    const detail = this.#redactor.redactString(
      `Executable: ${resolvedExe ?? action.executable}\nArgs: ${JSON.stringify(args)}\nCwd: ${confinedCwd}`,
    );

    if (!resolvedExe) {
      return {
        decision: 'DENY',
        code: exeRes.reason ?? 'EXECUTABLE_BLOCKED',
        reason: `Executable rejected (${exeRes.reason ?? 'UNRESOLVED'}): ${action.executable}`,
        resolvedExecutable: null,
        confinedCwd,
        summary,
        detail,
      };
    }

    const matchedDeny = matchesCommandPolicyRule(
      resolvedExe,
      action.executable,
      args,
      policy.denyRules,
      { allowSingleTokenArgSubstring: true },
    );
    if (matchedDeny) {
      return {
        decision: 'DENY',
        code: 'DENIED_BY_POLICY',
        reason: `Blocked by immutable project deny rule: ${matchedDeny}`,
        resolvedExecutable: resolvedExe,
        confinedCwd,
        summary,
        detail,
      };
    }

    const matchedAsk = matchesCommandPolicyRule(
      resolvedExe,
      action.executable,
      args,
      policy.askRules,
      { allowSingleTokenArgSubstring: false },
    );
    if (matchedAsk) {
      return {
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        reason: `Project ask rule requires Owner approval: ${matchedAsk}`,
        resolvedExecutable: resolvedExe,
        confinedCwd,
        summary,
        detail,
      };
    }

    if (
      exeRes.insideProjectRoot ||
      isAlwaysAskExecutable(resolvedExe) ||
      !matchesCommandAllowRule(resolvedExe, args, policy.allowRules, canonicalRoot) ||
      effectiveMode === 'REVIEW'
    ) {
      return {
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        reason: isAlwaysAskExecutable(resolvedExe)
          ? 'Shells, script interpreters, and .bat/.cmd files always require Owner approval'
          : exeRes.insideProjectRoot
            ? 'Project-local executables always require Owner approval'
            : 'Command does not exactly match an approved allowRule (executable + args)',
        resolvedExecutable: resolvedExe,
        confinedCwd,
        summary,
        detail,
      };
    }

    return {
      decision: 'ALLOW',
      code: 'ALLOWED_BY_POLICY',
      reason: `Allowlisted command permitted in ${effectiveMode} mode`,
      resolvedExecutable: resolvedExe,
      confinedCwd,
      summary,
      detail,
    };
  }

  async requestAction(action: GatewayInternalAction): Promise<GatewayExecutionResponse> {
    const correlationId = `gw_${crypto.randomUUID()}`;
    const evalRes = this.#evaluateAndPrepare(action);

    this.#audit.appendAudit({
      correlationId,
      actor: action.actor,
      role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: evalRes.decision,
      outcome: evalRes.code,
      details: {
        kind: action.kind,
        projectId: action.projectId,
        sessionId: action.sessionId,
        summary: evalRes.summary,
      },
    });

    if (evalRes.decision === 'DENY') {
      return {
        ok: false,
        decision: 'DENY',
        code: evalRes.code,
        message: evalRes.reason,
      };
    }

    if (evalRes.decision === 'ASK') {
      const ttlRaw = Number(process.env.GOVERNANCE_APPROVAL_TTL_MS ?? String(DEFAULT_APPROVAL_TTL_MS));
      const ttlMs = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : DEFAULT_APPROVAL_TTL_MS;
      const approvalId = `apr_${crypto.randomUUID()}`;
      const actionHash = this.#computeActionHash(action);
      const expiresAtMs = Date.now() + ttlMs;
      const expiresAtUtc = new Date(expiresAtMs).toISOString();

      this.#pendingApprovals.set(approvalId, {
        approvalId,
        actionHash,
        action,
        resolvedExecutable: evalRes.resolvedExecutable,
        confinedCwd: evalRes.confinedCwd,
        summary: evalRes.summary,
        detail: evalRes.detail,
        expiresAtMs,
        expiresAtUtc,
        consumed: false,
        cancelledByKillSwitch: false,
      });

      this.#audit.appendAudit({
        correlationId,
        actor: action.actor,
        role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
        eventType: 'OWNER_APPROVAL_REQUESTED',
        decision: 'ASK',
        outcome: 'APPROVAL_REQUIRED',
        details: { approvalId, actionHash, expiresAtUtc, summary: evalRes.summary },
      });

      return {
        ok: false,
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        message: evalRes.reason,
        approvalId,
        actionHash,
        expiresAtUtc,
        summary: evalRes.summary,
      };
    }

    return this.#executeAction(action, evalRes.resolvedExecutable, evalRes.confinedCwd, correlationId);
  }

  async decideApproval(input: {
    approvalId: string;
    actionHash: string;
    approved: boolean;
  }): Promise<GatewayExecutionResponse> {
    const correlationId = `apr_dec_${crypto.randomUUID()}`;
    if (this.#killSwitchActive) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'KILL_SWITCH_ACTIVE',
        message: 'Approval rejected: Kill Switch is active',
      };
    }

    const pending = this.#pendingApprovals.get(input.approvalId);
    if (!pending) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_NOT_FOUND',
        message: `Approval request not found: ${input.approvalId}`,
      };
    }

    if (pending.cancelledByKillSwitch) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_CANCELLED_BY_KILL_SWITCH',
        message: `Approval request was cancelled by Kill Switch: ${input.approvalId}`,
      };
    }

    if (pending.consumed) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_ALREADY_CONSUMED',
        message: `Approval request already consumed: ${input.approvalId}`,
      };
    }

    const expectedBuf = Buffer.from(pending.actionHash, 'utf8');
    const actualBuf = Buffer.from(input.actionHash, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_HASH_MISMATCH',
        message: 'Approval actionHash does not match bound action payload',
      };
    }

    if (Date.now() > pending.expiresAtMs) {
      pending.consumed = true;
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_EXPIRED',
        message: `Approval request expired at ${pending.expiresAtUtc}`,
      };
    }

    pending.consumed = true;

    if (!input.approved) {
      this.#audit.appendAudit({
        correlationId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: 'APPROVAL_DENIED_BY_OWNER',
        details: { approvalId: input.approvalId, actionHash: input.actionHash },
      });
      return {
        ok: false,
        decision: 'DENY',
        code: 'APPROVAL_DENIED_BY_OWNER',
        message: 'Owner denied the requested action',
      };
    }

    const recheck = this.#evaluateAndPrepare(pending.action);
    if (recheck.decision === 'DENY') {
      return {
        ok: false,
        decision: 'DENY',
        code: recheck.code,
        message: recheck.reason,
      };
    }

    this.#audit.appendAudit({
      correlationId,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'OWNER_APPROVAL_GRANTED',
      decision: 'ALLOW',
      outcome: 'APPROVAL_GRANTED',
      details: { approvalId: input.approvalId, actionHash: input.actionHash },
    });

    return this.#executeAction(
      pending.action,
      recheck.resolvedExecutable,
      recheck.confinedCwd,
      correlationId,
    );
  }

  async #executeAction(
    action: GatewayInternalAction,
    resolvedExecutable: string | null,
    confinedCwd: string | null,
    correlationId: string,
  ): Promise<GatewayExecutionResponse> {
    if (this.#killSwitchActive) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'KILL_SWITCH_ACTIVE',
        message: 'Execution aborted: Kill Switch is active',
      };
    }

    const project = this.#store.getProjectById(action.projectId);
    if (!project) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'PROJECT_NOT_FOUND',
        message: `Project not found: ${action.projectId}`,
      };
    }
    let canonicalRoot = fs.realpathSync(project.canonicalPath);
    if (action.worktreeRoot) {
      canonicalRoot = fs.realpathSync(action.worktreeRoot);
    }

    if (action.kind === 'WRITE_FILE') {
      let confined: string;
      try {
        confined = resolveConfinedPath(action.relativePath, {
          canonicalRootPath: canonicalRoot,
          mustExist: false,
        });
      } catch (err) {
        return {
          ok: false,
          decision: 'DENY',
          code: 'PATH_CONFINEMENT_DENIED',
          message: err instanceof Error ? err.message : String(err),
        };
      }
      writeFileAtomic(confined, action.content);
      const rel = path.relative(canonicalRoot, confined).replace(/\\/g, '/');
      this.#audit.appendAudit({
        correlationId,
        actor: action.actor,
        role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
        eventType: 'DOC_MUTATION',
        decision: 'ALLOW',
        outcome: 'WRITE_FILE_SUCCESS',
        details: { relativePath: rel, bytes: Buffer.byteLength(action.content, 'utf8') },
      });
      return {
        ok: true,
        decision: 'ALLOW',
        code: 'WRITE_FILE_SUCCESS',
        message: `Wrote ${rel}`,
        relativePath: rel,
      };
    }

    const cwd = confinedCwd ?? canonicalRoot;
    const exeToSpawn = resolvedExecutable;
    if (!exeToSpawn) {
      return {
        ok: false,
        decision: 'DENY',
        code: 'EXECUTABLE_BLOCKED',
        message: `Executable not resolved: ${action.executable}`,
      };
    }

    const timeoutMs = action.timeoutMs ?? 30_000;
    const sanitizedEnv = withSafeChildEnv(buildSanitizedChildEnv(SAFE_PATH_ENV));

    const execId = `exec_${crypto.randomUUID()}`;
    return new Promise<GatewayExecutionResponse>((resolve) => {
      const child = spawn(exeToSpawn, action.args ?? [], {
        cwd,
        env: sanitizedEnv,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const pid = child.pid ?? null;
      let activeEntry: ActiveProcessEntry | null = null;
      if (pid !== null) {
        activeEntry = { pid, child, terminatedByKillSwitch: false };
        this.#activeProcesses.set(execId, activeEntry);
      }

      this.#audit.appendAudit({
        correlationId,
        actor: action.actor,
        role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
        eventType: 'COMMAND_STARTED',
        decision: 'ALLOW',
        outcome: 'COMMAND_STARTED',
        details: { execId, pid, executable: exeToSpawn },
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let totalBytes = 0;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        if (pid !== null) {
          killProcessTreeWindows(pid, child);
        } else {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, timeoutMs);

      const collect = (target: Buffer[], chunk: Buffer) => {
        if (totalBytes < MAX_OUTPUT_BYTES) {
          const remaining = MAX_OUTPUT_BYTES - totalBytes;
          target.push(chunk.subarray(0, remaining));
          totalBytes += Math.min(chunk.length, remaining);
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => collect(outChunks, chunk));
      child.stderr?.on('data', (chunk: Buffer) => collect(errChunks, chunk));

      child.on('error', (err) => {
        clearTimeout(timer);
        this.#activeProcesses.delete(execId);
        resolve({
          ok: false,
          decision: 'ALLOW',
          code: 'COMMAND_SPAWN_ERROR',
          message: this.#redactor.redactString(err.message),
          pid,
          exitCode: null,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.#activeProcesses.delete(execId);
        const stdout = this.#redactor.redactString(Buffer.concat(outChunks).toString('utf8'));
        const stderr = this.#redactor.redactString(Buffer.concat(errChunks).toString('utf8'));
        const killedBySwitch = activeEntry?.terminatedByKillSwitch || this.#killSwitchActive;

        const finalCode = killedBySwitch
          ? 'KILL_SWITCH_TERMINATED'
          : timedOut
            ? 'COMMAND_TIMED_OUT'
            : code === 0
              ? 'COMMAND_SUCCESS'
              : 'COMMAND_FAILED';

        this.#audit.appendAudit({
          correlationId,
          actor: action.actor,
          role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
          eventType: killedBySwitch
            ? 'COMMAND_CANCELLED'
            : timedOut
              ? 'COMMAND_TIMED_OUT'
              : 'COMMAND_FINISHED',
          decision: 'ALLOW',
          outcome: finalCode,
          details: { execId, pid, exitCode: code },
        });

        resolve({
          ok: !killedBySwitch && !timedOut && code === 0,
          decision: 'ALLOW',
          code: finalCode,
          message: killedBySwitch
            ? 'Process terminated by Kill Switch'
            : timedOut
              ? `Process timed out after ${timeoutMs}ms`
              : `Process exited with code ${String(code)}`,
          exitCode: code,
          stdout,
          stderr,
          pid,
        });
      });
    });
  }
}

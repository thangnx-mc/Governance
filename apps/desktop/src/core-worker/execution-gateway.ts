import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuditAndEvidenceStore,
  buildSanitizedChildEnv,
  resolveConfinedPath,
  SecretRedactor,
  writeFileAtomic,
} from '@governance/core';
import type {
  GatewayExecutionResponse,
  GatewayRequestAction,
  GatewayStatusResponse,
  PendingApprovalSummary,
} from '../shared/ipc-schema.ts';
import type { DesktopStore } from './desktop-store.ts';

interface PendingApprovalRecord {
  readonly approvalId: string;
  readonly actionHash: string;
  readonly action: GatewayRequestAction;
  readonly summary: string;
  readonly expiresAtMs: number;
  readonly expiresAtUtc: string;
  consumed: boolean;
}

interface ActiveProcessEntry {
  readonly pid: number;
  readonly child: ChildProcess;
  terminatedByKillSwitch: boolean;
}

const DEFAULT_APPROVAL_TTL_MS = 60_000;
const MAX_OUTPUT_BYTES = 128 * 1024;
const SAFE_PATH_ENV = ['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];

function matchesRule(target: string, rules: readonly string[]): string | null {
  const lowerTarget = target.toLowerCase();
  for (const rawRule of rules) {
    const r = rawRule.trim().toLowerCase();
    if (!r) continue;
    if (lowerTarget === r || lowerTarget.includes(r)) {
      return rawRule;
    }
  }
  return null;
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
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      // Fallback below if already exiting or taskkill fails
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
 * Single Execution Gateway choke point for desktop file writes and command executions (T40).
 * - Enforces Kill Switch (terminates active process trees + blocks subsequent actions fail-closed).
 * - Enforces independent per-project policies + per-session permission modes (`Turbo` NEVER bypasses `Deny`; unknown commands always require approval).
 * - Requires non-forgeable, single-use, expiring, action-hash-bound Owner approval for `ASK` actions.
 */
export class ExecutionGateway {
  readonly #store: DesktopStore;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor = new SecretRedactor();
  readonly #pendingApprovals = new Map<string, PendingApprovalRecord>();
  readonly #activeProcesses = new Map<string, ActiveProcessEntry>();
  #killSwitchActive = false;

  constructor(store: DesktopStore) {
    this.#store = store;
    this.#audit = new AuditAndEvidenceStore(store.dataDir, this.#redactor);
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
        expiresAtUtc: p.expiresAtUtc,
      });
    }
    return list;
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

    this.#audit.appendAudit({
      correlationId: `kill_${crypto.randomUUID()}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'COMMAND_CANCELLED',
      decision: 'DENY',
      outcome: 'KILL_SWITCH_ACTIVATED',
      details: { reason: this.#redactor.redactString(reason), killedPids },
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

  #computeActionHash(action: GatewayRequestAction): string {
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

  #summarizeAction(action: GatewayRequestAction): string {
    if (action.kind === 'WRITE_FILE') {
      return this.#redactor.redactString(
        `WRITE_FILE ${action.relativePath} (${Buffer.byteLength(action.content, 'utf8')} bytes)`,
      );
    }
    return this.#redactor.redactString(
      `RUN_COMMAND ${action.executable} ${(action.args ?? []).join(' ')}`.trim(),
    );
  }

  #evaluatePolicy(action: GatewayRequestAction): {
    decision: 'ALLOW' | 'ASK' | 'DENY';
    code: string;
    reason: string;
  } {
    if (this.#killSwitchActive) {
      return {
        decision: 'DENY',
        code: 'KILL_SWITCH_ACTIVE',
        reason: 'Execution blocked: Kill Switch is active',
      };
    }

    const project = this.#store.getProjectById(action.projectId);
    if (!project) {
      return { decision: 'DENY', code: 'PROJECT_NOT_FOUND', reason: `Project not found: ${action.projectId}` };
    }

    const policy = this.#store.getProjectPolicy(action.projectId);
    const session = this.#store.getSessionById(action.sessionId);
    const effectiveMode = session ? session.permissionMode : policy.permissionMode;

    const targetString =
      action.kind === 'WRITE_FILE'
        ? action.relativePath
        : `${action.executable} ${(action.args ?? []).join(' ')}`.trim();

    // Deny rules are absolute and can NEVER be bypassed even in TURBO mode.
    const matchedDeny = matchesRule(targetString, policy.denyRules);
    if (matchedDeny) {
      return {
        decision: 'DENY',
        code: 'DENIED_BY_POLICY',
        reason: `Blocked by immutable project deny rule: ${matchedDeny}`,
      };
    }

    const matchedAsk = matchesRule(targetString, policy.askRules);
    if (matchedAsk) {
      return {
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        reason: `Project ask rule requires Owner approval: ${matchedAsk}`,
      };
    }

    if (action.kind === 'WRITE_FILE') {
      if (effectiveMode === 'REVIEW') {
        return {
          decision: 'ASK',
          code: 'APPROVAL_REQUIRED',
          reason: 'REVIEW mode requires Owner approval before writing files',
        };
      }
      return {
        decision: 'ALLOW',
        code: 'ALLOWED_BY_POLICY',
        reason: `Workspace file write allowed in ${effectiveMode} mode`,
      };
    }

    // RUN_COMMAND: unknown commands ALWAYS require approval (even in TURBO mode).
    const isAllowlisted = matchesRule(targetString, policy.allowRules) !== null;
    if (!isAllowlisted) {
      return {
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        reason: 'Unknown command is not in project allowRules and requires Owner approval',
      };
    }

    if (effectiveMode === 'REVIEW') {
      return {
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        reason: 'REVIEW mode requires Owner approval before executing commands',
      };
    }

    return {
      decision: 'ALLOW',
      code: 'ALLOWED_BY_POLICY',
      reason: `Allowlisted command permitted in ${effectiveMode} mode`,
    };
  }

  async requestAction(action: GatewayRequestAction): Promise<GatewayExecutionResponse> {
    const correlationId = `gw_${crypto.randomUUID()}`;
    const evalRes = this.#evaluatePolicy(action);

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
        summary: this.#summarizeAction(action),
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
      const summary = this.#summarizeAction(action);

      this.#pendingApprovals.set(approvalId, {
        approvalId,
        actionHash,
        action,
        summary,
        expiresAtMs,
        expiresAtUtc,
        consumed: false,
      });

      this.#audit.appendAudit({
        correlationId,
        actor: action.actor,
        role: action.actor === 'MODEL' ? 'EXECUTOR' : 'OWNER',
        eventType: 'OWNER_APPROVAL_REQUESTED',
        decision: 'ASK',
        outcome: 'APPROVAL_REQUIRED',
        details: { approvalId, actionHash, expiresAtUtc, summary },
      });

      return {
        ok: false,
        decision: 'ASK',
        code: 'APPROVAL_REQUIRED',
        message: evalRes.reason,
        approvalId,
        actionHash,
        expiresAtUtc,
        summary,
      };
    }

    return this.#executeAction(action, correlationId);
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

    // Consume atomically BEFORE executing (single-use guarantee)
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

    // Re-check deny rules in case policy changed while waiting for approval
    const recheck = this.#evaluatePolicy(pending.action);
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

    return this.#executeAction(pending.action, correlationId);
  }

  async #executeAction(
    action: GatewayRequestAction,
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
    const canonicalRoot = fs.realpathSync(project.canonicalPath);

    if (action.kind === 'WRITE_FILE') {
      const confined = resolveConfinedPath(action.relativePath, {
        canonicalRootPath: canonicalRoot,
        mustExist: false,
      });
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

    // RUN_COMMAND
    const cwd = action.cwdRelative?.trim()
      ? resolveConfinedPath(action.cwdRelative, { canonicalRootPath: canonicalRoot, mustExist: true })
      : canonicalRoot;
    const timeoutMs = action.timeoutMs ?? 30_000;
    const sanitizedEnv = buildSanitizedChildEnv(SAFE_PATH_ENV);

    const execId = `exec_${crypto.randomUUID()}`;
    return new Promise<GatewayExecutionResponse>((resolve) => {
      const child = spawn(action.executable, action.args ?? [], {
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
        details: { execId, pid, executable: action.executable },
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

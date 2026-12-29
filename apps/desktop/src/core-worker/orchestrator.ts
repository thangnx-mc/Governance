import crypto from 'node:crypto';
import { AuditAndEvidenceStore, SecretRedactor } from '@governance/core';
import type { IProviderAdapter } from '@governance/providers';
import type { DesktopStore } from './desktop-store.ts';
import type { ExecutionGateway } from './execution-gateway.ts';
import { ExecutorLoop, type ExecutionReport } from './executor-loop.ts';
import type { PendingMergeReview, WorktreeIsolationManager } from './worktree-isolation.ts';

export interface OrchestratorTaskSpec {
  readonly taskId: string;
  readonly goal: string;
  readonly adapter: IProviderAdapter;
  readonly modelId?: string;
  readonly maxIterations?: number;
  readonly maxDurationMs?: number;
}

export interface OrchestratorPendingApproval {
  readonly taskId: string;
  readonly sessionId: string;
  readonly approvalId: string;
  readonly actionHash: string;
  readonly requiresOwnerApproval: true;
}

export interface OrchestratorSummary {
  readonly planId: string;
  readonly projectId: string;
  readonly status: 'COMPLETED_PENDING_OWNER_MERGE' | 'WAITING_OWNER_APPROVAL' | 'BLOCKED' | 'PARTIAL';
  readonly reports: readonly ExecutionReport[];
  readonly pendingMerges: readonly PendingMergeReview[];
  readonly pendingApprovals: readonly OrchestratorPendingApproval[];
  readonly blockedTaskIds: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly orchestratorEvidenceId: string;
}

/**
 * Orchestrator (T44):
 * - Plans and delegates parallel Executor tasks into isolated Git worktrees.
 * - Evaluates ExecutionReports and prepares merge reviews.
 * - NEVER self-approves ExecutionGateway actions or Owner worktree merges.
 */
export class Orchestrator {
  readonly #store: DesktopStore;
  readonly #executor: ExecutorLoop;
  readonly #worktrees: WorktreeIsolationManager;
  readonly #audit: AuditAndEvidenceStore;

  constructor(deps: {
    store: DesktopStore;
    gateway: ExecutionGateway;
    worktrees: WorktreeIsolationManager;
    audit?: AuditAndEvidenceStore;
    redactor?: SecretRedactor;
  }) {
    this.#store = deps.store;
    this.#worktrees = deps.worktrees;
    const redactor = deps.redactor ?? new SecretRedactor();
    this.#audit = deps.audit ?? new AuditAndEvidenceStore(deps.store.dataDir, redactor);
    this.#executor = new ExecutorLoop({
      store: deps.store,
      gateway: deps.gateway,
      audit: this.#audit,
      redactor,
    });
  }

  async runDelegatedPlan(input: {
    projectId: string;
    projectRoot: string;
    parentSessionId: string;
    assignments: readonly OrchestratorTaskSpec[];
    signal?: AbortSignal;
  }): Promise<OrchestratorSummary> {
    const planId = `plan_${crypto.randomUUID()}`;

    const runs = input.assignments.map(async (spec) => {
      const childSession = this.#store.createNestedSession({
        parentSessionId: input.parentSessionId,
        title: `Exec ${spec.taskId}`,
        role: 'EXECUTOR',
      });
      const wt = this.#worktrees.createWorktree({
        projectId: input.projectId,
        projectRoot: input.projectRoot,
        executorId: spec.taskId,
        sessionId: childSession.sessionId,
      });

      const report = await this.#executor.runTask(
        {
          taskId: spec.taskId,
          projectId: input.projectId,
          sessionId: childSession.sessionId,
          goal: spec.goal,
          worktreeRoot: wt.worktreePath,
          modelId: spec.modelId,
          maxIterations: spec.maxIterations,
          maxDurationMs: spec.maxDurationMs,
        },
        spec.adapter,
        input.signal,
      );

      return { spec, childSession, wt, report };
    });

    const results = await Promise.all(runs);
    const reports: ExecutionReport[] = [];
    const pendingMerges: PendingMergeReview[] = [];
    const pendingApprovals: OrchestratorPendingApproval[] = [];
    const blockedTaskIds: string[] = [];
    const evidenceIds: string[] = [];

    for (const r of results) {
      reports.push(r.report);
      evidenceIds.push(r.report.evidenceId);

      if (r.report.status === 'COMPLETED') {
        const review = this.#worktrees.prepareMergeReview(r.wt.worktreeId);
        pendingMerges.push(review);
      } else if (r.report.status === 'WAITING_APPROVAL' && r.report.pendingApprovalId && r.report.pendingActionHash) {
        pendingApprovals.push({
          taskId: r.spec.taskId,
          sessionId: r.childSession.sessionId,
          approvalId: r.report.pendingApprovalId,
          actionHash: r.report.pendingActionHash,
          requiresOwnerApproval: true,
        });
      } else {
        blockedTaskIds.push(r.spec.taskId);
        if (r.report.status === 'BLOCKED' || r.report.status === 'FAILED') {
          this.#worktrees.preserveOnCrash(r.wt.worktreeId);
        }
      }
    }

    let status: OrchestratorSummary['status'] = 'COMPLETED_PENDING_OWNER_MERGE';
    if (pendingApprovals.length > 0) {
      status = 'WAITING_OWNER_APPROVAL';
    } else if (blockedTaskIds.length === results.length && results.length > 0) {
      status = 'BLOCKED';
    } else if (blockedTaskIds.length > 0) {
      status = 'PARTIAL';
    }

    const orchEvidence = this.#audit.writeEvidence({
      producedByRole: 'ORCHESTRATOR',
      executionPath: 'CORE_LOCAL',
      sessionId: input.parentSessionId,
      correlationId: planId,
      integrityStatus: 'VERIFIED',
      payload: {
        planId,
        projectId: input.projectId,
        status,
        taskStatuses: reports.map((r) => ({ taskId: r.taskId, status: r.status, evidenceId: r.evidenceId })),
        pendingMergeIds: pendingMerges.map((m) => m.mergeId),
        pendingApprovalIds: pendingApprovals.map((a) => a.approvalId),
      },
    });

    return {
      planId,
      projectId: input.projectId,
      status,
      reports,
      pendingMerges,
      pendingApprovals,
      blockedTaskIds,
      evidenceIds,
      orchestratorEvidenceId: orchEvidence.evidenceId,
    };
  }
}

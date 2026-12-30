import crypto from 'node:crypto';
import { AuditAndEvidenceStore, SecretRedactor } from '@governance/core';
import type { IProviderAdapter } from '@governance/providers';
import type { DesktopStore } from './desktop-store.ts';
import type { EventBus } from './event-bus.ts';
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
  readonly #eventBus?: EventBus;

  constructor(deps: {
    store: DesktopStore;
    gateway: ExecutionGateway;
    worktrees: WorktreeIsolationManager;
    audit?: AuditAndEvidenceStore;
    redactor?: SecretRedactor;
    eventBus?: EventBus;
  }) {
    this.#store = deps.store;
    this.#worktrees = deps.worktrees;
    this.#eventBus = deps.eventBus;
    const redactor = deps.redactor ?? new SecretRedactor();
    this.#audit = deps.audit ?? new AuditAndEvidenceStore(deps.store.dataDir, redactor);
    this.#executor = new ExecutorLoop({
      store: deps.store,
      gateway: deps.gateway,
      audit: this.#audit,
      redactor,
      eventBus: deps.eventBus,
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

      this.#eventBus?.publish({
        projectId: input.projectId,
        sessionId: childSession.sessionId,
        parentSessionId: input.parentSessionId,
        correlationId: planId,
        sourceRole: 'ORCHESTRATOR',
        eventType: 'DELEGATION_SENT',
        payload: {
          planId,
          taskId: spec.taskId,
          childSessionId: childSession.sessionId,
          childSessionTitle: childSession.title,
          goal: spec.goal,
          worktreeBranch: wt.branchName,
        },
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
        this.#eventBus?.publish({
          projectId: input.projectId,
          sessionId: r.childSession.sessionId,
          parentSessionId: input.parentSessionId,
          correlationId: planId,
          sourceRole: 'EXECUTOR',
          eventType: 'EXECUTOR_REPORT',
          payload: {
            planId,
            taskId: r.spec.taskId,
            childSessionId: r.childSession.sessionId,
            status: r.report.status,
            summary: r.report.summary,
            evidenceId: r.report.evidenceId,
            iterations: r.report.iterations,
            toolCallsCount: r.report.toolCalls.length,
            mergeId: review.mergeId,
          },
        });
      } else if (r.report.status === 'WAITING_APPROVAL' && r.report.pendingApprovalId && r.report.pendingActionHash) {
        pendingApprovals.push({
          taskId: r.spec.taskId,
          sessionId: r.childSession.sessionId,
          approvalId: r.report.pendingApprovalId,
          actionHash: r.report.pendingActionHash,
          requiresOwnerApproval: true,
        });
        this.#eventBus?.publish({
          projectId: input.projectId,
          sessionId: r.childSession.sessionId,
          parentSessionId: input.parentSessionId,
          correlationId: planId,
          sourceRole: 'EXECUTOR',
          eventType: 'EXECUTOR_REPORT',
          payload: {
            planId,
            taskId: r.spec.taskId,
            childSessionId: r.childSession.sessionId,
            status: r.report.status,
            summary: r.report.summary,
            evidenceId: r.report.evidenceId,
            iterations: r.report.iterations,
            toolCallsCount: r.report.toolCalls.length,
            mergeId: null,
          },
        });
      } else {
        blockedTaskIds.push(r.spec.taskId);
        if (r.report.status === 'BLOCKED' || r.report.status === 'FAILED') {
          this.#worktrees.preserveOnCrash(r.wt.worktreeId);
        }
        this.#eventBus?.publish({
          projectId: input.projectId,
          sessionId: r.childSession.sessionId,
          parentSessionId: input.parentSessionId,
          correlationId: planId,
          sourceRole: 'EXECUTOR',
          eventType: 'EXECUTOR_REPORT',
          payload: {
            planId,
            taskId: r.spec.taskId,
            childSessionId: r.childSession.sessionId,
            status: r.report.status,
            summary: r.report.summary,
            evidenceId: r.report.evidenceId,
            iterations: r.report.iterations,
            toolCallsCount: r.report.toolCalls.length,
            mergeId: null,
          },
        });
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

/**
 * Shared greenfield Phase 0 contracts for Governance Core (Node.js / TypeScript V1).
 */

export type Role = 'ORCHESTRATOR' | 'EXECUTOR' | 'SYSTEM' | 'OWNER';

export type PermissionMode = 'REVIEW' | 'AUTO' | 'TURBO';

export type PermissionModeSource = 'INHERITED_DEFAULT' | 'EXPLICIT_OVERRIDE';

export type RuleEffect = 'ALLOW' | 'ASK' | 'DENY';

export type SessionState =
  | 'CREATED'
  | 'IDLE'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'ARCHIVED'
  | 'INTERRUPTED_BY_CRASH';

export type CommandStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'EXITED'
  | 'TIMED_OUT'
  | 'CANCELLED'
  | 'SPAWN_FAILED'
  | 'INTERRUPTED_BY_CRASH';

export type LockStatus = 'ACTIVE' | 'RELEASED' | 'RECOVERED_STALE';

export interface Workspace {
  workspaceId: string;
  name: string;
  canonicalRootPath: string;
  allowedReadRoots: string[];
  allowedDocRoots: string[];
  defaultWorktreeRoot: string;
  activePolicyProfileId: string;
  createdAtUtc: string;
}

export interface Session {
  sessionId: string;
  workspaceId: string;
  parentSessionId: string | null;
  rootSessionId: string;
  forkedFromSessionId: string | null;
  forkedFromTurnId: string | null;
  worktreeId: string | null;
  role: 'ORCHESTRATOR' | 'EXECUTOR';
  providerId: string;
  modelId: string;
  permissionMode: PermissionMode;
  permissionModeSource: PermissionModeSource;
  state: SessionState;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface CommandExecution {
  executionId: string;
  sessionId: string;
  correlationId: string;
  shell: 'cmd' | 'powershell' | 'direct_process';
  command: string;
  cwd: string;
  pid: number | null;
  status: CommandStatus;
  exitCode: number | null;
  durationMs: number | null;
  startedAtUtc: string;
  endedAtUtc: string | null;
}

export interface FileOwnershipLock {
  lockId: string;
  workspaceId: string;
  canonicalPath: string;
  agentId: string;
  sessionId: string;
  ownerPid: number | null;
  acquiredAtUtc: string;
  heartbeatAtUtc: string;
  leaseMs: number;
  status: LockStatus;
  uncommittedChangesPreserved: boolean;
}

export interface PermissionRule {
  ruleId: string;
  actionPattern: string;
  effect: RuleEffect;
  immutable?: boolean;
  reason?: string;
}

export type ActionCategory =
  | 'READ_FILE'
  | 'DOC_MUTATION'
  | 'VALIDATION_PROFILE'
  | 'WORKSPACE_SOURCE_EDIT'
  | 'APPROVED_BUILD_TEST'
  | 'ARBITRARY_SHELL'
  | 'DESTRUCTIVE_GIT'
  | 'DEPLOYMENT_OR_PUBLISH'
  | 'PRODUCTION_CHANGE'
  | 'SECURITY_POLICY_CHANGE'
  | 'PRIVILEGE_ESCALATION';

export interface PolicyEvaluationInput {
  action: string;
  category: ActionCategory;
  mode: PermissionMode;
  ceiling: PermissionMode;
  rules?: PermissionRule[];
  killSwitchActive?: boolean;
}

export interface PolicyEvaluationResult {
  decision: RuleEffect;
  matchedRuleId: string | null;
  reason: string;
}

export interface AuditEvent {
  eventId: string;
  timestampUtc: string;
  correlationId: string;
  actor: string;
  role: Role;
  eventType:
    | 'PERMISSION_EVALUATED'
    | 'OWNER_APPROVAL_REQUESTED'
    | 'OWNER_APPROVAL_GRANTED'
    | 'OWNER_APPROVAL_DENIED'
    | 'COMMAND_STARTED'
    | 'COMMAND_FINISHED'
    | 'COMMAND_CANCELLED'
    | 'COMMAND_TIMED_OUT'
    | 'TERMINAL_OPENED'
    | 'TERMINAL_CLOSED'
    | 'TERMINAL_DENIED'
    | 'CLI_AGENT_TURN_APPROVED'
    | 'CLI_AGENT_TURN_DENIED'
    | 'DOC_MUTATION'
    | 'LOCK_ACQUIRED'
    | 'LOCK_RELEASED'
    | 'LOCK_RECOVERED_STALE'
    | 'SECRET_ACCESS';
  decision?: RuleEffect;
  matchedRuleId?: string | null;
  outcome: string;
  details?: Record<string, unknown>;
  prevHash?: string;
  entryHash?: string;
}

export interface EvidenceRecord {
  evidenceId: string;
  producedByRole: Role;
  executionPath: 'DIRECT_DOC_WRITE' | 'DIRECT_VALIDATION' | 'APP_BACKED' | 'CORE_LOCAL';
  sessionId?: string | null;
  correlationId: string;
  timestampUtc: string;
  integrityStatus: 'VERIFIED' | 'FAILED' | 'INCOMPLETE';
  payload: Record<string, unknown>;
}

export interface ValidationManifest {
  profileId: string;
  profileVersion: string;
  executable: string;
  args: string[];
  cwd: string;
  envAllowlist: string[];
  timeoutMs: number;
  maxOutputBytes: number;
  manifestHash: string;
}

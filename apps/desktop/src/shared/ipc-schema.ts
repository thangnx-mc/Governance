import { z } from 'zod';

export const IPC_CHANNELS = {
  GET_APP_STATE: 'gov:get-app-state',
  PING_CORE: 'gov:ping-core',
  SET_PROJECTS_ROOT: 'gov:set-projects-root',
  GET_WORKSPACE_TREE: 'gov:get-workspace-tree',
  CREATE_ROOT_SESSION: 'gov:create-root-session',
  CREATE_NESTED_SESSION: 'gov:create-nested-session',
  FORK_SESSION: 'gov:fork-session',
  ARCHIVE_SESSION: 'gov:archive-session',
  RENAME_SESSION: 'gov:rename-session',
  PIN_SESSION: 'gov:pin-session',
  DELETE_SESSION: 'gov:delete-session',
  GET_SETTINGS: 'gov:get-settings',
  UPDATE_GLOBAL_SETTINGS: 'gov:update-global-settings',
  SAVE_PROVIDER_SECRET: 'gov:save-provider-secret',
  GET_PROJECT_POLICY: 'gov:get-project-policy',
  UPDATE_PROJECT_POLICY: 'gov:update-project-policy',
  SET_SESSION_PERMISSION_MODE: 'gov:set-session-permission-mode',
  RESET_SESSION_PERMISSION_MODE: 'gov:reset-session-permission-mode',
  GET_SESSION_MESSAGES: 'gov:get-session-messages',
  SEND_CHAT_MESSAGE: 'gov:send-chat-message',
  STOP_CHAT_TURN: 'gov:stop-chat-turn',
  LIST_REGISTERED_PROVIDERS: 'gov:list-registered-providers',
  CHAT_STREAM_EVENT: 'gov:chat-stream-event',
  LIST_PROJECT_FILES: 'gov:list-project-files',
  READ_PROJECT_FILE: 'gov:read-project-file',
  GET_PROJECT_DIFF: 'gov:get-project-diff',
  GATEWAY_REQUEST_ACTION: 'gov:gateway-request-action',
  GATEWAY_LIST_PENDING_APPROVALS: 'gov:gateway-list-pending-approvals',
  GATEWAY_DECIDE_APPROVAL: 'gov:gateway-decide-approval',
  GATEWAY_ACTIVATE_KILL_SWITCH: 'gov:gateway-activate-kill-switch',
  GATEWAY_RESET_KILL_SWITCH: 'gov:gateway-reset-kill-switch',
  GATEWAY_GET_STATUS: 'gov:gateway-get-status',
  TERMINAL_CREATE: 'gov:terminal-create',
  TERMINAL_WRITE: 'gov:terminal-write',
  TERMINAL_RESIZE: 'gov:terminal-resize',
  TERMINAL_CLOSE: 'gov:terminal-close',
  TERMINAL_LIST: 'gov:terminal-list',
  TERMINAL_EVENT: 'gov:terminal-event',
  ORCHESTRATOR_RUN_TASK: 'gov:orchestrator-run-task',
  ORCHESTRATOR_LIST_RUNS: 'gov:orchestrator-list-runs',
  ORCHESTRATOR_STOP: 'gov:orchestrator-stop',
  WORKTREE_APPROVE_MERGE: 'gov:worktree-approve-merge',
  ORCHESTRATOR_EVENT: 'gov:orchestrator-event',
  EVENT_BUS_QUERY: 'gov:event-bus-query',
  EVENT_BUS_BATCH: 'gov:event-bus-batch',
  PICK_PROJECTS_ROOT: 'gov:pick-projects-root',
  PROJECT_SET_MCP_APPROVAL: 'gov:project-set-mcp-approval',
  CONNECTION_GET_STATUS: 'gov:connection-get-status',
  CONNECTION_START_MCP: 'gov:connection-start-mcp',
  CONNECTION_STOP_MCP: 'gov:connection-stop-mcp',
  CONNECTION_START_TUNNEL: 'gov:connection-start-tunnel',
  CONNECTION_STOP_TUNNEL: 'gov:connection-stop-tunnel',
  CONNECTION_SET_PUBLIC_URL: 'gov:connection-set-public-url',
  CONNECTION_CREATE_PAIRING_CODE: 'gov:connection-create-pairing-code',
  CONNECTION_REVOKE_CLIENT: 'gov:connection-revoke-client',
  PROVIDER_CHECK_HEALTH: 'gov:provider-check-health',
  PROVIDER_LIST_MODELS: 'gov:provider-list-models',
  USAGE_GET_SUMMARY: 'gov:usage-get-summary',
  SESSION_GET_CONTEXT_STATUS: 'gov:session-get-context-status',
  SESSION_COMPACT_HISTORY: 'gov:session-compact-history',
  EXTENSIONS_PICK_SKILL_DIR: 'gov:extensions-pick-skill-dir',
  EXTENSIONS_PREVIEW_SKILL: 'gov:extensions-preview-skill',
  EXTENSIONS_INSTALL_SKILL: 'gov:extensions-install-skill',
  EXTENSIONS_LIST_SKILLS: 'gov:extensions-list-skills',
  EXTENSIONS_TOGGLE_SKILL: 'gov:extensions-toggle-skill',
  EXTENSIONS_REMOVE_SKILL: 'gov:extensions-remove-skill',
  EXTENSIONS_LIST_MCP_SERVERS: 'gov:extensions-list-mcp-servers',
  EXTENSIONS_ADD_MCP_SERVER: 'gov:extensions-add-mcp-server',
  EXTENSIONS_REMOVE_MCP_SERVER: 'gov:extensions-remove-mcp-server',
  EXTENSIONS_DISCOVER_MCP_TOOLS: 'gov:extensions-discover-mcp-tools',
  EXTENSIONS_SET_TOOL_PERMISSION: 'gov:extensions-set-tool-permission',
  EXTENSIONS_CALL_MCP_TOOL: 'gov:extensions-call-mcp-tool',
  EVIDENCE_LIST: 'gov:evidence-list',
  OPEN_EXTERNAL_URL: 'gov:open-external-url',
} as const;

export const EventBusSourceRoleSchema = z.enum([
  'ORCHESTRATOR',
  'EXECUTOR',
  'TERMINAL',
  'GATEWAY',
  'SYSTEM',
]);
export type EventBusSourceRole = z.infer<typeof EventBusSourceRoleSchema>;

export const EventBusQueryRequestSchema = z
  .object({
    query: z.string().max(256).optional(),
    sessionId: z.string().min(1).max(128).optional(),
    parentSessionId: z.string().min(1).max(128).optional(),
    eventType: z.string().min(1).max(64).optional(),
    sinceSeq: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(500).default(200),
  })
  .strict();
export type EventBusQueryRequest = z.infer<typeof EventBusQueryRequestSchema>;

export interface EventBusEnvelope {
  readonly eventId: string;
  readonly seq: number;
  readonly timestampUtc: string;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly parentSessionId: string | null;
  readonly correlationId: string;
  readonly sourceRole: EventBusSourceRole;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
}

export const PermissionModeSchema = z.enum(['REVIEW', 'AUTO', 'TURBO']);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const RoleBindingsSchema = z
  .object({
    ORCHESTRATOR: z.string().min(1).max(64),
    EXECUTOR: z.string().max(64),
  })
  .strict();

export const ProviderConfigEntrySchema = z
  .object({
    baseUrl: z.string().url().max(512).optional(),
    model: z.string().max(128).optional(),
  })
  .strict();

export const ProviderConfigsSchema = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  ProviderConfigEntrySchema,
);

export const PingCoreRequestSchema = z
  .object({
    nonce: z.string().min(1).max(128),
  })
  .strict();

export const PingCoreResponseSchema = z.object({
  ok: z.literal(true),
  nonce: z.string(),
  inUtilityProcess: z.literal(true),
  sqliteSchemaVersion: z.number().int().positive(),
  dataDir: z.string().min(1),
});

export const SetProjectsRootRequestSchema = z
  .object({
    projectsRootDir: z.string().min(1).max(1024),
  })
  .strict();

export const CreateRootSessionRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    role: z.enum(['ORCHESTRATOR', 'EXECUTOR']).default('ORCHESTRATOR'),
  })
  .strict();

export const CreateNestedSessionRequestSchema = z
  .object({
    parentSessionId: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    role: z.enum(['ORCHESTRATOR', 'EXECUTOR']).default('EXECUTOR'),
  })
  .strict();

export const ForkSessionRequestSchema = z
  .object({
    sourceSessionId: z.string().min(1).max(128),
    fromTurnId: z.string().min(1).max(128).optional(),
    title: z.string().min(1).max(200),
  })
  .strict();

export const ArchiveSessionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    archived: z.boolean(),
  })
  .strict();

export const RenameSessionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
  })
  .strict();

export const PinSessionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    pinned: z.boolean(),
  })
  .strict();

export const DeleteSessionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .strict();

export const UpdateGlobalSettingsRequestSchema = z
  .object({
    globalDefaultPermissionMode: PermissionModeSchema.optional(),
    activeProviderId: z.string().min(1).max(64).optional(),
    activeModelId: z.string().min(1).max(128).optional(),
    roleBindings: RoleBindingsSchema.optional(),
    providerConfigs: ProviderConfigsSchema.optional(),
  })
  .strict();

export const SaveProviderSecretRequestSchema = z
  .object({
    providerId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    apiKey: z.string().min(1).max(4096),
  })
  .strict();

export const GetProjectPolicyRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
  })
  .strict();

export const UpdateProjectPolicyRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    permissionMode: PermissionModeSchema,
    allowRules: z.array(z.string().min(1).max(256)).max(100),
    askRules: z.array(z.string().min(1).max(256)).max(100),
    denyRules: z.array(z.string().min(1).max(256)).max(100),
  })
  .strict();

export const SetSessionPermissionModeRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    permissionMode: PermissionModeSchema,
  })
  .strict();

export const ResetSessionPermissionModeRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .strict();

export const GetSessionMessagesRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .strict();

export const SendChatMessageRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    prompt: z.string().min(1).max(32768),
    providerId: z.string().min(1).max(64).optional(),
  })
  .strict();

export const StopChatTurnRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .strict();

export const ListProjectFilesRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    relativeDir: z.string().max(1024).optional(),
  })
  .strict();

export const ReadProjectFileRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    relativePath: z.string().min(1).max(1024),
  })
  .strict();

export const GetProjectDiffRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    relativePath: z.string().max(1024).optional(),
  })
  .strict();

export const GatewayWriteFileActionSchema = z
  .object({
    kind: z.literal('WRITE_FILE'),
    projectId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(128),
    relativePath: z.string().min(1).max(1024),
    content: z.string().max(512 * 1024),
  })
  .strict();

export const GatewayRunCommandActionSchema = z
  .object({
    kind: z.literal('RUN_COMMAND'),
    projectId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(128),
    executable: z.string().min(1).max(512),
    args: z.array(z.string().max(1024)).max(64).default([]),
    cwdRelative: z.string().max(1024).optional(),
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
  })
  .strict();

export const GatewayRequestActionSchema = z.discriminatedUnion('kind', [
  GatewayWriteFileActionSchema,
  GatewayRunCommandActionSchema,
]);

export const GatewayDecideApprovalRequestSchema = z
  .object({
    approvalId: z.string().min(1).max(128),
    actionHash: z.string().regex(/^[a-f0-9]{64}$/),
    approved: z.boolean(),
  })
  .strict();

export const GatewayActivateKillSwitchRequestSchema = z
  .object({
    reason: z.string().min(1).max(500).default('OWNER_TRIGGERED'),
  })
  .strict();

export const TerminalCreateRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    cwdRelative: z.string().max(1024).optional(),
    cols: z.number().int().min(20).max(400).default(100),
    rows: z.number().int().min(5).max(200).default(30),
  })
  .strict();

export const TerminalWriteRequestSchema = z
  .object({
    terminalId: z.string().min(1).max(128),
    data: z.string().min(1).max(64 * 1024),
  })
  .strict();

export const TerminalResizeRequestSchema = z
  .object({
    terminalId: z.string().min(1).max(128),
    cols: z.number().int().min(20).max(400),
    rows: z.number().int().min(5).max(200),
  })
  .strict();

export const TerminalCloseRequestSchema = z
  .object({
    terminalId: z.string().min(1).max(128),
  })
  .strict();

export const OrchestratorRunTaskRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    parentSessionId: z.string().min(1).max(128),
    goal: z.string().min(1).max(4000).optional(),
    goals: z.array(z.string().min(1).max(4000)).min(1).max(5).optional(),
    providerId: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((d) => Boolean(d.goal) || (Array.isArray(d.goals) && d.goals.length > 0), {
    message: 'Either goal or goals must be provided',
  });

export const OrchestratorStopRequestSchema = z
  .object({
    runId: z.string().min(1).max(128),
  })
  .strict();

export const WorktreeApproveMergeRequestSchema = z
  .object({
    mergeId: z.string().min(1).max(128),
    mergeHash: z.string().min(1).max(128),
  })
  .strict();

export const AppStateResponseSchema = z.object({
  ok: z.literal(true),
  dataDir: z.string(),
  projectsRootDir: z.string().nullable(),
  coreReady: z.boolean(),
  sqliteSchemaVersion: z.number().int().nullable(),
  security: z.object({
    contextIsolation: z.literal(true),
    sandbox: z.literal(true),
    nodeIntegration: z.literal(false),
  }),
});

export interface ProjectRecord {
  readonly projectId: string;
  readonly name: string;
  readonly canonicalPath: string;
  readonly mcpApproved: boolean;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface SessionRecord {
  readonly sessionId: string;
  readonly projectId: string;
  readonly parentSessionId: string | null;
  readonly rootSessionId: string;
  readonly forkedFromSessionId: string | null;
  readonly forkedFromTurnId: string | null;
  readonly title: string;
  readonly role: 'ORCHESTRATOR' | 'EXECUTOR';
  readonly permissionMode: PermissionMode;
  readonly permissionModeSource: 'INHERITED_DEFAULT' | 'EXPLICIT_OVERRIDE';
  readonly archived: boolean;
  readonly pinned: boolean;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface ProviderSecretStatus {
  readonly providerId: string;
  readonly configured: boolean;
  readonly maskedPreview: string | null;
}

export interface ProviderConfigEntry {
  readonly baseUrl?: string;
  readonly model?: string;
}

export interface SettingsSnapshot {
  readonly ok: true;
  readonly globalDefaultPermissionMode: PermissionMode;
  readonly activeProviderId: string;
  readonly activeModelId: string;
  readonly roleBindings: {
    readonly ORCHESTRATOR: string;
    readonly EXECUTOR: string;
  };
  readonly providerConfigs: Record<string, ProviderConfigEntry>;
  readonly providerSecrets: readonly ProviderSecretStatus[];
}

export interface SaveProviderSecretResponse {
  readonly ok: true;
  readonly providerId: string;
  readonly configured: true;
  readonly maskedPreview: '****';
}

export interface ProjectPolicyRecord {
  readonly projectId: string;
  readonly permissionMode: PermissionMode;
  readonly allowRules: readonly string[];
  readonly askRules: readonly string[];
  readonly denyRules: readonly string[];
  readonly updatedAtUtc: string;
}

export interface ChatMessageRecord {
  readonly messageId: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
  readonly status: 'STREAMING' | 'COMPLETED' | 'CANCELLED' | 'ERROR';
  readonly providerId: string | null;
  readonly createdAtUtc: string;
}

export interface ChatStreamPushEvent {
  readonly sessionId: string;
  readonly messageId: string;
  readonly eventType: 'TEXT_DELTA' | 'ERROR' | 'TURN_COMPLETE';
  readonly delta?: string;
  readonly errorMessage?: string;
  readonly finishReason?: string;
  readonly status: 'STREAMING' | 'COMPLETED' | 'CANCELLED' | 'ERROR';
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly estimated: boolean;
  };
}

export interface SessionContextStatus {
  readonly ok: true;
  readonly sessionId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly contextUsedTokens: number;
  readonly contextEstimated: boolean;
  readonly contextLimitTokens: number | null;
  readonly nearLimit: boolean;
  readonly lastTurnTokens: number;
  readonly lastTurnEstimated: boolean;
  readonly messageCount: number;
}

export interface UsageBreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly estimatedTokens: number;
  readonly hasEstimated: boolean;
  readonly requestCount: number;
  readonly errorCount: number;
}

export interface UsageSummarySnapshot {
  readonly ok: true;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalTokens: number;
  readonly estimatedTokens: number;
  readonly hasEstimated: boolean;
  readonly totalRequests: number;
  readonly errorCount: number;
  readonly bySession: readonly UsageBreakdownRow[];
  readonly byDay: readonly UsageBreakdownRow[];
  readonly byProvider: readonly UsageBreakdownRow[];
}

export interface RegisteredProviderSummary {
  readonly adapterId: string;
  readonly displayName: string;
  readonly kind: 'CLI' | 'API' | 'MCP' | 'CUSTOM';
  readonly capabilities: {
    readonly streaming: boolean;
    readonly toolCalling: boolean;
    readonly fileEdit: boolean;
    readonly shellExec: boolean;
    readonly mcpClient: boolean;
    readonly cancellation: boolean;
  };
}

export interface ProjectFileEntry {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: 'file' | 'dir';
  readonly sizeBytes: number;
}

export interface PendingApprovalSummary {
  readonly approvalId: string;
  readonly actionHash: string;
  readonly kind: 'WRITE_FILE' | 'RUN_COMMAND';
  readonly projectId: string;
  readonly sessionId: string;
  readonly actor: 'RENDERER_IPC' | 'MODEL' | 'EXECUTOR' | 'USER';
  readonly summary: string;
  readonly detail: string;
  readonly expiresAtUtc: string;
}

export interface GatewayExecutionResponse {
  readonly ok: boolean;
  readonly decision: 'ALLOW' | 'ASK' | 'DENY';
  readonly code: string;
  readonly message: string;
  readonly approvalId?: string;
  readonly actionHash?: string;
  readonly expiresAtUtc?: string;
  readonly summary?: string;
  readonly relativePath?: string;
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly pid?: number | null;
}

export interface GatewayStatusResponse {
  readonly ok: true;
  readonly killSwitchActive: boolean;
  readonly activePids: readonly number[];
  readonly pendingApprovalsCount: number;
}

export interface TerminalSessionSummary {
  readonly terminalId: string;
  readonly projectId: string;
  readonly cwd: string;
  readonly pid: number;
  readonly jobAssignedBeforeResume: boolean;
  readonly isProcessInJob: boolean;
  readonly status: 'RUNNING' | 'EXITED';
  readonly exitCode: number | null;
}

export interface TerminalPushEvent {
  readonly terminalId: string;
  readonly eventType: 'OUTPUT' | 'EXITED';
  readonly data?: string;
  readonly exitCode?: number | null;
}

export interface OrchestratorPendingMergeSummary {
  readonly mergeId: string;
  readonly worktreeId: string;
  readonly projectId: string;
  readonly branchName: string;
  readonly targetBranch: string;
  readonly diffText: string;
  readonly filesChanged: readonly string[];
  readonly mergeHash: string;
  readonly requiresOwnerApproval: true;
  readonly consumed: boolean;
}

export interface OrchestratorRunSummary {
  readonly runId: string;
  readonly projectId: string;
  readonly parentSessionId: string;
  readonly goal: string;
  readonly status: 'RUNNING' | 'COMPLETED_PENDING_OWNER_MERGE' | 'WAITING_OWNER_APPROVAL' | 'BLOCKED' | 'PARTIAL' | 'CANCELLED' | 'FAILED';
  readonly pendingMerges: readonly OrchestratorPendingMergeSummary[];
  readonly evidenceIds: readonly string[];
  readonly orchestratorEvidenceId?: string;
  readonly error?: string;
}

export interface OrchestratorPushEvent {
  readonly runId: string;
  readonly summary: OrchestratorRunSummary;
}

export interface WorkspaceTreeResponse {
  readonly ok: true;
  readonly projectsRootDir: string | null;
  readonly projects: readonly ProjectRecord[];
  readonly sessions: readonly SessionRecord[];
}

export const ProjectSetMcpApprovalRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    approved: z.boolean(),
    allowedReadRoots: z.array(z.string().min(1).max(256)).max(64).optional(),
    allowedDocRoots: z.array(z.string().min(1).max(256)).max(64).optional(),
  })
  .strict();

export const ConnectionStartMcpRequestSchema = z
  .object({
    port: z.number().int().min(0).max(65535).default(3871),
  })
  .strict();

export const ConnectionSetPublicUrlRequestSchema = z
  .object({
    mode: z.enum(['TAILSCALE_FUNNEL', 'QUICK_TUNNEL', 'CUSTOM_PUBLIC_URL']),
    customPublicBaseUrl: z.string().max(512).optional(),
  })
  .strict();

export const ConnectionRevokeClientRequestSchema = z
  .object({
    clientId: z.string().min(1).max(128),
  })
  .strict();

export const ProviderCheckHealthRequestSchema = z
  .object({
    providerId: z.string().min(1).max(64),
  })
  .strict();

export const ProviderListModelsRequestSchema = z
  .object({
    providerId: z.string().min(1).max(64),
  })
  .strict();

export const SessionGetContextStatusRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .strict();

export const SessionCompactHistoryRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    mode: z.enum(['TRIM', 'SUMMARIZE']),
    keepRecent: z.number().int().min(1).max(20).default(4),
  })
  .strict();

export const ExtensionSkillPathRequestSchema = z
  .object({
    sourcePath: z.string().min(1).max(1024),
  })
  .strict();

export const ExtensionToggleSkillRequestSchema = z
  .object({
    skillId: z.string().min(1).max(128),
    enabled: z.boolean(),
  })
  .strict();

export const ExtensionRemoveSkillRequestSchema = z
  .object({
    skillId: z.string().min(1).max(128),
  })
  .strict();

export const ExtensionAddMcpServerRequestSchema = z
  .object({
    name: z.string().min(1).max(128),
    transport: z.enum(['HTTP', 'STDIO']),
    endpointUrl: z.string().max(512).optional(),
    commandPath: z.string().max(1024).optional(),
    args: z.array(z.string().max(512)).max(32).default([]),
  })
  .strict();

export const ExtensionRemoveMcpServerRequestSchema = z
  .object({
    serverId: z.string().min(1).max(128),
  })
  .strict();

export const ExtensionDiscoverMcpToolsRequestSchema = z
  .object({
    serverId: z.string().min(1).max(128),
    projectId: z.string().min(1).max(128).optional(),
  })
  .strict();

export const ExtensionSetToolPermissionRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    serverId: z.string().min(1).max(128),
    toolName: z.string().min(1).max(128),
    definitionHash: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['ASK', 'ALLOW']),
    untrustedDescription: z.string().max(2048).optional(),
  })
  .strict();

export const ExtensionCallMcpToolRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    serverId: z.string().min(1).max(128),
    toolName: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export const EvidenceListRequestSchema = z
  .object({
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict();

export interface OAuthClientSummary {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly createdAtMs: number;
  readonly approvedByOwner: boolean;
}

export interface ConnectionStatusSnapshot {
  readonly ok: true;
  readonly mcpRunning: boolean;
  readonly port: number | null;
  readonly bindUrl: string | null;
  readonly publicBaseUrl: string | null;
  readonly mcpEndpointUrl: string | null;
  readonly publicUrlMode: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | 'CUSTOM_PUBLIC_URL';
  readonly customPublicBaseUrl: string | null;
  readonly activeTunnelKind: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | null;
  readonly tunnelRunning: boolean;
  readonly tunnelStoppedByKillSwitch: boolean;
  readonly tunnelUrl: string | null;
  readonly tunnelDnsState: 'IDLE' | 'WAITING_DNS' | 'READY' | 'FAILED';
  readonly tunnelReady: boolean;
  readonly tunnelDnsLastCheckedAtUtc: string | null;
  readonly tunnelError: string | null;
  readonly tunnelGuidance: string | null;
  readonly mcpDataDir: string;
  readonly clients: readonly OAuthClientSummary[];
}

export interface PairingCodeSnapshot {
  readonly ok: true;
  readonly pairingId: string;
  readonly pairingCode: string;
  readonly expiresAtUtc: string;
  readonly maxAttempts: number;
}

export interface ProviderHealthCheckResult {
  readonly ok: true;
  readonly providerId: string;
  readonly status: 'READY' | 'MISCONFIGURED' | 'UNAVAILABLE';
  readonly message: string;
}

export interface ProviderListModelsResult {
  readonly ok: true;
  readonly providerId: string;
  readonly models: readonly string[];
}

export interface EvidenceSummaryItem {
  readonly evidenceId: string;
  readonly timestampUtc: string;
  readonly producedByRole: string;
  readonly executionPath: string;
  readonly sessionId: string;
  readonly correlationId: string;
  readonly integrityStatus: string;
  readonly payload: Record<string, unknown>;
}

export type ProjectSetMcpApprovalRequest = z.infer<typeof ProjectSetMcpApprovalRequestSchema>;
export type ConnectionStartMcpRequest = z.infer<typeof ConnectionStartMcpRequestSchema>;
export type ConnectionRevokeClientRequest = z.infer<typeof ConnectionRevokeClientRequestSchema>;
export interface InstalledSkillRecord {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly installPath: string;
  readonly hasScripts: boolean;
  readonly scriptFiles: readonly string[];
  readonly enabled: boolean;
  readonly installedAtUtc: string;
}

export interface SkillPreviewSnapshot {
  readonly ok: true;
  readonly name: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly hasScripts: boolean;
  readonly scriptFiles: readonly string[];
  readonly referenceFiles: readonly string[];
  readonly bodyPreview: string;
}

export interface ExternalMcpServerRecord {
  readonly serverId: string;
  readonly name: string;
  readonly transport: 'HTTP' | 'STDIO';
  readonly endpointUrl: string | null;
  readonly commandPath: string | null;
  readonly args: readonly string[];
  readonly enabled: boolean;
  readonly installedAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface DiscoveredMcpTool {
  readonly toolName: string;
  readonly description: string;
  readonly descriptionUntrusted: true;
  readonly inputSchema: unknown;
  readonly definitionHash: string;
  readonly effectivePermission: 'ASK' | 'ALLOW';
  readonly hashChanged: boolean;
}

export interface ExternalMcpToolCallResult {
  readonly ok: true;
  readonly serverId: string;
  readonly toolName: string;
  readonly framedOutput: string;
  readonly isError: boolean;
  readonly evidenceId: string;
}

export type ExtensionSkillPathRequest = z.infer<typeof ExtensionSkillPathRequestSchema>;
export type ExtensionToggleSkillRequest = z.infer<typeof ExtensionToggleSkillRequestSchema>;
export type ExtensionRemoveSkillRequest = z.infer<typeof ExtensionRemoveSkillRequestSchema>;
export type ExtensionAddMcpServerRequest = z.infer<typeof ExtensionAddMcpServerRequestSchema>;
export type ExtensionRemoveMcpServerRequest = z.infer<typeof ExtensionRemoveMcpServerRequestSchema>;
export type ExtensionDiscoverMcpToolsRequest = z.infer<typeof ExtensionDiscoverMcpToolsRequestSchema>;
export type ExtensionSetToolPermissionRequest = z.infer<typeof ExtensionSetToolPermissionRequestSchema>;
export type ExtensionCallMcpToolRequest = z.infer<typeof ExtensionCallMcpToolRequestSchema>;
export type ProviderCheckHealthRequest = z.infer<typeof ProviderCheckHealthRequestSchema>;
export type ProviderListModelsRequest = z.infer<typeof ProviderListModelsRequestSchema>;
export type SessionGetContextStatusRequest = z.infer<typeof SessionGetContextStatusRequestSchema>;
export type SessionCompactHistoryRequest = z.infer<typeof SessionCompactHistoryRequestSchema>;
export type EvidenceListRequest = z.infer<typeof EvidenceListRequestSchema>;

export type PingCoreRequest = z.infer<typeof PingCoreRequestSchema>;
export type PingCoreResponse = z.infer<typeof PingCoreResponseSchema>;
export type SetProjectsRootRequest = z.infer<typeof SetProjectsRootRequestSchema>;
export type CreateRootSessionRequest = z.infer<typeof CreateRootSessionRequestSchema>;
export type CreateNestedSessionRequest = z.infer<typeof CreateNestedSessionRequestSchema>;
export type ForkSessionRequest = z.infer<typeof ForkSessionRequestSchema>;
export type ArchiveSessionRequest = z.infer<typeof ArchiveSessionRequestSchema>;
export type RenameSessionRequest = z.infer<typeof RenameSessionRequestSchema>;
export type PinSessionRequest = z.infer<typeof PinSessionRequestSchema>;
export type DeleteSessionRequest = z.infer<typeof DeleteSessionRequestSchema>;
export type UpdateGlobalSettingsRequest = z.infer<typeof UpdateGlobalSettingsRequestSchema>;
export type SaveProviderSecretRequest = z.infer<typeof SaveProviderSecretRequestSchema>;
export type GetProjectPolicyRequest = z.infer<typeof GetProjectPolicyRequestSchema>;
export type UpdateProjectPolicyRequest = z.infer<typeof UpdateProjectPolicyRequestSchema>;
export type SetSessionPermissionModeRequest = z.infer<typeof SetSessionPermissionModeRequestSchema>;
export type ResetSessionPermissionModeRequest = z.infer<typeof ResetSessionPermissionModeRequestSchema>;
export type GetSessionMessagesRequest = z.infer<typeof GetSessionMessagesRequestSchema>;
export type SendChatMessageRequest = z.infer<typeof SendChatMessageRequestSchema>;
export type StopChatTurnRequest = z.infer<typeof StopChatTurnRequestSchema>;
export type ListProjectFilesRequest = z.infer<typeof ListProjectFilesRequestSchema>;
export type ReadProjectFileRequest = z.infer<typeof ReadProjectFileRequestSchema>;
export type GetProjectDiffRequest = z.infer<typeof GetProjectDiffRequestSchema>;
export type GatewayRequestAction = z.infer<typeof GatewayRequestActionSchema>;
export type GatewayDecideApprovalRequest = z.infer<typeof GatewayDecideApprovalRequestSchema>;
export type GatewayActivateKillSwitchRequest = z.infer<typeof GatewayActivateKillSwitchRequestSchema>;
export type TerminalCreateRequest = z.infer<typeof TerminalCreateRequestSchema>;
export type TerminalWriteRequest = z.infer<typeof TerminalWriteRequestSchema>;
export type TerminalResizeRequest = z.infer<typeof TerminalResizeRequestSchema>;
export type TerminalCloseRequest = z.infer<typeof TerminalCloseRequestSchema>;
export type OrchestratorRunTaskRequest = z.infer<typeof OrchestratorRunTaskRequestSchema>;
export type OrchestratorStopRequest = z.infer<typeof OrchestratorStopRequestSchema>;
export type WorktreeApproveMergeRequest = z.infer<typeof WorktreeApproveMergeRequestSchema>;
export type AppStateResponse = z.infer<typeof AppStateResponseSchema>;
export type ConnectionSetPublicUrlRequest = z.infer<typeof ConnectionSetPublicUrlRequestSchema>;

export const OpenExternalUrlRequestSchema = z
  .object({
    url: z.string().min(1).max(2048),
  })
  .strict();
export type OpenExternalUrlRequest = z.infer<typeof OpenExternalUrlRequestSchema>;

export interface IpcErrorResponse {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

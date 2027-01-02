import type {
  AppStateResponse,
  ArchiveSessionRequest,
  ChatMessageRecord,
  ChatStreamPushEvent,
  ConnectionRevokeClientRequest,
  ConnectionSetPublicUrlRequest,
  ConnectionStartMcpRequest,
  ConnectionStatusSnapshot,
  CreateNestedSessionRequest,
  CreateRootSessionRequest,
  DeleteSessionRequest,
  DiscoveredMcpTool,
  EventBusEnvelope,
  EventBusQueryRequest,
  EvidenceListRequest,
  EvidenceSummaryItem,
  ExtensionAddMcpServerRequest,
  ExtensionCallMcpToolRequest,
  ExtensionDiscoverMcpToolsRequest,
  ExtensionRemoveMcpServerRequest,
  ExtensionRemoveSkillRequest,
  ExtensionSetToolPermissionRequest,
  ExtensionSkillPathRequest,
  ExtensionToggleSkillRequest,
  ExternalMcpServerRecord,
  ExternalMcpToolCallResult,
  ForkSessionRequest,
  GatewayActivateKillSwitchRequest,
  GatewayDecideApprovalRequest,
  GatewayExecutionResponse,
  GatewayRequestAction,
  GatewayStatusResponse,
  GetProjectDiffRequest,
  GetProjectPolicyRequest,
  GetSessionMessagesRequest,
  InstalledSkillRecord,
  IpcErrorResponse,
  ListProjectFilesRequest,
  OpenExternalUrlRequest,
  OrchestratorPushEvent,
  OrchestratorRunSummary,
  OrchestratorRunTaskRequest,
  OrchestratorStopRequest,
  PairingCodeSnapshot,
  PendingApprovalSummary,
  PingCoreRequest,
  PingCoreResponse,
  PinSessionRequest,
  ProjectFileEntry,
  ProjectPolicyRecord,
  ProjectRecord,
  ProjectSetMcpApprovalRequest,
  ProviderCheckHealthRequest,
  ProviderHealthCheckResult,
  ProviderListModelsRequest,
  ProviderListModelsResult,
  ReadProjectFileRequest,
  RegisteredProviderSummary,
  RenameSessionRequest,
  ResetSessionPermissionModeRequest,
  SaveProviderSecretRequest,
  SaveProviderSecretResponse,
  SendChatMessageRequest,
  SessionCompactHistoryRequest,
  SessionContextStatus,
  SessionGetContextStatusRequest,
  SessionRecord,
  SetProjectsRootRequest,
  SetSessionPermissionModeRequest,
  SettingsSnapshot,
  SkillPreviewSnapshot,
  StopChatTurnRequest,
  TerminalCloseRequest,
  TerminalCreateRequest,
  TerminalPushEvent,
  TerminalResizeRequest,
  TerminalSessionSummary,
  TerminalWriteRequest,
  UpdateGlobalSettingsRequest,
  UpdateProjectPolicyRequest,
  UsageSummarySnapshot,
  WorkspaceTreeResponse,
  WorktreeApproveMergeRequest,
} from '../shared/ipc-schema.ts';

export interface GovernanceBridge {
  getAppState(): Promise<AppStateResponse>;
  pingCore(req: PingCoreRequest): Promise<PingCoreResponse | IpcErrorResponse>;
  setProjectsRoot(
    req: SetProjectsRootRequest,
  ): Promise<{ ok: true; projectsRootDir: string } | IpcErrorResponse>;
  getWorkspaceTree(): Promise<WorkspaceTreeResponse | IpcErrorResponse>;
  createRootSession(
    req: CreateRootSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  createNestedSession(
    req: CreateNestedSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  forkSession(
    req: ForkSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  archiveSession(
    req: ArchiveSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  renameSession(
    req: RenameSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  pinSession(
    req: PinSessionRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  deleteSession(
    req: DeleteSessionRequest,
  ): Promise<{ ok: true; deleted: boolean; sessionId: string } | IpcErrorResponse>;
  getSettings(): Promise<SettingsSnapshot | IpcErrorResponse>;
  updateGlobalSettings(
    req: UpdateGlobalSettingsRequest,
  ): Promise<SettingsSnapshot | IpcErrorResponse>;
  saveProviderSecret(
    req: SaveProviderSecretRequest,
  ): Promise<SaveProviderSecretResponse | IpcErrorResponse>;
  getProjectPolicy(
    req: GetProjectPolicyRequest,
  ): Promise<{ ok: true; policy: ProjectPolicyRecord } | IpcErrorResponse>;
  updateProjectPolicy(
    req: UpdateProjectPolicyRequest,
  ): Promise<{ ok: true; policy: ProjectPolicyRecord } | IpcErrorResponse>;
  setSessionPermissionMode(
    req: SetSessionPermissionModeRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  resetSessionPermissionMode(
    req: ResetSessionPermissionModeRequest,
  ): Promise<{ ok: true; session: SessionRecord } | IpcErrorResponse>;
  getSessionMessages(
    req: GetSessionMessagesRequest,
  ): Promise<{ ok: true; messages: readonly ChatMessageRecord[] } | IpcErrorResponse>;
  sendChatMessage(
    req: SendChatMessageRequest,
  ): Promise<
    { ok: true; userMessage: ChatMessageRecord; assistantMessage: ChatMessageRecord } | IpcErrorResponse
  >;
  stopChatTurn(
    req: StopChatTurnRequest,
  ): Promise<{ ok: true; stopped: boolean; messageId: string | null } | IpcErrorResponse>;
  listRegisteredProviders(): Promise<
    { ok: true; providers: readonly RegisteredProviderSummary[] } | IpcErrorResponse
  >;
  onChatStreamEvent(cb: (ev: ChatStreamPushEvent) => void): () => void;
  listProjectFiles(
    req: ListProjectFilesRequest,
  ): Promise<{ ok: true; relativeDir: string; entries: readonly ProjectFileEntry[] } | IpcErrorResponse>;
  readProjectFile(
    req: ReadProjectFileRequest,
  ): Promise<
    { ok: true; relativePath: string; fileText: string; truncated: boolean; bytesRead: number } | IpcErrorResponse
  >;
  getProjectDiff(
    req: GetProjectDiffRequest,
  ): Promise<{ ok: true; isGitRepo: boolean; diffText: string } | IpcErrorResponse>;
  gatewayRequestAction(
    req: GatewayRequestAction,
  ): Promise<GatewayExecutionResponse | IpcErrorResponse>;
  gatewayListPendingApprovals(): Promise<
    { ok: true; approvals: readonly PendingApprovalSummary[] } | IpcErrorResponse
  >;
  gatewayDecideApproval(
    req: GatewayDecideApprovalRequest,
  ): Promise<GatewayExecutionResponse | IpcErrorResponse>;
  gatewayActivateKillSwitch(
    req: GatewayActivateKillSwitchRequest,
  ): Promise<GatewayStatusResponse | IpcErrorResponse>;
  gatewayResetKillSwitch(): Promise<GatewayStatusResponse | IpcErrorResponse>;
  gatewayGetStatus(): Promise<GatewayStatusResponse | IpcErrorResponse>;
  terminalCreate(
    req: TerminalCreateRequest,
  ): Promise<{ ok: true; terminal: TerminalSessionSummary } | IpcErrorResponse>;
  terminalWrite(req: TerminalWriteRequest): Promise<{ ok: true } | IpcErrorResponse>;
  terminalResize(req: TerminalResizeRequest): Promise<{ ok: true } | IpcErrorResponse>;
  terminalClose(req: TerminalCloseRequest): Promise<{ ok: true } | IpcErrorResponse>;
  terminalList(): Promise<{ ok: true; terminals: readonly TerminalSessionSummary[] } | IpcErrorResponse>;
  onTerminalEvent(cb: (ev: TerminalPushEvent) => void): () => void;
  orchestratorRunTask(
    req: OrchestratorRunTaskRequest,
  ): Promise<{ ok: true; run: OrchestratorRunSummary } | IpcErrorResponse>;
  orchestratorListRuns(): Promise<
    { ok: true; runs: readonly OrchestratorRunSummary[] } | IpcErrorResponse
  >;
  orchestratorStop(req: OrchestratorStopRequest): Promise<{ ok: true; stopped: boolean } | IpcErrorResponse>;
  worktreeApproveMerge(
    req: WorktreeApproveMergeRequest,
  ): Promise<{ ok: true; mergeCommitSha?: string; evidenceId?: string } | IpcErrorResponse>;
  onOrchestratorEvent(cb: (ev: OrchestratorPushEvent) => void): () => void;
  eventBusQuery(
    req: EventBusQueryRequest,
  ): Promise<{ ok: true; events: readonly EventBusEnvelope[] } | IpcErrorResponse>;
  onEventBusBatch(cb: (events: readonly EventBusEnvelope[]) => void): () => void;
  pickProjectsRoot(): Promise<{ ok: true; projectsRootDir: string } | IpcErrorResponse>;
  projectSetMcpApproval(
    req: ProjectSetMcpApprovalRequest,
  ): Promise<{ ok: true; project: ProjectRecord } | IpcErrorResponse>;
  connectionGetStatus(): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionStartMcp(req: ConnectionStartMcpRequest): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionStopMcp(): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionStartTunnel(): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionStopTunnel(): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionSetPublicUrl(req: ConnectionSetPublicUrlRequest): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  connectionCreatePairingCode(): Promise<PairingCodeSnapshot | IpcErrorResponse>;
  connectionRevokeClient(
    req: ConnectionRevokeClientRequest,
  ): Promise<ConnectionStatusSnapshot | IpcErrorResponse>;
  providerCheckHealth(
    req: ProviderCheckHealthRequest,
  ): Promise<ProviderHealthCheckResult | IpcErrorResponse>;
  providerListModels(
    req: ProviderListModelsRequest,
  ): Promise<ProviderListModelsResult | IpcErrorResponse>;
  usageGetSummary(): Promise<UsageSummarySnapshot | IpcErrorResponse>;
  sessionGetContextStatus(
    req: SessionGetContextStatusRequest,
  ): Promise<SessionContextStatus | IpcErrorResponse>;
  sessionCompactHistory(
    req: SessionCompactHistoryRequest,
  ): Promise<
    | {
        ok: true;
        removedCount: number;
        remainingCount: number;
        messages: readonly ChatMessageRecord[];
        contextStatus: SessionContextStatus;
      }
    | IpcErrorResponse
  >;
  extensionsPickSkillDir(): Promise<{ ok: true; sourcePath: string } | IpcErrorResponse>;
  extensionsPreviewSkill(
    req: ExtensionSkillPathRequest,
  ): Promise<SkillPreviewSnapshot | IpcErrorResponse>;
  extensionsInstallSkill(
    req: ExtensionSkillPathRequest,
  ): Promise<{ ok: true; skill: InstalledSkillRecord } | IpcErrorResponse>;
  extensionsListSkills(): Promise<{ ok: true; skills: readonly InstalledSkillRecord[] } | IpcErrorResponse>;
  extensionsToggleSkill(
    req: ExtensionToggleSkillRequest,
  ): Promise<{ ok: true; skill: InstalledSkillRecord } | IpcErrorResponse>;
  extensionsRemoveSkill(
    req: ExtensionRemoveSkillRequest,
  ): Promise<{ ok: true; removed: boolean } | IpcErrorResponse>;
  extensionsListMcpServers(): Promise<
    { ok: true; servers: readonly ExternalMcpServerRecord[] } | IpcErrorResponse
  >;
  extensionsAddMcpServer(
    req: ExtensionAddMcpServerRequest,
  ): Promise<{ ok: true; server: ExternalMcpServerRecord } | IpcErrorResponse>;
  extensionsRemoveMcpServer(
    req: ExtensionRemoveMcpServerRequest,
  ): Promise<{ ok: true; removed: boolean } | IpcErrorResponse>;
  extensionsDiscoverMcpTools(
    req: ExtensionDiscoverMcpToolsRequest,
  ): Promise<
    { ok: true; serverId: string; tools: readonly DiscoveredMcpTool[] } | IpcErrorResponse
  >;
  extensionsSetToolPermission(
    req: ExtensionSetToolPermissionRequest,
  ): Promise<{ ok: true; decision: 'ASK' | 'ALLOW' } | IpcErrorResponse>;
  extensionsCallMcpTool(
    req: ExtensionCallMcpToolRequest,
  ): Promise<ExternalMcpToolCallResult | IpcErrorResponse>;
  evidenceList(
    req: EvidenceListRequest,
  ): Promise<{ ok: true; evidence: readonly EvidenceSummaryItem[] } | IpcErrorResponse>;
  openExternalUrl(
    req: OpenExternalUrlRequest,
  ): Promise<{ ok: true; opened: boolean } | IpcErrorResponse>;
}

declare global {
  interface Window {
    governance: GovernanceBridge;
  }
}

export {};

import type {
  AppStateResponse,
  ArchiveSessionRequest,
  CreateNestedSessionRequest,
  CreateRootSessionRequest,
  ForkSessionRequest,
  GetProjectPolicyRequest,
  IpcErrorResponse,
  PingCoreRequest,
  PingCoreResponse,
  ProjectPolicyRecord,
  ResetSessionPermissionModeRequest,
  SaveProviderSecretRequest,
  SaveProviderSecretResponse,
  SessionRecord,
  SetProjectsRootRequest,
  SetSessionPermissionModeRequest,
  SettingsSnapshot,
  UpdateGlobalSettingsRequest,
  UpdateProjectPolicyRequest,
  WorkspaceTreeResponse,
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
}

declare global {
  interface Window {
    governance: GovernanceBridge;
  }
}

export {};

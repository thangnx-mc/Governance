import type {
  AppStateResponse,
  ArchiveSessionRequest,
  CreateNestedSessionRequest,
  CreateRootSessionRequest,
  ForkSessionRequest,
  IpcErrorResponse,
  PingCoreRequest,
  PingCoreResponse,
  SessionRecord,
  SetProjectsRootRequest,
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
}

declare global {
  interface Window {
    governance: GovernanceBridge;
  }
}

export {};

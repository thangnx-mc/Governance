import type {
  AppStateResponse,
  IpcErrorResponse,
  PingCoreRequest,
  PingCoreResponse,
  SetProjectsRootRequest,
} from '../shared/ipc-schema.ts';

export interface GovernanceBridge {
  getAppState(): Promise<AppStateResponse>;
  pingCore(req: PingCoreRequest): Promise<PingCoreResponse | IpcErrorResponse>;
  setProjectsRoot(
    req: SetProjectsRootRequest,
  ): Promise<{ ok: true; projectsRootDir: string } | IpcErrorResponse>;
}

declare global {
  interface Window {
    governance: GovernanceBridge;
  }
}

export {};

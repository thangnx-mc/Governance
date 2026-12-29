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
} as const;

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
  readonly archived: boolean;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface WorkspaceTreeResponse {
  readonly ok: true;
  readonly projectsRootDir: string | null;
  readonly projects: readonly ProjectRecord[];
  readonly sessions: readonly SessionRecord[];
}

export type PingCoreRequest = z.infer<typeof PingCoreRequestSchema>;
export type PingCoreResponse = z.infer<typeof PingCoreResponseSchema>;
export type SetProjectsRootRequest = z.infer<typeof SetProjectsRootRequestSchema>;
export type CreateRootSessionRequest = z.infer<typeof CreateRootSessionRequestSchema>;
export type CreateNestedSessionRequest = z.infer<typeof CreateNestedSessionRequestSchema>;
export type ForkSessionRequest = z.infer<typeof ForkSessionRequestSchema>;
export type ArchiveSessionRequest = z.infer<typeof ArchiveSessionRequestSchema>;
export type AppStateResponse = z.infer<typeof AppStateResponseSchema>;

export interface IpcErrorResponse {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

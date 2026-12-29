import { z } from 'zod';

export const IPC_CHANNELS = {
  GET_APP_STATE: 'gov:get-app-state',
  PING_CORE: 'gov:ping-core',
  SET_PROJECTS_ROOT: 'gov:set-projects-root',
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

export type PingCoreRequest = z.infer<typeof PingCoreRequestSchema>;
export type PingCoreResponse = z.infer<typeof PingCoreResponseSchema>;
export type SetProjectsRootRequest = z.infer<typeof SetProjectsRootRequestSchema>;
export type AppStateResponse = z.infer<typeof AppStateResponseSchema>;

export interface IpcErrorResponse {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

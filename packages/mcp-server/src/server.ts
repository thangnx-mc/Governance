import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { GovernanceCoreHost } from '@governance/core';
import { loadVerifiedWorkspaceApproval } from '@governance/owner-cli';
import {
  createDocFileTool,
  patchDocFileTool,
  updateDocFileTool,
} from './doc-tools.ts';
import { runValidationProfileTool } from './validation-tools.ts';
import { ModeABroker } from './broker.ts';
import { resolveBridgeDir } from './broker-auth.ts';
import {
  getEvidenceTool,
  inspectGitStateTool,
  listProjectDocsTool,
  listWorkspacesTool,
  readProjectFileTool,
  searchProjectDocsTool,
} from './read-tools.ts';

function toToolResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function toToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(code ? { ok: false, code, error: message } : { ok: false, error: message }),
      },
    ],
  };
}

export function createGovernanceMcpServer(options: {
  dataDir: string;
  host?: GovernanceCoreHost;
  broker?: ModeABroker;
  nowFn?: () => number;
}): {
  server: McpServer;
  host: GovernanceCoreHost;
  broker: ModeABroker;
  close: () => Promise<void>;
} {
  const ownsHost = !options.host;
  const host = options.host ?? new GovernanceCoreHost(options.dataDir);
  const ownsBroker = !options.broker;
  const broker = options.broker ?? new ModeABroker({ dataDir: options.dataDir, nowFn: options.nowFn });
  if (ownsBroker) {
    broker.enableAuthenticatedLocalBridge(resolveBridgeDir(options.dataDir));
  }
  const server = new McpServer({
    name: 'governance-mcp',
    version: '0.1.0',
  });

  server.tool(
    'list_workspaces',
    'List Owner-approved workspaces registered for Direct MCP access.',
    {},
    {
      title: 'List Workspaces',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async () => {
      try {
        return toToolResult(listWorkspacesTool(options.dataDir));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'list_project_docs',
    'List permitted files under allowedDocRoots (or allowedReadRoots) for an approved workspace.',
    {
      workspaceId: z.string().min(1),
      includeReadRoots: z.boolean().optional(),
    },
    {
      title: 'List Project Docs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ workspaceId, includeReadRoots }) => {
      try {
        return toToolResult(
          listProjectDocsTool({ dataDir: options.dataDir, workspaceId, includeReadRoots }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'read_project_file',
    'Read a bounded UTF-8 file (<= 128 KB) inside allowedReadRoots/allowedDocRoots with traversal/symlink blocking and secret redaction.',
    {
      workspaceId: z.string().min(1),
      filePath: z.string().min(1),
    },
    {
      title: 'Read Project File',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ workspaceId, filePath }) => {
      try {
        return toToolResult(
          readProjectFileTool(host, { dataDir: options.dataDir, workspaceId, filePath }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'search_project_docs',
    'Search text inside permitted documentation roots (allowedDocRoots) with secret redaction.',
    {
      workspaceId: z.string().min(1),
      query: z.string().min(1),
      maxMatches: z.number().int().positive().max(200).optional(),
    },
    {
      title: 'Search Project Docs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ workspaceId, query, maxMatches }) => {
      try {
        return toToolResult(
          searchProjectDocsTool(host, { dataDir: options.dataDir, workspaceId, query, maxMatches }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'inspect_git_state',
    'Read-only Git branch, HEAD SHA, short status, and recent commits for an approved workspace.',
    {
      workspaceId: z.string().min(1),
    },
    {
      title: 'Inspect Git State',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ workspaceId }) => {
      try {
        return toToolResult(inspectGitStateTool({ dataDir: options.dataDir, workspaceId }));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'get_evidence',
    'Retrieve a persisted evidence record by evidenceId.',
    {
      evidenceId: z.string().min(1),
    },
    {
      title: 'Get Evidence',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ evidenceId }) => {
      try {
        return toToolResult(getEvidenceTool(host, { evidenceId }));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'create_doc_file',
    'Create a new documentation file inside allowedDocRoots (refuses overwrite; supports dryRun and idempotencyKey).',
    {
      workspaceId: z.string().min(1),
      filePath: z.string().min(1),
      content: z.string(),
      dryRun: z.boolean().optional(),
      idempotencyKey: z.string().min(1).optional(),
    },
    {
      title: 'Create Doc File',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ workspaceId, filePath, content, dryRun, idempotencyKey }) => {
      try {
        return toToolResult(
          createDocFileTool(host, {
            dataDir: options.dataDir,
            workspaceId,
            filePath,
            content,
            dryRun,
            idempotencyKey,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'update_doc_file',
    'Replace an existing documentation file inside allowedDocRoots with atomic write, backup, pre/post SHA-256 hashes, and diff.',
    {
      workspaceId: z.string().min(1),
      filePath: z.string().min(1),
      content: z.string(),
      dryRun: z.boolean().optional(),
      idempotencyKey: z.string().min(1).optional(),
    },
    {
      title: 'Update Doc File',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ workspaceId, filePath, content, dryRun, idempotencyKey }) => {
      try {
        return toToolResult(
          updateDocFileTool(host, {
            dataDir: options.dataDir,
            workspaceId,
            filePath,
            content,
            dryRun,
            idempotencyKey,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'patch_doc_file',
    'Apply a scoped search/replace patch to an existing documentation file inside allowedDocRoots with backup, hashes, and diff.',
    {
      workspaceId: z.string().min(1),
      filePath: z.string().min(1),
      oldText: z.string().min(1),
      newText: z.string(),
      dryRun: z.boolean().optional(),
      idempotencyKey: z.string().min(1).optional(),
    },
    {
      title: 'Patch Doc File',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ workspaceId, filePath, oldText, newText, dryRun, idempotencyKey }) => {
      try {
        return toToolResult(
          patchDocFileTool(host, {
            dataDir: options.dataDir,
            workspaceId,
            filePath,
            oldText,
            newText,
            dryRun,
            idempotencyKey,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'run_validation_profile',
    'Execute an immutable Owner-approved validation profile by profileId under Windows Job Object supervision.',
    {
      profileId: z.string().min(1),
      correlationId: z.string().min(1).optional(),
    },
    {
      title: 'Run Validation Profile',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ profileId, correlationId }) => {
      try {
        return toToolResult(
          await runValidationProfileTool(host, {
            dataDir: options.dataDir,
            profileId,
            correlationId,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'submit_work_request',
    'Submit a Mode A work request to the Desktop App via the SQLite WAL broker (fail-closed APP_OFFLINE if Desktop App is offline).',
    {
      workspaceId: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      payload: z.record(z.string(), z.unknown()).optional(),
      idempotencyKey: z.string().min(1).optional(),
      ttlMs: z.number().int().optional(),
      correlationId: z.string().min(1).optional(),
    },
    {
      title: 'Submit Work Request',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ workspaceId, title, description, payload, idempotencyKey, ttlMs, correlationId }) => {
      try {
        let canonicalRootPath: string | undefined;
        if (!broker.hasInProcessHandler() && broker.isAppOnline()) {
          const ws = loadVerifiedWorkspaceApproval(options.dataDir, workspaceId);
          canonicalRootPath = fs.realpathSync.native(ws.canonicalRootPath);
        }
        return toToolResult(
          await broker.submitWorkRequest({
            workspaceId,
            canonicalRootPath,
            title,
            description,
            payload,
            idempotencyKey,
            ttlMs,
            correlationId,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'apply_app_code_change',
    'Dispatch a Mode A code change request to the Desktop App via the SQLite WAL broker (fail-closed APP_OFFLINE if Desktop App is offline).',
    {
      workspaceId: z.string().min(1),
      summary: z.string().min(1),
      files: z
        .array(
          z.object({
            path: z.string().min(1),
            content: z.string().optional(),
            patch: z.string().optional(),
          }),
        )
        .min(1),
      idempotencyKey: z.string().min(1).optional(),
      ttlMs: z.number().int().optional(),
      correlationId: z.string().min(1).optional(),
    },
    {
      title: 'Apply App Code Change',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ workspaceId, summary, files, idempotencyKey, ttlMs, correlationId }) => {
      try {
        let canonicalRootPath: string | undefined;
        if (!broker.hasInProcessHandler() && broker.isAppOnline()) {
          const ws = loadVerifiedWorkspaceApproval(options.dataDir, workspaceId);
          canonicalRootPath = fs.realpathSync.native(ws.canonicalRootPath);
        }
        return toToolResult(
          await broker.applyAppCodeChange({
            workspaceId,
            canonicalRootPath,
            summary,
            files,
            idempotencyKey,
            ttlMs,
            correlationId,
          }),
        );
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  server.tool(
    'get_execution_status',
    'Inspect Mode A broker execution status, stage timestamps, and evidenceId for a requestId.',
    {
      requestId: z.string().min(1),
    },
    {
      title: 'Get Execution Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ requestId }) => {
      try {
        return toToolResult(await broker.getExecutionStatusAsync(requestId));
      } catch (err) {
        return toToolError(err);
      }
    },
  );

  return {
    server,
    host,
    broker,
    close: async () => {
      await server.close();
      if (ownsBroker) {
        broker.close();
      }
      if (ownsHost) {
        host.shutdown();
      }
    },
  };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeSimpleDiffSummary,
  mutateConfinedFileWithBackup,
  resolveConfinedPath,
  sha256Hex,
  writeFileAtomic,
  type GovernanceCoreHost,
} from '@governance/core';
import { loadVerifiedWorkspaceApproval } from '@governance/owner-cli/loader';

const ALLOWED_DOC_EXTENSIONS = new Set(['.md', '.txt', '.rst', '.adoc']);

export interface DocMutationToolResult {
  ok: true;
  tool: 'create_doc_file' | 'update_doc_file' | 'patch_doc_file';
  workspaceId: string;
  path: string;
  dryRun: boolean;
  replayedIdempotency: boolean;
  preMutationSha256: string | null;
  postMutationSha256: string;
  diffSummary: string;
  backupRef: string | null;
  evidenceId: string | null;
}

function assertDocExtension(filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_DOC_EXTENSIONS.has(ext)) {
    throw new Error(`UNSUPPORTED_DOC_EXTENSION: ${ext || '(none)'}`);
  }
}

function getIdempotencyRecordPath(dataDir: string, tool: string, idempotencyKey: string): string {
  const hash = sha256Hex(`${tool}:${idempotencyKey}`);
  return path.join(path.resolve(dataDir), 'mcp-idempotency', `${hash}.json`);
}

function readCachedIdempotency(
  dataDir: string,
  tool: string,
  idempotencyKey?: string,
): DocMutationToolResult | null {
  if (!idempotencyKey) return null;
  const p = getIdempotencyRecordPath(dataDir, tool, idempotencyKey);
  if (!fs.existsSync(p)) return null;
  const cached = JSON.parse(fs.readFileSync(p, 'utf8')) as DocMutationToolResult;
  return { ...cached, replayedIdempotency: true };
}

function writeCachedIdempotency(
  dataDir: string,
  tool: string,
  idempotencyKey: string | undefined,
  result: DocMutationToolResult,
): void {
  if (!idempotencyKey) return;
  const p = getIdempotencyRecordPath(dataDir, tool, idempotencyKey);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeFileAtomic(p, JSON.stringify(result, null, 2));
}

function executeBoundedDocMutation(
  host: GovernanceCoreHost,
  params: {
    tool: 'create_doc_file' | 'update_doc_file' | 'patch_doc_file';
    dataDir: string;
    workspaceId: string;
    filePath: string;
    dryRun?: boolean;
    idempotencyKey?: string;
    correlationId?: string;
    computeNextContent: (existing: string | null, confinedPath: string) => string;
  },
): DocMutationToolResult {
  const dryRun = Boolean(params.dryRun);
  if (!dryRun) {
    const cached = readCachedIdempotency(params.dataDir, params.tool, params.idempotencyKey);
    if (cached) return cached;
  }

  const ws = loadVerifiedWorkspaceApproval(params.dataDir, params.workspaceId);
  const canonicalRoot = fs.realpathSync.native(ws.canonicalRootPath);
  const confined = resolveConfinedPath(params.filePath, {
    canonicalRootPath: canonicalRoot,
    allowedSubRoots: ws.allowedDocRoots,
  });
  assertDocExtension(confined);

  const relLabel = path.relative(canonicalRoot, confined).replace(/\\/g, '/');
  const existing = fs.existsSync(confined) ? fs.readFileSync(confined, 'utf8') : null;
  const nextContent = params.computeNextContent(existing, confined);
  const correlationId = params.correlationId ?? `doc_${crypto.randomUUID()}`;

  if (dryRun) {
    const preSha = existing === null ? null : sha256Hex(existing);
    const postSha = sha256Hex(nextContent);
    const diffSummary = computeSimpleDiffSummary(existing, nextContent, relLabel);
    return {
      ok: true,
      tool: params.tool,
      workspaceId: ws.workspaceId,
      path: relLabel,
      dryRun: true,
      replayedIdempotency: false,
      preMutationSha256: preSha,
      postMutationSha256: postSha,
      diffSummary: host.redactor.redactString(diffSummary),
      backupRef: null,
      evidenceId: null,
    };
  }

  const policy = host.evaluatePermission({
    action: params.tool,
    category: 'DOC_MUTATION',
    mode: 'AUTO',
  });
  if (policy.decision !== 'ALLOW') {
    throw new Error(`DOC_MUTATION_DENIED: ${policy.reason}`);
  }

  const backupRootDir = path.join(path.resolve(params.dataDir), 'backups');
  const mut = mutateConfinedFileWithBackup({
    canonicalRootPath: canonicalRoot,
    requestedPath: params.filePath,
    allowedSubRoots: ws.allowedDocRoots,
    newContent: nextContent,
    backupRootDir,
    workspaceId: ws.workspaceId,
    correlationId,
    relLabel,
  });

  const redactedDiff = host.redactor.redactString(mut.diffSummary);
  host.auditEvidence.appendAudit({
    correlationId,
    actor: 'mcp-direct-doc',
    role: 'SYSTEM',
    eventType: 'DOC_MUTATION',
    decision: 'ALLOW',
    outcome: `${params.tool}:${relLabel}`,
    details: {
      workspaceId: ws.workspaceId,
      preMutationSha256: mut.preMutationSha256,
      postMutationSha256: mut.postMutationSha256,
      backupRef: mut.backupRef,
    },
  });

  const ev = host.auditEvidence.writeEvidence({
    producedByRole: 'SYSTEM',
    executionPath: 'DIRECT_DOC_WRITE',
    sessionId: null,
    correlationId,
    integrityStatus: 'VERIFIED',
    payload: {
      tool: params.tool,
      workspaceId: ws.workspaceId,
      path: relLabel,
      preMutationSha256: mut.preMutationSha256,
      postMutationSha256: mut.postMutationSha256,
      backupRef: mut.backupRef,
      diffSummary: redactedDiff,
    },
  });

  const result: DocMutationToolResult = {
    ok: true,
    tool: params.tool,
    workspaceId: ws.workspaceId,
    path: relLabel,
    dryRun: false,
    replayedIdempotency: false,
    preMutationSha256: mut.preMutationSha256,
    postMutationSha256: mut.postMutationSha256,
    diffSummary: redactedDiff,
    backupRef: mut.backupRef,
    evidenceId: ev.evidenceId,
  };
  writeCachedIdempotency(params.dataDir, params.tool, params.idempotencyKey, result);
  return result;
}

export function createDocFileTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    workspaceId: string;
    filePath: string;
    content: string;
    dryRun?: boolean;
    idempotencyKey?: string;
    correlationId?: string;
  },
): DocMutationToolResult {
  return executeBoundedDocMutation(host, {
    tool: 'create_doc_file',
    dataDir: params.dataDir,
    workspaceId: params.workspaceId,
    filePath: params.filePath,
    dryRun: params.dryRun,
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    computeNextContent: (existing) => {
      if (existing !== null) {
        throw new Error(`DOC_FILE_ALREADY_EXISTS: ${params.filePath}`);
      }
      return params.content;
    },
  });
}

export function updateDocFileTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    workspaceId: string;
    filePath: string;
    content: string;
    dryRun?: boolean;
    idempotencyKey?: string;
    correlationId?: string;
  },
): DocMutationToolResult {
  return executeBoundedDocMutation(host, {
    tool: 'update_doc_file',
    dataDir: params.dataDir,
    workspaceId: params.workspaceId,
    filePath: params.filePath,
    dryRun: params.dryRun,
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    computeNextContent: (existing) => {
      if (existing === null) {
        throw new Error(`DOC_FILE_NOT_FOUND: ${params.filePath}`);
      }
      return params.content;
    },
  });
}

export function patchDocFileTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    workspaceId: string;
    filePath: string;
    oldText: string;
    newText: string;
    dryRun?: boolean;
    idempotencyKey?: string;
    correlationId?: string;
  },
): DocMutationToolResult {
  return executeBoundedDocMutation(host, {
    tool: 'patch_doc_file',
    dataDir: params.dataDir,
    workspaceId: params.workspaceId,
    filePath: params.filePath,
    dryRun: params.dryRun,
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    computeNextContent: (existing) => {
      if (existing === null) {
        throw new Error(`DOC_FILE_NOT_FOUND: ${params.filePath}`);
      }
      if (!params.oldText || !existing.includes(params.oldText)) {
        throw new Error(`PATCH_TARGET_NOT_FOUND: ${params.filePath}`);
      }
      return existing.replace(params.oldText, params.newText);
    },
  });
}

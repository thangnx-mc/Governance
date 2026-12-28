import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveConfinedPath,
  type EvidenceRecord,
  type GovernanceCoreHost,
} from '@governance/core';
import {
  loadAllVerifiedWorkspaceApprovals,
  loadVerifiedWorkspaceApproval,
  type WorkspaceApprovalPayload,
} from '@governance/owner-cli/loader';

export const MAX_READ_BYTES = 128 * 1024;
const MAX_SEARCH_FILE_BYTES = 128 * 1024;
const MAX_LIST_ENTRIES = 500;

function isInsideSubroot(canonicalRoot: string, candidatePath: string, allowedSubroots: readonly string[]): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const candNorm = norm(candidatePath);
  for (const sub of allowedSubroots) {
    const subAbs = sub === '.' ? canonicalRoot : path.resolve(canonicalRoot, sub);
    if (!fs.existsSync(subAbs)) continue;
    const subReal = fs.realpathSync.native(subAbs);
    const subNorm = norm(subReal);
    if (candNorm === subNorm || candNorm.startsWith(subNorm + path.sep)) {
      return true;
    }
  }
  return false;
}

function isProtectedFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === '.git' ||
    lower === 'node_modules' ||
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower.endsWith('.dpapi.json')
  );
}

function walkPermittedFiles(
  canonicalRoot: string,
  startDir: string,
  out: string[],
  limit: number,
): void {
  if (out.length >= limit || !fs.existsSync(startDir)) return;
  const stat = fs.lstatSync(startDir);
  if (stat.isSymbolicLink()) return;
  if (!stat.isDirectory()) return;

  for (const entry of fs.readdirSync(startDir, { withFileTypes: true })) {
    if (out.length >= limit) break;
    if (isProtectedFilename(entry.name)) continue;
    const full = path.join(startDir, entry.name);
    const entryStat = fs.lstatSync(full);
    if (entryStat.isSymbolicLink()) continue;
    if (entryStat.isDirectory()) {
      walkPermittedFiles(canonicalRoot, full, out, limit);
    } else if (entryStat.isFile()) {
      out.push(path.relative(canonicalRoot, full).replace(/\\/g, '/'));
    }
  }
}

export function listWorkspacesTool(dataDir: string): {
  ok: true;
  workspaces: WorkspaceApprovalPayload[];
} {
  const workspaces = loadAllVerifiedWorkspaceApprovals(dataDir);
  return { ok: true, workspaces };
}

export function listProjectDocsTool(params: {
  dataDir: string;
  workspaceId: string;
  includeReadRoots?: boolean;
}): { ok: true; workspaceId: string; files: string[] } {
  const ws = loadVerifiedWorkspaceApproval(params.dataDir, params.workspaceId);
  const canonicalRoot = fs.realpathSync.native(ws.canonicalRootPath);
  const roots = params.includeReadRoots
    ? [...new Set([...ws.allowedDocRoots, ...ws.allowedReadRoots])]
    : ws.allowedDocRoots;
  const files = new Set<string>();
  for (const sub of roots) {
    const subAbs = resolveConfinedPath(sub, { canonicalRootPath: canonicalRoot });
    if (!fs.existsSync(subAbs)) continue;
    const subStat = fs.lstatSync(subAbs);
    if (subStat.isSymbolicLink()) continue;
    if (subStat.isFile()) {
      if (!isProtectedFilename(path.basename(subAbs))) {
        files.add(path.relative(canonicalRoot, subAbs).replace(/\\/g, '/'));
      }
    } else if (subStat.isDirectory()) {
      const collected: string[] = [];
      walkPermittedFiles(canonicalRoot, subAbs, collected, MAX_LIST_ENTRIES);
      for (const f of collected) files.add(f);
    }
  }
  return { ok: true, workspaceId: ws.workspaceId, files: [...files].sort() };
}

export function readProjectFileTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    workspaceId: string;
    filePath: string;
  },
): {
  ok: true;
  workspaceId: string;
  path: string;
  sizeBytes: number;
  truncated: boolean;
  fileText: string;
} {
  const ws = loadVerifiedWorkspaceApproval(params.dataDir, params.workspaceId);
  const canonicalRoot = fs.realpathSync.native(ws.canonicalRootPath);
  const confined = resolveConfinedPath(params.filePath, { canonicalRootPath: canonicalRoot });
  if (!fs.existsSync(confined)) {
    throw new Error(`FILE_NOT_FOUND: ${params.filePath}`);
  }
  const realFile = fs.realpathSync.native(confined);
  const allowedRoots = [...ws.allowedReadRoots, ...ws.allowedDocRoots];
  if (!isInsideSubroot(canonicalRoot, realFile, allowedRoots)) {
    throw new Error(`PATH_OUTSIDE_ALLOWED_READ_ROOTS: ${params.filePath}`);
  }
  const stat = fs.statSync(realFile);
  if (!stat.isFile()) {
    throw new Error(`NOT_A_FILE: ${params.filePath}`);
  }

  const toRead = Math.min(stat.size, MAX_READ_BYTES);
  const buf = Buffer.alloc(toRead);
  const fd = fs.openSync(realFile, 'r');
  try {
    let offset = 0;
    while (offset < toRead) {
      const n = fs.readSync(fd, buf, offset, toRead - offset, offset);
      if (n === 0) break;
      offset += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const rawText = buf.toString('utf8');
  const redacted = host.redactor.redactString(rawText);
  return {
    ok: true,
    workspaceId: ws.workspaceId,
    path: path.relative(canonicalRoot, realFile).replace(/\\/g, '/'),
    sizeBytes: stat.size,
    truncated: stat.size > MAX_READ_BYTES,
    fileText: redacted,
  };
}

export function searchProjectDocsTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    workspaceId: string;
    query: string;
    maxMatches?: number;
  },
): {
  ok: true;
  workspaceId: string;
  query: string;
  matches: Array<{ path: string; line: number; text: string }>;
} {
  if (!params.query || !params.query.trim()) {
    throw new Error('INVALID_SEARCH_QUERY');
  }
  const maxMatches = Math.min(Math.max(params.maxMatches ?? 50, 1), 200);
  const ws = loadVerifiedWorkspaceApproval(params.dataDir, params.workspaceId);
  const canonicalRoot = fs.realpathSync.native(ws.canonicalRootPath);
  const { files } = listProjectDocsTool({
    dataDir: params.dataDir,
    workspaceId: params.workspaceId,
    includeReadRoots: false,
  });

  const qLower = params.query.toLowerCase();
  const matches: Array<{ path: string; line: number; text: string }> = [];

  for (const rel of files) {
    if (matches.length >= maxMatches) break;
    const confined = resolveConfinedPath(rel, { canonicalRootPath: canonicalRoot });
    const stat = fs.statSync(confined);
    if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) continue;
    const text = host.redactor.redactString(fs.readFileSync(confined, 'utf8'));
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(qLower)) {
        matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 300) });
        if (matches.length >= maxMatches) break;
      }
    }
  }

  return {
    ok: true,
    workspaceId: ws.workspaceId,
    query: params.query,
    matches,
  };
}

export function inspectGitStateTool(params: {
  dataDir: string;
  workspaceId: string;
}): {
  ok: true;
  workspaceId: string;
  branch: string;
  headSha: string;
  statusShort: string[];
  recentCommits: string[];
} {
  const ws = loadVerifiedWorkspaceApproval(params.dataDir, params.workspaceId);
  const cwd = fs.realpathSync.native(ws.canonicalRootPath);
  const runGit = (args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

  const branch = runGit(['branch', '--show-current']);
  const headSha = runGit(['rev-parse', 'HEAD']);
  const statusRaw = runGit(['status', '--short']);
  const logRaw = runGit(['log', '-n', '5', '--oneline']);

  return {
    ok: true,
    workspaceId: ws.workspaceId,
    branch,
    headSha,
    statusShort: statusRaw ? statusRaw.split(/\r?\n/) : [],
    recentCommits: logRaw ? logRaw.split(/\r?\n/) : [],
  };
}

export function getEvidenceTool(
  host: GovernanceCoreHost,
  params: { evidenceId: string },
): { ok: true; evidence: EvidenceRecord | null } {
  const ev = host.auditEvidence.getEvidence(params.evidenceId);
  return {
    ok: true,
    evidence: ev ? host.redactor.redactValue(ev) : null,
  };
}

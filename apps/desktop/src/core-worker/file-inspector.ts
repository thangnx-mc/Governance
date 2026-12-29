import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfinedPath, SecretRedactor } from '@governance/core';
import type { ProjectFileEntry } from '../shared/ipc-schema.ts';

const MAX_READ_BYTES = 128 * 1024;
const redactor = new SecretRedactor();

function isHiddenOrProtectedEntry(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.git' || lower === 'state' || lower === '.env' || lower.startsWith('.env.')) {
    return true;
  }
  if (lower.endsWith('.dpapi.json')) {
    return true;
  }
  return false;
}

export function listProjectFiles(
  projectRoot: string,
  relativeDir = '',
): { ok: true; relativeDir: string; entries: ProjectFileEntry[] } {
  const canonicalRoot = fs.realpathSync(projectRoot);
  const targetDir = relativeDir.trim()
    ? resolveConfinedPath(relativeDir, { canonicalRootPath: canonicalRoot, mustExist: true })
    : canonicalRoot;
  const st = fs.lstatSync(targetDir);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new Error(`NOT_A_DIRECTORY: ${relativeDir}`);
  }

  const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
  const entries: ProjectFileEntry[] = [];
  for (const d of dirents) {
    if (isHiddenOrProtectedEntry(d.name) || d.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(targetDir, d.name);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) {
      continue;
    }
    const kind = lst.isDirectory() ? 'dir' : lst.isFile() ? 'file' : null;
    if (!kind) continue;
    const rel = path.relative(canonicalRoot, fullPath).replace(/\\/g, '/');
    entries.push({
      name: d.name,
      relativePath: rel,
      kind,
      sizeBytes: kind === 'file' ? lst.size : 0,
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const normalizedRel = path.relative(canonicalRoot, targetDir).replace(/\\/g, '/');
  return { ok: true, relativeDir: normalizedRel, entries };
}

export function readProjectFile(
  projectRoot: string,
  relativePath: string,
): { ok: true; relativePath: string; fileText: string; truncated: boolean; bytesRead: number } {
  const canonicalRoot = fs.realpathSync(projectRoot);
  const confined = resolveConfinedPath(relativePath, {
    canonicalRootPath: canonicalRoot,
    mustExist: true,
  });
  const st = fs.lstatSync(confined);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`NOT_A_REGULAR_FILE: ${relativePath}`);
  }

  const toRead = Math.min(st.size, MAX_READ_BYTES);
  const buf = Buffer.alloc(toRead);
  const fd = fs.openSync(confined, 'r');
  try {
    if (toRead > 0) {
      fs.readSync(fd, buf, 0, toRead, 0);
    }
  } finally {
    fs.closeSync(fd);
  }

  const rawText = buf.toString('utf8');
  const redactedText = redactor.redactString(rawText);
  const normalizedRel = path.relative(canonicalRoot, confined).replace(/\\/g, '/');
  return {
    ok: true,
    relativePath: normalizedRel,
    fileText: redactedText,
    truncated: st.size > MAX_READ_BYTES,
    bytesRead: toRead,
  };
}

export function getProjectDiff(
  projectRoot: string,
  relativePath?: string,
): { ok: true; isGitRepo: boolean; diffText: string } {
  const canonicalRoot = fs.realpathSync(projectRoot);
  let confinedRel: string | undefined;
  if (relativePath && relativePath.trim().length > 0) {
    const confined = resolveConfinedPath(relativePath, {
      canonicalRootPath: canonicalRoot,
      mustExist: false,
    });
    confinedRel = path.relative(canonicalRoot, confined).replace(/\\/g, '/');
  }

  try {
    const args = ['diff', '--no-color'];
    if (confinedRel) {
      args.push('--', confinedRel);
    }
    const stdout = execFileSync('git', args, {
      cwd: canonicalRoot,
      encoding: 'utf8',
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return {
      ok: true,
      isGitRepo: true,
      diffText: redactor.redactString(stdout),
    };
  } catch {
    return {
      ok: true,
      isGitRepo: false,
      diffText: '',
    };
  }
}

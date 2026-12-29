import path from 'node:path';

export function normalizeWinPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isPathInsideOrEqual(candidate: string, parent: string): boolean {
  const normCandidate = normalizeWinPath(candidate);
  const normParent = normalizeWinPath(parent);
  if (normCandidate === normParent) {
    return true;
  }
  const rel = path.relative(normParent, normCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Enforces that app data/keys (`dataDir`) and the Projects Root Directory never overlap.
 */
export function assertDataDirOutsideProjectsRoot(dataDir: string, projectsRootDir: string): void {
  if (isPathInsideOrEqual(dataDir, projectsRootDir)) {
    throw new Error('DATA_DIR_INSIDE_PROJECTS_ROOT: app dataDir and keys must stay outside projectsRootDir');
  }
  if (isPathInsideOrEqual(projectsRootDir, dataDir)) {
    throw new Error('PROJECTS_ROOT_INSIDE_DATA_DIR: projectsRootDir must not live inside app dataDir');
  }
}

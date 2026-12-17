// Governance v2 Project Registry (GOV-P1-1)
// Registers projects by canonical absolute path without copying or moving external source.

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const VALID_PROJECT_STATUSES = Object.freeze(['ACTIVE', 'ARCHIVED']);

const FORBIDDEN_PATH_SEGMENTS = new Set([
  '.git',
  'credentials',
  'state',
  'node_modules',
  'bin',
  'obj',
]);

class ProjectRegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProjectRegistryError';
    this.code = code;
  }
}

function isProtectedFileName(baseName) {
  const lower = String(baseName || '').toLowerCase();
  if (lower.endsWith('.dpapi.json')) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  return false;
}

function isInsideRoot(rootReal, targetReal) {
  const normRoot = path.resolve(rootReal).toLowerCase();
  const normTarget = path.resolve(targetReal).toLowerCase();
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function hasForbiddenSegment(relPath) {
  const parts = String(relPath).split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(part.toLowerCase())) return part;
    if (isProtectedFileName(part)) return part;
  }
  return null;
}

function canonicalizeRootPath(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim() || inputPath.includes('\0')) {
    throw new ProjectRegistryError('INVALID_ROOT_PATH', 'canonicalRootPath must be a non-empty string without null bytes.');
  }
  if (!path.isAbsolute(inputPath.trim())) {
    throw new ProjectRegistryError('INVALID_ROOT_PATH', 'canonicalRootPath must be an absolute path.');
  }
  const resolved = path.resolve(inputPath.trim());
  if (!fs.existsSync(resolved)) {
    throw new ProjectRegistryError('ROOT_NOT_FOUND', `Project root does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new ProjectRegistryError('INVALID_ROOT_PATH', `Project root must be a directory: ${resolved}`);
  }
  const realRoot = fs.realpathSync(resolved);
  const winRoot = path.parse(realRoot).root;
  if (realRoot.toLowerCase() === winRoot.toLowerCase()) {
    throw new ProjectRegistryError('PROHIBITED_ROOT_PATH', 'Drive root cannot be registered as a project.');
  }
  const localAppData = (process.env.LOCALAPPDATA || '').trim().toLowerCase();
  if (localAppData && isInsideRoot(path.join(localAppData, 'Governance', 'credentials'), realRoot)) {
    throw new ProjectRegistryError('PROHIBITED_ROOT_PATH', 'Credential directory cannot be registered as a project.');
  }
  return realRoot;
}

function normalizeAllowedReadRoots(rootReal, rawRoots) {
  const defaults = ['docs', 'reports', 'README.md'];
  const list = Array.isArray(rawRoots) && rawRoots.length > 0 ? rawRoots : defaults;
  const normalized = [];
  const seen = new Set();

  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) {
      throw new ProjectRegistryError('INVALID_READ_ROOT', 'allowedReadRoots entries must be non-empty relative paths.');
    }
    const trimmed = entry.trim();
    if (path.isAbsolute(trimmed)) {
      throw new ProjectRegistryError('INVALID_READ_ROOT', `allowedReadRoots entry must be relative: ${trimmed}`);
    }
    const resolved = path.resolve(rootReal, trimmed);
    if (!isInsideRoot(rootReal, resolved)) {
      throw new ProjectRegistryError('PATH_TRAVERSAL_BLOCKED', `allowedReadRoots escapes project root: ${trimmed}`);
    }
    const rel = path.relative(rootReal, resolved);
    if (!rel || rel.startsWith('..')) {
      throw new ProjectRegistryError('PATH_TRAVERSAL_BLOCKED', `Invalid allowedReadRoots entry: ${trimmed}`);
    }
    const bad = hasForbiddenSegment(rel);
    if (bad) {
      throw new ProjectRegistryError('PROHIBITED_PATH', `allowedReadRoots cannot include protected segment '${bad}'.`);
    }
    const key = rel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(rel);
    }
  }
  return normalized;
}

function createProjectRegistry(coreStore, options = {}) {
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => new Date().toISOString();

  function listProjects({ status } = {}) {
    const col = coreStore.readCollection('projects');
    if (status) {
      return col.projects.filter((p) => p.status === status);
    }
    return [...col.projects];
  }

  function getProject(projectId) {
    const col = coreStore.readCollection('projects');
    return col.projects.find((p) => p.projectId === projectId) || null;
  }

  function registerProject(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ProjectRegistryError('INVALID_INPUT', 'Project registration input must be an object.');
    }
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    if (!PROJECT_ID_RE.test(projectId)) {
      throw new ProjectRegistryError('INVALID_PROJECT_ID', 'projectId must match ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$.');
    }
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (name.length < 2 || name.length > 100) {
      throw new ProjectRegistryError('INVALID_PROJECT_NAME', 'name must be 2–100 characters.');
    }
    const status = input.status === undefined ? 'ACTIVE' : input.status;
    if (!VALID_PROJECT_STATUSES.includes(status)) {
      throw new ProjectRegistryError('INVALID_PROJECT_STATUS', `Unsupported project status: ${String(status)}`);
    }

    const col = coreStore.readCollection('projects');
    if (col.projects.some((p) => p.projectId === projectId)) {
      throw new ProjectRegistryError('PROJECT_ALREADY_EXISTS', `Project already registered: ${projectId}`);
    }

    const canonicalRootPath = canonicalizeRootPath(input.canonicalRootPath);
    const allowedReadRoots = normalizeAllowedReadRoots(canonicalRootPath, input.allowedReadRoots);
    const docsRoot = typeof input.docsRoot === 'string' && input.docsRoot.trim() ? input.docsRoot.trim() : 'docs';
    const reportsRoot = typeof input.reportsRoot === 'string' && input.reportsRoot.trim() ? input.reportsRoot.trim() : 'reports';

    for (const [label, sub] of [['docsRoot', docsRoot], ['reportsRoot', reportsRoot]]) {
      if (path.isAbsolute(sub) || !isInsideRoot(canonicalRootPath, path.resolve(canonicalRootPath, sub))) {
        throw new ProjectRegistryError('PATH_TRAVERSAL_BLOCKED', `${label} must stay inside project root.`);
      }
      if (hasForbiddenSegment(sub)) {
        throw new ProjectRegistryError('PROHIBITED_PATH', `${label} references a protected path segment.`);
      }
    }

    const now = nowFn();
    const record = {
      projectId,
      name,
      canonicalRootPath,
      docsRoot,
      reportsRoot,
      allowedReadRoots,
      status,
      registeredAtUtc: now,
      updatedAtUtc: now,
    };

    col.projects.push(record);
    coreStore.writeCollection('projects', col);
    coreStore.appendAudit('project_registered', {
      projectId: record.projectId,
      canonicalRootPath: record.canonicalRootPath,
      status: record.status,
    });
    return record;
  }

  function validateReadablePath(projectId, relativePath) {
    const project = getProject(projectId);
    if (!project) {
      throw new ProjectRegistryError('PROJECT_NOT_FOUND', `Unknown project: ${String(projectId)}`);
    }
    if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
      throw new ProjectRegistryError('INVALID_PATH', 'Requested path must be a non-empty relative string.');
    }
    const trimmed = relativePath.trim();
    if (path.isAbsolute(trimmed)) {
      throw new ProjectRegistryError('PATH_TRAVERSAL_BLOCKED', 'Absolute paths are not allowed.');
    }
    const candidate = path.resolve(project.canonicalRootPath, trimmed);
    if (!isInsideRoot(project.canonicalRootPath, candidate)) {
      throw new ProjectRegistryError('PATH_TRAVERSAL_BLOCKED', 'Path escapes project root.');
    }
    const relFromRoot = path.relative(project.canonicalRootPath, candidate);
    const bad = hasForbiddenSegment(relFromRoot);
    if (bad) {
      throw new ProjectRegistryError('PROHIBITED_PATH', `Access denied to protected path segment: ${bad}`);
    }

    const inAllowedRoot = project.allowedReadRoots.some((allowed) => {
      const allowedFull = path.resolve(project.canonicalRootPath, allowed);
      return isInsideRoot(allowedFull, candidate);
    });
    if (!inAllowedRoot) {
      throw new ProjectRegistryError('PATH_OUTSIDE_ALLOWED_ROOTS', 'Requested path is outside allowedReadRoots.');
    }

    if (fs.existsSync(candidate)) {
      const realCandidate = fs.realpathSync(candidate);
      if (!isInsideRoot(project.canonicalRootPath, realCandidate)) {
        throw new ProjectRegistryError('SYMLINK_ESCAPE_BLOCKED', 'Resolved symlink escapes project root.');
      }
      const realRel = path.relative(project.canonicalRootPath, realCandidate);
      const badReal = hasForbiddenSegment(realRel);
      if (badReal) {
        throw new ProjectRegistryError('PROHIBITED_PATH', `Resolved symlink targets protected segment: ${badReal}`);
      }
    }

    return {
      ok: true,
      projectId: project.projectId,
      canonicalRootPath: project.canonicalRootPath,
      relativePath: relFromRoot,
      resolvedPath: candidate,
    };
  }

  function checkProjectAccessibility(projectId) {
    const project = getProject(projectId);
    if (!project) {
      throw new ProjectRegistryError('PROJECT_NOT_FOUND', `Unknown project: ${String(projectId)}`);
    }
    const checkedAtUtc = nowFn();
    try {
      if (!fs.existsSync(project.canonicalRootPath)) {
        return { projectId, status: 'NOT_OBSERVED', accessible: false, checkedAtUtc, reason: 'Root directory missing.' };
      }
      const real = fs.realpathSync(project.canonicalRootPath);
      const stat = fs.statSync(real);
      if (!stat.isDirectory()) {
        return { projectId, status: 'ERROR', accessible: false, checkedAtUtc, reason: 'Root path is not a directory.' };
      }
      return { projectId, status: 'OBSERVED', accessible: true, checkedAtUtc, canonicalRootPath: real };
    } catch (err) {
      return { projectId, status: 'ERROR', accessible: false, checkedAtUtc, reason: err.message };
    }
  }

  return {
    listProjects,
    getProject,
    registerProject,
    validateReadablePath,
    checkProjectAccessibility,
  };
}

module.exports = {
  PROJECT_ID_RE,
  VALID_PROJECT_STATUSES,
  FORBIDDEN_PATH_SEGMENTS,
  ProjectRegistryError,
  isProtectedFileName,
  isInsideRoot,
  hasForbiddenSegment,
  canonicalizeRootPath,
  normalizeAllowedReadRoots,
  createProjectRegistry,
};

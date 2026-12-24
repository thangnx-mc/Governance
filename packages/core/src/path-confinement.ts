import fs from 'node:fs';
import path from 'node:path';

/**
 * Canonical path confinement, symlink/junction/dangling-link blocking,
 * and protected-segment enforcement (Component 15).
 */

const PROTECTED_SEGMENTS = new Set(['.git', 'state']);

function isProtectedFilename(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower.endsWith('.dpapi.json')) return true;
  if (PROTECTED_SEGMENTS.has(lower)) return true;
  return false;
}

function isWithinRoot(canonicalRoot: string, candidate: string): boolean {
  const rootNorm = path.resolve(canonicalRoot).toLowerCase();
  const candNorm = path.resolve(candidate).toLowerCase();
  if (candNorm === rootNorm) return true;
  const prefix = rootNorm.endsWith(path.sep) ? rootNorm : rootNorm + path.sep;
  return candNorm.startsWith(prefix);
}

function assertNoSymlinkOrJunction(rootCanonical: string, targetPath: string): void {
  const rel = path.relative(rootCanonical, targetPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`PATH_OUTSIDE_ROOT: ${targetPath}`);
  }
  const segments = rel.split(path.sep).filter(Boolean);
  let current = rootCanonical;
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`PATH_TRAVERSAL_BLOCKED: ${targetPath}`);
    }
    if (isProtectedFilename(seg)) {
      throw new Error(`PROTECTED_PATH_BLOCKED: ${seg}`);
    }
    current = path.join(current, seg);
    if (fs.existsSync(current)) {
      const lst = fs.lstatSync(current);
      if (lst.isSymbolicLink()) {
        throw new Error(`SYMLINK_OR_JUNCTION_BLOCKED: ${current}`);
      }
    } else {
      // Check dangling symlink via lstatSync directly
      try {
        const lst = fs.lstatSync(current);
        if (lst.isSymbolicLink()) {
          throw new Error(`DANGLING_SYMLINK_BLOCKED: ${current}`);
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') throw err;
      }
    }
  }
}

export interface ConfineOptions {
  canonicalRootPath: string;
  allowedSubRoots?: string[];
  mustExist?: boolean;
}

export function resolveConfinedPath(requestedPath: string, options: ConfineOptions): string {
  if (!requestedPath || requestedPath.includes('\0')) {
    throw new Error('INVALID_PATH');
  }
  if (requestedPath.split(/[\\/]/).some((s) => s === '..')) {
    throw new Error(`PATH_TRAVERSAL_BLOCKED: ${requestedPath}`);
  }

  const rootCanonical = fs.realpathSync(options.canonicalRootPath);
  const candidate = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(rootCanonical, requestedPath);

  if (!isWithinRoot(rootCanonical, candidate)) {
    throw new Error(`PATH_OUTSIDE_ROOT: ${requestedPath}`);
  }

  assertNoSymlinkOrJunction(rootCanonical, candidate);

  if (options.mustExist) {
    if (!fs.existsSync(candidate)) {
      throw new Error(`PATH_NOT_FOUND: ${requestedPath}`);
    }
    const resolvedReal = fs.realpathSync(candidate);
    if (!isWithinRoot(rootCanonical, resolvedReal)) {
      throw new Error(`REALPATH_ESCAPE_BLOCKED: ${requestedPath}`);
    }
  } else {
    // Verify deepest existing ancestor resolves inside root
    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!isWithinRoot(rootCanonical, realProbe)) {
        throw new Error(`REALPATH_ESCAPE_BLOCKED: ${requestedPath}`);
      }
    }
  }

  if (options.allowedSubRoots && options.allowedSubRoots.length > 0) {
    const allowed = options.allowedSubRoots.some((sub) => {
      const subAbs = path.isAbsolute(sub) ? path.resolve(sub) : path.resolve(rootCanonical, sub);
      return isWithinRoot(subAbs, candidate);
    });
    if (!allowed) {
      throw new Error(`PATH_OUTSIDE_ALLOWED_SUBROOTS: ${requestedPath}`);
    }
  }

  return candidate;
}

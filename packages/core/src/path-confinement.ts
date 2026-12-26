import fs from 'node:fs';
import path from 'node:path';

/**
 * Canonical path confinement, symlink/junction/dangling-link blocking,
 * and protected-segment enforcement (Component 15).
 */

const PROTECTED_SEGMENTS = new Set(['.git', 'state']);
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function normalizeWindowsSegment(name: string): string {
  return name.replace(/[. ]+$/, '').toLowerCase();
}

function isProtectedFilename(name: string): boolean {
  const lower = normalizeWindowsSegment(name);
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower.endsWith('.dpapi.json')) return true;
  if (PROTECTED_SEGMENTS.has(lower)) return true;
  return false;
}

function assertSafeSegment(seg: string, targetPath: string): void {
  if (/[\x00-\x1f]/.test(seg)) {
    throw new Error(`INVALID_PATH: ${targetPath}`);
  }
  if (/[. ]$/.test(seg)) {
    throw new Error(`TRAILING_DOT_OR_SPACE_BLOCKED: ${seg}`);
  }
  if (seg.includes(':')) {
    throw new Error(`NTFS_ADS_BLOCKED: ${seg}`);
  }
  const normalized = normalizeWindowsSegment(seg);
  if (WINDOWS_RESERVED_DEVICE_RE.test(normalized)) {
    throw new Error(`RESERVED_DEVICE_NAME_BLOCKED: ${seg}`);
  }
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
    assertSafeSegment(seg, targetPath);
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
  const normalizedReq = requestedPath.normalize('NFC');
  if (/^\\\\/.test(normalizedReq)) {
    throw new Error(`EXTENDED_OR_UNC_PATH_BLOCKED: ${requestedPath}`);
  }
  if (/^[A-Za-z]:(?![\\/])/.test(normalizedReq)) {
    throw new Error(`DRIVE_RELATIVE_PATH_BLOCKED: ${requestedPath}`);
  }
  if (normalizedReq.split(/[\\/]/).some((s) => s === '..')) {
    throw new Error(`PATH_TRAVERSAL_BLOCKED: ${requestedPath}`);
  }

  const rootCanonical = fs.realpathSync.native(options.canonicalRootPath);
  const candidate = path.isAbsolute(normalizedReq)
    ? path.resolve(normalizedReq)
    : path.resolve(rootCanonical, normalizedReq);

  if (!isWithinRoot(rootCanonical, candidate)) {
    throw new Error(`PATH_OUTSIDE_ROOT: ${requestedPath}`);
  }

  assertNoSymlinkOrJunction(rootCanonical, candidate);

  let canonicalCandidate = candidate;
  if (options.mustExist) {
    if (!fs.existsSync(candidate)) {
      throw new Error(`PATH_NOT_FOUND: ${requestedPath}`);
    }
    const resolvedReal = fs.realpathSync.native(candidate);
    if (!isWithinRoot(rootCanonical, resolvedReal)) {
      throw new Error(`REALPATH_ESCAPE_BLOCKED: ${requestedPath}`);
    }
    canonicalCandidate = resolvedReal;
  } else {
    // Verify deepest existing ancestor resolves inside root
    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync.native(probe);
      if (!isWithinRoot(rootCanonical, realProbe)) {
        throw new Error(`REALPATH_ESCAPE_BLOCKED: ${requestedPath}`);
      }
      const tail = path.relative(probe, candidate);
      canonicalCandidate = tail ? path.join(realProbe, tail) : realProbe;
    }
  }

  if (options.allowedSubRoots && options.allowedSubRoots.length > 0) {
    const validatedSubRoots = options.allowedSubRoots.map((sub) => {
      const normSub = sub.normalize('NFC');
      if (!normSub || normSub.includes('\0') || /^\\\\/.test(normSub) || /^[A-Za-z]:(?![\\/])/.test(normSub) || normSub.split(/[\\/]/).some((s) => s === '..')) {
        throw new Error(`INVALID_ALLOWED_SUBROOT: ${sub}`);
      }
      const subAbs = path.isAbsolute(normSub) ? path.resolve(normSub) : path.resolve(rootCanonical, normSub);
      const subReal = fs.existsSync(subAbs) ? fs.realpathSync.native(subAbs) : subAbs;
      if (!isWithinRoot(rootCanonical, subReal)) {
        throw new Error(`ALLOWED_SUBROOT_OUTSIDE_ROOT: ${sub}`);
      }
      return subReal;
    });
    const allowed = validatedSubRoots.some((subReal) => isWithinRoot(subReal, canonicalCandidate));
    if (!allowed) {
      throw new Error(`PATH_OUTSIDE_ALLOWED_SUBROOTS: ${requestedPath}`);
    }
  }

  return canonicalCandidate;
}

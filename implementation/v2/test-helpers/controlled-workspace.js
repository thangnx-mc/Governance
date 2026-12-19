'use strict';

const fs = require('node:fs');
const path = require('node:path');

function canonicalizePath(targetPath) {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function assertInsideControlledWorkspace(targetPath, root) {
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('CONTROLLED_WORKSPACE_ESCAPE: target path must be a non-empty string.');
  }
  if (!root || typeof root !== 'string') {
    throw new Error('CONTROLLED_WORKSPACE_ESCAPE: root path must be a non-empty string.');
  }
  const canonRoot = canonicalizePath(root);
  const canonTarget = canonicalizePath(targetPath);
  const normRoot = process.platform === 'win32' ? canonRoot.toLowerCase() : canonRoot;
  const normTarget = process.platform === 'win32' ? canonTarget.toLowerCase() : canonTarget;
  const rel = path.relative(normRoot, normTarget);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`CONTROLLED_WORKSPACE_ESCAPE: '${canonTarget}' is outside controlled workspace '${canonRoot}'.`);
  }
  return canonTarget;
}

function resolveControlledWorkspace(env = process.env) {
  const rawLocalAppData = env && typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  if (!rawLocalAppData || rawLocalAppData.includes('\0') || !path.isAbsolute(rawLocalAppData)) {
    throw new Error('CONTROLLED_WORKSPACE_UNAVAILABLE: LOCALAPPDATA must be set to an absolute path.');
  }
  const wsPath = path.resolve(rawLocalAppData, 'Governance', 'v2', 'test-workspace', 'gov-p1-5');
  try {
    fs.mkdirSync(wsPath, { recursive: true });
    return fs.realpathSync.native(wsPath);
  } catch (err) {
    throw new Error(`CONTROLLED_WORKSPACE_CREATE_FAILED: ${err && err.message ? err.message : String(err)}`);
  }
}

function removeControlledTempDir(dirPath, root) {
  if (!dirPath) return;
  const safeTarget = assertInsideControlledWorkspace(dirPath, root);
  fs.rmSync(safeTarget, { recursive: true, force: true });
}

function createWorkspaceTracker(env = process.env) {
  const tracked = new Set();
  let cachedRoot = null;

  function getRoot() {
    if (!cachedRoot) {
      cachedRoot = resolveControlledWorkspace(env);
    }
    return cachedRoot;
  }

  function makeTmpDir(prefix = 'gov-test-', t = null) {
    if (typeof prefix !== 'string' || !prefix.trim() || /[\\/]/.test(prefix) || prefix.includes('..')) {
      throw new Error(`CONTROLLED_WORKSPACE_INVALID_PREFIX: invalid temp prefix '${prefix}'.`);
    }
    const root = getRoot();
    const dir = fs.mkdtempSync(path.join(root, prefix));
    const verified = assertInsideControlledWorkspace(dir, root);
    tracked.add(verified);
    if (t && typeof t.after === 'function') {
      t.after(() => {
        tracked.delete(verified);
        removeControlledTempDir(verified, root);
      });
    }
    return verified;
  }

  function cleanupAll() {
    if (tracked.size === 0) return;
    const root = getRoot();
    for (const dir of [...tracked]) {
      tracked.delete(dir);
      removeControlledTempDir(dir, root);
    }
  }

  return {
    get root() {
      return getRoot();
    },
    makeTmpDir,
    cleanupAll
  };
}

module.exports = {
  resolveControlledWorkspace,
  assertInsideControlledWorkspace,
  removeControlledTempDir,
  createWorkspaceTracker
};

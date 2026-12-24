'use strict';

// Governance V2 Auditable Project Registration CLI (GOV-MCP-INDEPENDENT-EXECUTION-AND-VERIFICATION-01 Stage A)
// Registers or verifies a Governance project in the Core Store (`projects.json`) via core.registry.registerProject().
// Never modifies live Inbox or approves/dispatches tasks.

const path = require('node:path');
const { createGovernanceCore } = require('../../core/src/index');

function resolveDefaultDataDir(env = process.env) {
  const localAppData = env && typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  if (!localAppData || !path.isAbsolute(localAppData)) {
    const err = new Error('INVALID_LOCALAPPDATA: Absolute LOCALAPPDATA environment variable is required.');
    err.code = 'INVALID_LOCALAPPDATA';
    throw err;
  }
  return path.join(localAppData, 'Governance', 'v2');
}

function registerGovernanceProject({
  dataDir = null,
  projectId = 'gov-core',
  name = 'Governance Core',
  rootPath = 'C:\\PROJECT\\Governance',
  allowedReadRoots = ['docs', 'reports'],
  docsRoot = 'docs',
  reportsRoot = 'reports',
  activePhase = 'P1',
  description = 'Governance Core Project',
  verifyOnly = false,
  ownerSidOps = null,
  env = process.env,
} = {}) {
  const targetDataDir = dataDir || resolveDefaultDataDir(env);
  if (typeof targetDataDir !== 'string' || !path.isAbsolute(targetDataDir)) {
    const err = new Error('INVALID_DATA_DIR: dataDir must be an absolute path.');
    err.code = 'INVALID_DATA_DIR';
    throw err;
  }

  const core = createGovernanceCore({ dataDir: targetDataDir, ownerSidOps });
  const existing = core.registry.getProject(projectId);

  if (verifyOnly) {
    return {
      ok: Boolean(existing && existing.status === 'ACTIVE'),
      mode: 'verify',
      dataDir: targetDataDir,
      registered: Boolean(existing),
      active: Boolean(existing && existing.status === 'ACTIVE'),
      project: existing || null,
    };
  }

  if (existing && existing.status === 'ACTIVE') {
    const expectedRoot = path.resolve(rootPath).toLowerCase();
    const actualRoot = path.resolve(existing.canonicalRootPath).toLowerCase();
    if (expectedRoot !== actualRoot) {
      const err = new Error(
        `PROJECT_ROOT_MISMATCH: Project '${projectId}' is already registered at '${existing.canonicalRootPath}' (expected '${rootPath}').`
      );
      err.code = 'PROJECT_ROOT_MISMATCH';
      throw err;
    }
    return {
      ok: true,
      mode: 'already_registered',
      alreadyRegistered: true,
      dataDir: targetDataDir,
      project: existing,
    };
  }

  const registered = core.registry.registerProject({
    projectId,
    name,
    canonicalRootPath: rootPath,
    allowedReadRoots,
    docsRoot,
    reportsRoot,
    activePhase,
    description,
  });

  const verified = core.registry.getProject(projectId);
  if (!verified || verified.status !== 'ACTIVE') {
    const err = new Error(`PROJECT_VERIFY_FAILED: Project '${projectId}' failed post-registration verification.`);
    err.code = 'PROJECT_VERIFY_FAILED';
    throw err;
  }

  return {
    ok: true,
    mode: 'registered',
    alreadyRegistered: false,
    dataDir: targetDataDir,
    project: registered,
  };
}

function parseCliArgs(argv) {
  const out = { verifyOnly: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--verify-only') out.verifyOnly = true;
    else if (a === '--data-dir' && argv[i + 1]) out.dataDir = argv[++i];
    else if (a === '--project-id' && argv[i + 1]) out.projectId = argv[++i];
    else if (a === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (a === '--root-path' && argv[i + 1]) out.rootPath = argv[++i];
    else if (a === '--active-phase' && argv[i + 1]) out.activePhase = argv[++i];
  }
  return out;
}

if (require.main === module) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    const res = registerGovernanceProject(cli);
    console.log(`DATA_DIR=${res.dataDir}`);
    console.log(`MODE=${res.mode}`);
    console.log(`OK=${res.ok}`);
    if (res.project) {
      console.log(`PROJECT_ID=${res.project.projectId}`);
      console.log(`STATUS=${res.project.status}`);
      console.log(`ROOT_PATH=${res.project.canonicalRootPath}`);
    }
    if (!res.ok) process.exit(1);
  } catch (err) {
    console.error(`REGISTER_PROJECT_FAILED: ${err && err.code ? err.code : 'ERROR'}: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  resolveDefaultDataDir,
  registerGovernanceProject,
};

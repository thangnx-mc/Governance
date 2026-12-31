import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DESKTOP_ROOT = path.join(REPO_ROOT, 'apps', 'desktop');
const STAGE_DIR = path.join(DESKTOP_ROOT, '.stage-app');
const RELEASE_DIR = path.join(DESKTOP_ROOT, 'release');
const ROOT_NODE_MODULES = path.join(REPO_ROOT, 'node_modules');

const INTERNAL_WORKSPACES = [
  { name: '@governance/core', dir: path.join(REPO_ROOT, 'packages', 'core') },
  { name: '@governance/providers', dir: path.join(REPO_ROOT, 'packages', 'providers'), excludeBasenames: ['fake-adapter.js', 'fake-adapter.d.ts'] },
  { name: '@governance/owner-cli', dir: path.join(REPO_ROOT, 'packages', 'owner-cli') },
  { name: '@governance/mcp-server', dir: path.join(REPO_ROOT, 'packages', 'mcp-server') },
];

const EXTERNAL_PROD_DEPS = ['zod', '@modelcontextprotocol/sdk'];

function copyDirFiltered(srcDir, destDir, excludeBasenames = []) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (excludeBasenames.includes(entry.name)) continue;
    if (entry.name === 'test' || entry.name === 'tests' || entry.name === '.git' || /\.test\./i.test(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, excludeBasenames);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function collectProdDependencyTree(pkgName, visited = new Set()) {
  if (visited.has(pkgName)) return visited;
  const pkgDir = path.join(ROOT_NODE_MODULES, ...pkgName.split('/'));
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return visited;
  visited.add(pkgName);
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const deps = Object.keys(pkgJson.dependencies ?? {});
  for (const dep of deps) {
    collectProdDependencyTree(dep, visited);
  }
  return visited;
}

function copyExternalDep(pkgName, stageNodeModules) {
  const srcDir = path.join(ROOT_NODE_MODULES, ...pkgName.split('/'));
  const destDir = path.join(stageNodeModules, ...pkgName.split('/'));
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name === 'test' || entry.name === 'tests' || entry.name === '.git') continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// 1. Build all workspaces
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npmCmd, ['run', 'build'], {
  cwd: REPO_ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

// 2. Prepare clean staging directory with ZERO test tools, fake adapters, secrets, or dev data
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

const desktopPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, 'package.json'), 'utf8'));
const cleanAppPkg = {
  name: desktopPkg.name,
  version: desktopPkg.version,
  private: true,
  type: 'module',
  main: './dist/main/index.js',
  description: 'Governance Local-First Desktop App',
  author: 'Governance',
  dependencies: {
    '@governance/core': '*',
    '@governance/mcp-server': '*',
    '@governance/owner-cli': '*',
    '@governance/providers': '*',
    '@modelcontextprotocol/sdk': desktopPkg.dependencies?.['@modelcontextprotocol/sdk'] ?? '^1.32.3',
    zod: desktopPkg.dependencies?.zod ?? '^4.6.7',
  },
};
fs.writeFileSync(path.join(STAGE_DIR, 'package.json'), JSON.stringify(cleanAppPkg, null, 2), 'utf8');

copyDirFiltered(path.join(DESKTOP_ROOT, 'dist'), path.join(STAGE_DIR, 'dist'));
copyDirFiltered(path.join(DESKTOP_ROOT, 'preload'), path.join(STAGE_DIR, 'preload'));

const stageNodeModules = path.join(STAGE_DIR, 'node_modules');
fs.mkdirSync(stageNodeModules, { recursive: true });

// 3. Copy internal @governance/* workspace runtime artifacts (dist + clean package.json only)
for (const ws of INTERNAL_WORKSPACES) {
  const destWs = path.join(stageNodeModules, ...ws.name.split('/'));
  fs.mkdirSync(destWs, { recursive: true });
  const wsPkg = JSON.parse(fs.readFileSync(path.join(ws.dir, 'package.json'), 'utf8'));
  const cleanWsPkg = {
    name: wsPkg.name,
    version: wsPkg.version,
    type: wsPkg.type ?? 'module',
    ...(wsPkg.exports ? { exports: wsPkg.exports } : {}),
    ...(wsPkg.bin ? { bin: wsPkg.bin } : {}),
  };
  if (ws.name === '@governance/providers' && cleanWsPkg.exports && typeof cleanWsPkg.exports === 'object') {
    delete cleanWsPkg.exports['./testing'];
  }
  fs.writeFileSync(path.join(destWs, 'package.json'), JSON.stringify(cleanWsPkg, null, 2), 'utf8');
  copyDirFiltered(path.join(ws.dir, 'dist'), path.join(destWs, 'dist'), ws.excludeBasenames ?? []);
}

// 4. Copy exact production external dependency tree (no playwright-core, no vite, no typescript, no electron-builder)
const prodDepNames = new Set();
for (const rootDep of EXTERNAL_PROD_DEPS) {
  collectProdDependencyTree(rootDep, prodDepNames);
}
for (const depName of prodDepNames) {
  copyExternalDep(depName, stageNodeModules);
}

// 5. Run electron-builder (per-user NSIS, no admin, no certificate purchase)
const builderBin = path.join(
  ROOT_NODE_MODULES,
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder',
);
execFileSync(builderBin, ['--config', path.join(DESKTOP_ROOT, 'electron-builder.yml'), '--win', 'nsis'], {
  cwd: DESKTOP_ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  },
});

// 6. Remove staging directory after build
fs.rmSync(STAGE_DIR, { recursive: true, force: true });

const setupExe = path.join(RELEASE_DIR, 'Governance-Setup.exe');
if (!fs.existsSync(setupExe)) {
  throw new Error(`Expected installer not found at ${setupExe}`);
}
const stat = fs.statSync(setupExe);
console.log(JSON.stringify({ ok: true, installer: setupExe, sizeBytes: stat.size }));

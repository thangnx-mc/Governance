import fs from 'node:fs';
import path from 'node:path';

export type SystemExecutableName = 'cmd.exe' | 'powershell.exe' | 'taskkill.exe';

/**
 * Resolves a trusted Windows system executable from %SystemRoot%\System32.
 * Fails closed if the resolved executable does not exist.
 */
export function resolveSystemExecutable(name: SystemExecutableName): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  let candidate: string;
  if (name === 'cmd.exe') {
    candidate = path.join(systemRoot, 'System32', 'cmd.exe');
  } else if (name === 'taskkill.exe') {
    candidate = path.join(systemRoot, 'System32', 'taskkill.exe');
  } else if (name === 'powershell.exe') {
    candidate = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  } else {
    throw new Error(`UNSUPPORTED_SYSTEM_EXECUTABLE: ${String(name)}`);
  }
  if (!fs.existsSync(candidate)) {
    throw new Error(`SYSTEM_EXECUTABLE_NOT_FOUND: ${candidate}`);
  }
  const st = fs.statSync(candidate);
  if (!st.isFile()) {
    throw new Error(`SYSTEM_EXECUTABLE_NOT_FILE: ${candidate}`);
  }
  return fs.realpathSync(candidate);
}

function normalizeExclusionDir(dir: string): string {
  const resolved = path.resolve(dir);
  const canonical = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
  const trimmed = canonical.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

function isInsideExcludedDir(candidateDir: string, excludedNormalized: readonly string[]): boolean {
  const norm = normalizeExclusionDir(candidateDir);
  const sep = path.sep;
  for (const ex of excludedNormalized) {
    if (!ex) continue;
    if (norm === ex || norm.startsWith(`${ex}${sep}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a bare executable name from PATH while strictly excluding cwd and any
 * specified project directories (and never searching relative PATH entries like '.').
 */
export function resolveExecutableFromPathExcludingDirs(
  executableName: string,
  excludedDirs: readonly string[] = [],
): string {
  const trimmed = executableName.trim();
  if (!trimmed) {
    throw new Error('EMPTY_EXECUTABLE_NAME');
  }

  const excludedNormalized = [process.cwd(), ...excludedDirs]
    .filter((d) => typeof d === 'string' && d.trim().length > 0)
    .map(normalizeExclusionDir);

  if (path.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    const abs = path.resolve(trimmed);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`EXECUTABLE_NOT_FOUND: ${abs}`);
    }
    return fs.realpathSync(abs);
  }

  const pathVar = process.env.PATH || process.env.Path || '';
  const pathEntries = pathVar.split(path.delimiter);
  const hasExt = path.extname(trimmed).length > 0;
  const exts =
    process.platform === 'win32' && !hasExt ? ['.exe', '.cmd', '.bat', '.com'] : [''];

  for (const rawEntry of pathEntries) {
    const entry = rawEntry.trim().replace(/^"|"$/g, '');
    if (!entry || entry === '.' || entry === '..' || !path.isAbsolute(entry)) {
      continue;
    }
    if (isInsideExcludedDir(entry, excludedNormalized)) {
      continue;
    }
    for (const ext of exts) {
      const candidate = path.join(entry, `${trimmed}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return fs.realpathSync(candidate);
        }
      } catch {
        // Ignore unreadable entries and continue scanning PATH.
      }
    }
  }

  throw new Error(`EXECUTABLE_NOT_FOUND_IN_SAFE_PATH: ${trimmed}`);
}

/**
 * Resolves `git` from PATH while excluding cwd and any provided project directories.
 */
export function resolveGitExecutable(excludedDirs: readonly string[] = []): string {
  return resolveExecutableFromPathExcludingDirs('git', excludedDirs);
}

/**
 * Ensures NoDefaultCurrentDirectoryInExePath=1 is set on child process environments
 * so Windows CreateProcess/cmd will not search the current directory for executables.
 */
export function withSafeChildEnv<T extends NodeJS.ProcessEnv>(
  env: T,
): T & { NoDefaultCurrentDirectoryInExePath: '1' } {
  return {
    ...env,
    NoDefaultCurrentDirectoryInExePath: '1',
  };
}

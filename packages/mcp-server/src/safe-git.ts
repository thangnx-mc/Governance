import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveGitExecutable, withSafeChildEnv } from '@governance/core';

const execFileAsync = promisify(execFile);

function discoverLocalOverrides(cwd: string): string[] {
  const gitExe = resolveGitExecutable([cwd]);
  const args = ['config', '--local', '--includes', '--name-only', '--get-regexp', '^(filter|diff)\\.'];
  try {
    const out = execFileSync(gitExe, args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      env: withSafeChildEnv({
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
      }),
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((k) => k.length > 0 && !/[\x00-\x1f]/.test(k));
  } catch {
    return [];
  }
}

export function buildSafeGitArgs(cwd: string, gitArgs: readonly string[]): string[] {
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const localKeys = discoverLocalOverrides(cwd);
  const prefix: string[] = [
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-c',
    `core.hooksPath=${nullDevice}`,
    '-c',
    'diff.external=',
    '-c',
    'core.pager=cat',
    '-c',
    'protocol.ext.allow=never',
    '-c',
    'credential.helper=',
  ];
  for (const key of localKeys) {
    prefix.push('-c', `${key}=`);
  }

  const normalizedArgs = [...gitArgs];
  if (normalizedArgs[0] === 'diff') {
    normalizedArgs.splice(1, 0, '--no-ext-diff', '--no-textconv');
  }
  return [...prefix, ...normalizedArgs];
}

export function runSafeGitSync(
  cwd: string,
  gitArgs: readonly string[],
  options: Omit<ExecFileSyncOptionsWithStringEncoding, 'cwd' | 'encoding' | 'windowsHide'> = {},
): string {
  const gitExe = resolveGitExecutable([cwd]);
  const fullArgs = buildSafeGitArgs(cwd, gitArgs);
  return execFileSync(gitExe, fullArgs, {
    ...options,
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: withSafeChildEnv({
      ...process.env,
      ...options.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    }),
  });
}

export async function runSafeGitAsync(cwd: string, gitArgs: readonly string[]): Promise<string> {
  const gitExe = resolveGitExecutable([cwd]);
  const fullArgs = buildSafeGitArgs(cwd, gitArgs);
  const { stdout } = await execFileAsync(gitExe, fullArgs, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: withSafeChildEnv({
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    }),
  });
  return stdout;
}

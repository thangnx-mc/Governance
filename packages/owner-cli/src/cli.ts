import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  approveValidationManifest,
  approveWorkspaceRoots,
  assertInteractiveTty,
  type TtyContext,
} from './approval-store.ts';
import {
  loadAllVerifiedValidationManifests,
  loadAllVerifiedWorkspaceApprovals,
} from './loader.ts';

function parseFlags(args: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const cur = args[i];
    if (cur.startsWith('--')) {
      const key = cur.slice(2);
      const val = args[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error(`MISSING_FLAG_VALUE: --${key}`);
      }
      flags[key] = val;
      i++;
    }
  }
  return flags;
}

export function runOwnerCli(argv: string[], tty?: TtyContext): string {
  assertInteractiveTty(tty);
  const [cmd, ...rest] = argv;
  const flags = parseFlags(rest);
  const dataDir = flags['data-dir'];
  if (!dataDir) {
    throw new Error('MISSING_REQUIRED_FLAG: --data-dir');
  }

  if (cmd === 'approve-workspace') {
    const workspaceId = flags['workspace-id'];
    const rootPath = flags['root'];
    if (!workspaceId || !rootPath) {
      throw new Error('MISSING_REQUIRED_FLAG: --workspace-id and --root required');
    }
    const readRoots = flags['read-roots'] ? flags['read-roots'].split(',').map((s) => s.trim()).filter(Boolean) : ['.'];
    const docRoots = flags['doc-roots'] ? flags['doc-roots'].split(',').map((s) => s.trim()).filter(Boolean) : ['docs'];
    const res = approveWorkspaceRoots(
      {
        dataDir,
        workspaceId,
        name: flags['name'] ?? workspaceId,
        rootPath,
        allowedReadRoots: readRoots,
        allowedDocRoots: docRoots,
      },
      tty,
    );
    return JSON.stringify(res, null, 2);
  }

  if (cmd === 'approve-profile') {
    const manifestPath = flags['manifest'];
    if (!manifestPath) {
      throw new Error('MISSING_REQUIRED_FLAG: --manifest required');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const res = approveValidationManifest({ dataDir, manifest }, tty);
    return JSON.stringify(res, null, 2);
  }

  if (cmd === 'verify') {
    const workspaces = loadAllVerifiedWorkspaceApprovals(dataDir);
    const profiles = loadAllVerifiedValidationManifests(dataDir);
    return JSON.stringify({ ok: true, workspaces: workspaces.length, profiles: profiles.length }, null, 2);
  }

  throw new Error(`UNKNOWN_COMMAND: ${cmd ?? '(none)'}`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const out = runOwnerCli(process.argv.slice(2));
    process.stdout.write(out + '\n');
  } catch (err) {
    process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
    process.exitCode = 1;
  }
}

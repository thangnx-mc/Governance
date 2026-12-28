import fs from 'node:fs';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import {
  approveValidationManifest,
  approveWorkspaceRoots,
  assertInteractiveTty,
  createOAuthPairingCode,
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

export interface OwnerCliIo {
  writeOut: (text: string) => void;
  prompt: (question: string) => Promise<string>;
}

function defaultCliIo(): OwnerCliIo {
  return {
    writeOut: (text) => process.stdout.write(text),
    prompt: async (question) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}

export async function runOwnerCli(
  argv: string[],
  tty?: TtyContext,
  io: OwnerCliIo = defaultCliIo(),
): Promise<string> {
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
    const name = flags['name'] ?? workspaceId;

    io.writeOut(
      [
        '=== Workspace Approval Summary ===',
        `workspaceId:      ${workspaceId}`,
        `name:             ${name}`,
        `rootPath:         ${rootPath}`,
        `allowedReadRoots: ${readRoots.join(', ')}`,
        `allowedDocRoots:  ${docRoots.join(', ')}`,
        '',
      ].join('\n'),
    );
    const typed = (await io.prompt(`Re-type workspaceId (${workspaceId}) to confirm: `)).trim();
    if (typed !== workspaceId) {
      throw new Error(`OWNER_CONFIRMATION_MISMATCH: expected ${workspaceId}`);
    }

    const res = approveWorkspaceRoots(
      {
        dataDir,
        workspaceId,
        name,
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
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      profileId?: string;
      profileVersion?: string;
      executable?: string;
      args?: string[];
      cwd?: string;
      envAllowlist?: string[];
      timeoutMs?: number;
      maxOutputBytes?: number;
    };
    const profileId = manifest?.profileId ?? '';
    io.writeOut(
      [
        '=== Validation Profile Approval Summary ===',
        `profileId:      ${profileId}`,
        `profileVersion: ${manifest?.profileVersion ?? ''}`,
        `executable:     ${manifest?.executable ?? ''}`,
        `args:           ${JSON.stringify(manifest?.args ?? [])}`,
        `cwd:            ${manifest?.cwd ?? ''}`,
        `envAllowlist:   ${JSON.stringify(manifest?.envAllowlist ?? [])}`,
        `timeoutMs:      ${String(manifest?.timeoutMs ?? '')}`,
        '',
      ].join('\n'),
    );
    const typed = (await io.prompt(`Re-type profileId (${profileId}) to confirm: `)).trim();
    if (!profileId || typed !== profileId) {
      throw new Error(`OWNER_CONFIRMATION_MISMATCH: expected ${profileId}`);
    }

    const res = approveValidationManifest(
      { dataDir, manifest: manifest as Parameters<typeof approveValidationManifest>[0]['manifest'] },
      tty,
    );
    return JSON.stringify(res, null, 2);
  }

  if (cmd === 'create-pairing-code') {
    const res = createOAuthPairingCode({ dataDir }, tty);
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
  runOwnerCli(process.argv.slice(2))
    .then((out) => {
      process.stdout.write(out + '\n');
    })
    .catch((err) => {
      process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
      process.exitCode = 1;
    });
}

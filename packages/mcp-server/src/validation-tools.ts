import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  runVerifiedDiskValidationProfileAsync,
  type GovernanceCoreHost,
} from '@governance/core';
import { loadVerifiedValidationManifest } from '@governance/owner-cli/loader';

const execFileAsync = promisify(execFile);

async function tryReadCommitShaAsync(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function runValidationProfileTool(
  host: GovernanceCoreHost,
  params: {
    dataDir: string;
    profileId: string;
    correlationId?: string;
  },
) {
  const policy = host.evaluatePermission({
    action: 'run_validation_profile',
    category: 'VALIDATION_PROFILE',
    mode: 'AUTO',
  });
  if (policy.decision !== 'ALLOW') {
    throw new Error(`VALIDATION_PROFILE_DENIED: ${policy.reason}`);
  }

  const manifest = loadVerifiedValidationManifest(params.dataDir, params.profileId);
  const [run, commitSha] = await Promise.all([
    runVerifiedDiskValidationProfileAsync(params.dataDir, params.profileId),
    tryReadCommitShaAsync(manifest.cwd),
  ]);
  const correlationId = params.correlationId ?? `val_${crypto.randomUUID()}`;

  const stdout = host.redactor.redactString(run.stdout);
  const stderr = host.redactor.redactString(run.stderr);

  host.auditEvidence.appendAudit({
    correlationId,
    actor: 'mcp-direct-validation',
    role: 'SYSTEM',
    eventType: run.timedOut ? 'COMMAND_TIMED_OUT' : 'COMMAND_FINISHED',
    decision: 'ALLOW',
    outcome: `run_validation_profile:${params.profileId}:exit=${String(run.exitCode)}:timedOut=${String(run.timedOut)}`,
    details: {
      profileId: run.profileId,
      profileVersion: run.profileVersion,
      manifestHash: run.manifestHash,
      commitSha,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
    },
  });

  const ev = host.auditEvidence.writeEvidence({
    producedByRole: 'SYSTEM',
    executionPath: 'DIRECT_VALIDATION',
    sessionId: null,
    correlationId,
    integrityStatus: run.timedOut || run.exitCode !== 0 ? 'FAILED' : 'VERIFIED',
    payload: {
      profileId: run.profileId,
      profileVersion: run.profileVersion,
      manifestHash: run.manifestHash,
      commitSha,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      truncated: run.truncated,
      stdout,
      stderr,
    },
  });

  return {
    ok: !run.timedOut && run.exitCode === 0,
    profileId: run.profileId,
    profileVersion: run.profileVersion,
    manifestHash: run.manifestHash,
    commitSha,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    truncated: run.truncated,
    stdout,
    stderr,
    evidenceId: ev.evidenceId,
  };
}

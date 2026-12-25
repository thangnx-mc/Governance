import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ValidationProfileRegistry,
  computeManifestHash,
  readSecretDpapiFile,
  runBoundedValidationProfile,
  verifyOwnerOnlyNtfsAcl,
  writeSecretDpapiFile,
} from '../src/index.ts';
import { createIsolatedTestDir } from './test-workspace.ts';

test('Windows DPAPI CurrentUser + Owner-only NTFS ACL roundtrip and verification', (t) => {
  const dir = createIsolatedTestDir(t, 'dpapi-acl');
  const secretPath = path.join(dir, 'secrets', 'provider.dpapi.json');
  const secretVal = 'gov-test-api-key-0011223344';

  writeSecretDpapiFile(secretPath, secretVal);
  const aclCheck = verifyOwnerOnlyNtfsAcl(secretPath);
  assert.equal(aclCheck.verified, true, `Expected ACL verified, got ${aclCheck.reason}`);

  const decrypted = readSecretDpapiFile(secretPath);
  assert.equal(decrypted, secretVal);
});

test('Windows Job Object bounded validation profile: profileId-only, tamper fail-closed, sanitized env, timeout kill', async (t) => {
  const dir = createIsolatedTestDir(t, 'job-runner');
  const registry = new ValidationProfileRegistry();

  const okBase = {
    profileId: 'node-echo',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', 'console.log("OK:" + (process.env.GOV_SECRET_LEAK || "CLEAN"))'],
    cwd: dir,
    envAllowlist: ['SystemRoot', 'PATH'],
    timeoutMs: 5000,
    maxOutputBytes: 4096,
  };
  registry.registerApprovedManifest({
    ...okBase,
    manifestHash: computeManifestHash(okBase),
  });

  process.env.GOV_SECRET_LEAK = 'MUST_NOT_LEAK';
  t.after(() => { delete process.env.GOV_SECRET_LEAK; });

  const res = runBoundedValidationProfile(registry, 'node-echo');
  assert.equal(res.exitCode, 0);
  assert.equal(res.timedOut, false);
  assert.match(res.stdout, /OK:CLEAN/);

  // Unknown profile fails closed
  assert.throws(
    () => runBoundedValidationProfile(registry, 'unknown-profile'),
    /UNKNOWN_VALIDATION_PROFILE/,
  );

  // Tampered manifest fails closed
  const tampered = registry.resolveAndVerify('node-echo');
  tampered.args.push('--tamper');
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-echo'),
    /MANIFEST_TAMPERED/,
  );

  // Timeout terminates Job Object process tree
  const sleepBase = {
    profileId: 'node-timeout',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 10000)'],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 300,
    maxOutputBytes: 1024,
  };
  registry.registerApprovedManifest({
    ...sleepBase,
    manifestHash: computeManifestHash(sleepBase),
  });
  const timed = runBoundedValidationProfile(registry, 'node-timeout');
  assert.equal(timed.timedOut, true);

  // Fail-closed Win32 Job Object creation failure
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'CREATE_FAILED' }),
    /JOB_OBJECT_CREATE_FAILED/,
  );

  // Fail-closed Win32 SetInformationJobObject failure closes newly created handle
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'SET_INFO_FAILED' }),
    (err: Error) => /JOB_OBJECT_SET_INFO_FAILED/.test(err.message) && /HANDLE_CLOSED=True/.test(err.message),
  );

  // Helper: verify real OS process liveness and guarantee t.after() cleanup
  const isPidAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  const forceKillTree = (pid: number): void => {
    if (!Number.isFinite(pid) || pid <= 0 || !isPidAlive(pid)) return;
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* best-effort test cleanup */ }
  };
  const trackedPids: number[] = [];
  t.after(() => {
    for (const p of trackedPids) forceKillTree(p);
  });

  const registerTreeProfile = (profileId: string, pidFile: string, timeoutMs: number) => {
    const script = [
      `const fs = require('fs');`,
      `const { spawn } = require('child_process');`,
      `const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore', windowsHide: true });`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }));`,
      `setTimeout(() => {}, 15000);`,
    ].join(' ');
    const base = {
      profileId,
      profileVersion: '1.0.0',
      executable: process.execPath,
      args: ['-e', script],
      cwd: dir,
      envAllowlist: ['SystemRoot'],
      timeoutMs,
      maxOutputBytes: 1024,
    };
    registry.registerApprovedManifest({ ...base, manifestHash: computeManifestHash(base) });
  };

  // 1. Assignment failure + successful real Windows tree termination
  const markerPath = path.join(dir, 'should-not-exist.txt');
  const markerBase = {
    profileId: 'node-marker',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'RAN'), 500)`],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 3000,
    maxOutputBytes: 1024,
  };
  registry.registerApprovedManifest({
    ...markerBase,
    manifestHash: computeManifestHash(markerBase),
  });
  let assignErrMsg = '';
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-marker', { _testFailMode: 'ASSIGN_FAILED' }),
    (err: Error) => {
      assignErrMsg = err.message;
      return /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /CLEANUP_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message);
    },
  );
  const assignPid = Number(assignErrMsg.match(/pid=(\d+)/)?.[1]);
  trackedPids.push(assignPid);
  assert.equal(isPidAlive(assignPid), false);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(fs.existsSync(markerPath), false);

  // 2. Assignment failure + simulated taskkill failure + real parent-only fallback -> MUST fail closed (PROCESS_ONLY_TERMINATED)
  let parentOnlyMsg = '';
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'ASSIGN_FAILED_TASKKILL_FAILED' }),
    (err: Error) => {
      parentOnlyMsg = err.message;
      return (
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(err.message) &&
        /parentExited=True/.test(err.message) &&
        /SIMULATED_TASKKILL_FAILURE/.test(err.message)
      );
    },
  );
  const parentOnlyPid = Number(parentOnlyMsg.match(/pid=(\d+)/)?.[1]);
  trackedPids.push(parentOnlyPid);
  assert.equal(isPidAlive(parentOnlyPid), false);

  // 3. Assignment failure + unconfirmed termination -> real parent stays alive (parentExited=False), then cleaned up
  let unconfMsg = '';
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'ASSIGN_FAILED_UNCONFIRMED' }),
    (err: Error) => {
      unconfMsg = err.message;
      return (
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=TERMINATION_UNCONFIRMED/.test(err.message) &&
        /parentExited=False/.test(err.message)
      );
    },
  );
  const alivePid = Number(unconfMsg.match(/pid=(\d+)/)?.[1]);
  trackedPids.push(alivePid);
  // Real process was genuinely alive at the end of Terminate-ChildFailClosed (parentExited=False);
  // execFileSync waits for inherited pipe EOF until the child exits naturally, and t.after() ensures cleanup.
  forceKillTree(alivePid);

  // 4. Job termination failure on real timeout + real Windows tree fallback kills BOTH parent AND descendant
  const treeOkPids = path.join(dir, 'tree-ok-pids.json');
  registerTreeProfile('node-tree-ok', treeOkPids, 600);
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-tree-ok', { _testFailMode: 'TERMINATE_JOB_FAILED' }),
    (err: Error) => /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) && /FALLBACK_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message),
  );
  const okIds = JSON.parse(fs.readFileSync(treeOkPids, 'utf8')) as { parentPid: number; childPid: number };
  trackedPids.push(okIds.parentPid, okIds.childPid);
  assert.equal(isPidAlive(okIds.parentPid), false, 'Expected parent PID dead after taskkill /T');
  assert.equal(isPidAlive(okIds.childPid), false, 'Expected descendant PID dead after taskkill /T');

  // 5. Job termination failure on real timeout + unsuccessful fallback -> real parent & descendant stay alive, then cleaned up
  const treeFailPids = path.join(dir, 'tree-fail-pids.json');
  registerTreeProfile('node-tree-fail', treeFailPids, 600);
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-tree-fail', { _testFailMode: 'TERMINATE_JOB_FAILED_FALLBACK_FAILED' }),
    (err: Error) =>
      /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) &&
      /FATAL_CLEANUP_FAILED\(outcome=TERMINATION_UNCONFIRMED/.test(err.message) &&
      /parentExited=False/.test(err.message),
  );
  const failIds = JSON.parse(fs.readFileSync(treeFailPids, 'utf8')) as { parentPid: number; childPid: number };
  trackedPids.push(failIds.parentPid, failIds.childPid);
  forceKillTree(failIds.parentPid);
  forceKillTree(failIds.childPid);
});

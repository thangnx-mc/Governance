import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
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

  // P1.7 Assertion-safe process supervisor: registers PID files & explicit PIDs before assertions,
  // cleans up in try/finally + t.after(), and throws TEST_CLEANUP_VERIFICATION_FAILED if any process survives.
  const isPidAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  const forceKillTreeStrict = (pid: number): void => {
    if (!Number.isFinite(pid) || pid <= 0 || !isPidAlive(pid)) return;
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* check liveness below */ }
    if (isPidAlive(pid)) {
      throw new Error(`TEST_CLEANUP_VERIFICATION_FAILED: PID ${pid} remained alive after taskkill /T /F`);
    }
  };

  interface ProcessSupervisor {
    trackPid(pid: number): void;
    trackPidFile(pidFile: string): void;
  }

  const withProcessSupervisor = async (
    ctx: TestContext,
    fn: (sup: ProcessSupervisor) => Promise<void> | void,
  ): Promise<void> => {
    const pids = new Set<number>();
    const pidFiles = new Set<string>();
    const collectFromFiles = () => {
      for (const pf of pidFiles) {
        if (!fs.existsSync(pf)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(pf, 'utf8')) as { parentPid?: number; childPid?: number };
          if (typeof parsed.parentPid === 'number') pids.add(parsed.parentPid);
          if (typeof parsed.childPid === 'number') pids.add(parsed.childPid);
        } catch { /* ignore partial file */ }
      }
    };
    const cleanupAll = () => {
      collectFromFiles();
      const errors: string[] = [];
      for (const p of pids) {
        try {
          forceKillTreeStrict(p);
        } catch (err) {
          errors.push((err as Error).message);
        }
      }
      if (errors.length > 0) {
        throw new Error(errors.join('; '));
      }
    };
    ctx.after(cleanupAll);
    try {
      await fn({
        trackPid: (p) => { if (Number.isFinite(p) && p > 0) pids.add(p); },
        trackPidFile: (pf) => { pidFiles.add(pf); },
      });
    } finally {
      cleanupAll();
    }
  };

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

  await withProcessSupervisor(t, async (sup) => {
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
    registry.registerApprovedManifest({ ...markerBase, manifestHash: computeManifestHash(markerBase) });

    let assignErrMsg = '';
    assert.throws(
      () => runBoundedValidationProfile(registry, 'node-marker', { _testFailMode: 'ASSIGN_FAILED' }),
      (err: Error) => {
        assignErrMsg = err.message;
        return /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /CLEANUP_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message);
      },
    );
    const assignPid = Number(assignErrMsg.match(/pid=(\d+)/)?.[1]);
    sup.trackPid(assignPid);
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
    sup.trackPid(Number(parentOnlyMsg.match(/pid=(\d+)/)?.[1]));

    // 3. Assignment failure + unconfirmed termination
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
    sup.trackPid(Number(unconfMsg.match(/pid=(\d+)/)?.[1]));

    // 4. Job termination failure on real timeout + real Windows tree fallback kills BOTH parent AND descendant
    const treeOkPids = path.join(dir, 'tree-ok-pids.json');
    sup.trackPidFile(treeOkPids);
    registerTreeProfile('node-tree-ok', treeOkPids, 600);
    assert.throws(
      () => runBoundedValidationProfile(registry, 'node-tree-ok', { _testFailMode: 'TERMINATE_JOB_FAILED' }),
      (err: Error) => /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) && /FALLBACK_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message),
    );
    const okIds = JSON.parse(fs.readFileSync(treeOkPids, 'utf8')) as { parentPid: number; childPid: number };
    assert.equal(isPidAlive(okIds.parentPid), false);
    assert.equal(isPidAlive(okIds.childPid), false);

    // 5. Job termination failure + unsuccessful fallback
    const treeFailPids = path.join(dir, 'tree-fail-pids.json');
    sup.trackPidFile(treeFailPids);
    registerTreeProfile('node-tree-fail', treeFailPids, 600);
    assert.throws(
      () => runBoundedValidationProfile(registry, 'node-tree-fail', { _testFailMode: 'TERMINATE_JOB_FAILED_FALLBACK_FAILED' }),
      (err: Error) =>
        /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=TERMINATION_UNCONFIRMED/.test(err.message) &&
        /parentExited=False/.test(err.message),
    );

    // 6. P1.6 Bounded taskkill helper: nonzero exit, timeout + helper killed, helper termination failure, large stdout/stderr without deadlock
    assert.throws(
      () =>
        runBoundedValidationProfile(registry, 'node-timeout', {
          _testFailMode: 'ASSIGN_FAILED',
          _testTaskkillOverride: { executable: process.execPath, args: ['-e', 'process.exit(2)'], timeoutMs: 2000 },
        }),
      (err: Error) => /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /PROCESS_ONLY_TERMINATED/.test(err.message) && /TASKKILL_EXIT_2/.test(err.message),
    );

    let timeoutHelperMsg = '';
    assert.throws(
      () =>
        runBoundedValidationProfile(registry, 'node-timeout', {
          _testFailMode: 'ASSIGN_FAILED',
          _testTaskkillOverride: { executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 15000)'], timeoutMs: 250 },
        }),
      (err: Error) => {
        timeoutHelperMsg = err.message;
        return /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /HELPER_TIMED_OUT\(250ms\)_HELPER_KILLED_EXITED=True/.test(err.message);
      },
    );
    const timedHelperPid = Number(timeoutHelperMsg.match(/helperPid=(\d+)/)?.[1]);
    sup.trackPid(timedHelperPid);
    assert.equal(isPidAlive(timedHelperPid), false);

    let failHelperMsg = '';
    assert.throws(
      () =>
        runBoundedValidationProfile(registry, 'node-timeout', {
          _testFailMode: 'ASSIGN_FAILED',
          _testTaskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            simulateHelperKillFailure: true,
          },
        }),
      (err: Error) => {
        failHelperMsg = err.message;
        return /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /HELPER_TERMINATION_FAILED/.test(err.message);
      },
    );
    const leakedHelperPid = Number(failHelperMsg.match(/helperPid=(\d+)/)?.[1]);
    sup.trackPid(leakedHelperPid);
    forceKillTreeStrict(leakedHelperPid);

    // Large stdout + stderr (200 KB each) drained asynchronously without deadlock
    assert.throws(
      () =>
        runBoundedValidationProfile(registry, 'node-timeout', {
          _testFailMode: 'ASSIGN_FAILED',
          _testTaskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'process.stdout.write("A".repeat(200000)); process.stderr.write("B".repeat(200000)); process.exit(2);'],
            timeoutMs: 3000,
          },
        }),
      (err: Error) => /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /TASKKILL_EXIT_2/.test(err.message),
    );
  });

  // 7. P1.7 Deliberate assertion-failure cleanup test: proves parent & descendant are killed even when an assertion fails
  const delibPidFile = path.join(dir, 'delib-fail-pids.json');
  await assert.rejects(
    async () => {
      await withProcessSupervisor(t, async (sup) => {
        sup.trackPidFile(delibPidFile);
        const child = spawn(
          process.execPath,
          [
            '-e',
            `const fs=require('fs'), {spawn}=require('child_process'); const c=spawn(process.execPath,['-e','setTimeout(()=>{},15000)'],{stdio:'ignore',windowsHide:true}); fs.writeFileSync(${JSON.stringify(delibPidFile)}, JSON.stringify({parentPid:process.pid, childPid:c.pid})); setTimeout(()=>{},15000);`,
          ],
          { stdio: 'ignore', windowsHide: true },
        );
        sup.trackPid(child.pid!);
        for (let i = 0; i < 40 && !fs.existsSync(delibPidFile); i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        assert.equal(fs.existsSync(delibPidFile), true);
        assert.fail('DELIBERATE_ASSERTION_FAILURE_FOR_CLEANUP_TEST');
      });
    },
    /DELIBERATE_ASSERTION_FAILURE_FOR_CLEANUP_TEST/,
  );
  const delibIds = JSON.parse(fs.readFileSync(delibPidFile, 'utf8')) as { parentPid: number; childPid: number };
  assert.equal(isPidAlive(delibIds.parentPid), false, 'Parent PID must be dead after deliberate assertion failure');
  assert.equal(isPidAlive(delibIds.childPid), false, 'Descendant PID must be dead after deliberate assertion failure');
});

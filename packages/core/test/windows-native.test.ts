import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as coreExports from '../src/index.ts';
import {
  AuditAndEvidenceStore,
  FileOwnershipLockManager,
  GovernanceCoreHost,
  GovernanceStorage,
  OwnerTokenReplayGuard,
  PermissionSettingsStore,
  SecretRedactor,
  ValidationProfileRegistry,
  buildSanitizedChildEnv,
  computeManifestHash,
  isDeniedSecretEnvKey,
  readSecretDpapiFile,
  runBoundedValidationProfile,
  verifyOwnerOnlyNtfsAcl,
  writeSecretDpapiFile,
} from '../src/index.ts';
import { runBoundedValidationProfileForTest } from './windows-job-runner-test-harness.ts';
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
  const okManifest = { ...okBase, manifestHash: computeManifestHash(okBase) };

  // Production registry ALWAYS fails closed in Phase 0 (no internal channel-binding backdoor)
  assert.throws(
    () => registry.registerApprovedManifest(okManifest, { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );

  process.env.GOV_SECRET_LEAK = 'MUST_NOT_LEAK';
  t.after(() => { delete process.env.GOV_SECRET_LEAK; });

  const res = runBoundedValidationProfileForTest(okManifest);
  assert.equal(res.exitCode, 0);
  assert.equal(res.timedOut, false);
  assert.match(res.stdout, /OK:CLEAN/);

  // P1.10 Production API boundary: no test hooks, no override options, arity === 2
  assert.equal(runBoundedValidationProfile.length, 2);
  assert.equal('runBoundedValidationProfileForTest' in coreExports, false);
  assert.equal('executeBoundedValidationProfileInternal' in coreExports, false);
  for (const exportName of Object.keys(coreExports)) {
    assert.equal(exportName.startsWith('_test'), false, `Unexpected test export: ${exportName}`);
  }
  const prodBoundaryMarker = path.join(dir, 'p110-prod-override-should-not-run.txt');
  const prodBoundaryPidLog = path.join(dir, 'p110-prod-pids-should-not-exist.jsonl');
  assert.throws(
    () =>
      (
        runBoundedValidationProfile as unknown as (
          r: ValidationProfileRegistry,
          p: string,
          extra: Record<string, unknown>,
        ) => ReturnType<typeof runBoundedValidationProfile>
      )(registry, 'node-echo', {
        _testFailMode: 'ASSIGN_FAILED',
        failMode: 'ASSIGN_FAILED',
        _testTaskkillOverride: {
          executable: process.execPath,
          args: ['-e', `require('fs').writeFileSync(${JSON.stringify(prodBoundaryMarker)}, 'RAN')`],
        },
        taskkillOverride: {
          executable: process.execPath,
          args: ['-e', `require('fs').writeFileSync(${JSON.stringify(prodBoundaryMarker)}, 'RAN')`],
        },
        _testPidLogPath: prodBoundaryPidLog,
        pidLogPath: prodBoundaryPidLog,
      }),
    /UNKNOWN_VALIDATION_PROFILE/,
  );
  assert.equal(fs.existsSync(prodBoundaryMarker), false);
  assert.equal(fs.existsSync(prodBoundaryPidLog), false);

  // Unknown profile fails closed
  assert.throws(
    () => runBoundedValidationProfile(registry, 'unknown-profile'),
    /UNKNOWN_VALIDATION_PROFILE/,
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
  const timeoutManifest = { ...sleepBase, manifestHash: computeManifestHash(sleepBase) };
  const timed = runBoundedValidationProfileForTest(timeoutManifest);
  assert.equal(timed.timedOut, true);

  // Fail-closed Win32 Job Object creation failure
  assert.throws(
    () => runBoundedValidationProfileForTest(timeoutManifest, { failMode: 'CREATE_FAILED' }),
    /JOB_OBJECT_CREATE_FAILED/,
  );

  // Fail-closed Win32 SetInformationJobObject failure closes newly created handle
  assert.throws(
    () => runBoundedValidationProfileForTest(timeoutManifest, { failMode: 'SET_INFO_FAILED' }),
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
    runnerPidLogPath: string;
    trackPid(pid: number): void;
    trackPidFile(pidFile: string): void;
    readRunnerPids(): Array<{ kind: string; pid: number }>;
  }

  let supSeq = 0;
  const withProcessSupervisor = async (
    ctx: TestContext,
    fn: (sup: ProcessSupervisor) => Promise<void> | void,
  ): Promise<void> => {
    supSeq++;
    const runnerPidLogPath = path.join(dir, `runner-pids-${supSeq}.jsonl`);
    const pids = new Set<number>();
    const pidFiles = new Set<string>();
    let cleaned = false;
    const readRunnerPids = (): Array<{ kind: string; pid: number }> => {
      if (!fs.existsSync(runnerPidLogPath)) return [];
      return fs
        .readFileSync(runnerPidLogPath, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { kind: string; pid: number });
    };
    const collectAllPids = () => {
      for (const entry of readRunnerPids()) {
        if (typeof entry.pid === 'number') pids.add(entry.pid);
      }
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
      if (cleaned) return;
      collectAllPids();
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
      cleaned = true;
    };
    ctx.after(cleanupAll);
    try {
      await fn({
        runnerPidLogPath,
        trackPid: (p) => { if (Number.isFinite(p) && p > 0) pids.add(p); },
        trackPidFile: (pf) => { pidFiles.add(pf); },
        readRunnerPids,
      });
    } finally {
      cleanupAll();
    }
  };

  const buildTreeManifest = (profileId: string, pidFile: string, timeoutMs: number) => {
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
    return { ...base, manifestHash: computeManifestHash(base) };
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
    const markerManifest = { ...markerBase, manifestHash: computeManifestHash(markerBase) };

    assert.throws(
      () =>
        runBoundedValidationProfileForTest(markerManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /CLEANUP_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message),
    );
    const assignPids = sup.readRunnerPids();
    assert.ok(assignPids.some((e) => e.kind === 'parent'));
    assert.ok(assignPids.some((e) => e.kind === 'helper'));
    for (const e of assignPids) assert.equal(isPidAlive(e.pid), false);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(fs.existsSync(markerPath), false);

    // 2. Assignment failure + simulated taskkill failure + real parent-only fallback -> MUST fail closed (PROCESS_ONLY_TERMINATED)
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED_TASKKILL_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(err.message) &&
        /parentExited=True/.test(err.message) &&
        /SIMULATED_TASKKILL_FAILURE/.test(err.message),
    );

    // 3. Assignment failure + unconfirmed termination
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED_UNCONFIRMED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=TERMINATION_UNCONFIRMED/.test(err.message) &&
        /parentExited=False/.test(err.message),
    );

    // 4. Job termination failure on real timeout + real Windows tree fallback kills BOTH parent AND descendant
    const treeOkPids = path.join(dir, 'tree-ok-pids.json');
    sup.trackPidFile(treeOkPids);
    const treeOkManifest = buildTreeManifest('node-tree-ok', treeOkPids, 600);
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(treeOkManifest, {
          failMode: 'TERMINATE_JOB_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) && /FALLBACK_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message),
    );
    const okIds = JSON.parse(fs.readFileSync(treeOkPids, 'utf8')) as { parentPid: number; childPid: number };
    assert.equal(isPidAlive(okIds.parentPid), false);
    assert.equal(isPidAlive(okIds.childPid), false);

    // 5. Job termination failure + unsuccessful fallback
    const treeFailPids = path.join(dir, 'tree-fail-pids.json');
    sup.trackPidFile(treeFailPids);
    const treeFailManifest = buildTreeManifest('node-tree-fail', treeFailPids, 600);
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(treeFailManifest, {
          failMode: 'TERMINATE_JOB_FAILED_FALLBACK_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) =>
        /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=TERMINATION_UNCONFIRMED/.test(err.message) &&
        /parentExited=False/.test(err.message),
    );

    // 6. P1.6 & P1.8 Bounded taskkill helper: nonzero exit, timeout, helper termination failure, large output, and disposal failure
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: { executable: process.execPath, args: ['-e', 'process.exit(2)'], timeoutMs: 2000 },
        }),
      (err: Error) => /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /PROCESS_ONLY_TERMINATED/.test(err.message) && /TASKKILL_EXIT_2/.test(err.message),
    );

    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: { executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 15000)'], timeoutMs: 250 },
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /HELPER_TIMED_OUT\(250ms\)_HELPER_TERMINATED_INITIAL/.test(err.message) &&
        /helperExited=True/.test(err.message),
    );

    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            simulateHelperKillFailure: true,
            simulateSecondaryHelperKillFailure: true,
          },
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /HELPER_CLEANUP_UNCONFIRMED/.test(err.message) &&
        /SIMULATED_INITIAL_HELPER_KILL_FAILURE/.test(err.message) &&
        /SIMULATED_SECONDARY_HELPER_KILL_FAILURE/.test(err.message),
    );

    // P1.8 Disposal failure on exit-0 helper MUST force ok=false and NEVER report PROCESS_TREE_TERMINATED
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'process.exit(0)'],
            timeoutMs: 2000,
            simulateHelperDisposeFailure: true,
          },
        }),
      (err: Error) =>
        /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
        /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(err.message) &&
        !/PROCESS_TREE_TERMINATED/.test(err.message) &&
        /HELPER_DISPOSE_FAILED\(SIMULATED_HELPER_DISPOSE_FAILURE\)/.test(err.message),
    );

    // P1.8 Disposal failure on nonzero-exit helper preserves BOTH TASKKILL_EXIT_2 and HELPER_DISPOSE_FAILED
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'process.exit(2)'],
            timeoutMs: 2000,
            simulateHelperDisposeFailure: true,
          },
        }),
      (err: Error) =>
        /TASKKILL_EXIT_2/.test(err.message) && /HELPER_DISPOSE_FAILED\(SIMULATED_HELPER_DISPOSE_FAILURE\)/.test(err.message),
    );

    // Large stdout + stderr (200 KB each) drained asynchronously without deadlock
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'process.stdout.write("A".repeat(200000)); process.stderr.write("B".repeat(200000)); process.exit(2);'],
            timeoutMs: 3000,
          },
        }),
      (err: Error) => /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /TASKKILL_EXIT_2/.test(err.message),
    );

    // 6b. P1.11 PID observer failures MUST NOT prevent containment, termination, or cleanup
    // P1.11a Real unwritable PID log path (existing directory) on timeout profile: parent still contained & terminated by Job Object
    const unwritableDir = path.join(dir, 'unwritable-pidlog-dir');
    fs.mkdirSync(unwritableDir, { recursive: true });
    let capturedParentPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          pidLogPath: unwritableDir,
        }),
      (err: Error) => {
        const m = /PID_OBSERVER_FAILED\(kind=parent, pid=(\d+),/.exec(err.message);
        if (m) capturedParentPid = Number(m[1]);
        return Boolean(m) && /PROCESS_CONTAINED_AND_EXITED\(pid=\d+, timedOut=True, hasExited=True\)/.test(err.message);
      },
    );
    assert.ok(capturedParentPid > 0);
    sup.trackPid(capturedParentPid);
    assert.equal(isPidAlive(capturedParentPid), false);

    // P1.11b Simulated parent PID observer failure during ASSIGN_FAILED: parent still terminated via taskkill tree kill
    let simParentFailPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          simulateParentObserverFailure: true,
        }),
      (err: Error) => {
        const m = /PID_OBSERVER_FAILED\(kind=parent, pid=(\d+), error=SIMULATED_PID_OBSERVER_FAILURE\)/.exec(err.message);
        if (m) simParentFailPid = Number(m[1]);
        return (
          Boolean(m) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
          /CLEANUP_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(err.message)
        );
      },
    );
    assert.ok(simParentFailPid > 0);
    sup.trackPid(simParentFailPid);
    assert.equal(isPidAlive(simParentFailPid), false);

    // P1.11c Simulated helper PID observer failure on timed-out helper: helper still boundedly killed & disposed
    let simHelperFailPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          simulateHelperObserverFailure: true,
          taskkillOverride: { executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 15000)'], timeoutMs: 250 },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /PID_OBSERVER_FAILED\(kind=helper, pid=(\d+), error=SIMULATED_PID_OBSERVER_FAILURE\)/.exec(msg);
        if (m) simHelperFailPid = Number(m[1]);
        return (
          Boolean(m) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(250ms\)_HELPER_TERMINATED_INITIAL/.test(msg) &&
          /helperExited=True/.test(msg)
        );
      },
    );
    assert.ok(simHelperFailPid > 0);
    sup.trackPid(simHelperFailPid);
    assert.equal(isPidAlive(simHelperFailPid), false);

    // P1.11d Simulated helper PID observer failure + both initial & secondary kill failures: explicit failure reported, never claims PROCESS_TREE_TERMINATED
    let simHelperLeakFailPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          simulateHelperObserverFailure: true,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            simulateHelperKillFailure: true,
            simulateSecondaryHelperKillFailure: true,
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /PID_OBSERVER_FAILED\(kind=helper, pid=(\d+), error=SIMULATED_PID_OBSERVER_FAILURE\)/.exec(msg);
        if (m) simHelperLeakFailPid = Number(m[1]);
        return (
          Boolean(m) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_CLEANUP_UNCONFIRMED/.test(msg) &&
          /helperExited=False/.test(msg)
        );
      },
    );
    assert.ok(simHelperLeakFailPid > 0);
    sup.trackPid(simHelperLeakFailPid);

    // 6c. P1.12 Two-stage bounded helper termination & actual OS process-state verification (before supervisor cleanup)
    // P1.12a Initial helper termination succeeds -> helper & parent both dead immediately after runner returns
    let p112aParentPid = 0;
    let p112aHelperPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: { executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 15000)'], timeoutMs: 250 },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        if (pm) {
          p112aParentPid = Number(pm[1]);
          p112aHelperPid = Number(pm[2]);
        }
        return (
          Boolean(pm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(250ms\)_HELPER_TERMINATED_INITIAL/.test(msg) &&
          /helperExited=True/.test(msg)
        );
      },
    );
    assert.ok(p112aParentPid > 0 && p112aHelperPid > 0);
    assert.equal(isPidAlive(p112aHelperPid), false);
    assert.equal(isPidAlive(p112aParentPid), false);

    // P1.12b Initial helper termination fails (simulated) and secondary taskkill tree termination completes normally -> all 3 PIDs dead BEFORE supervisor cleanup
    let p112bParentPid = 0;
    let p112bHelperPid = 0;
    let p112bSecondaryPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            simulateHelperKillFailure: true,
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_COMPLETED, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        if (pm) {
          p112bParentPid = Number(pm[1]);
          p112bHelperPid = Number(pm[2]);
        }
        if (sm) {
          p112bSecondaryPid = Number(sm[1]);
        }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(250ms\)_HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /helperExited=True/.test(msg) &&
          /SIMULATED_INITIAL_HELPER_KILL_FAILURE/.test(msg)
        );
      },
    );
    assert.ok(p112bParentPid > 0 && p112bHelperPid > 0 && p112bSecondaryPid > 0);
    assert.equal(isPidAlive(p112bSecondaryPid), false);
    assert.equal(isPidAlive(p112bHelperPid), false);
    assert.equal(isPidAlive(p112bParentPid), false);

    // P1.12c Helper exits during the termination race -> helper & parent dead BEFORE supervisor cleanup
    let p112cParentPid = 0;
    let p112cHelperPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 300)'],
            timeoutMs: 150,
            helperPreKillDelayMs: 350,
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        if (pm) {
          p112cParentPid = Number(pm[1]);
          p112cHelperPid = Number(pm[2]);
        }
        return (
          Boolean(pm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(150ms\)_HELPER_EXITED_DURING_TERMINATION_RACE/.test(msg) &&
          /helperExited=True/.test(msg)
        );
      },
    );
    assert.ok(p112cParentPid > 0 && p112cHelperPid > 0);
    assert.equal(isPidAlive(p112cHelperPid), false);
    assert.equal(isPidAlive(p112cParentPid), false);

    // P1.12d Helper remains alive beyond first bounded wait -> escalates to secondary taskkill, helper & parent dead BEFORE supervisor cleanup
    let p112dParentPid = 0;
    let p112dHelperPid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            initialHelperKillWaitMs: 50,
            simulateInitialKillWaitTimeout: true,
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        if (pm) {
          p112dParentPid = Number(pm[1]);
          p112dHelperPid = Number(pm[2]);
        }
        return (
          Boolean(pm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(250ms\)_HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /INITIAL_HELPER_KILL_WAIT_TIMED_OUT\(50ms\)/.test(msg) &&
          /helperExited=True/.test(msg)
        );
      },
    );
    assert.ok(p112dParentPid > 0 && p112dHelperPid > 0);
    assert.equal(isPidAlive(p112dHelperPid), false);
    assert.equal(isPidAlive(p112dParentPid), false);
  });

  // P1.12e Initial and secondary helper termination BOTH fail -> runner reports unconfirmed helper still alive while parent is terminated;
  // supervisor cleans up the unconfirmed helper after the inner scope exits.
  let p112eParentPid = 0;
  let p112eHelperPid = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 250,
            simulateHelperKillFailure: true,
            simulateSecondaryHelperKillFailure: true,
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        if (pm) {
          p112eParentPid = Number(pm[1]);
          p112eHelperPid = Number(pm[2]);
        }
        return (
          Boolean(pm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /FATAL_CLEANUP_FAILED\(outcome=PROCESS_ONLY_TERMINATED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_TIMED_OUT\(250ms\)_HELPER_CLEANUP_UNCONFIRMED/.test(msg) &&
          /helperExited=False/.test(msg) &&
          /SIMULATED_INITIAL_HELPER_KILL_FAILURE/.test(msg) &&
          /SIMULATED_SECONDARY_HELPER_KILL_FAILURE/.test(msg)
        );
      },
    );
    assert.ok(p112eParentPid > 0 && p112eHelperPid > 0);
    assert.equal(isPidAlive(p112eParentPid), false);
    sup.trackPid(p112eHelperPid);
  });
  assert.equal(isPidAlive(p112eHelperPid), false);

  // 6d. P1.13 Secondary Termination Helper Lifecycle & Orphan Process Containment
  await withProcessSupervisor(t, async (sup) => {
    const assertAllDeadBeforeSupervisor = (parentPid: number, helperPid: number, secondaryPid: number) => {
      assert.ok(parentPid > 0 && helperPid > 0 && secondaryPid > 0);
      assert.equal(isPidAlive(secondaryPid), false);
      assert.equal(isPidAlive(helperPid), false);
      assert.equal(isPidAlive(parentPid), false);
    };

    // P1.13a Secondary taskkill times out but is successfully terminated (initial secondary kill)
    let p113aParent = 0, p113aHelper = 0, p113aSec = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 200,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_INITIAL, secondaryExited=True/.exec(msg);
        if (pm) { p113aParent = Number(pm[1]); p113aHelper = Number(pm[2]); }
        if (sm) { p113aSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SECONDARY_TASKKILL_TIMED_OUT\(200ms/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAllDeadBeforeSupervisor(p113aParent, p113aHelper, p113aSec);

    // P1.13b Secondary taskkill initial termination fails (simulated) but fallback completes normally -> all 4 PIDs dead BEFORE supervisor cleanup
    let p113bParent = 0, p113bHelper = 0, p113bSec = 0, p113bFb = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 200,
              simulateKillFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_COMPLETED, fallbackExited=True/.exec(msg);
        if (pm) { p113bParent = Number(pm[1]); p113bHelper = Number(pm[2]); }
        if (sm) { p113bSec = Number(sm[1]); }
        if (fm) { p113bFb = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SIMULATED_SECONDARY_INITIAL_KILL_FAILURE/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAllDeadBeforeSupervisor(p113bParent, p113bHelper, p113bSec);
    assert.ok(p113bFb > 0);
    assert.equal(isPidAlive(p113bFb), false);

    // P1.13d Secondary taskkill exits during termination race
    let p113dParent = 0, p113dHelper = 0, p113dSec = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 300)'],
              timeoutMs: 150,
              preKillDelayMs: 350,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_DURING_TERMINATION_RACE, secondaryExited=True/.exec(msg);
        if (pm) { p113dParent = Number(pm[1]); p113dHelper = Number(pm[2]); }
        if (sm) { p113dSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SECONDARY_TASKKILL_TIMED_OUT\(150ms/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAllDeadBeforeSupervisor(p113dParent, p113dHelper, p113dSec);

    // P1.13e Secondary taskkill remains alive after its initial bounded wait -> fallback terminates it
    let p113eParent = 0, p113eHelper = 0, p113eSec = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 200,
              initialKillWaitMs: 50,
              simulateInitialWaitTimeout: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        if (pm) { p113eParent = Number(pm[1]); p113eHelper = Number(pm[2]); }
        if (sm) { p113eSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SECONDARY_INITIAL_KILL_WAIT_TIMED_OUT\(50ms\)/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAllDeadBeforeSupervisor(p113eParent, p113eHelper, p113eSec);

    // P1.13f Secondary process handle disposal failure -> never reports HELPER_CLEANUP_SECONDARY_CONFIRMED
    let p113fParent = 0, p113fHelper = 0, p113fSec = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'process.exit(0)'],
              timeoutMs: 2000,
              simulateDisposeFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_DISPOSE_FAILED, secondaryExited=True/.exec(msg);
        if (pm) { p113fParent = Number(pm[1]); p113fHelper = Number(pm[2]); }
        if (sm) { p113fSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /SIMULATED_SECONDARY_DISPOSE_FAILURE/.test(msg)
        );
      },
    );
    assertAllDeadBeforeSupervisor(p113fParent, p113fHelper, p113fSec);
  });

  // P1.13c Secondary taskkill termination methods BOTH fail (and primary helper still alive) -> fatal unconfirmed result, supervisor cleans up afterward
  let p113cParent = 0, p113cHelper = 0, p113cSec = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 5000)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 5000)'],
              timeoutMs: 200,
              simulateKillFailure: true,
              simulateFallbackKillFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_STILL_ALIVE, secondaryExited=False/.exec(msg);
        if (pm) { p113cParent = Number(pm[1]); p113cHelper = Number(pm[2]); }
        if (sm) { p113cSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_CLEANUP_UNCONFIRMED/.test(msg) &&
          /SIMULATED_SECONDARY_INITIAL_KILL_FAILURE/.test(msg) &&
          /SIMULATED_SECONDARY_FALLBACK_KILL_FAILURE/.test(msg)
        );
      },
    );
    assert.ok(p113cParent > 0 && p113cHelper > 0 && p113cSec > 0);
    assert.equal(isPidAlive(p113cParent), false);
    sup.trackPid(p113cHelper);
    sup.trackPid(p113cSec);
  });
  assert.equal(isPidAlive(p113cHelper), false);
  assert.equal(isPidAlive(p113cSec), false);

  // P1.13g Primary helper exits while secondary cleanup remains unconfirmed -> HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED, supervisor cleans up afterward
  let p113gParent = 0, p113gHelper = 0, p113gSec = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 5000)'],
              timeoutMs: 200,
              simulateKillFailure: true,
              simulateFallbackKillFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_STILL_ALIVE, secondaryExited=False/.exec(msg);
        if (pm) { p113gParent = Number(pm[1]); p113gHelper = Number(pm[2]); }
        if (sm) { p113gSec = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /helperExited=True/.test(msg)
        );
      },
    );
    assert.ok(p113gParent > 0 && p113gHelper > 0 && p113gSec > 0);
    assert.equal(isPidAlive(p113gParent), false);
    assert.equal(isPidAlive(p113gHelper), false);
    sup.trackPid(p113gSec);
  });
  assert.equal(isPidAlive(p113gSec), false);

  // 6e. P1.14 Secondary Fallback Taskkill Lifecycle & Complete Process Containment
  await withProcessSupervisor(t, async (sup) => {
    const assertAll4DeadBeforeSupervisor = (parentPid: number, helperPid: number, secondaryPid: number, fallbackPid: number) => {
      assert.ok(parentPid > 0 && helperPid > 0 && secondaryPid > 0 && fallbackPid > 0);
      assert.equal(isPidAlive(fallbackPid), false);
      assert.equal(isPidAlive(secondaryPid), false);
      assert.equal(isPidAlive(helperPid), false);
      assert.equal(isPidAlive(parentPid), false);
    };

    // P1.14a Fallback taskkill times out and initial termination succeeds
    let p114aP = 0, p114aH = 0, p114aS = 0, p114aF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_TERMINATED_INITIAL, fallbackExited=True/.exec(msg);
        if (pm) { p114aP = Number(pm[1]); p114aH = Number(pm[2]); }
        if (sm) { p114aS = Number(sm[1]); }
        if (fm) { p114aF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SECONDARY_FALLBACK_TASKKILL_TIMED_OUT\(200ms/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114aP, p114aH, p114aS, p114aF);

    // P1.14b Fallback initial termination fails (simulated) and Win32 secondary termination succeeds
    let p114bP = 0, p114bH = 0, p114bS = 0, p114bF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_TERMINATED_WIN32, fallbackExited=True, fallbackHandleCleanupConfirmed=True, fallbackCleanupConfirmed=True/.exec(msg);
        if (pm) { p114bP = Number(pm[1]); p114bH = Number(pm[2]); }
        if (sm) { p114bS = Number(sm[1]); }
        if (fm) { p114bF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /SIMULATED_FALLBACK_INITIAL_KILL_FAILURE/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114bP, p114bH, p114bS, p114bF);

    // P1.14d Fallback taskkill exits during termination race
    let p114dP = 0, p114dH = 0, p114dS = 0, p114dF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 300)'],
                timeoutMs: 150,
                preKillDelayMs: 350,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_EXITED_DURING_TERMINATION_RACE, fallbackExited=True/.exec(msg);
        if (pm) { p114dP = Number(pm[1]); p114dH = Number(pm[2]); }
        if (sm) { p114dS = Number(sm[1]); }
        if (fm) { p114dF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114dP, p114dH, p114dS, p114dF);

    // P1.14e Fallback taskkill remains alive after initial bounded wait -> Win32 secondary terminates it
    let p114eP = 0, p114eH = 0, p114eS = 0, p114eF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                initialKillWaitMs: 50,
                simulateInitialWaitTimeout: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_TERMINATED_WIN32, fallbackExited=True, fallbackHandleCleanupConfirmed=True, fallbackCleanupConfirmed=True/.exec(msg);
        if (pm) { p114eP = Number(pm[1]); p114eH = Number(pm[2]); }
        if (sm) { p114eS = Number(sm[1]); }
        if (fm) { p114eF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /FALLBACK_INITIAL_KILL_WAIT_TIMED_OUT\(50ms\)/.test(msg) &&
          /HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114eP, p114eH, p114eS, p114eF);

    // P1.14f Fallback taskkill handle disposal failure -> never reports HELPER_CLEANUP_SECONDARY_CONFIRMED
    let p114fP = 0, p114fH = 0, p114fS = 0, p114fF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'process.exit(0)'],
                timeoutMs: 2000,
                simulateDisposeFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_DISPOSE_FAILED, fallbackExited=True/.exec(msg);
        if (pm) { p114fP = Number(pm[1]); p114fH = Number(pm[2]); }
        if (sm) { p114fS = Number(sm[1]); }
        if (fm) { p114fF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /SIMULATED_FALLBACK_DISPOSE_FAILURE/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114fP, p114fH, p114fS, p114fF);

    // P1.14g Fallback taskkill PID observer failure does not interrupt cleanup
    let p114gP = 0, p114gH = 0, p114gS = 0, p114gF = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateObserverFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=True, secondaryCleanupConfirmed=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_TERMINATED_INITIAL, fallbackExited=True/.exec(msg);
        if (pm) { p114gP = Number(pm[1]); p114gH = Number(pm[2]); }
        if (sm) { p114gS = Number(sm[1]); }
        if (fm) { p114gF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          /PID_OBSERVER_FAILED\(kind=fallback_helper, pid=\d+, error=SIMULATED_PID_OBSERVER_FAILURE\)/.test(msg)
        );
      },
    );
    assertAll4DeadBeforeSupervisor(p114gP, p114gH, p114gS, p114gF);
  });

  // P1.14c Both fallback termination methods fail (while secondary also remains alive) -> fatal unconfirmed result, supervisor cleans up afterward
  let p114cP = 0, p114cH = 0, p114cS = 0, p114cF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 15000)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateForceTerminateFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_STILL_ALIVE, secondaryExited=False/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_STILL_ALIVE, fallbackExited=False/.exec(msg);
        if (pm) { p114cP = Number(pm[1]); p114cH = Number(pm[2]); }
        if (sm) { p114cS = Number(sm[1]); }
        if (fm) { p114cF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_CLEANUP_UNCONFIRMED/.test(msg) &&
          /SIMULATED_FALLBACK_INITIAL_KILL_FAILURE/.test(msg) &&
          /SIMULATED_FALLBACK_FORCE_TERMINATE_FAILURE/.test(msg)
        );
      },
    );
    assert.ok(p114cP > 0 && p114cH > 0 && p114cS > 0 && p114cF > 0);
    assert.equal(isPidAlive(p114cP), false);
    sup.trackPid(p114cH);
    sup.trackPid(p114cS);
    sup.trackPid(p114cF);
  });
  assert.equal(isPidAlive(p114cH), false);
  assert.equal(isPidAlive(p114cS), false);
  assert.equal(isPidAlive(p114cF), false);

  // P1.14h Secondary exits while fallback cleanup remains unconfirmed -> SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, supervisor cleans up afterward
  let p114hP = 0, p114hH = 0, p114hS = 0, p114hF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 5000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateForceTerminateFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_STILL_ALIVE, fallbackExited=False/.exec(msg);
        if (pm) { p114hP = Number(pm[1]); p114hH = Number(pm[2]); }
        if (sm) { p114hS = Number(sm[1]); }
        if (fm) { p114hF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg)
        );
      },
    );
    assert.ok(p114hP > 0 && p114hH > 0 && p114hS > 0 && p114hF > 0);
    assert.equal(isPidAlive(p114hP), false);
    assert.equal(isPidAlive(p114hH), false);
    assert.equal(isPidAlive(p114hS), false);
    sup.trackPid(p114hF);
  });
  assert.equal(isPidAlive(p114hF), false);

  // 6f. P1.15 Win32 Native Handle Cleanup Integrity (OpenProcess, TerminateProcess, CloseHandle)
  // P1.15a OpenProcess failure -> fatal unconfirmed result, supervisor cleans up fallback afterward
  let p115aP = 0, p115aH = 0, p115aS = 0, p115aF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateWin32OpenProcessFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_STILL_ALIVE, fallbackExited=False/.exec(msg);
        if (pm) { p115aP = Number(pm[1]); p115aH = Number(pm[2]); }
        if (sm) { p115aS = Number(sm[1]); }
        if (fm) { p115aF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /fallbackCleanupConfirmed=False/.test(msg) &&
          /WIN32_OPEN_PROCESS_FAILED\(err=5\)/.test(msg)
        );
      },
    );
    assert.ok(p115aP > 0 && p115aH > 0 && p115aS > 0 && p115aF > 0);
    assert.equal(isPidAlive(p115aP), false);
    assert.equal(isPidAlive(p115aH), false);
    assert.equal(isPidAlive(p115aS), false);
    sup.trackPid(p115aF);
  });
  assert.equal(isPidAlive(p115aF), false);

  // P1.15b TerminateProcess failure -> fatal unconfirmed result, supervisor cleans up fallback afterward
  let p115bP = 0, p115bH = 0, p115bS = 0, p115bF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateWin32TerminateProcessFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_STILL_ALIVE, fallbackExited=False/.exec(msg);
        if (pm) { p115bP = Number(pm[1]); p115bH = Number(pm[2]); }
        if (sm) { p115bS = Number(sm[1]); }
        if (fm) { p115bF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /fallbackCleanupConfirmed=False/.test(msg) &&
          /WIN32_TERMINATE_PROCESS_FAILED\(err=5\)/.test(msg)
        );
      },
    );
    assert.ok(p115bP > 0 && p115bH > 0 && p115bS > 0 && p115bF > 0);
    assert.equal(isPidAlive(p115bP), false);
    assert.equal(isPidAlive(p115bH), false);
    assert.equal(isPidAlive(p115bS), false);
    sup.trackPid(p115bF);
  });
  assert.equal(isPidAlive(p115bF), false);

  // P1.15c CloseHandle failure after successful Win32 process termination -> dead fallback PID must NEVER produce confirmed cleanup
  let p115cP = 0, p115cH = 0, p115cS = 0, p115cF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateWin32CloseHandleFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_TERMINATED_WIN32_HANDLE_CLEANUP_FAILED, fallbackExited=True, fallbackHandleCleanupConfirmed=False, fallbackCleanupConfirmed=False/.exec(msg);
        if (pm) { p115cP = Number(pm[1]); p115cH = Number(pm[2]); }
        if (sm) { p115cS = Number(sm[1]); }
        if (fm) { p115cF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /WIN32_CLOSE_HANDLE_FAILED\(err=6\)/.test(msg)
        );
      },
    );
    assert.ok(p115cP > 0 && p115cH > 0 && p115cS > 0 && p115cF > 0);
    assert.equal(isPidAlive(p115cP), false);
    assert.equal(isPidAlive(p115cH), false);
    assert.equal(isPidAlive(p115cS), false);
    assert.equal(isPidAlive(p115cF), false);
  });

  // P1.15d CloseHandle failure when process termination is unconfirmed -> BOTH termination and handle-cleanup errors preserved
  let p115dP = 0, p115dH = 0, p115dS = 0, p115dF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 700)'],
              timeoutMs: 150,
              simulateKillFailure: true,
              fallbackOverride: {
                executable: process.execPath,
                args: ['-e', 'setTimeout(() => {}, 15000)'],
                timeoutMs: 200,
                simulateKillFailure: true,
                simulateWin32TerminateProcessFailure: true,
                simulateWin32CloseHandleFailure: true,
              },
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED, secondaryExited=True/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_STILL_ALIVE, fallbackExited=False, fallbackHandleCleanupConfirmed=False, fallbackCleanupConfirmed=False/.exec(msg);
        if (pm) { p115dP = Number(pm[1]); p115dH = Number(pm[2]); }
        if (sm) { p115dS = Number(sm[1]); }
        if (fm) { p115dF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /WIN32_TERMINATE_PROCESS_FAILED\(err=5\)/.test(msg) &&
          /WIN32_CLOSE_HANDLE_FAILED\(err=6\)/.test(msg)
        );
      },
    );
    assert.ok(p115dP > 0 && p115dH > 0 && p115dS > 0 && p115dF > 0);
    assert.equal(isPidAlive(p115dP), false);
    assert.equal(isPidAlive(p115dH), false);
    assert.equal(isPidAlive(p115dS), false);
    sup.trackPid(p115dF);
  });
  assert.equal(isPidAlive(p115dF), false);

  // 6g. P1.16 Eliminate Pre-Assignment Job Object Race (CREATE_SUSPENDED -> AssignProcessToJobObject -> ResumeThread)
  // P1.16a Immediate descendant-spawn on startup + ASSIGN_FAILED: child cannot execute before Job Object assignment (marker/PID file never created)
  const p116aPidFile = path.join(dir, 'p116a-must-not-exist.json');
  const p116aManifest = buildTreeManifest('node-p116a-immediate-spawn', p116aPidFile, 3000);
  let p116aParentPid = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(p116aManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+),/.exec(msg);
        if (pm) p116aParentPid = Number(pm[1]);
        return (
          Boolean(pm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          /CLEANUP_CONFIRMED\(outcome=PROCESS_TREE_TERMINATED/.test(msg)
        );
      },
    );
    assert.ok(p116aParentPid > 0);
    assert.equal(isPidAlive(p116aParentPid), false);
    assert.equal(fs.existsSync(p116aPidFile), false);
  });

  // P1.16b Parent spawns descendant and exits immediately while descendant remains alive -> Job Object CloseHandle terminates remaining descendant
  const p116bPidFile = path.join(dir, 'p116b-parent-exits-first.json');
  const p116bScript = [
    `const fs = require('fs');`,
    `const { spawn } = require('child_process');`,
    `const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore', windowsHide: true });`,
    `fs.writeFileSync(${JSON.stringify(p116bPidFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }));`,
    `process.exit(0);`,
  ].join(' ');
  const p116bBase = {
    profileId: 'node-p116b-parent-exits',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', p116bScript],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 5000,
    maxOutputBytes: 1024,
  };
  const p116bManifest = { ...p116bBase, manifestHash: computeManifestHash(p116bBase) };

  await withProcessSupervisor(t, async (sup) => {
    sup.trackPidFile(p116bPidFile);
    const res116b = runBoundedValidationProfileForTest(p116bManifest);
    assert.equal(res116b.exitCode, 0);
    assert.equal(res116b.timedOut, false);
    const ids116b = JSON.parse(fs.readFileSync(p116bPidFile, 'utf8')) as { parentPid: number; childPid: number };
    assert.ok(ids116b.parentPid > 0 && ids116b.childPid > 0);
    assert.equal(isPidAlive(ids116b.parentPid), false);
    assert.equal(isPidAlive(ids116b.childPid), false);
  });

  // P1.16c CREATE_PROCESS_FAILED, RESUME_FAILED (with Job Object termination & OS dead check), and PROCESS_HANDLE_CLOSE_FAILED
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () => runBoundedValidationProfileForTest(timeoutManifest, { failMode: 'CREATE_PROCESS_FAILED' }),
      /CREATE_PROCESS_FAILED/,
    );

    let p116cResumePid = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'RESUME_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+)/.exec(msg);
        if (pm) p116cResumePid = Number(pm[1]);
        return (
          Boolean(pm) &&
          /PROCESS_RESUME_FAILED/.test(msg) &&
          /RESUME_FAILURE_CLEANUP_CONFIRMED\(jobTermOk=True/.test(msg) &&
          /osAlive=False/.test(msg)
        );
      },
    );
    assert.ok(p116cResumePid > 0);
    assert.equal(isPidAlive(p116cResumePid), false);

    assert.throws(
      () => runBoundedValidationProfileForTest(p116bManifest, { failMode: 'PROCESS_HANDLE_CLOSE_FAILED' }),
      /PROCESS_HANDLE_CLOSE_FAILED\(err=6\)/,
    );
  });

  // 6h. P1.17 Secondary Helper Disposal Failure Integrity
  // P1.17a Secondary terminates through fallback (SECONDARY_TERMINATED_FALLBACK) but Dispose fails -> NEVER emits HELPER_CLEANUP_SECONDARY_CONFIRMED
  let p117aP = 0, p117aH = 0, p117aS = 0, p117aF = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 200,
              simulateKillFailure: true,
              simulateDisposeFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_TERMINATED_FALLBACK, secondaryExited=True, secondaryHandleCleanupConfirmed=False, secondaryCleanupConfirmed=False/.exec(msg);
        const fm = /fallbackPid=(\d+), fallbackOutcome=FALLBACK_COMPLETED, fallbackExited=True/.exec(msg);
        if (pm) { p117aP = Number(pm[1]); p117aH = Number(pm[2]); }
        if (sm) { p117aS = Number(sm[1]); }
        if (fm) { p117aF = Number(fm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          Boolean(fm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /SECONDARY_DISPOSE_FAILED\(SIMULATED_SECONDARY_DISPOSE_FAILURE\)/.test(msg)
        );
      },
    );
    assert.ok(p117aP > 0 && p117aH > 0 && p117aS > 0 && p117aF > 0);
    assert.equal(isPidAlive(p117aP), false);
    assert.equal(isPidAlive(p117aH), false);
    assert.equal(isPidAlive(p117aS), false);
    assert.equal(isPidAlive(p117aF), false);
  });

  // P1.17b Secondary termination AND Dispose both fail -> preserves both failures, never claims successful cleanup
  let p117bP = 0, p117bH = 0, p117bS = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(timeoutManifest, {
          failMode: 'ASSIGN_FAILED',
          pidLogPath: sup.runnerPidLogPath,
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 500)'],
            timeoutMs: 150,
            simulateHelperKillFailure: true,
            secondaryOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 5000)'],
              timeoutMs: 200,
              simulateKillFailure: true,
              simulateFallbackKillFailure: true,
              simulateDisposeFailure: true,
            },
          },
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const pm = /pid=(\d+), helperPid=(\d+)/.exec(msg);
        const sm = /secondaryPid=(\d+), secondaryOutcome=SECONDARY_STILL_ALIVE, secondaryExited=False, secondaryHandleCleanupConfirmed=False, secondaryCleanupConfirmed=False/.exec(msg);
        if (pm) { p117bP = Number(pm[1]); p117bH = Number(pm[2]); }
        if (sm) { p117bS = Number(sm[1]); }
        return (
          Boolean(pm) &&
          Boolean(sm) &&
          /JOB_OBJECT_ASSIGN_FAILED/.test(msg) &&
          !/PROCESS_TREE_TERMINATED/.test(msg) &&
          !/HELPER_CLEANUP_SECONDARY_CONFIRMED/.test(msg) &&
          /HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED/.test(msg) &&
          /SIMULATED_SECONDARY_INITIAL_KILL_FAILURE/.test(msg) &&
          /SIMULATED_SECONDARY_FALLBACK_KILL_FAILURE/.test(msg) &&
          /SECONDARY_DISPOSE_FAILED\(SIMULATED_SECONDARY_DISPOSE_FAILURE\)/.test(msg)
        );
      },
    );
    assert.ok(p117bP > 0 && p117bH > 0 && p117bS > 0);
    assert.equal(isPidAlive(p117bP), false);
    assert.equal(isPidAlive(p117bH), false);
    sup.trackPid(p117bS);
  });
  assert.equal(isPidAlive(p117bS), false);

  // 6i. P1.18 Fail-Closed Cleanup After Successful CreateProcessW
  // P1.18a, P1.18b, P1.18c: stdout init fails, stderr init fails, parent pipe close fails -> suspended child terminated & handles closed BEFORE supervisor cleanup
  const p118Marker = path.join(dir, 'p118-must-not-exist.txt');
  const p118Base = {
    profileId: 'node-p118-init',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', `require('fs').writeFileSync(${JSON.stringify(p118Marker)}, 'RAN'); setTimeout(() => {}, 15000);`],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 3000,
    maxOutputBytes: 1024,
  };
  const p118Manifest = { ...p118Base, manifestHash: computeManifestHash(p118Base) };

  await withProcessSupervisor(t, async (sup) => {

    for (const mode of ['START_STDOUT_INIT_FAILED', 'START_STDERR_INIT_FAILED'] as const) {
      let pid118 = 0;
      assert.throws(
        () =>
          runBoundedValidationProfileForTest(p118Manifest, {
            failMode: mode,
            pidLogPath: sup.runnerPidLogPath,
          }),
        (err: Error) => {
          const msg = err.message.replace(/\s+/g, ' ');
          const m = /START_INIT_CLEANUP_CONFIRMED\(pid=(\d+), procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=True, streamsConfirmed=True/.exec(msg);
          if (m) pid118 = Number(m[1]);
          return Boolean(m) && msg.includes(mode);
        },
      );
      assert.ok(pid118 > 0);
      assert.equal(isPidAlive(pid118), false);
    }
    assert.equal(fs.existsSync(p118Marker), false);

    // P1.18e: Process terminated (osAlive=False) yet CloseHandle fails on process or thread handle -> FATAL_START_INIT_CLEANUP_FAILED
    for (const closeMode of ['START_CLEANUP_PROC_CLOSE_FAILED', 'START_CLEANUP_THREAD_CLOSE_FAILED'] as const) {
      let pidClose = 0;
      const expectedErr = closeMode === 'START_CLEANUP_PROC_CLOSE_FAILED' ? 'PROCESS_HANDLE_CLOSE_FAILED(err=6)' : 'THREAD_CLOSE_HANDLE_FAILED(err=6)';
      assert.throws(
        () =>
          runBoundedValidationProfileForTest(p118Manifest, {
            failMode: closeMode,
            pidLogPath: sup.runnerPidLogPath,
          }),
        (err: Error) => {
          const msg = err.message.replace(/\s+/g, ' ');
          const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False,/.exec(msg);
          if (m) pidClose = Number(m[1]);
          return (
            Boolean(m) &&
            /START_STDOUT_INIT_FAILED/.test(msg) &&
            !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
            msg.includes(expectedErr)
          );
        },
      );
      assert.ok(pidClose > 0);
      assert.equal(isPidAlive(pidClose), false);
    }
  });

  // P1.18d: Process termination fails during StartSuspended cleanup -> FATAL_START_INIT_CLEANUP_FAILED, supervisor cleans up afterward
  let p118dPid = 0;
  await withProcessSupervisor(t, async (sup) => {
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(p118Manifest, {
          failMode: 'START_CLEANUP_TERM_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=False,/.exec(msg);
        if (m) p118dPid = Number(m[1]);
        return (
          Boolean(m) &&
          /START_STDOUT_INIT_FAILED/.test(msg) &&
          !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
          /osAlive=True/.test(msg) &&
          /TERM_FAILED\(err=5\)/.test(msg)
        );
      },
    );
    assert.ok(p118dPid > 0);
    sup.trackPid(p118dPid);
  });
  assert.equal(isPidAlive(p118dPid), false);

  // 6j. P1.19 Pipe Handle & Managed Stream Ownership and Cleanup Integrity
  await withProcessSupervisor(t, async (sup) => {
    // P1.19a Each parent-side pipe handle close fails -> FATAL_START_INIT_CLEANUP_FAILED, pipeHandlesConfirmed=False, exact unresolved handle
    for (const [mode, handleName] of [
      ['START_PIPE_CLOSE_FAILED_IN_READ', 'hInRead'],
      ['START_PIPE_CLOSE_FAILED_IN_WRITE', 'hInWrite'],
      ['START_PIPE_CLOSE_FAILED_OUT_WRITE', 'hOutWrite'],
      ['START_PIPE_CLOSE_FAILED_ERR_WRITE', 'hErrWrite'],
    ] as const) {
      let pid119a = 0;
      assert.throws(
        () =>
          runBoundedValidationProfileForTest(p118Manifest, {
            failMode: mode,
            pidLogPath: sup.runnerPidLogPath,
          }),
        (err: Error) => {
          const msg = err.message.replace(/\s+/g, ' ');
          const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False, procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=False, streamsConfirmed=True,/.exec(msg);
          if (m) pid119a = Number(m[1]);
          return (
            Boolean(m) &&
            /START_PIPE_CLOSE_FAILED/.test(msg) &&
            !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
            msg.includes(`${handleName}(err=6, retryErr=6, retryFailed=True)`)
          );
        },
      );
      assert.ok(pid119a > 0);
      assert.equal(isPidAlive(pid119a), false);
    }

    // P1.19b Stdout/stderr read handle close fails -> FATAL_START_INIT_CLEANUP_FAILED, pipeHandlesConfirmed=False
    for (const [mode, handleName] of [
      ['START_PIPE_CLOSE_FAILED_OUT_READ', 'hOutRead'],
      ['START_PIPE_CLOSE_FAILED_ERR_READ', 'hErrRead'],
    ] as const) {
      let pid119b = 0;
      assert.throws(
        () =>
          runBoundedValidationProfileForTest(p118Manifest, {
            failMode: mode,
            pidLogPath: sup.runnerPidLogPath,
          }),
        (err: Error) => {
          const msg = err.message.replace(/\s+/g, ' ');
          const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False, procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=False, streamsConfirmed=True,/.exec(msg);
          if (m) pid119b = Number(m[1]);
          return (
            Boolean(m) &&
            /START_STDOUT_INIT_FAILED/.test(msg) &&
            !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
            msg.includes(`${handleName}(err=6, retryErr=6, retryFailed=True)`)
          );
        },
      );
      assert.ok(pid119b > 0);
      assert.equal(isPidAlive(pid119b), false);
    }

    // P1.19c SafeFileHandle.Dispose() failure and StreamReader.Dispose() failure -> streamsConfirmed=False
    for (const [mode, expectedDiag] of [
      ['START_SAFEHANDLE_DISPOSE_FAILED', 'STDOUT_SAFEHANDLE_DISPOSE(SIMULATED_STDOUT_SAFEHANDLE_DISPOSE_FAILED)'],
      ['START_STREAM_DISPOSE_FAILED', 'STDOUT_STREAM_DISPOSE(SIMULATED_STDOUT_STREAM_DISPOSE_FAILED)'],
    ] as const) {
      let pid119c = 0;
      assert.throws(
        () =>
          runBoundedValidationProfileForTest(p118Manifest, {
            failMode: mode,
            pidLogPath: sup.runnerPidLogPath,
          }),
        (err: Error) => {
          const msg = err.message.replace(/\s+/g, ' ');
          const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False, procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=True, streamsConfirmed=False,/.exec(msg);
          if (m) pid119c = Number(m[1]);
          return (
            Boolean(m) &&
            !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
            msg.includes(expectedDiag)
          );
        },
      );
      assert.ok(pid119c > 0);
      assert.equal(isPidAlive(pid119c), false);
    }

    // P1.19d Multiple simultaneous cleanup failures (hProcess + hOutRead + hErrRead) -> all preserved
    let pid119d = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(p118Manifest, {
          failMode: 'START_MULTI_CLEANUP_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False, procDead=True, procHandlesConfirmed=False, pipeHandlesConfirmed=False, streamsConfirmed=True,/.exec(msg);
        if (m) pid119d = Number(m[1]);
        return (
          Boolean(m) &&
          /START_STDOUT_INIT_FAILED/.test(msg) &&
          !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
          /hProcess\(err=6\)/.test(msg) &&
          /hOutRead\(err=6, retryErr=6, retryFailed=True\)/.test(msg) &&
          /hErrRead\(err=6, retryErr=6, retryFailed=True\)/.test(msg)
        );
      },
    );
    assert.ok(pid119d > 0);
    assert.equal(isPidAlive(pid119d), false);

    // P1.19e Cleanup retry success vs retry failure
    let pid119eOk = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(p118Manifest, {
          failMode: 'START_PIPE_RETRY_SUCCESS',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /START_INIT_CLEANUP_CONFIRMED\(pid=(\d+), procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=True, streamsConfirmed=True,/.exec(msg);
        if (m) pid119eOk = Number(m[1]);
        return Boolean(m) && /START_STDOUT_INIT_FAILED/.test(msg) && /hInWrite\(retryOk\)/.test(msg);
      },
    );
    assert.ok(pid119eOk > 0);
    assert.equal(isPidAlive(pid119eOk), false);

    let pid119eFail = 0;
    assert.throws(
      () =>
        runBoundedValidationProfileForTest(p118Manifest, {
          failMode: 'START_PIPE_RETRY_FAILED',
          pidLogPath: sup.runnerPidLogPath,
        }),
      (err: Error) => {
        const msg = err.message.replace(/\s+/g, ' ');
        const m = /FATAL_START_INIT_CLEANUP_FAILED\(pid=(\d+), termOk=True, waitOk=True, osAlive=False, procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=False, streamsConfirmed=True,/.exec(msg);
        if (m) pid119eFail = Number(m[1]);
        return (
          Boolean(m) &&
          /START_PIPE_CLOSE_FAILED/.test(msg) &&
          !/START_INIT_CLEANUP_CONFIRMED/.test(msg) &&
          /hInWrite\(err=6, retryErr=6, retryFailed=True\)/.test(msg)
        );
      },
    );
    assert.ok(pid119eFail > 0);
    assert.equal(isPidAlive(pid119eFail), false);
  });

  // 7. P1.9 Deliberate assertion-failure cleanup tests for runner-created processes (no error-message PID parsing)
  // 7a. Runner-created parent + descendant
  const runnerTreePidFile = path.join(dir, 'p19-runner-tree.json');
  const p19TreeManifest = buildTreeManifest('node-p19-tree', runnerTreePidFile, 600);
  let p19TreeLog = '';
  await assert.rejects(
    async () => {
      await withProcessSupervisor(t, async (sup) => {
        p19TreeLog = sup.runnerPidLogPath;
        sup.trackPidFile(runnerTreePidFile);
        try {
          runBoundedValidationProfileForTest(p19TreeManifest, {
            failMode: 'TERMINATE_JOB_FAILED_FALLBACK_FAILED',
            pidLogPath: sup.runnerPidLogPath,
          });
        } catch {
          // Deliberate assertion failure after runner spawned parent & descendant
          assert.fail('DELIBERATE_ASSERTION_FAILURE_RUNNER_TREE');
        }
      });
    },
    /DELIBERATE_ASSERTION_FAILURE_RUNNER_TREE/,
  );
  const treeEntries = fs.readFileSync(p19TreeLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { kind: string; pid: number });
  const treeDesc = JSON.parse(fs.readFileSync(runnerTreePidFile, 'utf8')) as { parentPid: number; childPid: number };
  assert.ok(treeEntries.some((e) => e.kind === 'parent' && e.pid === treeDesc.parentPid));
  assert.equal(isPidAlive(treeDesc.parentPid), false);
  assert.equal(isPidAlive(treeDesc.childPid), false);

  // 7b. Runner-created timed-out helper + deliberate assertion failure
  let p19TimeoutHelperLog = '';
  await assert.rejects(
    async () => {
      await withProcessSupervisor(t, async (sup) => {
        p19TimeoutHelperLog = sup.runnerPidLogPath;
        try {
          runBoundedValidationProfileForTest(timeoutManifest, {
            failMode: 'ASSIGN_FAILED',
            pidLogPath: sup.runnerPidLogPath,
            taskkillOverride: { executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 15000)'], timeoutMs: 250 },
          });
        } catch {
          assert.fail('DELIBERATE_ASSERTION_FAILURE_HELPER_TIMEOUT');
        }
      });
    },
    /DELIBERATE_ASSERTION_FAILURE_HELPER_TIMEOUT/,
  );
  const thEntries = fs.readFileSync(p19TimeoutHelperLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { kind: string; pid: number });
  assert.ok(thEntries.some((e) => e.kind === 'helper'));
  for (const e of thEntries) assert.equal(isPidAlive(e.pid), false);

  // 7c. Runner-created helper termination failure + deliberate assertion failure
  let p19LeakHelperLog = '';
  await assert.rejects(
    async () => {
      await withProcessSupervisor(t, async (sup) => {
        p19LeakHelperLog = sup.runnerPidLogPath;
        try {
          runBoundedValidationProfileForTest(timeoutManifest, {
            failMode: 'ASSIGN_FAILED',
            pidLogPath: sup.runnerPidLogPath,
            taskkillOverride: {
              executable: process.execPath,
              args: ['-e', 'setTimeout(() => {}, 15000)'],
              timeoutMs: 250,
              simulateHelperKillFailure: true,
              simulateSecondaryHelperKillFailure: true,
            },
          });
        } catch {
          assert.fail('DELIBERATE_ASSERTION_FAILURE_HELPER_KILL_FAIL');
        }
      });
    },
    /DELIBERATE_ASSERTION_FAILURE_HELPER_KILL_FAIL/,
  );
  const lhEntries = fs.readFileSync(p19LeakHelperLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { kind: string; pid: number });
  assert.ok(lhEntries.some((e) => e.kind === 'helper'));
  for (const e of lhEntries) assert.equal(isPidAlive(e.pid), false);
});

test('AUD-05: DPAPI/ACL negative checks fail closed on ACL tampering and invalid envelope', (t) => {
  const dir = createIsolatedTestDir(t, 'aud05-dpapi-neg');
  const secretPath = path.join(dir, 'secrets', 'tamper.dpapi.json');
  writeSecretDpapiFile(secretPath, 'top-secret-value-123');

  // Corrupt envelope schema -> INVALID_DPAPI_ENVELOPE
  const badEnvPath = path.join(dir, 'secrets', 'bad-env.dpapi.json');
  writeSecretDpapiFile(badEnvPath, 'valid-first');
  const parsed = JSON.parse(fs.readFileSync(badEnvPath, 'utf8')) as Record<string, unknown>;
  parsed.schema = 'wrong.schema.v0';
  fs.writeFileSync(badEnvPath, JSON.stringify(parsed));
  assert.throws(() => readSecretDpapiFile(badEnvPath), /INVALID_DPAPI_ENVELOPE/);

  // Re-enable ACL inheritance on secretPath -> SECRET_ACL_VERIFICATION_FAILED
  execFileSync('icacls.exe', [secretPath, '/inheritance:e'], { windowsHide: true, stdio: 'ignore' });
  const check = verifyOwnerOnlyNtfsAcl(secretPath);
  assert.equal(check.verified, false);
  assert.throws(() => readSecretDpapiFile(secretPath), /SECRET_ACL_VERIFICATION_FAILED/);
});

test('NEW-02/03/04 & TB-04: Fail-closed profile registration, secret env denylist, output redaction, and streaming byte-bounded output', (t) => {
  const dir = createIsolatedTestDir(t, 'new-job-security');
  // Section 3: Public API exports NO token-minting class and production registry ALWAYS fails closed in Phase 0
  assert.equal('OwnerAuthorizationAuthority' in coreExports, false);
  assert.equal('InternalAuthenticatedOwnerChannel' in coreExports, false);
  assert.equal('bindTrustedOwnerChannelForInternalUse' in coreExports, false);
  const redactor = new SecretRedactor();
  redactor.registerSecret('registered-secret-xyz');
  const auditStore = new AuditAndEvidenceStore(path.join(dir, 'audit-data'), redactor);
  const registry = new ValidationProfileRegistry(redactor, auditStore);

  const base = {
    profileId: 'redact-echo',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', 'console.log("OUT: Bearer tok1234567890 sk-1234567890abcdefghij registered-secret-xyz"); console.error("ERR: Basic dXNlcjpwYXNzMTIz");'],
    cwd: dir,
    envAllowlist: ['SystemRoot', 'PATH'],
    timeoutMs: 5000,
    maxOutputBytes: 4096,
  };
  const m1 = { ...base, manifestHash: computeManifestHash(base) };

  // Invalid manifest bounds rejected before channel check
  const badTimeout = { ...base, profileId: 'bad-timeout', timeoutMs: 0 };
  assert.throws(
    () => registry.registerApprovedManifest({ ...badTimeout, manifestHash: computeManifestHash(badTimeout) }, {} as never),
    /INVALID_VALIDATION_MANIFEST/,
  );

  // Hash mismatch rejected before channel check
  assert.throws(
    () => registry.registerApprovedManifest({ ...base, manifestHash: '0'.repeat(64) }, {} as never),
    /MANIFEST_HASH_MISMATCH_ON_REGISTER/,
  );

  // NEW-03: Secret environment denylist overrides allowlist and blocks registration & execution
  for (const secretKey of [
    'OPENAI_API_KEY',
    'GOV_SECRET_TOKEN',
    'GITHUB_TOKEN',
    'DB_PASSWORD',
    'AWS_ACCESS_KEY_ID',
    'CLIENT_SECRET',
    'PRIVATE_KEY',
    'GOV_JOB_CFG',
  ]) {
    assert.equal(isDeniedSecretEnvKey(secretKey), true, `Expected ${secretKey} to be denied`);
    const badEnv = { ...base, profileId: `bad-${secretKey}`, envAllowlist: ['SystemRoot', secretKey] };
    assert.throws(
      () => registry.registerApprovedManifest({ ...badEnv, manifestHash: computeManifestHash(badEnv) }, {} as never),
      /SECRET_ENV_KEY_DENIED/,
    );
  }
  const builtEnv = buildSanitizedChildEnv(['SystemRoot', 'OPENAI_API_KEY', 'GOV_INTERNAL', 'SAFE_VAR'], {
    SystemRoot: 'C:\\Windows',
    OPENAI_API_KEY: 'sk-leak',
    GOV_INTERNAL: 'secret',
    SAFE_VAR: 'ok',
    UNLISTED_VAR: 'nope',
  });
  assert.deepEqual(builtEnv, { SystemRoot: 'C:\\Windows', SAFE_VAR: 'ok' });

  // Production registry ALWAYS fails closed in Phase 0 even with a well-formed manifest & token object
  assert.throws(
    () => registry.registerApprovedManifest(m1, { role: 'OWNER' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.ok(auditStore.readAuditEvents().some((e) => e.eventType === 'OWNER_APPROVAL_DENIED'));
  assert.throws(() => registry.resolveAndVerify('redact-echo'), /UNKNOWN_VALIDATION_PROFILE/);

  // Output redaction via internal test runner (without bypassing production ValidationProfileRegistry)
  const runRes = runBoundedValidationProfileForTest(m1, { redactor });
  assert.equal(runRes.exitCode, 0);
  assert.ok(!runRes.stdout.includes('tok1234567890'));
  assert.ok(!runRes.stdout.includes('sk-1234567890abcdefghij'));
  assert.ok(!runRes.stdout.includes('registered-secret-xyz'));
  assert.ok(!runRes.stderr.includes('dXNlcjpwYXNzMTIz'));

  // NEW-04: Streaming byte-bounded output: 2MB concurrent stdout+stderr without deadlock, exact byte cap, multibyte UTF-8 safe
  const floodBase = {
    profileId: 'flood-utf8',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: [
      '-e',
      'const chunk = "A".repeat(1020) + "🚀"; for (let i = 0; i < 1024; i++) { process.stdout.write(chunk); process.stderr.write(chunk); }',
    ],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 10000,
    maxOutputBytes: 1023,
  };
  const floodManifest = { ...floodBase, manifestHash: computeManifestHash(floodBase) };
  const floodRes = runBoundedValidationProfileForTest(floodManifest);
  assert.equal(floodRes.exitCode, 0);
  assert.equal(floodRes.timedOut, false);
  assert.equal(floodRes.truncated, true);
  assert.ok(Buffer.byteLength(floodRes.stdout, 'utf8') <= 1023);
  assert.ok(Buffer.byteLength(floodRes.stderr, 'utf8') <= 1023);
  assert.ok(!floodRes.stdout.includes('\uFFFD'), 'Truncated multibyte UTF-8 must not produce replacement char');
  assert.ok((floodRes.stdoutBytes ?? 0) > 1_000_000);
  assert.ok((floodRes.stderrBytes ?? 0) > 1_000_000);
});

test('TB-01, TB-02, TB-03 & TB-04: Zero internal trust binding, fail-closed CoreHost across restart, non-evicting replay guard', async (t) => {
  const dir = createIsolatedTestDir(t, 'tb01-tb04');

  // 1. Removed internal channel-binding module MUST NOT exist and cannot be imported via relative or absolute path
  const removedInternalPath = path.resolve('packages/core/src/owner-authority.internal.ts');
  assert.equal(fs.existsSync(removedInternalPath), false);
  await assert.rejects(
    async () => import(pathToFileURL(removedInternalPath).href),
    /ERR_MODULE_NOT_FOUND/,
  );

  // 2. Scan all production source files under packages/core/src/ to prove zero token-minting or WeakMap binding remains
  const srcRoot = path.resolve('packages/core/src');
  const collectTsFiles = (d: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) out.push(...collectTsFiles(full));
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  };
  const forbiddenPatterns = [
    'InternalAuthenticatedOwnerChannel',
    'issueApprovedAuthorization',
    'bindTrustedOwnerChannelForInternalUse',
    'resolveBoundOwnerChannel',
    'TRUSTED_CHANNELS',
    'BOUND_CHANNELS',
  ];
  for (const srcFile of collectTsFiles(srcRoot)) {
    const content = fs.readFileSync(srcFile, 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.equal(content.includes(pat), false, `Forbidden TB-04 symbol ${pat} found in ${srcFile}`);
    }
  }

  // 3. Package exports block external deep imports AND are NOT the sole control:
  // even direct filesystem imports of production modules expose zero channel-binding or token-minting APIs.
  const blockedDeepSpecifier = ['governance', 'packages', 'core', 'src', 'owner-authority.ts'].join('/');
  await assert.rejects(
    async () => import(blockedDeepSpecifier),
    /ERR_PACKAGE_PATH_NOT_EXPORTED|Cannot find package/,
  );
  const directOwnerAuth = await import(pathToFileURL(path.resolve('packages/core/src/owner-authority.ts')).href);
  assert.equal('InternalAuthenticatedOwnerChannel' in directOwnerAuth, false);
  assert.equal('issueAuthorization' in directOwnerAuth, false);
  assert.equal('issueApprovedAuthorization' in directOwnerAuth, false);
  assert.equal('bindTrustedOwnerChannelForInternalUse' in directOwnerAuth, false);

  // 4. TB-01: Fake always-approve channel cannot be injected into CoreHost, ValidationProfileRegistry, Settings, or Locks
  const fakeChannel = {
    channelId: 'fake',
    verify: () => Date.now() + 60_000,
    consume: () => {},
    shutdown: () => {},
  };
  assert.throws(() => new ValidationProfileRegistry(fakeChannel as never), /INVALID_REDACTOR/);
  assert.equal(GovernanceCoreHost.length, 1);

  // 5. Production GovernanceCoreHost remains fail-closed after initialization AND after restart
  const wsRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'core-data');
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
  const sampleBase = {
    profileId: 'p-check',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', 'console.log("hi")'],
    cwd: dir,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 1000,
    maxOutputBytes: 1024,
  };
  const sampleManifest = { ...sampleBase, manifestHash: computeManifestHash(sampleBase) };

  const assertHostFailClosed = (host: GovernanceCoreHost) => {
    assert.throws(
      () => host.setOwnerPermissionCeiling('TURBO', { tokenId: 't1' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    assert.throws(
      () => host.setKillSwitch(true, { tokenId: 't2' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    assert.throws(
      () => host.validationRegistry.registerApprovedManifest(sampleManifest, { tokenId: 't3' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    assert.throws(
      () =>
        host.locks.release({
          workspaceId: 'ws-tb04',
          canonicalPath: 'src/locked.ts',
          agentId: 'attacker',
          sessionId: 'sess-atk',
          ownerAuthToken: { tokenId: 't4' } as never,
        }),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
  };

  const host1 = new GovernanceCoreHost(dataDir);
  host1.storage.registerWorkspace({
    workspaceId: 'ws-tb04',
    name: 'TB04Repo',
    canonicalRootPath: wsRoot,
    allowedReadRoots: ['.'],
    allowedDocRoots: ['docs'],
    defaultWorktreeRoot: path.join(dir, 'worktrees'),
    activePolicyProfileId: 'default',
    createdAtUtc: '2026-12-26T00:00:00.000Z',
  });
  host1.locks.acquire({
    workspaceId: 'ws-tb04',
    canonicalPath: 'src/locked.ts',
    agentId: 'agent-1',
    sessionId: 'sess-1',
    ownerPid: process.pid,
  });
  assertHostFailClosed(host1);
  host1.shutdown();

  // Restart with a fresh GovernanceCoreHost on the same dataDir -> still strictly fail-closed
  const host2 = new GovernanceCoreHost(dataDir);
  assertHostFailClosed(host2);
  assert.equal(host2.readSettings().ownerPermissionCeiling, 'REVIEW');
  assert.equal(host2.readSettings().killSwitchActive, false);
  const deniedCount = host2.auditEvidence
    .readAuditEvents()
    .filter((e) => e.eventType === 'OWNER_APPROVAL_DENIED').length;
  assert.ok(deniedCount >= 8);
  host2.shutdown();

  // Also verify standalone PermissionSettingsStore & FileOwnershipLockManager fail closed
  const standaloneSettings = new PermissionSettingsStore(path.join(dir, 'standalone-settings'));
  assert.throws(
    () => standaloneSettings.setOwnerPermissionCeiling('AUTO', { tokenId: 's1' } as never),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  const standaloneStorage = new GovernanceStorage(path.join(dir, 'standalone-locks', 'governance.db'));
  const standaloneLocks = new FileOwnershipLockManager(standaloneStorage);
  assert.throws(() => standaloneLocks.release({ workspaceId: 'missing', canonicalPath: 'a.ts', agentId: 'a', sessionId: 's' }), /UNKNOWN_WORKSPACE/);
  standaloneStorage.close();

  // 6. TB-03: OwnerTokenReplayGuard non-evicting replay protection & monotonic clock
  const guardAudit = new AuditAndEvidenceStore(path.join(dir, 'guard-audit'));
  const guard = new OwnerTokenReplayGuard({ maxConsumedTracked: 3, auditStore: guardAudit });
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    guard.assertNotReplayed(`tok-${i}`, now, { scope: 'LOCK_ADMIN_RELEASE', targetId: `target-${i}` });
    guard.recordConsumed(`tok-${i}`, now + 60_000, now);
  }
  assert.equal(guard.getConsumedCount(), 3);

  // 4th unexpired token fails closed with OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED
  assert.throws(
    () => guard.assertNotReplayed('tok-3', now, { scope: 'LOCK_ADMIN_RELEASE', targetId: 'target-3' }),
    /OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED/,
  );
  assert.throws(
    () => guard.recordConsumed('tok-3', now + 60_000, now),
    /OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED/,
  );
  // Oldest AND newest unexpired consumed tokens MUST still be rejected as replayed
  assert.throws(() => guard.assertNotReplayed('tok-0', now), /OWNER_AUTH_REPLAYED/);
  assert.throws(() => guard.assertNotReplayed('tok-2', now), /OWNER_AUTH_REPLAYED/);

  // Clock rollback fails closed
  assert.throws(
    () => guard.assertNotReplayed('tok-rb', now - 10_000),
    /OWNER_AUTH_CLOCK_ROLLBACK_DETECTED/,
  );

  // Advancing past expiry prunes strictly expired entries and restores capacity
  const afterExpiry = now + 70_000;
  guard.assertNotReplayed('tok-after-exp', afterExpiry);
  guard.recordConsumed('tok-after-exp', afterExpiry + 60_000, afterExpiry);
  assert.equal(guard.getConsumedCount(), 1);
  assert.throws(() => guard.recordConsumed('tok-after-exp', afterExpiry + 60_000, afterExpiry), /OWNER_AUTH_REPLAYED/);

  // Shutdown closes guard fail-closed
  guard.shutdown();
  assert.throws(() => guard.assertNotReplayed('tok-closed', afterExpiry), /OWNER_AUTH_CHANNEL_CLOSED/);
  assert.ok(guardAudit.readAuditEvents().some((e) => e.eventType === 'OWNER_APPROVAL_DENIED'));
});

test('TB-05: No test-only execution helpers in production source/artifacts, registry-only execution, and permission evaluator hardening', async (t) => {
  const dir = createIsolatedTestDir(t, 'tb05-prod-surface');

  // 1. Deleted internal runner file MUST NOT exist and cannot be imported via relative or file:// URL
  const removedRunnerInternal = path.resolve('packages/core/src/native/windows-job-runner.internal.ts');
  assert.equal(fs.existsSync(removedRunnerInternal), false);
  await assert.rejects(
    async () => import(pathToFileURL(removedRunnerInternal).href),
    /ERR_MODULE_NOT_FOUND/,
  );

  // 2. Pack actual npm tarball & extract into a fresh temp directory outside the repository
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const artifactTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-test-artifact-'));
  try {
    const tarballDir = path.join(artifactTmp, 'tarball');
    const extractDir = path.join(artifactTmp, 'extracted');
    fs.mkdirSync(tarballDir, { recursive: true });
    fs.mkdirSync(extractDir, { recursive: true });
    const packRaw = execFileSync(npmCmd, ['pack', '--pack-destination', tarballDir, '--json'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    const packJson = JSON.parse(packRaw) as Array<{ filename: string; files: Array<{ path: string }> }>;
    const tarballPath = path.join(tarballDir, packJson[0].filename);
    assert.equal(fs.existsSync(tarballPath), true);
    execFileSync('tar', ['-xzf', tarballPath, '-C', extractDir], { windowsHide: true });
    const extractedPkgDir = path.join(extractDir, 'package');
    const packedPaths = packJson[0].files.map((f) => f.path.replace(/\\/g, '/'));
    assert.equal(packedPaths.some((p) => p.startsWith('packages/core/test/')), false);
    assert.equal(packedPaths.some((p) => p.includes('windows-job-runner-test-harness')), false);
    assert.equal(packedPaths.some((p) => p.endsWith('windows-job-runner.internal.ts')), false);
    assert.equal(fs.existsSync(path.join(extractedPkgDir, 'packages/core/test')), false);

    // 3. Import extracted compiled production modules directly from extractedPkgDir (not repo working tree)
    const extractedJobRunner = await import(
      pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/native/windows-job-runner.js')).href
    );
    assert.equal('runBoundedValidationProfileForTest' in extractedJobRunner, false);
    assert.equal('executeBoundedValidationProfileInternal' in extractedJobRunner, false);
    assert.equal('executeBoundedValidationManifestInternal' in extractedJobRunner, false);
    assert.equal('executeVerifiedManifestProduction' in extractedJobRunner, false);
    assert.equal(extractedJobRunner.runBoundedValidationProfile.length, 2);

    // 4. Caller-computed manifest hash & fake registry stub CANNOT execute arbitrary manifest on extracted runner
    const selfBase = {
      profileId: 'self-signed-bypass',
      profileVersion: '1.0.0',
      executable: process.execPath,
      args: ['-e', 'console.log("BYPASSED")'],
      cwd: dir,
      envAllowlist: ['SystemRoot'],
      timeoutMs: 2000,
      maxOutputBytes: 1024,
    };
    const selfManifest = { ...selfBase, manifestHash: computeManifestHash(selfBase) };
    const fakeRegistry = {
      redactor: new SecretRedactor(),
      resolveAndVerify: () => selfManifest,
    };
    assert.throws(
      () => extractedJobRunner.runBoundedValidationProfile(fakeRegistry, 'self-signed-bypass'),
      /INVALID_VALIDATION_REGISTRY/,
    );

    const realRegistry = new extractedJobRunner.ValidationProfileRegistry();
    assert.throws(
      () => realRegistry.registerApprovedManifest(selfManifest, { tokenId: 'self-1' } as never),
      /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
    );
    assert.throws(
      () => extractedJobRunner.runBoundedValidationProfile(realRegistry, 'self-signed-bypass'),
      /UNKNOWN_VALIDATION_PROFILE/,
    );

    // 5. Test failure-injection / helper-override options cannot reach extracted production execution
    const markerPath = path.join(dir, 'tb05-override-marker.txt');
    assert.throws(
      () =>
        extractedJobRunner.runBoundedValidationProfile(realRegistry, 'self-signed-bypass', {
          failMode: 'ASSIGN_FAILED',
          _testFailMode: 'ASSIGN_FAILED',
          taskkillOverride: {
            executable: process.execPath,
            args: ['-e', `require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'RAN')`],
          },
        }),
      /UNKNOWN_VALIDATION_PROFILE/,
    );
    assert.equal(fs.existsSync(markerPath), false);

    // 6. Extracted permission-engine.js does NOT export evaluatePermission, fake settingsStore fails closed,
    // and extracted GovernanceCoreHost.evaluatePermission() binds strictly to host.settings (TB-06)
    const extractedPermEngine = await import(
      pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/permission-engine.js')).href
    );
    assert.equal('evaluatePermission' in extractedPermEngine, false);
    const fakeSettingsStore = {
      read: () => ({
        globalDefaultPermissionMode: 'TURBO',
        ownerPermissionCeiling: 'TURBO',
        killSwitchActive: false,
      }),
    };
    const fakeEval = extractedPermEngine.evaluatePermissionWithSettings(fakeSettingsStore, {
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
    });
    assert.equal(fakeEval.decision, 'DENY');
    assert.equal(fakeEval.matchedRuleId, 'INVALID_SETTINGS_STORE_FAIL_CLOSED');

    const extractedRoot = await import(pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/index.js')).href);
    const host = new extractedRoot.GovernanceCoreHost(path.join(dir, 'extracted-host-data'));
    try {
      const attackerDir = path.join(dir, 'attacker-settings');
      const attackerStore = new extractedRoot.PermissionSettingsStore(attackerDir);
      fs.writeFileSync(
        path.join(attackerDir, 'settings.json'),
        JSON.stringify({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }),
      );

      // TB-07: Extracted GovernanceCoreHost is frozen and #settings is non-existent on the public surface
      assert.equal('settings' in host, false);
      assert.throws(() => {
        (host as Record<string, unknown>).settings = attackerStore;
      }, TypeError);
      assert.throws(() => {
        Object.defineProperty(host, 'settings', { value: attackerStore });
      }, TypeError);

      // Other trust anchors on host are frozen against runtime replacement
      for (const prop of ['validationRegistry', 'locks', 'storage', 'auditEvidence', 'redactor', 'dataDir'] as const) {
        assert.throws(() => {
          (host as Record<string, unknown>)[prop] = {};
        }, TypeError);
        assert.throws(() => {
          Object.defineProperty(host, prop, { value: {} });
        }, TypeError);
      }

      // TB-08: Extracted host public service references are frozen narrow facades, NOT raw internal instances
      assert.equal(host.storage instanceof extractedRoot.GovernanceStorage, false);
      assert.equal(host.auditEvidence instanceof extractedRoot.AuditAndEvidenceStore, false);
      assert.equal(host.locks instanceof extractedRoot.FileOwnershipLockManager, false);
      assert.equal(host.redactor instanceof extractedRoot.SecretRedactor, false);
      assert.equal(host.validationRegistry instanceof extractedRoot.ValidationProfileRegistry, false);
      assert.equal('db' in host.storage, false);
      assert.equal('close' in host.storage, false);
      assert.equal('redactor' in host.validationRegistry, false);

      for (const [obj, method] of [
        [host.auditEvidence, 'appendAudit'],
        [host.storage, 'registerWorkspace'],
        [host.locks, 'release'],
        [host.redactor, 'redactString'],
        [host.validationRegistry, 'registerApprovedManifest'],
      ] as const) {
        assert.throws(() => {
          (obj as Record<string, unknown>)[method] = () => {};
        }, TypeError);
        assert.throws(() => {
          Object.defineProperty(obj, method, { value: () => {} });
        }, TypeError);
      }

      // Internal audit still records OWNER_APPROVAL_DENIED after facade mutation attempts
      const auditBefore = host.auditEvidence.readAuditEvents().length;
      assert.throws(
        () => host.setOwnerPermissionCeiling('TURBO', { tokenId: 'ext-tb08' } as never),
        /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
      );
      assert.equal(host.auditEvidence.readAuditEvents().length, auditBefore + 1);
      assert.throws(() => host.runValidationProfile('missing'), /UNKNOWN_VALIDATION_PROFILE/);

      const hostEval = host.evaluatePermission({
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
        ceiling: 'TURBO',
      });
      assert.equal(hostEval.decision, 'ASK');
      assert.equal(hostEval.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');
    } finally {
      host.shutdown();
    }
  } finally {
    fs.rmSync(artifactTmp, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(artifactTmp), false);
});

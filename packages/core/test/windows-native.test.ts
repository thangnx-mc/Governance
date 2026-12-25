import assert from 'node:assert/strict';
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

  // Fail-closed Win32 Job Object assignment failure terminates child and does not leave marker file
  const markerPath = path.join(dir, 'should-not-exist.txt');
  const fs = await import('node:fs');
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
  // 1. Assignment failure + successful real Windows child process-tree termination
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-marker', { _testFailMode: 'ASSIGN_FAILED' }),
    (err: Error) => /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) && /CLEANUP_CONFIRMED/.test(err.message),
  );
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(fs.existsSync(markerPath), false);

  // 2. Assignment failure + simulated termination error (cleanup failure observable)
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'ASSIGN_FAILED_KILL_FAILED' }),
    (err: Error) =>
      /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
      /FATAL_CLEANUP_FAILED/.test(err.message) &&
      /SIMULATED_PROCESS_TERMINATION_ERROR/.test(err.message),
  );

  // 3. Assignment failure + simulated child still alive after bounded wait
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'ASSIGN_FAILED_STILL_ALIVE' }),
    (err: Error) =>
      /JOB_OBJECT_ASSIGN_FAILED/.test(err.message) &&
      /FATAL_CLEANUP_FAILED/.test(err.message) &&
      /CHILD_STILL_ALIVE_AFTER_BOUNDED_WAIT/.test(err.message),
  );

  // 4. Job termination failure on real timeout + successful real Windows process-tree fallback
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'TERMINATE_JOB_FAILED' }),
    (err: Error) => /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) && /FALLBACK_CONFIRMED/.test(err.message),
  );

  // 5. Job termination failure + simulated unsuccessful fallback
  assert.throws(
    () => runBoundedValidationProfile(registry, 'node-timeout', { _testFailMode: 'TERMINATE_JOB_FAILED_FALLBACK_FAILED' }),
    (err: Error) =>
      /JOB_OBJECT_TERMINATE_FAILED/.test(err.message) &&
      /FATAL_CLEANUP_FAILED/.test(err.message) &&
      /SIMULATED_PROCESS_TERMINATION_ERROR/.test(err.message),
  );
});

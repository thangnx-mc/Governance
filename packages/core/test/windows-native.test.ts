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

test('Windows Job Object bounded validation profile: profileId-only, tamper fail-closed, sanitized env, timeout kill', (t) => {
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
});

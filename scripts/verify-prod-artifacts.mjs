import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Production Artifact & Surface Verification (TB-05):
 * 1. Runs `npm.cmd pack --dry-run --json` on Windows (or `npm` elsewhere) to inspect actual packed files.
 * 2. Verifies test files, test harnesses, and removed internal backdoor files are excluded.
 * 3. Scans every packed `packages/core/src/**\/*.ts` file for forbidden test-hook/bypass symbols.
 * 4. Dynamically imports every packed module and verifies runtime export surface & fail-closed guards.
 */

const repoRoot = process.cwd();
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const packRaw = execFileSync(npmCmd, ['pack', '--dry-run', '--json'], {
  cwd: repoRoot,
  encoding: 'utf8',
  shell: process.platform === 'win32',
  windowsHide: true,
});

const packJson = JSON.parse(packRaw);
assert.ok(Array.isArray(packJson) && packJson.length >= 1, 'Expected npm pack --dry-run --json output');
const packedPaths = packJson[0].files.map((f) => f.path.replace(/\\/g, '/'));

const excludedChecks = [
  (p) => p.startsWith('packages/core/test/'),
  (p) => p.endsWith('.test.ts'),
  (p) => p.includes('test-harness'),
  (p) => p.endsWith('windows-job-runner.internal.ts'),
  (p) => p.endsWith('owner-authority.internal.ts'),
];
for (const p of packedPaths) {
  for (const check of excludedChecks) {
    assert.equal(check(p), false, `Forbidden non-production file in pack artifact: ${p}`);
  }
}

const srcFiles = packedPaths.filter((p) => p.startsWith('packages/core/src/') && p.endsWith('.ts'));
assert.ok(srcFiles.length >= 10, `Expected >=10 packed src modules, got ${srcFiles.length}`);

const forbiddenSourcePatterns = [
  'runBoundedValidationProfileForTest',
  'executeBoundedValidationProfileInternal',
  'executeBoundedValidationManifestInternal',
  'JobRunnerTestFailMode',
  'TaskkillHelperTestOverride',
  'taskkillOverride',
  'testFailMode',
  'simulateHelper',
  'InternalAuthenticatedOwnerChannel',
  'bindTrustedOwnerChannelForInternalUse',
  'issueApprovedAuthorization',
  'export function evaluatePermission(',
];

const forbiddenRuntimeExports = new Set([
  'runBoundedValidationProfileForTest',
  'executeBoundedValidationProfileInternal',
  'executeBoundedValidationManifestInternal',
  'executeVerifiedManifestProduction',
  'InternalAuthenticatedOwnerChannel',
  'bindTrustedOwnerChannelForInternalUse',
  'issueApprovedAuthorization',
  'resolveBoundOwnerChannel',
  'evaluatePermission',
]);

for (const rel of srcFiles) {
  const fullPath = path.resolve(repoRoot, rel);
  const content = fs.readFileSync(fullPath, 'utf8');
  for (const pat of forbiddenSourcePatterns) {
    assert.equal(content.includes(pat), false, `Forbidden pattern "${pat}" found in packed file ${rel}`);
  }
  const mod = await import(pathToFileURL(fullPath).href);
  for (const expName of Object.keys(mod)) {
    assert.equal(
      forbiddenRuntimeExports.has(expName),
      false,
      `Forbidden runtime export "${expName}" found in packed module ${rel}`,
    );
  }
}

const jobRunnerMod = await import(pathToFileURL(path.resolve(repoRoot, 'packages/core/src/native/windows-job-runner.ts')).href);
assert.equal(jobRunnerMod.runBoundedValidationProfile.length, 2);
assert.throws(
  () => jobRunnerMod.runBoundedValidationProfile({ resolveAndVerify: () => ({}), redactor: {} }, 'x'),
  /INVALID_VALIDATION_REGISTRY/,
);
assert.throws(
  () => jobRunnerMod.runBoundedValidationProfile(new jobRunnerMod.ValidationProfileRegistry(), 'missing'),
  /UNKNOWN_VALIDATION_PROFILE/,
);

console.log(`verify-prod-artifacts: packedFiles=${packedPaths.length} srcModules=${srcFiles.length} forbiddenSymbols=0 PASS`);

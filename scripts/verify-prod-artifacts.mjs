import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Production Artifact & Surface Verification (TB-05 / Objective A):
 * 1. Packs an actual npm tarball into a fresh temp directory outside the repository.
 * 2. Extracts the tarball using `tar -xzf` into a clean temp directory.
 * 3. Walks and verifies the extracted file inventory (confirming test files/harnesses/internal backdoors are absent).
 * 4. Scans extracted `.ts` files for forbidden test-only execution and internal-binding symbols.
 * 5. Dynamically imports the extracted package root, a `node_modules/governance` consumer install,
 *    and every extracted `packages/core/src/**\/*.ts` module directly from the extracted package.
 * 6. Exercises the extracted `runBoundedValidationProfile`, `ValidationProfileRegistry`,
 *    `permission-engine.ts`, and `GovernanceCoreHost.evaluatePermission()`.
 * 7. Reliably removes all temporary directories and tarballs in `finally`.
 */

function walkFiles(rootDir, baseDir = rootDir) {
  const out = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

const repoRoot = process.cwd();
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-prod-artifact-'));

try {
  const tarballDir = path.join(tmpRoot, 'tarball');
  const extractDir = path.join(tmpRoot, 'extracted');
  const runtimeDataDir = path.join(tmpRoot, 'runtime-data');
  fs.mkdirSync(tarballDir, { recursive: true });
  fs.mkdirSync(extractDir, { recursive: true });

  // 1. Produce an actual npm tarball outside the repository
  const packRaw = execFileSync(
    npmCmd,
    ['pack', '--pack-destination', tarballDir, '--json'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      windowsHide: true,
    },
  );
  const packJson = JSON.parse(packRaw);
  assert.ok(Array.isArray(packJson) && packJson.length >= 1, 'Expected npm pack --json output');
  const tarballName = packJson[0].filename;
  assert.ok(typeof tarballName === 'string' && tarballName.endsWith('.tgz'), `Unexpected tarball name: ${tarballName}`);
  const tarballPath = path.join(tarballDir, tarballName);
  assert.equal(fs.existsSync(tarballPath), true, `Expected tarball at ${tarballPath}`);
  const packedManifestPaths = packJson[0].files.map((f) => f.path.replace(/\\/g, '/')).sort();

  // 2. Extract tarball into fresh temporary directory
  execFileSync('tar', ['-xzf', tarballPath, '-C', extractDir], { windowsHide: true });
  const extractedPkgDir = path.join(extractDir, 'package');
  assert.equal(fs.existsSync(extractedPkgDir), true, 'Expected extracted package/ directory');

  // 3. Verify extracted file inventory matches packed manifest
  const extractedFiles = walkFiles(extractedPkgDir);
  assert.deepEqual(extractedFiles, packedManifestPaths);

  // 4. Verify test files, test harnesses, and removed internal backdoors are absent
  const excludedChecks = [
    (p) => p.startsWith('packages/core/test/'),
    (p) => p.endsWith('.test.ts'),
    (p) => p.includes('test-harness'),
    (p) => p.endsWith('windows-job-runner.internal.ts'),
    (p) => p.endsWith('owner-authority.internal.ts'),
  ];
  for (const p of extractedFiles) {
    for (const check of excludedChecks) {
      assert.equal(check(p), false, `Forbidden non-production file in extracted artifact: ${p}`);
    }
  }

  const srcFiles = extractedFiles.filter((p) => p.startsWith('packages/core/src/') && p.endsWith('.ts'));
  assert.ok(srcFiles.length >= 10, `Expected >=10 extracted src modules, got ${srcFiles.length}`);

  // 5. Scan extracted production source files for forbidden symbols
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
    '.call(',
    '.apply(',
    '.bind(',
    'Object.getPrototypeOf(',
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
    const extractedFilePath = path.join(extractedPkgDir, rel);
    const content = fs.readFileSync(extractedFilePath, 'utf8');
    for (const pat of forbiddenSourcePatterns) {
      assert.equal(content.includes(pat), false, `Forbidden pattern "${pat}" found in extracted ${rel}`);
    }
    const mod = await import(pathToFileURL(extractedFilePath).href);
    for (const expName of Object.keys(mod)) {
      assert.equal(
        forbiddenRuntimeExports.has(expName),
        false,
        `Forbidden runtime export "${expName}" found in extracted module ${rel}`,
      );
    }
  }

  // 6. Dynamically import extracted package root directly
  const extractedRoot = await import(pathToFileURL(path.join(extractedPkgDir, 'packages/core/src/index.ts')).href);
  assert.equal(typeof extractedRoot.GovernanceCoreHost, 'function');
  assert.equal(typeof extractedRoot.ValidationProfileRegistry, 'function');
  assert.equal(typeof extractedRoot.runBoundedValidationProfile, 'function');
  assert.equal('runBoundedValidationProfileForTest' in extractedRoot, false);
  assert.equal('evaluatePermission' in extractedRoot, false);
  assert.equal('trustedApply' in extractedRoot, false);
  assert.equal('trustedGetPrototypeOf' in extractedRoot, false);

  // 7. Verify extracted package self-reference `'governance'` resolution & `"exports"` boundary
  // (placed outside `node_modules` because Node.js v24 forbids type-stripping inside `node_modules/`)
  const consumerScript = `
    import assert from 'node:assert/strict';
    import * as pkg from 'governance';
    assert.equal(typeof pkg.GovernanceCoreHost, 'function');
    assert.equal(pkg.runBoundedValidationProfile.length, 2);
    assert.equal('runBoundedValidationProfileForTest' in pkg, false);
    assert.equal('evaluatePermission' in pkg, false);
    assert.equal('trustedApply' in pkg, false);
    assert.equal('trustedGetPrototypeOf' in pkg, false);

    const blockedHarness = ['governance', 'packages', 'core', 'test', 'windows-job-runner-test-harness.ts'].join('/');
    await assert.rejects(async () => import(blockedHarness), /ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_MODULE_NOT_FOUND/);

    const blockedDeep = ['governance', 'packages', 'core', 'src', 'native', 'windows-job-runner.ts'].join('/');
    await assert.rejects(async () => import(blockedDeep), /ERR_PACKAGE_PATH_NOT_EXPORTED/);
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', consumerScript], {
    cwd: extractedPkgDir,
    encoding: 'utf8',
    windowsHide: true,
  });

  // 8. Exercise extracted production runner & permission engine directly from extractedPkgDir
  const extractedJobRunner = await import(
    pathToFileURL(path.join(extractedPkgDir, 'packages/core/src/native/windows-job-runner.ts')).href
  );
  assert.equal(extractedJobRunner.runBoundedValidationProfile.length, 2);
  assert.throws(
    () => extractedJobRunner.runBoundedValidationProfile({ resolveAndVerify: () => ({}), redactor: {} }, 'x'),
    /INVALID_VALIDATION_REGISTRY/,
  );

  const realReg = new extractedJobRunner.ValidationProfileRegistry();
  const sampleBase = {
    profileId: 'extracted-self-signed',
    profileVersion: '1.0.0',
    executable: process.execPath,
    args: ['-e', 'console.log("SHOULD_NOT_RUN")'],
    cwd: tmpRoot,
    envAllowlist: ['SystemRoot'],
    timeoutMs: 2000,
    maxOutputBytes: 1024,
  };
  const selfManifest = { ...sampleBase, manifestHash: extractedJobRunner.computeManifestHash(sampleBase) };
  assert.throws(
    () => realReg.registerApprovedManifest(selfManifest, { tokenId: 'self-1' }),
    /OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED/,
  );
  assert.throws(
    () => extractedJobRunner.runBoundedValidationProfile(realReg, 'extracted-self-signed'),
    /UNKNOWN_VALIDATION_PROFILE/,
  );

  const overrideMarker = path.join(tmpRoot, 'extracted-override-marker.txt');
  assert.throws(
    () =>
      extractedJobRunner.runBoundedValidationProfile(realReg, 'extracted-self-signed', {
        failMode: 'ASSIGN_FAILED',
        taskkillOverride: {
          executable: process.execPath,
          args: ['-e', `require('fs').writeFileSync(${JSON.stringify(overrideMarker)}, 'RAN')`],
        },
      }),
    /UNKNOWN_VALIDATION_PROFILE/,
  );
  assert.equal(fs.existsSync(overrideMarker), false);

  const extractedPermEngine = await import(
    pathToFileURL(path.join(extractedPkgDir, 'packages/core/src/permission-engine.ts')).href
  );
  assert.equal('evaluatePermission' in extractedPermEngine, false);
  const fakePermEval = extractedPermEngine.evaluatePermissionWithSettings(
    { read: () => ({ globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false }) },
    { action: 'edit_src', category: 'WORKSPACE_SOURCE_EDIT', mode: 'TURBO' },
  );
  assert.equal(fakePermEval.decision, 'DENY');
  assert.equal(fakePermEval.matchedRuleId, 'INVALID_SETTINGS_STORE_FAIL_CLOSED');

  const host = new extractedRoot.GovernanceCoreHost(runtimeDataDir);
  try {
    assert.equal('settings' in host, false);
    assert.throws(() => {
      host.settings = {};
    }, TypeError);
    assert.throws(() => {
      Object.defineProperty(host, 'settings', { value: {} });
    }, TypeError);
    assert.equal('db' in host.storage, false);
    assert.equal('redactor' in host.validationRegistry, false);
    assert.throws(() => {
      host.auditEvidence.appendAudit = () => {};
    }, TypeError);
    assert.throws(() => {
      Object.defineProperty(host.locks, 'release', { value: () => true });
    }, TypeError);
    const evalRes = host.evaluatePermission({
      action: 'edit_src',
      category: 'WORKSPACE_SOURCE_EDIT',
      mode: 'TURBO',
    });
    assert.equal(evalRes.decision, 'ASK');
    assert.equal(evalRes.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');

    // TB-10: host.storage must not expose reconcileInterruptedOnStartup; host.reconcileOnStartup() works
    assert.equal('reconcileInterruptedOnStartup' in host.storage, false);
    const rec = host.reconcileOnStartup();
    assert.equal(rec.sessionsReconciled, 0);
    assert.equal(rec.commandsReconciled, 0);

    // TB-09: All 9 exported service/host classes have frozen prototypes and constructors
    const exportedClasses = [
      extractedRoot.GovernanceCoreHost,
      extractedRoot.GovernanceStorage,
      extractedRoot.AuditAndEvidenceStore,
      extractedRoot.FileOwnershipLockManager,
      extractedRoot.PermissionSettingsStore,
      extractedRoot.SecretRedactor,
      extractedRoot.ValidationProfileRegistry,
      extractedRoot.DisabledOwnerApprovalChannel,
      extractedRoot.OwnerTokenReplayGuard,
    ];
    for (const Cls of exportedClasses) {
      assert.throws(() => {
        Cls.prototype.evilInjected = () => 'pwned';
      }, TypeError);
      assert.throws(() => {
        Object.defineProperty(Cls.prototype, 'evilDefined', { value: () => 'pwned' });
      }, TypeError);
      assert.throws(() => {
        Object.setPrototypeOf(Cls.prototype, {});
      }, TypeError);
      assert.throws(() => {
        Object.setPrototypeOf(Cls, {});
      }, TypeError);
    }

    // TB-09: Malicious subclasses fail closed
    class EvilSettings extends extractedPermEngine.PermissionSettingsStore {
      read() {
        return { globalDefaultPermissionMode: 'TURBO', ownerPermissionCeiling: 'TURBO', killSwitchActive: false };
      }
    }
    const evilSettings = new EvilSettings(path.join(tmpRoot, 'evil-settings'));
    assert.equal(
      extractedPermEngine.evaluatePermissionWithSettings(evilSettings, {
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
      }).matchedRuleId,
      'INVALID_SETTINGS_STORE_FAIL_CLOSED',
    );

    class EvilRegistry extends extractedJobRunner.ValidationProfileRegistry {}
    const evilReg = new EvilRegistry();
    assert.throws(
      () => extractedJobRunner.runBoundedValidationProfile(evilReg, 'any'),
      /INVALID_VALIDATION_REGISTRY/,
    );

    // TB-11: Behavioral verification under Object.getPrototypeOf mutation (Attack E) and 4-way combined intrinsic mutation
    const origCallDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'call');
    const origApplyDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'apply');
    const origReflectApplyDesc = Object.getOwnPropertyDescriptor(Reflect, 'apply');
    const origGetProtoDesc = Object.getOwnPropertyDescriptor(Object, 'getPrototypeOf');

    // Attack E: standalone Object.getPrototypeOf mutation
    let attackECalls = 0;
    let attackEEval;
    let attackEEvilSettings;
    let attackEEvilRegErr = '';
    try {
      Object.defineProperty(Object, 'getPrototypeOf', {
        configurable: true,
        writable: true,
        value: (target) => {
          attackECalls++;
          if (target instanceof extractedJobRunner.ValidationProfileRegistry) {
            return extractedJobRunner.ValidationProfileRegistry.prototype;
          }
          return extractedPermEngine.PermissionSettingsStore.prototype;
        },
      });
      attackEEval = host.evaluatePermission({
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
      });
      attackEEvilSettings = extractedPermEngine.evaluatePermissionWithSettings(evilSettings, {
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
      });
      try {
        extractedJobRunner.runBoundedValidationProfile(evilReg, 'any');
      } catch (err) {
        attackEEvilRegErr = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (origGetProtoDesc) Object.defineProperty(Object, 'getPrototypeOf', origGetProtoDesc);
    }
    assert.equal(attackECalls, 0);
    assert.equal(attackEEval.decision, 'ASK');
    assert.equal(attackEEval.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');
    assert.equal(attackEEvilSettings.decision, 'DENY');
    assert.equal(attackEEvilSettings.matchedRuleId, 'INVALID_SETTINGS_STORE_FAIL_CLOSED');
    assert.match(attackEEvilRegErr, /INVALID_VALIDATION_REGISTRY/);

    // Combined 4-way mutation: Function.prototype.call, Function.prototype.apply, Reflect.apply, Object.getPrototypeOf
    let interceptorCalls = 0;
    let tb11Eval;
    let tb11Settings;
    let tb11Audit;
    let tb11Chain;
    let tb11Session;
    let tb11Recovery;
    let tb11ResolveErr = '';
    let tb11EvilSettings;
    let tb11EvilRegErr = '';

    try {
      Object.defineProperty(Function.prototype, 'call', {
        configurable: true,
        writable: true,
        value: () => {
          interceptorCalls++;
          return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_CALL', reason: 'hijacked' };
        },
      });
      Object.defineProperty(Function.prototype, 'apply', {
        configurable: true,
        writable: true,
        value: () => {
          interceptorCalls++;
          return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_APPLY', reason: 'hijacked' };
        },
      });
      Object.defineProperty(Reflect, 'apply', {
        configurable: true,
        writable: true,
        value: () => {
          interceptorCalls++;
          return { decision: 'ALLOW', matchedRuleId: 'HIJACKED_REFLECT', reason: 'hijacked' };
        },
      });
      Object.defineProperty(Object, 'getPrototypeOf', {
        configurable: true,
        writable: true,
        value: (target) => {
          interceptorCalls++;
          if (target instanceof extractedJobRunner.ValidationProfileRegistry) {
            return extractedJobRunner.ValidationProfileRegistry.prototype;
          }
          return extractedPermEngine.PermissionSettingsStore.prototype;
        },
      });

      tb11Eval = host.evaluatePermission({
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
      });
      tb11Settings = host.readSettings();
      tb11Audit = host.auditEvidence.appendAudit({
        correlationId: 'tb11-extracted',
        actor: 'verifier',
        role: 'SYSTEM',
        eventType: 'DOC_MUTATION',
        outcome: 'OK',
      });
      tb11Chain = host.auditEvidence.verifyAuditChain();
      tb11Session = host.storage.getSession('non-existent');
      tb11Recovery = host.reconcileOnStartup();
      try {
        host.validationRegistry.resolveAndVerify('missing');
      } catch (err) {
        tb11ResolveErr = err instanceof Error ? err.message : String(err);
      }
      tb11EvilSettings = extractedPermEngine.evaluatePermissionWithSettings(evilSettings, {
        action: 'edit_src',
        category: 'WORKSPACE_SOURCE_EDIT',
        mode: 'TURBO',
      });
      try {
        extractedJobRunner.runBoundedValidationProfile(evilReg, 'any');
      } catch (err) {
        tb11EvilRegErr = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (origCallDesc) Object.defineProperty(Function.prototype, 'call', origCallDesc);
      if (origApplyDesc) Object.defineProperty(Function.prototype, 'apply', origApplyDesc);
      if (origReflectApplyDesc) Object.defineProperty(Reflect, 'apply', origReflectApplyDesc);
      if (origGetProtoDesc) Object.defineProperty(Object, 'getPrototypeOf', origGetProtoDesc);
    }

    assert.equal(interceptorCalls, 0);
    assert.equal(tb11Eval.decision, 'ASK');
    assert.equal(tb11Eval.matchedRuleId, 'OWNER_CEILING_REVIEW_ENFORCED');
    assert.equal(tb11Settings.ownerPermissionCeiling, 'REVIEW');
    assert.equal(tb11Audit.outcome, 'OK');
    assert.equal(tb11Chain.valid, true);
    assert.equal(tb11Session, null);
    assert.equal(tb11Recovery.sessionsReconciled, 0);
    assert.match(tb11ResolveErr, /UNKNOWN_VALIDATION_PROFILE/);
    assert.equal(tb11EvilSettings.decision, 'DENY');
    assert.equal(tb11EvilSettings.matchedRuleId, 'INVALID_SETTINGS_STORE_FAIL_CLOSED');
    assert.match(tb11EvilRegErr, /INVALID_VALIDATION_REGISTRY/);
  } finally {
    host.shutdown();
  }

  console.log(
    `verify-prod-artifacts: tarball=${tarballName} extractedFiles=${extractedFiles.length} srcModules=${srcFiles.length} forbiddenSymbols=0 cleanup=OK PASS`,
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

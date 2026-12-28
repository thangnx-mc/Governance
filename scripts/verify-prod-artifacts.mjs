import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Production Artifact & Surface Verification (TB-05 / TB-09 / TB-10 / TB-11 / ADR-26):
 * 1. Scans repo `packages/core/src/**\/*.ts` for forbidden patterns (`.call(`, `.apply(`, `.bind(`,
 *    `Object.getPrototypeOf(`, test-only execution helpers, and internal auth backdoors).
 * 2. Packs an actual npm tarball (`prepack` builds `packages/core/dist/**`) into a temp dir outside the repo.
 * 3. Extracts the tarball using `tar -xzf` into a clean temp directory and verifies compiled `.js`/`.d.ts`
 *    inventory (confirming test files, test harnesses, `.ts` sources, and internal backdoors are absent).
 * 4. Scans extracted `.js` files for forbidden symbols/patterns and verifies runtime exports.
 * 5. Installs/copies the extracted package into an external consumer directory outside the repo and
 *    verifies `import * as pkg from 'governance'` works cleanly and deep imports are blocked.
 * 6. Exercises the extracted compiled `runBoundedValidationProfile`, `ValidationProfileRegistry`,
 *    `permission-engine.js`, and `GovernanceCoreHost` (including TB-09, TB-10, and TB-11 Attack E +
 *    4-way combined intrinsic mutation).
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

try {
  // 1. Static prohibition check on repo `packages/core/src/**/*.ts`
  const repoSrcFiles = walkFiles(path.join(repoRoot, 'packages/core/src')).filter((p) => p.endsWith('.ts'));
  assert.ok(repoSrcFiles.length >= 15, `Expected >=15 repo src modules, got ${repoSrcFiles.length}`);
  for (const rel of repoSrcFiles) {
    const content = fs.readFileSync(path.join(repoRoot, 'packages/core/src', rel), 'utf8');
    for (const pat of forbiddenSourcePatterns) {
      assert.equal(content.includes(pat), false, `Forbidden pattern "${pat}" found in repo packages/core/src/${rel}`);
    }
  }

  const tarballDir = path.join(tmpRoot, 'tarball');
  const extractDir = path.join(tmpRoot, 'extracted');
  const externalConsumerDir = path.join(tmpRoot, 'external-consumer');
  const runtimeDataDir = path.join(tmpRoot, 'runtime-data');
  fs.mkdirSync(tarballDir, { recursive: true });
  fs.mkdirSync(extractDir, { recursive: true });
  fs.mkdirSync(externalConsumerDir, { recursive: true });

  // 2. Produce an actual npm tarball outside the repository (triggers `prepack` -> `npm run build`)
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

  // 3. Extract tarball into fresh temporary directory
  execFileSync('tar', ['-xzf', tarballPath, '-C', extractDir], { windowsHide: true });
  const extractedPkgDir = path.join(extractDir, 'package');
  assert.equal(fs.existsSync(extractedPkgDir), true, 'Expected extracted package/ directory');

  const extractedFiles = walkFiles(extractedPkgDir);
  assert.deepEqual(extractedFiles, packedManifestPaths);

  // 4. Verify test files, test harnesses, `.ts` source files, and internal backdoors are absent
  const excludedChecks = [
    (p) => p.startsWith('packages/core/test/'),
    (p) => p.startsWith('packages/core/src/'),
    (p) => p.endsWith('.test.ts') || p.endsWith('.test.js'),
    (p) => p.includes('test-harness'),
    (p) => p.endsWith('windows-job-runner.internal.ts') || p.endsWith('windows-job-runner.internal.js'),
    (p) => p.endsWith('owner-authority.internal.ts') || p.endsWith('owner-authority.internal.js'),
  ];
  for (const p of extractedFiles) {
    for (const check of excludedChecks) {
      assert.equal(check(p), false, `Forbidden non-production file in extracted artifact: ${p}`);
    }
  }

  const distJsFiles = extractedFiles.filter((p) => p.startsWith('packages/core/dist/') && p.endsWith('.js'));
  const distDtsFiles = extractedFiles.filter((p) => p.startsWith('packages/core/dist/') && p.endsWith('.d.ts'));
  assert.ok(distJsFiles.length >= 15, `Expected >=15 extracted dist .js modules, got ${distJsFiles.length}`);
  assert.ok(distDtsFiles.length >= 15, `Expected >=15 extracted dist .d.ts modules, got ${distDtsFiles.length}`);

  // 5. Scan extracted compiled `.js` files for forbidden symbols and runtime exports
  for (const rel of distJsFiles) {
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

  // 6. Verify external consumer outside the repo can `import 'governance'` from the compiled `.tgz`
  const externalPkgDir = path.join(externalConsumerDir, 'node_modules', 'governance');
  fs.mkdirSync(externalPkgDir, { recursive: true });
  fs.cpSync(extractedPkgDir, externalPkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(externalConsumerDir, 'package.json'),
    JSON.stringify({ name: 'external-consumer-test', private: true, type: 'module' }, null, 2),
  );
  const externalCheckScript = `
    import assert from 'node:assert/strict';
    import * as pkg from 'governance';
    assert.equal(typeof pkg.GovernanceCoreHost, 'function');
    assert.equal(typeof pkg.ValidationProfileRegistry, 'function');
    assert.equal(pkg.runBoundedValidationProfile.length, 2);
    assert.equal('runBoundedValidationProfileForTest' in pkg, false);
    assert.equal('evaluatePermission' in pkg, false);
    assert.equal('trustedApply' in pkg, false);
    assert.equal('trustedGetPrototypeOf' in pkg, false);

    const blockedHarness = ['governance', 'packages', 'core', 'test', 'windows-job-runner-test-harness.ts'].join('/');
    await assert.rejects(async () => import(blockedHarness), /ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_MODULE_NOT_FOUND/);

    const blockedDeep = ['governance', 'packages', 'core', 'dist', 'native', 'windows-job-runner.js'].join('/');
    await assert.rejects(async () => import(blockedDeep), /ERR_PACKAGE_PATH_NOT_EXPORTED/);
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', externalCheckScript], {
    cwd: externalConsumerDir,
    encoding: 'utf8',
    windowsHide: true,
  });

  // 7. Dynamically import extracted compiled package root and exercise security invariants
  const extractedRoot = await import(pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/index.js')).href);
  assert.equal(typeof extractedRoot.GovernanceCoreHost, 'function');
  assert.equal(typeof extractedRoot.ValidationProfileRegistry, 'function');
  assert.equal(typeof extractedRoot.runBoundedValidationProfile, 'function');
  assert.equal('runBoundedValidationProfileForTest' in extractedRoot, false);
  assert.equal('evaluatePermission' in extractedRoot, false);
  assert.equal('trustedApply' in extractedRoot, false);
  assert.equal('trustedGetPrototypeOf' in extractedRoot, false);

  const extractedJobRunner = await import(
    pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/native/windows-job-runner.js')).href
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

  const extractedPermEngine = await import(
    pathToFileURL(path.join(extractedPkgDir, 'packages/core/dist/permission-engine.js')).href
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

    // TB-11: Attack E (Object.getPrototypeOf) and 4-way combined intrinsic mutation
    const origCallDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'call');
    const origApplyDesc = Object.getOwnPropertyDescriptor(Function.prototype, 'apply');
    const origReflectApplyDesc = Object.getOwnPropertyDescriptor(Reflect, 'apply');
    const origGetProtoDesc = Object.getOwnPropertyDescriptor(Object, 'getPrototypeOf');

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
    `verify-prod-artifacts: tarball=${tarballName} extractedFiles=${extractedFiles.length} distJs=${distJsFiles.length} distDts=${distDtsFiles.length} externalConsumer=OK forbiddenSymbols=0 cleanup=OK PASS`,
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

#!/usr/bin/env node
// Deterministic zero-dependency builder & validator for browser-specific MV3 extension packages:
// - packages/chromium (Microsoft Edge, Google Chrome, Opera GX)
// - packages/firefox (Mozilla Firefox)
// Also keeps root manifest.json synchronized with manifests/manifest.chromium.json so
// existing unpacked Edge installs from implementation/browser-extension keep their ID without warnings.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EXT_ROOT = path.resolve(__dirname, '..');

export const SHARED_SOURCE_FILES = Object.freeze([
  'src/protocol.js',
  'src/background.js',
  'src/popup.html',
  'src/popup.js',
  'src/popup.css',
]);

export const TARGETS = Object.freeze(['chromium', 'firefox']);

export function validateManifestObject(target, manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Manifest for ${target} must be a JSON object.`);
  }
  if (manifest.manifest_version !== 3) {
    throw new Error(`Manifest for ${target} must use manifest_version 3.`);
  }
  if (!Array.isArray(manifest.permissions) || manifest.permissions.length !== 1 || manifest.permissions[0] !== 'nativeMessaging') {
    throw new Error(`Manifest for ${target} must request only ["nativeMessaging"] permission.`);
  }
  if (manifest.host_permissions !== undefined || manifest.content_scripts !== undefined) {
    throw new Error(`Manifest for ${target} must not declare host_permissions or content_scripts.`);
  }
  if (!manifest.action || manifest.action.default_popup !== 'src/popup.html') {
    throw new Error(`Manifest for ${target} must declare action.default_popup = "src/popup.html".`);
  }
  const csp = manifest.content_security_policy?.extension_pages || '';
  if (!/connect-src\s+'none'/.test(csp)) {
    throw new Error(`Manifest for ${target} must enforce connect-src 'none' in CSP.`);
  }
  const bg = manifest.background;
  if (!bg || typeof bg !== 'object' || Array.isArray(bg)) {
    throw new Error(`Manifest for ${target} must define background object.`);
  }
  if (bg.type !== 'module') {
    throw new Error(`Manifest for ${target} must specify background.type = "module".`);
  }

  if (target === 'chromium') {
    if (bg.service_worker !== 'src/background.js') {
      throw new Error('Chromium MV3 manifest must set background.service_worker = "src/background.js".');
    }
    if (bg.scripts !== undefined) {
      throw new Error('Chromium MV3 manifest must not declare background.scripts.');
    }
    if (manifest.browser_specific_settings !== undefined) {
      throw new Error('Chromium MV3 manifest must not declare browser_specific_settings.');
    }
  } else if (target === 'firefox') {
    if (!Array.isArray(bg.scripts) || bg.scripts.length !== 1 || bg.scripts[0] !== 'src/background.js') {
      throw new Error('Firefox MV3 manifest must set background.scripts = ["src/background.js"].');
    }
    if (bg.service_worker !== undefined) {
      throw new Error('Firefox MV3 manifest must not declare background.service_worker.');
    }
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko || typeof gecko.id !== 'string' || !gecko.id.includes('@')) {
      throw new Error('Firefox MV3 manifest must declare browser_specific_settings.gecko.id.');
    }
    if (typeof gecko.strict_min_version !== 'string' || parseFloat(gecko.strict_min_version) < 112) {
      throw new Error('Firefox MV3 manifest with background.type="module" requires strict_min_version >= 112.0.');
    }
  } else {
    throw new Error(`Unsupported build target: ${target}`);
  }
  return true;
}

export function validateBrowserExtensionPackage(target, pkgDir) {
  const manifestPath = path.join(pkgDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${pkgDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  validateManifestObject(target, manifest);
  for (const rel of SHARED_SOURCE_FILES) {
    const abs = path.join(pkgDir, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing ${rel} in ${pkgDir}`);
    }
  }
  return manifest;
}

export function buildBrowserExtensionPackages({ extRoot = DEFAULT_EXT_ROOT, outRoot = path.join(DEFAULT_EXT_ROOT, 'packages') } = {}) {
  const results = {};
  const chromiumTemplatePath = path.join(extRoot, 'manifests', 'manifest.chromium.json');
  const chromiumTemplateRaw = fs.readFileSync(chromiumTemplatePath, 'utf8');
  validateManifestObject('chromium', JSON.parse(chromiumTemplateRaw));

  // Keep root manifest.json synchronized with pure Chromium MV3 manifest.
  fs.writeFileSync(path.join(extRoot, 'manifest.json'), chromiumTemplateRaw, 'utf8');

  for (const target of TARGETS) {
    const templatePath = path.join(extRoot, 'manifests', `manifest.${target}.json`);
    const templateRaw = fs.readFileSync(templatePath, 'utf8');
    const parsed = JSON.parse(templateRaw);
    validateManifestObject(target, parsed);

    const pkgDir = path.join(outRoot, target);
    fs.mkdirSync(path.join(pkgDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'manifest.json'), templateRaw, 'utf8');

    for (const rel of SHARED_SOURCE_FILES) {
      fs.copyFileSync(path.join(extRoot, rel), path.join(pkgDir, rel));
    }

    validateBrowserExtensionPackage(target, pkgDir);
    results[target] = {
      target,
      packageDir: pkgDir,
      manifestPath: path.join(pkgDir, 'manifest.json'),
      files: ['manifest.json', ...SHARED_SOURCE_FILES],
    };
  }
  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const built = buildBrowserExtensionPackages();
  process.stdout.write(JSON.stringify({ ok: true, packages: built }, null, 2) + '\n');
}

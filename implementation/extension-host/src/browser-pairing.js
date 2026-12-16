// Multi-browser Native Messaging adapters and DPAPI-protected persistent browser pairing engine.
// Supports Microsoft Edge, Google Chrome, Opera GX, and Mozilla Firefox independently.
// Never stores secrets in browser storage, cookies, URLs, or logs.

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const {
  CredentialProviderError,
  dpapiProtect,
  dpapiUnprotect,
  applyRestrictiveAcl,
  verifyRestrictiveAcl,
} = require('./dpapi');

const execFileAsync = promisify(execFile);

const HOST_NAME = 'com.governance.broker_bridge';
const FIREFOX_GECKO_ID = 'governance-bridge@governance.local';
const DEFAULT_PINNED_EDGE_EXTENSION_ID = 'oedbgdahjdbpahemcfnmjcleccdhlgpi';
const CHROMIUM_EXT_ORIGIN_RE = /^chrome-extension:\/\/([a-p]{32})\/?$/i;
const CHROMIUM_EXT_ID_RE = /^[a-p]{32}$/i;
const GECKO_EXT_ID_RE = /^(?:[A-Za-z0-9._-]+@[A-Za-z0-9._-]+|\{[0-9a-fA-F-]{36}\})$/;

const PAIRINGS_ENTROPY_TAG = 'Governance.BrowserPairings.v1';
const CHALLENGES_ENTROPY_TAG = 'Governance.BrowserPairingChallenges.v1';
const DEFAULT_CHALLENGE_TTL_MS = 60 * 1000;
const DEFAULT_PRESENCE_TTL_MS = 35 * 1000;
const DEFAULT_LOCK_TIMEOUT_MS = 15 * 1000;
const LOCK_POLL_MS = 25;
const LAST_CONNECTED_THROTTLE_MS = 60 * 1000;

const BROWSER_IDS = Object.freeze(['edge', 'opera_gx', 'chrome', 'firefox']);

const PAIRING_STATES = Object.freeze({
  UNPAIRED: 'UNPAIRED',
  PAIRING_PENDING: 'PAIRING_PENDING',
  PAIRED_OFFLINE: 'PAIRED_OFFLINE',
  PAIRED_CONNECTING: 'PAIRED_CONNECTING',
  PAIRED_CONNECTED: 'PAIRED_CONNECTED',
  PAIRING_INVALID: 'PAIRING_INVALID',
  REPAIR_REQUIRED: 'REPAIR_REQUIRED',
});

const BROWSER_ADAPTERS = Object.freeze({
  edge: Object.freeze({
    id: 'edge',
    displayName: 'Microsoft Edge',
    family: 'chromium',
    registryKey: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
    extraRegistryKeys: Object.freeze([]),
    manifestFileName: `${HOST_NAME}.edge.json`,
    packageRelativeDir: 'packages\\chromium',
    exeNames: Object.freeze(['msedge.exe']),
    appPathExe: 'msedge.exe',
    installGuidance: 'Open edge://extensions, enable Developer Mode, click Load unpacked, and select the Governance browser-extension (or packages\\chromium) folder.',
  }),
  chrome: Object.freeze({
    id: 'chrome',
    displayName: 'Google Chrome',
    family: 'chromium',
    registryKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
    extraRegistryKeys: Object.freeze([]),
    manifestFileName: `${HOST_NAME}.chrome.json`,
    packageRelativeDir: 'packages\\chromium',
    exeNames: Object.freeze(['chrome.exe']),
    appPathExe: 'chrome.exe',
    installGuidance: 'Open chrome://extensions, enable Developer Mode, click Load unpacked, and select the Governance browser-extension\\packages\\chromium folder.',
  }),
  opera_gx: Object.freeze({
    id: 'opera_gx',
    displayName: 'Opera GX',
    family: 'chromium',
    registryKey: `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${HOST_NAME}`,
    extraRegistryKeys: Object.freeze([
      `HKCU\\Software\\Opera Software\\Opera GX Stable\\NativeMessagingHosts\\${HOST_NAME}`,
    ]),
    sharedChromeRegistryKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
    manifestFileName: `${HOST_NAME}.opera_gx.json`,
    packageRelativeDir: 'packages\\chromium',
    exeNames: Object.freeze(['opera.exe']),
    appPathExe: 'opera.exe',
    installGuidance: 'Open opera://extensions, enable Developer Mode, click Load unpacked, and select the Governance browser-extension\\packages\\chromium folder.',
  }),
  firefox: Object.freeze({
    id: 'firefox',
    displayName: 'Mozilla Firefox',
    family: 'gecko',
    registryKey: `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}`,
    extraRegistryKeys: Object.freeze([]),
    manifestFileName: `${HOST_NAME}.firefox.json`,
    packageRelativeDir: 'packages\\firefox',
    exeNames: Object.freeze(['firefox.exe']),
    appPathExe: 'firefox.exe',
    requiresSignedPackageForReleasePersistence: true,
    temporaryUnpackedSurvivesRestart: false,
    releaseLimitation: 'Firefox Release and Beta require Mozilla-signed extensions; Developer Edition, Nightly, and ESR can support unsigned extensions when signing enforcement is disabled using xpinstall.signatures.required=false. Production distribution should use a Mozilla-signed .xpi. Do not claim Firefox production readiness without actual installed-browser runtime verification.',
    installGuidance: 'Open about:debugging#/runtime/this-firefox, click Load Temporary Add-on, and select packages\\firefox\\manifest.json (Firefox Release and Beta require Mozilla-signed extensions; Developer Edition, Nightly, and ESR can support unsigned extensions with xpinstall.signatures.required=false; production distribution should use a Mozilla-signed .xpi).',
  }),
});

class BrowserPairingError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'BrowserPairingError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function getDefaultLocalAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function getDefaultManifestDir() {
  if (process.env.GOVERNANCE_MANIFEST_DIR && process.env.GOVERNANCE_MANIFEST_DIR.trim()) {
    return path.resolve(process.env.GOVERNANCE_MANIFEST_DIR.trim());
  }
  return path.join(getDefaultLocalAppData(), 'Governance', 'native-messaging');
}

function getDefaultPairingDir() {
  if (process.env.GOVERNANCE_PAIRING_DIR && process.env.GOVERNANCE_PAIRING_DIR.trim()) {
    return path.resolve(process.env.GOVERNANCE_PAIRING_DIR.trim());
  }
  return path.join(getDefaultLocalAppData(), 'Governance', 'pairings');
}

function getDefaultLauncherPath() {
  return path.resolve(__dirname, '..', 'bin', 'governance-broker-host.cmd');
}

function isValidGovernanceExtensionDir(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  const manifestPath = path.join(path.resolve(dirPath.trim()), 'manifest.json');
  try {
    if (!fs.existsSync(manifestPath)) return false;
    const raw = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    const manifest = JSON.parse(raw);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
    if (manifest.manifest_version !== 3) return false;
    if (typeof manifest.name !== 'string' || !/governance/i.test(manifest.name)) return false;
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.includes('nativeMessaging')) return false;
    const bg = manifest.background;
    if (!bg || typeof bg !== 'object' || Array.isArray(bg)) return false;
    const hasWorker = typeof bg.service_worker === 'string' && bg.service_worker.replace(/\\/g, '/') === 'src/background.js';
    const hasScripts = Array.isArray(bg.scripts) && bg.scripts.some((s) => typeof s === 'string' && s.replace(/\\/g, '/') === 'src/background.js');
    return hasWorker || hasScripts;
  } catch {
    return false;
  }
}

function getDefaultExtensionPaths(options = {}) {
  const candidates = [];
  const seen = new Set();
  const addPair = (repoRoot) => {
    if (typeof repoRoot !== 'string' || !repoRoot.trim()) return;
    const extDir = path.resolve(repoRoot.trim(), 'implementation', 'browser-extension');
    const chromiumDir = path.join(extDir, 'packages', 'chromium');
    for (const p of [extDir, chromiumDir]) {
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(p);
      }
    }
  };
  const addExtDir = (extDir) => {
    if (typeof extDir !== 'string' || !extDir.trim()) return;
    const resolved = path.resolve(extDir.trim());
    const chromiumDir = path.join(resolved, 'packages', 'chromium');
    for (const p of [resolved, chromiumDir]) {
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(p);
      }
    }
  };

  // 1. __dirname-relative implementation/browser-extension (+ packages/chromium)
  addExtDir(path.resolve(__dirname, '..', '..', 'browser-extension'));

  // 2. Installed Desktop location (+ packages/chromium)
  const desktopRoot = options.desktopInstallDir
    ? path.resolve(options.desktopInstallDir)
    : path.join(getDefaultLocalAppData(), 'Governance', 'Desktop');
  addPair(desktopRoot);

  // 3. sourceRepoRoot recorded by install-desktop.ps1 in install-metadata.json
  const metadataPath = options.installMetadataPath
    ? path.resolve(options.installMetadataPath)
    : path.join(desktopRoot, 'install-metadata.json');
  try {
    if (fs.existsSync(metadataPath)) {
      const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8').replace(/^\uFEFF/, ''));
      if (meta && typeof meta.sourceRepoRoot === 'string' && meta.sourceRepoRoot.trim()) {
        addPair(meta.sourceRepoRoot);
      }
    }
  } catch {}

  // 4. Optional explicit GOVERNANCE_REPO_ROOT env var
  const envRepoRoot = options.repoRoot || process.env.GOVERNANCE_REPO_ROOT;
  if (typeof envRepoRoot === 'string' && envRepoRoot.trim()) {
    addPair(envRepoRoot);
  }

  // 5. Fallback: derive repo root from existing verified Edge Native Messaging manifest launcher path
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const edgeManifestPath = path.join(manifestDir, BROWSER_ADAPTERS.edge.manifestFileName);
  try {
    if (fs.existsSync(edgeManifestPath)) {
      const edgeManifest = JSON.parse(fs.readFileSync(edgeManifestPath, 'utf8').replace(/^\uFEFF/, ''));
      if (edgeManifest && edgeManifest.name === HOST_NAME && typeof edgeManifest.path === 'string' && edgeManifest.path.trim()) {
        const launcherDir = path.dirname(path.resolve(edgeManifest.path.trim()));
        addExtDir(path.resolve(launcherDir, '..', '..', 'browser-extension'));
      }
    }
  } catch {}

  return candidates;
}

function resolveAdapter(browserId) {
  if (typeof browserId !== 'string' || !Object.prototype.hasOwnProperty.call(BROWSER_ADAPTERS, browserId)) {
    throw new BrowserPairingError('INVALID_BROWSER_ID', `Unsupported browser ID: ${String(browserId || '')}`, 400);
  }
  return BROWSER_ADAPTERS[browserId];
}

function computeChromiumUnpackedExtensionId(extensionDir) {
  if (typeof extensionDir !== 'string' || !extensionDir.trim()) return null;
  let canonical = path.resolve(extensionDir.trim());
  try {
    if (typeof fs.realpathSync.native === 'function') {
      canonical = fs.realpathSync.native(canonical);
    } else {
      canonical = fs.realpathSync(canonical);
    }
  } catch {
    // Use resolved path even if directory isn't created yet
  }
  const digest = crypto.createHash('sha256').update(Buffer.from(canonical, 'utf16le')).digest();
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    const byte = digest[i];
    out += String.fromCharCode(97 + (byte >> 4));
    out += String.fromCharCode(97 + (byte & 0x0f));
  }
  return out;
}

function resolveExpectedExtensionIds(browserId, options = {}) {
  const adapter = resolveAdapter(browserId);
  if (Array.isArray(options.expectedExtensionIds) && options.expectedExtensionIds.length > 0) {
    const out = new Set();
    for (const raw of options.expectedExtensionIds) {
      const id = String(raw || '').trim().toLowerCase();
      if (!id) continue;
      const isChromium = CHROMIUM_EXT_ID_RE.test(id);
      const isGecko = GECKO_EXT_ID_RE.test(id);
      if (!isChromium && !isGecko) {
        throw new BrowserPairingError('INVALID_EXTENSION_ID', `Invalid extension ID: ${id}`, 400);
      }
      if (adapter.family === 'gecko' && isGecko) {
        out.add(id);
      } else if (adapter.family !== 'gecko' && isChromium) {
        out.add(id);
      }
    }
    if (out.size === 0) {
      throw new BrowserPairingError('INVALID_EXTENSION_ID', `No valid ${adapter.family} extension IDs provided.`, 400);
    }
    return Array.from(out);
  }
  if (adapter.family === 'gecko') {
    return [FIREFOX_GECKO_ID];
  }
  const ids = new Set();
  if (browserId === 'edge') {
    ids.add(DEFAULT_PINNED_EDGE_EXTENSION_ID);
  }
  const extDirs = Array.isArray(options.extensionDirs) ? options.extensionDirs : getDefaultExtensionPaths(options);
  for (const dir of extDirs) {
    if (dir && fs.existsSync(dir) && isValidGovernanceExtensionDir(dir)) {
      const derived = computeChromiumUnpackedExtensionId(dir);
      if (derived) ids.add(derived);
    }
  }
  if (ids.size === 0) {
    ids.add(DEFAULT_PINNED_EDGE_EXTENSION_ID);
  }
  return Array.from(ids);
}

async function defaultReadRegDefault(regKey) {
  if (process.platform !== 'win32') {
    return { status: 'NOT_REGISTERED', value: null };
  }
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', regKey, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const m = /\(Default\)\s+REG_\w+\s+(.+)$/i.exec(line.trim());
      if (m) return { status: 'FOUND', value: m[1].trim() };
    }
    return { status: 'NOT_REGISTERED', value: null };
  } catch (err) {
    const msg = String((err && (err.stderr || err.message)) || '');
    if (/unable to find/i.test(msg)) {
      return { status: 'NOT_REGISTERED', value: null };
    }
    return { status: 'UNKNOWN', value: null, error: msg };
  }
}

async function defaultWriteRegDefault(regKey, value) {
  if (process.platform !== 'win32') return;
  await execFileAsync('reg.exe', ['add', regKey, '/ve', '/t', 'REG_SZ', '/d', value, '/f'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
}

async function defaultDeleteRegKey(regKey) {
  if (process.platform !== 'win32') return;
  try {
    await execFileAsync('reg.exe', ['delete', regKey, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
  } catch (err) {
    const msg = String((err && (err.stderr || err.message)) || '');
    if (/unable to find/i.test(msg)) return;
    throw err;
  }
}

function getCandidateExePaths(browserId) {
  const localAppData = getDefaultLocalAppData();
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  if (browserId === 'edge') {
    return [
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
  }
  if (browserId === 'chrome') {
    return [
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
  }
  if (browserId === 'opera_gx') {
    return [
      path.join(localAppData, 'Programs', 'Opera GX', 'opera.exe'),
      path.join(programFiles, 'Opera GX', 'opera.exe'),
    ];
  }
  if (browserId === 'firefox') {
    return [
      path.join(programFiles, 'Mozilla Firefox', 'firefox.exe'),
      path.join(programFilesX86, 'Mozilla Firefox', 'firefox.exe'),
      path.join(localAppData, 'Mozilla Firefox', 'firefox.exe'),
    ];
  }
  return [];
}

function stripQuotedPath(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^"(.*)"$/, '$1').trim();
}

async function detectInstalledBrowser(browserId, options = {}) {
  const adapter = resolveAdapter(browserId);
  if (typeof options.detectInstalledFn === 'function') {
    return options.detectInstalledFn(browserId);
  }
  const existsFn = typeof options.existsFn === 'function' ? options.existsFn : fs.existsSync;
  const readRegFn = typeof options.readRegistryFn === 'function' ? options.readRegistryFn : defaultReadRegDefault;

  for (const candidate of getCandidateExePaths(browserId)) {
    if (existsFn(candidate)) {
      return { installed: true, executablePath: candidate };
    }
  }

  for (const hive of ['HKCU', 'HKLM']) {
    const reg = await readRegFn(`${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${adapter.appPathExe}`);
    if (reg.status === 'FOUND' && reg.value) {
      const exePath = stripQuotedPath(reg.value);
      if (exePath && existsFn(exePath)) {
        if (browserId === 'opera_gx' && !/opera gx/i.test(exePath)) {
          continue;
        }
        return { installed: true, executablePath: exePath };
      }
    }
  }

  return { installed: false, executablePath: null };
}

function buildNativeMessagingManifest(browserId, launcherPath, extensionIds) {
  const adapter = resolveAdapter(browserId);
  const base = {
    name: HOST_NAME,
    description: `Governance Broker read-only Native Messaging Host for ${adapter.displayName}`,
    path: path.resolve(launcherPath),
    type: 'stdio',
  };
  if (adapter.family === 'gecko') {
    base.allowed_extensions = extensionIds.slice();
  } else {
    base.allowed_origins = extensionIds.map((id) => `chrome-extension://${id}/`);
  }
  return base;
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function parseManifestAllowedIds(parsed, family) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  if (family === 'gecko') {
    const list = Array.isArray(parsed.allowed_extensions) ? parsed.allowed_extensions : [];
    return list.map((x) => String(x || '').trim()).filter((x) => GECKO_EXT_ID_RE.test(x));
  }
  const origins = Array.isArray(parsed.allowed_origins) ? parsed.allowed_origins : [];
  return origins
    .map((o) => {
      const m = CHROMIUM_EXT_ORIGIN_RE.exec(String(o || '').trim());
      return m ? m[1].toLowerCase() : null;
    })
    .filter(Boolean);
}

async function inspectBrowserNativeMessaging(browserId, options = {}) {
  const adapter = resolveAdapter(browserId);
  const readRegFn = typeof options.readRegistryFn === 'function' ? options.readRegistryFn : defaultReadRegDefault;
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const expectedExtensionIds = resolveExpectedExtensionIds(browserId, options);
  const expectedSet = new Set(expectedExtensionIds.map((x) => x.toLowerCase()));

  const reg = await readRegFn(adapter.registryKey);
  if (reg.status === 'UNKNOWN') {
    return {
      browserId,
      status: 'UNKNOWN',
      registryKey: adapter.registryKey,
      registryStatus: 'UNKNOWN',
      manifestPath: null,
      manifestExists: false,
      allowedExtensionIds: [],
      expectedExtensionIds,
      extensionIdConsistent: null,
      launcherPath: null,
      launcherExists: false,
      detail: reg.error || `Unable to inspect ${adapter.displayName} Native Messaging registry key.`,
    };
  }
  if (reg.status === 'NOT_REGISTERED' || !reg.value) {
    return {
      browserId,
      status: 'NOT_REGISTERED',
      registryKey: adapter.registryKey,
      registryStatus: 'NOT_REGISTERED',
      manifestPath: path.join(manifestDir, adapter.manifestFileName),
      manifestExists: false,
      allowedExtensionIds: [],
      expectedExtensionIds,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: `${adapter.displayName} Native Messaging host is not registered.`,
    };
  }

  // Prevent Opera GX's fallback on HKCU\Software\Google\Chrome from masquerading as Chrome's own registration.
  if (browserId === 'chrome') {
    const chromeOwnManifest = path.join(manifestDir, BROWSER_ADAPTERS.chrome.manifestFileName);
    const pointsToOperaOnly = /com\.governance\.broker_bridge\.opera_gx\.json$/i.test(String(reg.value || ''));
    if (pointsToOperaOnly && !fs.existsSync(chromeOwnManifest)) {
      return {
        browserId,
        status: 'NOT_REGISTERED',
        registryKey: adapter.registryKey,
        registryStatus: 'NOT_REGISTERED',
        manifestPath: chromeOwnManifest,
        manifestExists: false,
        allowedExtensionIds: [],
        expectedExtensionIds,
        extensionIdConsistent: false,
        launcherPath: null,
        launcherExists: false,
        detail: 'Google Chrome Native Messaging host is not registered (shared key is currently used only by Opera GX).',
      };
    }
  }

  const manifestPath = reg.value;
  if (!fs.existsSync(manifestPath)) {
    return {
      browserId,
      status: 'MANIFEST_MISSING',
      registryKey: adapter.registryKey,
      registryStatus: 'REGISTERED',
      manifestPath,
      manifestExists: false,
      allowedExtensionIds: [],
      expectedExtensionIds,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: `Registered manifest for ${adapter.displayName} does not exist on disk.`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {
      browserId,
      status: 'MANIFEST_INVALID',
      registryKey: adapter.registryKey,
      registryStatus: 'REGISTERED',
      manifestPath,
      manifestExists: true,
      allowedExtensionIds: [],
      expectedExtensionIds,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: `${adapter.displayName} Native Messaging manifest JSON is invalid.`,
    };
  }

  const rawLauncher = typeof parsed.path === 'string' ? parsed.path : null;
  const launcherPath = rawLauncher
    ? (path.isAbsolute(rawLauncher) ? rawLauncher : path.resolve(path.dirname(manifestPath), rawLauncher))
    : null;
  const launcherExists = Boolean(launcherPath && fs.existsSync(launcherPath));
  const allowedExtensionIds = parseManifestAllowedIds(parsed, adapter.family);
  const hostOk = parsed.name === HOST_NAME;
  const extensionIdConsistent = allowedExtensionIds.some((id) => expectedSet.has(id.toLowerCase()));

  let status = 'VERIFIED_OK';
  let detail = `${adapter.displayName} Native Messaging registration, manifest, and launcher are verified.`;
  if (!hostOk) {
    status = 'HOST_NAME_MISMATCH';
    detail = `Manifest host name '${parsed.name || ''}' does not match '${HOST_NAME}'.`;
  } else if (!launcherExists) {
    status = 'LAUNCHER_MISSING';
    detail = `Native Messaging launcher '${launcherPath || ''}' does not exist on disk.`;
  } else if (!extensionIdConsistent) {
    status = 'EXTENSION_ID_MISMATCH';
    detail = `Manifest for ${adapter.displayName} does not allow any expected Extension ID.`;
  } else if (browserId === 'opera_gx' && options.checkSharedKeys !== false) {
    for (const extraKey of [...adapter.extraRegistryKeys, adapter.sharedChromeRegistryKey].filter(Boolean)) {
      const extraReg = await readRegFn(extraKey);
      if (extraReg.status !== 'FOUND' || !extraReg.value || !fs.existsSync(extraReg.value)) {
        status = 'NOT_REGISTERED';
        detail = `${adapter.displayName} secondary Native Messaging key '${extraKey}' is missing or points to a missing manifest.`;
        break;
      }
    }
  }

  return {
    browserId,
    status,
    registryKey: adapter.registryKey,
    registryStatus: 'REGISTERED',
    manifestPath,
    manifestExists: true,
    allowedExtensionIds,
    expectedExtensionIds,
    extensionIdConsistent,
    launcherPath,
    launcherExists,
    detail,
  };
}

const REGISTRATION_LEDGER_FILE = 'registration-state.json';
const REGISTRATION_LEDGER_SCHEMA_VERSION = 2;

function getRegistrationLedgerPath(manifestDir) {
  return path.join(manifestDir, REGISTRATION_LEDGER_FILE);
}

function getBrowserRegistryKeys(browserId) {
  const adapter = resolveAdapter(browserId);
  const keys = [adapter.registryKey, ...(adapter.extraRegistryKeys || [])];
  if (adapter.sharedChromeRegistryKey) {
    keys.push(adapter.sharedChromeRegistryKey);
  }
  return Array.from(new Set(keys.filter(Boolean)));
}

function createEmptyRegistrationLedger() {
  return {
    schemaVersion: REGISTRATION_LEDGER_SCHEMA_VERSION,
    preExistingKeys: {},
    c2r1Registrations: {},
    modifiedKeys: {},
  };
}

function isValidPreExistingEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  if (typeof entry.existedBeforeC2R1 !== 'boolean') return false;
  if (typeof entry.regKey !== 'string' || !entry.regKey.trim()) return false;
  if (entry.existedBeforeC2R1) {
    return typeof entry.previousValue === 'string' && entry.previousValue.trim().length > 0;
  }
  return entry.previousValue === null || entry.previousValue === undefined;
}

function readRegistrationLedgerWithStatus(manifestDir) {
  const ledgerPath = getRegistrationLedgerPath(manifestDir);
  if (!fs.existsSync(ledgerPath)) {
    return { status: 'MISSING', ledger: null, error: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  } catch (err) {
    return {
      status: 'MALFORMED',
      ledger: null,
      error: `Registration ledger JSON is invalid: ${err && err.message ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'MALFORMED', ledger: null, error: 'Registration ledger root must be a JSON object.' };
  }

  // Backward-compatible read of schemaVersion 1 ledger
  if (parsed.schemaVersion === 1) {
    const preRaw = parsed.preExisting;
    const regRaw = parsed.c2r1Registrations;
    if (!preRaw || typeof preRaw !== 'object' || Array.isArray(preRaw)) {
      return { status: 'MALFORMED', ledger: null, error: 'Registration ledger v1 preExisting must be an object.' };
    }
    if (!regRaw || typeof regRaw !== 'object' || Array.isArray(regRaw)) {
      return { status: 'MALFORMED', ledger: null, error: 'Registration ledger v1 c2r1Registrations must be an object.' };
    }
    const ledger = createEmptyRegistrationLedger();
    for (const entry of Object.values(preRaw)) {
      if (!isValidPreExistingEntry(entry)) {
        return { status: 'MALFORMED', ledger: null, error: 'Registration ledger v1 contains an invalid preExisting entry.' };
      }
      ledger.preExistingKeys[entry.regKey] = {
        existedBeforeC2R1: entry.existedBeforeC2R1,
        regKey: entry.regKey,
        previousValue: entry.existedBeforeC2R1 ? entry.previousValue : null,
      };
    }
    for (const [bid, val] of Object.entries(regRaw)) {
      if (typeof val !== 'boolean') {
        return { status: 'MALFORMED', ledger: null, error: `Registration ledger v1 c2r1Registrations.${bid} must be a boolean.` };
      }
      if (val) ledger.c2r1Registrations[bid] = true;
    }
    return { status: 'VALID', ledger, error: null };
  }

  if (parsed.schemaVersion !== REGISTRATION_LEDGER_SCHEMA_VERSION) {
    return { status: 'MALFORMED', ledger: null, error: `Unsupported registration ledger schemaVersion: ${String(parsed.schemaVersion)}.` };
  }
  if (!parsed.preExistingKeys || typeof parsed.preExistingKeys !== 'object' || Array.isArray(parsed.preExistingKeys)) {
    return { status: 'MALFORMED', ledger: null, error: 'Registration ledger preExistingKeys must be an object.' };
  }
  if (!parsed.c2r1Registrations || typeof parsed.c2r1Registrations !== 'object' || Array.isArray(parsed.c2r1Registrations)) {
    return { status: 'MALFORMED', ledger: null, error: 'Registration ledger c2r1Registrations must be an object.' };
  }
  if (!parsed.modifiedKeys || typeof parsed.modifiedKeys !== 'object' || Array.isArray(parsed.modifiedKeys)) {
    return { status: 'MALFORMED', ledger: null, error: 'Registration ledger modifiedKeys must be an object.' };
  }

  const ledger = createEmptyRegistrationLedger();
  for (const [k, entry] of Object.entries(parsed.preExistingKeys)) {
    if (!isValidPreExistingEntry(entry) || entry.regKey !== k) {
      return { status: 'MALFORMED', ledger: null, error: `Registration ledger preExistingKeys entry for '${k}' is invalid.` };
    }
    ledger.preExistingKeys[k] = {
      existedBeforeC2R1: entry.existedBeforeC2R1,
      regKey: entry.regKey,
      previousValue: entry.existedBeforeC2R1 ? entry.previousValue : null,
    };
  }
  for (const [bid, val] of Object.entries(parsed.c2r1Registrations)) {
    if (typeof val !== 'boolean') {
      return { status: 'MALFORMED', ledger: null, error: `Registration ledger c2r1Registrations.${bid} must be a boolean.` };
    }
    if (val) ledger.c2r1Registrations[bid] = true;
  }
  for (const [k, owners] of Object.entries(parsed.modifiedKeys)) {
    if (!Array.isArray(owners) || owners.some((o) => typeof o !== 'string' || !o.trim())) {
      return { status: 'MALFORMED', ledger: null, error: `Registration ledger modifiedKeys entry for '${k}' is invalid.` };
    }
    ledger.modifiedKeys[k] = Array.from(new Set(owners));
  }
  return { status: 'VALID', ledger, error: null };
}

function isC2R1ManagedManifestValue(manifestDir, value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const resolved = path.resolve(value.trim()).toLowerCase();
  const c2r1Files = [
    path.join(manifestDir, BROWSER_ADAPTERS.chrome.manifestFileName),
    path.join(manifestDir, BROWSER_ADAPTERS.opera_gx.manifestFileName),
    path.join(manifestDir, `${HOST_NAME}.chromium-shared.json`),
    path.join(manifestDir, BROWSER_ADAPTERS.firefox.manifestFileName),
  ].map((p) => path.resolve(p).toLowerCase());
  return c2r1Files.includes(resolved);
}

async function snapshotPreExistingKeyIfNeeded(ledger, regKey, readRegFn) {
  if (Object.prototype.hasOwnProperty.call(ledger.preExistingKeys, regKey)) return;
  const cur = await readRegFn(regKey);
  if (!cur || cur.status === 'UNKNOWN') {
    throw new BrowserPairingError(
      'REGISTRY_INSPECTION_FAILED',
      `Failed to inspect registry key '${regKey}' before modification.`,
      500
    );
  }
  if (cur.status === 'FOUND' && typeof cur.value === 'string' && cur.value.trim().length > 0) {
    ledger.preExistingKeys[regKey] = {
      existedBeforeC2R1: true,
      regKey,
      previousValue: cur.value,
    };
  } else {
    ledger.preExistingKeys[regKey] = {
      existedBeforeC2R1: false,
      regKey,
      previousValue: null,
    };
  }
}

async function restoreOrDeleteRegistryKey(regKey, ledger, manifestDir, io, options = {}) {
  const { readRegFn, writeRegFn, deleteRegFn } = io;
  const snap = ledger && ledger.preExistingKeys ? ledger.preExistingKeys[regKey] : null;
  if (!snap || typeof snap.existedBeforeC2R1 !== 'boolean') {
    return { action: 'SKIPPED_UNVERIFIED', regKey };
  }
  const cur = await readRegFn(regKey);
  if (!cur || cur.status === 'UNKNOWN') {
    return { action: 'SKIPPED_UNVERIFIED', regKey };
  }
  const allowEdgePath = options.allowEdgeManifest === true;
  const edgeManifestLower = path.resolve(path.join(manifestDir, BROWSER_ADAPTERS.edge.manifestFileName)).toLowerCase();
  const curMatchesEdge = allowEdgePath
    && cur.status === 'FOUND'
    && typeof cur.value === 'string'
    && path.resolve(cur.value.trim()).toLowerCase() === edgeManifestLower;
  const isC2R1Owned = cur.status === 'FOUND' && (isC2R1ManagedManifestValue(manifestDir, cur.value) || curMatchesEdge);

  if (snap.existedBeforeC2R1 === true) {
    if (typeof snap.previousValue !== 'string' || !snap.previousValue.trim()) {
      return { action: 'SKIPPED_UNVERIFIED', regKey };
    }
    if (cur.status === 'FOUND' && cur.value === snap.previousValue) {
      return { action: 'ALREADY_RESTORED', regKey, value: snap.previousValue };
    }
    if (isC2R1Owned) {
      await writeRegFn(regKey, snap.previousValue);
      return { action: 'RESTORED', regKey, value: snap.previousValue };
    }
    return {
      action: 'SKIPPED_EXTERNAL_MODIFICATION',
      regKey,
      currentValue: cur.status === 'FOUND' ? cur.value : null,
    };
  }
  if (cur.status === 'NOT_REGISTERED' || cur.status === 'NOT_FOUND') {
    return { action: 'ALREADY_ABSENT', regKey };
  }
  if (isC2R1Owned) {
    await deleteRegFn(regKey);
    return { action: 'DELETED', regKey };
  }
  return {
    action: 'SKIPPED_EXTERNAL_MODIFICATION',
    regKey,
    currentValue: cur.status === 'FOUND' ? cur.value : null,
  };
}

function collectRestoredManifestPaths(ledger) {
  const preserved = new Set();
  if (!ledger || !ledger.preExistingKeys) return preserved;
  for (const entry of Object.values(ledger.preExistingKeys)) {
    if (entry && entry.existedBeforeC2R1 && typeof entry.previousValue === 'string' && entry.previousValue.trim()) {
      preserved.add(path.resolve(entry.previousValue.trim()).toLowerCase());
    }
  }
  return preserved;
}

async function syncChromiumSharedChromeKey(options = {}) {
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const launcherPath = options.launcherPath ? path.resolve(options.launcherPath) : getDefaultLauncherPath();
  const writeRegFn = typeof options.writeRegistryFn === 'function' ? options.writeRegistryFn : defaultWriteRegDefault;
  const deleteRegFn = typeof options.deleteRegistryFn === 'function' ? options.deleteRegistryFn : defaultDeleteRegKey;
  const readRegFn = typeof options.readRegistryFn === 'function' ? options.readRegistryFn : defaultReadRegDefault;

  const sharedKey = BROWSER_ADAPTERS.chrome.registryKey;
  const chromeManifestPath = path.join(manifestDir, BROWSER_ADAPTERS.chrome.manifestFileName);
  const operaManifestPath = path.join(manifestDir, BROWSER_ADAPTERS.opera_gx.manifestFileName);
  const sharedManifestPath = path.join(manifestDir, `${HOST_NAME}.chromium-shared.json`);

  const ledgerState = options.ledger
    ? { status: 'VALID', ledger: options.ledger }
    : readRegistrationLedgerWithStatus(manifestDir);
  if (ledgerState.status !== 'VALID' || !ledgerState.ledger?.preExistingKeys?.[sharedKey]) {
    return { action: 'SKIPPED_UNVERIFIED', regKey: sharedKey };
  }
  const ledger = ledgerState.ledger;
  const snap = ledger.preExistingKeys[sharedKey];
  if (!snap || typeof snap.existedBeforeC2R1 !== 'boolean') {
    return { action: 'SKIPPED_UNVERIFIED', regKey: sharedKey };
  }

  let operaActive;
  if (options.forceOperaActive !== undefined) {
    operaActive = Boolean(options.forceOperaActive);
  } else {
    const operaReg = await readRegFn(BROWSER_ADAPTERS.opera_gx.registryKey);
    if (!operaReg || operaReg.status === 'UNKNOWN') {
      return { action: 'SKIPPED_UNVERIFIED', regKey: sharedKey };
    }
    operaActive = operaReg.status === 'FOUND' && fs.existsSync(operaManifestPath);
  }
  const chromeActive = options.forceChromeActive !== undefined
    ? Boolean(options.forceChromeActive)
    : fs.existsSync(chromeManifestPath);

  const cur = await readRegFn(sharedKey);
  if (!cur || cur.status === 'UNKNOWN') {
    return { action: 'SKIPPED_UNVERIFIED', regKey: sharedKey };
  }

  const isC2R1Managed = cur.status === 'FOUND' && isC2R1ManagedManifestValue(manifestDir, cur.value);
  const isRegisterMode = options.mode === 'register';
  const isInitialRegisterFromSnapshot = isRegisterMode && (
    (snap.existedBeforeC2R1 === false && (cur.status === 'NOT_REGISTERED' || cur.status === 'NOT_FOUND'))
    || (snap.existedBeforeC2R1 === true && cur.status === 'FOUND' && cur.value === snap.previousValue)
  );
  const preservedManifests = collectRestoredManifestPaths(ledger);
  const maybeRemoveSharedManifest = () => {
    if (!preservedManifests.has(path.resolve(sharedManifestPath).toLowerCase())) {
      try { if (fs.existsSync(sharedManifestPath)) fs.unlinkSync(sharedManifestPath); } catch {}
    }
  };

  if (chromeActive || operaActive) {
    if (!isC2R1Managed && !isInitialRegisterFromSnapshot) {
      return {
        action: 'SKIPPED_EXTERNAL_MODIFICATION',
        regKey: sharedKey,
        currentValue: cur.status === 'FOUND' ? cur.value : null,
      };
    }
    if (chromeActive && operaActive) {
      const chromeIds = parseManifestAllowedIds(JSON.parse(fs.readFileSync(chromeManifestPath, 'utf8')), 'chromium');
      const operaIds = parseManifestAllowedIds(JSON.parse(fs.readFileSync(operaManifestPath, 'utf8')), 'chromium');
      const union = Array.from(new Set([...chromeIds, ...operaIds]));
      writeJsonAtomic(sharedManifestPath, {
        ...buildNativeMessagingManifest('chrome', launcherPath, union),
        description: 'Governance Broker shared Chromium Native Messaging Host (Google Chrome + Opera GX)',
      });
      await writeRegFn(sharedKey, sharedManifestPath);
      return { action: 'UPDATED', transition: 'SHARED_UNION', regKey: sharedKey, value: sharedManifestPath };
    }
    if (chromeActive) {
      maybeRemoveSharedManifest();
      await writeRegFn(sharedKey, chromeManifestPath);
      return { action: 'UPDATED', transition: 'CHROME_ONLY', regKey: sharedKey, value: chromeManifestPath };
    }
    maybeRemoveSharedManifest();
    await writeRegFn(sharedKey, operaManifestPath);
    return { action: 'UPDATED', transition: 'OPERA_ONLY', regKey: sharedKey, value: operaManifestPath };
  }

  maybeRemoveSharedManifest();
  return restoreOrDeleteRegistryKey(sharedKey, ledger, manifestDir, {
    readRegFn,
    writeRegFn,
    deleteRegFn,
  });
}

async function registerBrowserNativeMessaging(browserId, options = {}) {
  const adapter = resolveAdapter(browserId);
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const launcherPath = options.launcherPath ? path.resolve(options.launcherPath) : getDefaultLauncherPath();
  const readRegFn = typeof options.readRegistryFn === 'function' ? options.readRegistryFn : defaultReadRegDefault;
  const writeRegFn = typeof options.writeRegistryFn === 'function' ? options.writeRegistryFn : defaultWriteRegDefault;

  if (!fs.existsSync(launcherPath)) {
    throw new BrowserPairingError('LAUNCHER_MISSING', `Native Messaging launcher missing at ${launcherPath}.`, 500);
  }

  const ledgerState = readRegistrationLedgerWithStatus(manifestDir);
  if (ledgerState.status === 'MALFORMED') {
    throw new BrowserPairingError('LEDGER_MALFORMED', ledgerState.error || 'Registration ledger is malformed.', 500);
  }
  const ledger = ledgerState.status === 'VALID' ? ledgerState.ledger : createEmptyRegistrationLedger();

  const keysToTouch = getBrowserRegistryKeys(browserId);
  for (const regKey of keysToTouch) {
    await snapshotPreExistingKeyIfNeeded(ledger, regKey, readRegFn);
    const existingOwners = Array.isArray(ledger.modifiedKeys[regKey]) ? ledger.modifiedKeys[regKey] : [];
    ledger.modifiedKeys[regKey] = Array.from(new Set([...existingOwners, browserId]));
  }
  ledger.c2r1Registrations[browserId] = true;
  writeJsonAtomic(getRegistrationLedgerPath(manifestDir), ledger);

  const extensionIds = resolveExpectedExtensionIds(browserId, options);
  const manifestPath = path.join(manifestDir, adapter.manifestFileName);
  const manifest = buildNativeMessagingManifest(browserId, launcherPath, extensionIds);
  writeJsonAtomic(manifestPath, manifest);

  if (browserId !== 'chrome') {
    await writeRegFn(adapter.registryKey, manifestPath);
  }
  for (const extraKey of adapter.extraRegistryKeys) {
    await writeRegFn(extraKey, manifestPath);
  }

  if (browserId === 'chrome' || browserId === 'opera_gx') {
    await syncChromiumSharedChromeKey({
      ...options,
      manifestDir,
      launcherPath,
      ledger,
      mode: 'register',
      ...(browserId === 'chrome' ? { forceChromeActive: true } : {}),
      ...(browserId === 'opera_gx' ? { forceOperaActive: true } : {}),
    });
  }

  return inspectBrowserNativeMessaging(browserId, { ...options, manifestDir, expectedExtensionIds: extensionIds });
}

async function unregisterBrowserNativeMessaging(browserId, options = {}) {
  const adapter = resolveAdapter(browserId);
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const readRegFn = typeof options.readRegistryFn === 'function' ? options.readRegistryFn : defaultReadRegDefault;
  const writeRegFn = typeof options.writeRegistryFn === 'function' ? options.writeRegistryFn : defaultWriteRegDefault;
  const deleteRegFn = typeof options.deleteRegistryFn === 'function' ? options.deleteRegistryFn : defaultDeleteRegKey;
  const io = { readRegFn, writeRegFn, deleteRegFn };

  const ledgerState = readRegistrationLedgerWithStatus(manifestDir);
  if (ledgerState.status === 'MALFORMED') {
    throw new BrowserPairingError('LEDGER_MALFORMED', ledgerState.error || 'Registration ledger is malformed.', 500);
  }
  if (ledgerState.status === 'MISSING') {
    const missingKeys = getBrowserRegistryKeys(browserId);
    return {
      ok: false,
      code: 'LEDGER_MISSING',
      browserId,
      updatedKeys: [],
      restoredKeys: [],
      alreadyRestoredKeys: [],
      deletedKeys: [],
      skippedKeys: missingKeys,
      skippedExternalKeys: [],
      skippedUnverifiedKeys: missingKeys,
    };
  }
  const ledger = ledgerState.ledger;
  const updatedKeys = [];
  const restoredKeys = [];
  const alreadyRestoredKeys = [];
  const deletedKeys = [];
  const skippedKeys = [];
  const skippedExternalKeys = [];
  const skippedUnverifiedKeys = [];
  const recordResult = (res) => {
    if (!res) return;
    if (res.action === 'UPDATED') updatedKeys.push(res.regKey);
    else if (res.action === 'RESTORED') restoredKeys.push(res.regKey);
    else if (res.action === 'ALREADY_RESTORED') alreadyRestoredKeys.push(res.regKey);
    else if (res.action === 'DELETED') deletedKeys.push(res.regKey);
    else if (res.action === 'SKIPPED_EXTERNAL_MODIFICATION') {
      skippedKeys.push(res.regKey);
      skippedExternalKeys.push(res.regKey);
    } else if (res.action === 'SKIPPED_UNVERIFIED') {
      skippedKeys.push(res.regKey);
      skippedUnverifiedKeys.push(res.regKey);
    }
  };

  if (browserId !== 'chrome') {
    recordResult(await restoreOrDeleteRegistryKey(adapter.registryKey, ledger, manifestDir, io, {
      allowEdgeManifest: browserId === 'edge',
    }));
  }
  for (const extraKey of adapter.extraRegistryKeys) {
    recordResult(await restoreOrDeleteRegistryKey(extraKey, ledger, manifestDir, io));
  }

  const preservedManifests = collectRestoredManifestPaths(ledger);
  const manifestPath = path.join(manifestDir, adapter.manifestFileName);
  if (!preservedManifests.has(path.resolve(manifestPath).toLowerCase())) {
    try {
      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
    } catch {}
  }

  if (ledger.c2r1Registrations && Object.prototype.hasOwnProperty.call(ledger.c2r1Registrations, browserId)) {
    delete ledger.c2r1Registrations[browserId];
  }
  for (const regKey of getBrowserRegistryKeys(browserId)) {
    if (Array.isArray(ledger.modifiedKeys[regKey])) {
      ledger.modifiedKeys[regKey] = ledger.modifiedKeys[regKey].filter((o) => o !== browserId);
      if (ledger.modifiedKeys[regKey].length === 0) {
        delete ledger.modifiedKeys[regKey];
      }
    }
  }
  writeJsonAtomic(getRegistrationLedgerPath(manifestDir), ledger);

  if (browserId === 'chrome' || browserId === 'opera_gx') {
    const sharedRes = await syncChromiumSharedChromeKey({
      ...options,
      manifestDir,
      ledger,
      ...(browserId === 'chrome' ? { forceChromeActive: false } : {}),
      ...(browserId === 'opera_gx' ? { forceOperaActive: false } : {}),
    });
    recordResult(sharedRes);
  }

  return {
    ok: true,
    browserId,
    updatedKeys,
    restoredKeys,
    alreadyRestoredKeys,
    deletedKeys,
    skippedKeys,
    skippedExternalKeys,
    skippedUnverifiedKeys,
  };
}

async function rollbackC2R1Registrations(options = {}) {
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const pairingDir = options.pairingDir ? path.resolve(options.pairingDir) : getDefaultPairingDir();
  const preserveEdge = options.preserveEdge !== false;
  const preserveEdgePairing = options.preserveEdgePairing !== false;

  const ledgerState = readRegistrationLedgerWithStatus(manifestDir);
  if (ledgerState.status === 'MALFORMED') {
    return {
      ok: false,
      code: 'LEDGER_MALFORMED',
      error: ledgerState.error || 'Registration ledger is malformed; aborting rollback fail-closed.',
      removedBrowsers: [],
      updatedKeys: [],
      restoredKeys: [],
      alreadyRestoredKeys: [],
      deletedKeys: [],
      skippedKeys: [],
      skippedExternalKeys: [],
      skippedUnverifiedKeys: [],
      preservedEdge: preserveEdge,
    };
  }
  if (ledgerState.status === 'MISSING') {
    return {
      ok: true,
      idempotentNoOp: true,
      removedBrowsers: [],
      updatedKeys: [],
      restoredKeys: [],
      alreadyRestoredKeys: [],
      deletedKeys: [],
      skippedKeys: [],
      skippedExternalKeys: [],
      skippedUnverifiedKeys: [],
      preservedEdge: preserveEdge,
    };
  }

  const ledger = ledgerState.ledger;
  const updatedKeys = new Set();
  const restoredKeys = new Set();
  const alreadyRestoredKeys = new Set();
  const deletedKeys = new Set();
  const skippedKeys = new Set();
  const skippedExternalKeys = new Set();
  const skippedUnverifiedKeys = new Set();
  const removedBrowsers = [];

  for (const id of ['chrome', 'opera_gx', 'firefox']) {
    const ownedByC2R1 = Boolean(ledger.c2r1Registrations && ledger.c2r1Registrations[id]);
    const modifiedById = getBrowserRegistryKeys(id).some(
      (k) => Array.isArray(ledger.modifiedKeys[k]) && ledger.modifiedKeys[k].includes(id)
    );
    if (!ownedByC2R1 && !modifiedById) continue;

    const unreg = await unregisterBrowserNativeMessaging(id, { ...options, manifestDir });
    removedBrowsers.push(id);
    for (const k of unreg.updatedKeys || []) updatedKeys.add(k);
    for (const k of unreg.restoredKeys || []) restoredKeys.add(k);
    for (const k of unreg.alreadyRestoredKeys || []) alreadyRestoredKeys.add(k);
    for (const k of unreg.deletedKeys || []) deletedKeys.add(k);
    for (const k of unreg.skippedKeys || []) skippedKeys.add(k);
    for (const k of unreg.skippedExternalKeys || []) skippedExternalKeys.add(k);
    for (const k of unreg.skippedUnverifiedKeys || []) skippedUnverifiedKeys.add(k);
  }

  if (!preserveEdge && ledger.c2r1Registrations?.edge && ledger.preExistingKeys?.[BROWSER_ADAPTERS.edge.registryKey]?.existedBeforeC2R1 === false) {
    const unregEdge = await unregisterBrowserNativeMessaging('edge', { ...options, manifestDir });
    removedBrowsers.push('edge');
    for (const k of unregEdge.updatedKeys || []) updatedKeys.add(k);
    for (const k of unregEdge.restoredKeys || []) restoredKeys.add(k);
    for (const k of unregEdge.alreadyRestoredKeys || []) alreadyRestoredKeys.add(k);
    for (const k of unregEdge.deletedKeys || []) deletedKeys.add(k);
    for (const k of unregEdge.skippedKeys || []) skippedKeys.add(k);
    for (const k of unregEdge.skippedExternalKeys || []) skippedExternalKeys.add(k);
    for (const k of unregEdge.skippedUnverifiedKeys || []) skippedUnverifiedKeys.add(k);
  }

  // Re-read ledger after unregistrations to compute preserved manifests and clean leftover C2-R1 artifacts.
  const afterState = readRegistrationLedgerWithStatus(manifestDir);
  const effectiveLedger = afterState.status === 'VALID' ? afterState.ledger : ledger;
  const preservedManifests = collectRestoredManifestPaths(effectiveLedger);

  for (const id of removedBrowsers) {
    if (id === 'edge' && preserveEdge) continue;
    const manifestPath = path.join(manifestDir, BROWSER_ADAPTERS[id].manifestFileName);
    if (!preservedManifests.has(path.resolve(manifestPath).toLowerCase())) {
      try { if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath); } catch {}
    }
  }
  const sharedManifestPath = path.join(manifestDir, `${HOST_NAME}.chromium-shared.json`);
  if (!preservedManifests.has(path.resolve(sharedManifestPath).toLowerCase())) {
    try { if (fs.existsSync(sharedManifestPath)) fs.unlinkSync(sharedManifestPath); } catch {}
  }

  // Remove non-Edge C2-R1 pairing records, challenges, and presence while preserving Edge pairing & DPAPI credentials.
  const pairingsFile = path.join(pairingDir, 'browser-pairings.dpapi.json');
  const challengesFile = path.join(pairingDir, 'challenges.dpapi.json');
  const presenceDir = path.join(pairingDir, 'presence');
  if (fs.existsSync(pairingDir)) {
    for (const id of ['chrome', 'opera_gx', 'firefox']) {
      if (!removedBrowsers.includes(id)) continue;
      try {
        const pf = path.join(presenceDir, `${id}.json`);
        if (fs.existsSync(pf)) fs.unlinkSync(pf);
      } catch {}
    }
    if (removedBrowsers.length > 0) {
      try {
        if (fs.existsSync(challengesFile)) fs.unlinkSync(challengesFile);
      } catch {}
    }
    if (!preserveEdgePairing) {
      try { if (fs.existsSync(pairingsFile)) fs.unlinkSync(pairingsFile); } catch {}
    } else if (fs.existsSync(pairingsFile) && removedBrowsers.some((id) => id !== 'edge')) {
      const store = createBrowserPairingStore({ ...options, pairingDir, manifestDir, autoMigrateExistingEdge: false });
      for (const id of ['chrome', 'opera_gx', 'firefox']) {
        if (!removedBrowsers.includes(id)) continue;
        try { await store.forgetBrowser(id); } catch {}
      }
    }
  }

  // Only remove ledger when no non-Edge C2-R1 registrations remain.
  const remainingNonEdge = ['chrome', 'opera_gx', 'firefox'].some(
    (id) => Boolean(effectiveLedger.c2r1Registrations && effectiveLedger.c2r1Registrations[id])
  );
  if (!remainingNonEdge) {
    try {
      const ledgerPath = getRegistrationLedgerPath(manifestDir);
      if (fs.existsSync(ledgerPath)) fs.unlinkSync(ledgerPath);
    } catch {}
  }

  return {
    ok: true,
    idempotentNoOp: false,
    removedBrowsers,
    updatedKeys: Array.from(updatedKeys),
    restoredKeys: Array.from(restoredKeys),
    alreadyRestoredKeys: Array.from(alreadyRestoredKeys),
    deletedKeys: Array.from(deletedKeys),
    skippedKeys: Array.from(skippedKeys),
    skippedExternalKeys: Array.from(skippedExternalKeys),
    skippedUnverifiedKeys: Array.from(skippedUnverifiedKeys),
    preservedEdge: preserveEdge,
  };
}

function parseCallerOriginArg(argv = []) {
  for (const raw of argv) {
    const arg = String(raw || '').trim();
    if (!arg || arg.startsWith('--')) continue;
    const cm = CHROMIUM_EXT_ORIGIN_RE.exec(arg);
    if (cm) {
      return { family: 'chromium', extensionId: cm[1].toLowerCase(), rawOrigin: arg };
    }
    if (arg.includes('\\') || arg.includes('/') || /\.json$/i.test(arg)) {
      continue;
    }
    if (GECKO_EXT_ID_RE.test(arg)) {
      return { family: 'gecko', extensionId: arg, rawOrigin: arg };
    }
  }
  return null;
}

function classifyBrowserExecutable(exePathOrName, commandLine = '') {
  const base = path.basename(String(exePathOrName || '')).toLowerCase();
  if (base === 'msedge.exe') return 'edge';
  if (base === 'chrome.exe') return 'chrome';
  if (base === 'firefox.exe') return 'firefox';
  if (base === 'opera.exe') {
    if (/opera\s*gx/i.test(String(exePathOrName || '')) || /opera\s*gx/i.test(String(commandLine || ''))) {
      return 'opera_gx';
    }
    return 'opera_gx';
  }
  return null;
}

async function defaultInspectAncestors(startPid = process.pid, maxHops = 5) {
  if (process.platform !== 'win32') return [];
  const ps = [
    '$ErrorActionPreference = "Stop"',
    `$cur = ${Number(startPid)}`,
    '$chain = @()',
    `for ($i = 0; $i -lt ${maxHops}; $i++) {`,
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $cur" -ErrorAction SilentlyContinue',
    '  if (-not $p) { break }',
    '  $chain += [PSCustomObject]@{ pid = [int]$p.ProcessId; parentPid = [int]$p.ParentProcessId; name = $p.Name; executablePath = $p.ExecutablePath; commandLine = $p.CommandLine }',
    '  if ($p.ParentProcessId -le 0 -or $p.ParentProcessId -eq $cur) { break }',
    '  $cur = [int]$p.ParentProcessId',
    '}',
    '@($chain) | ConvertTo-Json -Compress',
  ].join('\n');
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    );
    const trimmed = String(stdout || '').trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function detectCallerBrowserIdentity(options = {}) {
  const argv = Array.isArray(options.argv) ? options.argv : process.argv.slice(2);
  const parsedArg = parseCallerOriginArg(argv);
  if (!parsedArg) {
    return { mode: 'self_test', browserId: null, extensionId: null, browserPid: null };
  }

  const inspectFn = typeof options.inspectAncestorsFn === 'function'
    ? options.inspectAncestorsFn
    : defaultInspectAncestors;
  const ancestors = await inspectFn(options.startPid || process.pid, 8);
  for (const proc of ancestors) {
    if (!proc || proc.pid === (options.startPid || process.pid)) continue;
    const browserId = classifyBrowserExecutable(proc.executablePath || proc.name, proc.commandLine || '');
    if (!browserId) continue;
    const adapter = BROWSER_ADAPTERS[browserId];
    if (adapter.family !== parsedArg.family) {
      return {
        mode: 'unverified',
        browserId: null,
        extensionId: parsedArg.extensionId,
        browserPid: proc.pid || null,
        error: `Browser family mismatch: ${adapter.displayName} cannot claim ${parsedArg.family} extension identity.`,
      };
    }
    return {
      mode: 'browser',
      browserId,
      extensionId: parsedArg.extensionId,
      browserPid: Number.isInteger(proc.pid) ? proc.pid : null,
      browserExecutablePath: proc.executablePath || proc.name || null,
    };
  }

  return {
    mode: 'unverified',
    browserId: null,
    extensionId: parsedArg.extensionId,
    browserPid: null,
    error: 'Caller process could not be verified as a supported browser.',
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

async function acquirePairingLock(dirPath, timeoutMs = DEFAULT_LOCK_TIMEOUT_MS, options = {}) {
  await fs.promises.mkdir(dirPath, { recursive: true });
  const lockPath = path.join(dirPath, '.pairings.lock');
  const deadline = Date.now() + timeoutMs;
  const staleLockMs = Number.isInteger(options.staleLockMs) && options.staleLockMs > 0
    ? options.staleLockMs
    : Math.min(timeoutMs, 3000);
  while (true) {
    try {
      const handle = await fs.promises.open(lockPath, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }), 'utf8');
      } catch {}
      return { handle, lockPath };
    } catch (err) {
      if (!err || (err.code !== 'EEXIST' && err.code !== 'EPERM')) throw err;
      try {
        const st = fs.statSync(lockPath);
        const ageMs = Date.now() - st.mtimeMs;
        let isStale = false;
        const raw = fs.readFileSync(lockPath, 'utf8').trim();
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && Number.isInteger(parsed.pid) && !isPidAlive(parsed.pid) && ageMs > 200) {
              isStale = true;
            }
          } catch {
            if (ageMs >= staleLockMs) isStale = true;
          }
        } else if (ageMs >= staleLockMs) {
          isStale = true;
        }
        if (isStale) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new BrowserPairingError('PAIRING_LOCK_TIMEOUT', 'Timed out waiting for browser pairing lock.', 503);
      }
      await sleep(LOCK_POLL_MS);
    }
  }
}

async function releasePairingLock(lock) {
  if (!lock) return;
  try { await lock.handle.close(); } catch {}
  try { await fs.promises.unlink(lock.lockPath); } catch {}
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function createBrowserPairingStore(options = {}) {
  const pairingDir = options.pairingDir ? path.resolve(options.pairingDir) : getDefaultPairingDir();
  const presenceDir = path.join(pairingDir, 'presence');
  const pairingsFile = path.join(pairingDir, 'browser-pairings.dpapi.json');
  const challengesFile = path.join(pairingDir, 'challenges.dpapi.json');
  const manifestDir = options.manifestDir ? path.resolve(options.manifestDir) : getDefaultManifestDir();
  const launcherPath = options.launcherPath ? path.resolve(options.launcherPath) : getDefaultLauncherPath();
  const protectFn = typeof options.protectFn === 'function' ? options.protectFn : dpapiProtect;
  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;
  const applyAclFn = typeof options.applyAclFn === 'function' ? options.applyAclFn : applyRestrictiveAcl;
  const verifyAclFn = typeof options.verifyAclFn === 'function' ? options.verifyAclFn : verifyRestrictiveAcl;
  const inspectProcessFn = typeof options.inspectProcessFn === 'function' ? options.inspectProcessFn : null;
  const challengeTtlMs = Number.isInteger(options.challengeTtlMs) && options.challengeTtlMs > 0
    ? options.challengeTtlMs
    : DEFAULT_CHALLENGE_TTL_MS;
  const presenceTtlMs = Number.isInteger(options.presenceTtlMs) && options.presenceTtlMs > 0
    ? options.presenceTtlMs
    : DEFAULT_PRESENCE_TTL_MS;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const autoMigrateExistingEdge = options.autoMigrateExistingEdge !== false;

  const adapterIoOpts = {
    manifestDir,
    launcherPath,
    extensionDirs: options.extensionDirs,
    expectedExtensionIds: options.expectedExtensionIds,
    readRegistryFn: options.readRegistryFn,
    writeRegistryFn: options.writeRegistryFn,
    deleteRegistryFn: options.deleteRegistryFn,
    detectInstalledFn: options.detectInstalledFn,
    existsFn: options.existsFn,
  };

  async function writeDpapiStoreFile(filePath, entropyTag, payloadObj) {
    const json = JSON.stringify(payloadObj);
    const payloadSha256 = sha256Hex(json);
    const ciphertextBase64 = await protectFn(json, entropyTag);
    const envelope = {
      version: 1,
      scope: 'CurrentUser',
      entropyTag,
      payloadSha256,
      updatedAt: new Date(nowFn()).toISOString(),
      ciphertextBase64,
    };
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await applyAclFn(path.dirname(filePath));
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.promises.writeFile(tmp, JSON.stringify(envelope, null, 2) + '\n', 'utf8');
      await applyAclFn(tmp);
      await verifyAclFn(tmp);
      await fs.promises.rename(tmp, filePath);
      await verifyAclFn(filePath);
    } catch (err) {
      try { await fs.promises.unlink(tmp); } catch {}
      throw err;
    }
  }

  async function readDpapiStoreFile(filePath, entropyTag, defaultPayload) {
    if (!fs.existsSync(filePath)) {
      return { ok: true, missing: true, data: defaultPayload };
    }
    try {
      await verifyAclFn(filePath);
      const raw = await fs.promises.readFile(filePath, 'utf8');
      const env = JSON.parse(raw);
      if (
        !env ||
        typeof env !== 'object' ||
        env.version !== 1 ||
        env.entropyTag !== entropyTag ||
        typeof env.payloadSha256 !== 'string' ||
        typeof env.ciphertextBase64 !== 'string'
      ) {
        return { ok: false, error: 'Malformed DPAPI pairing envelope.' };
      }
      const plain = await unprotectFn(env.ciphertextBase64, entropyTag);
      if (!timingSafeHexEqual(sha256Hex(plain), env.payloadSha256)) {
        return { ok: false, error: 'Pairing store integrity check failed.' };
      }
      const parsed = JSON.parse(plain);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Invalid pairing store payload.' };
      }
      return { ok: true, missing: false, data: parsed };
    } catch (err) {
      if (err instanceof CredentialProviderError) {
        return { ok: false, error: err.message };
      }
      return { ok: false, error: (err && err.message) || 'Failed to verify pairing store.' };
    }
  }

  async function loadPairingsUnlocked() {
    const res = await readDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, { schemaVersion: 1, browsers: {} });
    if (!res.ok) return { ok: false, error: res.error, browsers: {} };
    if (res.missing && autoMigrateExistingEdge) {
      try {
        const edgeNm = await inspectBrowserNativeMessaging('edge', adapterIoOpts);
        if (edgeNm.status === 'VERIFIED_OK' && edgeNm.allowedExtensionIds.length > 0) {
          const extId = edgeNm.allowedExtensionIds[0];
          const nowIso = new Date(nowFn()).toISOString();
          const migrated = {
            schemaVersion: 1,
            browsers: {
              edge: {
                pairingId: `pair_edge_${crypto.randomBytes(8).toString('hex')}`,
                browserId: 'edge',
                extensionId: extId,
                allowedOrigin: `chrome-extension://${extId}/`,
                pairedAt: nowIso,
                pairedBy: 'owner-c2-migration',
                lastConnectedAt: null,
              },
            },
          };
          await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, migrated);
          return { ok: true, browsers: migrated.browsers };
        }
      } catch {
        // Non-fatal; Edge stays UNPAIRED if migration check fails
      }
    }
    const browsers = res.data.browsers && typeof res.data.browsers === 'object' ? res.data.browsers : {};
    return { ok: true, browsers };
  }

  async function loadChallengesUnlocked() {
    const res = await readDpapiStoreFile(challengesFile, CHALLENGES_ENTROPY_TAG, { schemaVersion: 1, challenges: {} });
    if (!res.ok) return {};
    return res.data.challenges && typeof res.data.challenges === 'object' ? res.data.challenges : {};
  }

  async function saveChallengesUnlocked(challenges) {
    await writeDpapiStoreFile(challengesFile, CHALLENGES_ENTROPY_TAG, {
      schemaVersion: 1,
      challenges,
    });
  }

  function readPresence(browserId) {
    const file = path.join(presenceDir, `${browserId}.json`);
    try {
      if (!fs.existsSync(file)) return null;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || parsed.browserId !== browserId || !Number.isInteger(parsed.hostPid)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function isPresenceAlive(presence) {
    if (!presence) return false;
    if (nowFn() - Number(presence.updatedAtMs || 0) > presenceTtlMs) return false;
    if (inspectProcessFn) {
      try {
        const proc = await inspectProcessFn(presence.hostPid);
        return Boolean(proc && proc.status === 'FOUND' && proc.exists);
      } catch {
        return false;
      }
    }
    try {
      process.kill(presence.hostPid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async function withLock(fn) {
    const lock = await acquirePairingLock(pairingDir);
    try {
      return await fn();
    } finally {
      await releasePairingLock(lock);
    }
  }

  async function startPairing(browserId) {
    resolveAdapter(browserId);
    const nm = await registerBrowserNativeMessaging(browserId, adapterIoOpts);
    return withLock(async () => {
      const store = await loadPairingsUnlocked();
      if (!store.ok) {
        throw new BrowserPairingError('PAIRING_STORE_CORRUPT', store.error || 'Pairing store is corrupt; reset browser pairing first.', 409);
      }
      const challenges = await loadChallengesUnlocked();
      const now = nowFn();
      const challenge = {
        challengeId: crypto.randomBytes(16).toString('hex'),
        nonce: crypto.randomBytes(32).toString('hex'),
        browserId,
        expectedExtensionIds: nm.expectedExtensionIds,
        issuedAt: new Date(now).toISOString(),
        expiresAtMs: now + challengeTtlMs,
        expiresAt: new Date(now + challengeTtlMs).toISOString(),
        consumed: false,
      };
      challenges[browserId] = challenge;
      await saveChallengesUnlocked(challenges);
      return {
        ok: true,
        browserId,
        pairingState: PAIRING_STATES.PAIRING_PENDING,
        expiresAt: challenge.expiresAt,
        registrationStatus: nm.status,
      };
    });
  }

  async function cancelPairing(browserId) {
    resolveAdapter(browserId);
    return withLock(async () => {
      const challenges = await loadChallengesUnlocked();
      if (Object.prototype.hasOwnProperty.call(challenges, browserId)) {
        delete challenges[browserId];
        await saveChallengesUnlocked(challenges);
      }
      return { ok: true, browserId, cancelled: true };
    });
  }

  async function discoverPendingChallenge({ browserId, extensionId }) {
    resolveAdapter(browserId);
    return withLock(async () => {
      const challenges = await loadChallengesUnlocked();
      const ch = challenges[browserId];
      if (!ch) return null;
      if (ch.consumed || nowFn() > Number(ch.expiresAtMs || 0)) {
        delete challenges[browserId];
        await saveChallengesUnlocked(challenges);
        return null;
      }
      const normalizedExt = String(extensionId || '').trim().toLowerCase();
      const allowed = Array.isArray(ch.expectedExtensionIds)
        ? ch.expectedExtensionIds.map((x) => x.toLowerCase())
        : [];
      if (!normalizedExt || !allowed.includes(normalizedExt)) {
        // Invalidate challenge immediately on mismatched extension identity.
        delete challenges[browserId];
        await saveChallengesUnlocked(challenges);
        throw new BrowserPairingError('EXTENSION_IDENTITY_MISMATCH', 'Extension identity does not match expected browser pairing.', 403);
      }
      return {
        challengeId: ch.challengeId,
        nonce: ch.nonce,
        expiresAt: ch.expiresAt,
      };
    });
  }

  async function completePairing({ browserId, extensionId, challengeId, nonce, hostPid = process.pid, browserPid = null }) {
    resolveAdapter(browserId);
    return withLock(async () => {
      const challenges = await loadChallengesUnlocked();
      const ch = challenges[browserId];
      if (!ch) {
        throw new BrowserPairingError('CHALLENGE_NOT_FOUND', 'No active pairing challenge for this browser.', 403);
      }

      const invalidateChallenge = async () => {
        delete challenges[browserId];
        await saveChallengesUnlocked(challenges);
      };

      if (ch.consumed) {
        await invalidateChallenge();
        throw new BrowserPairingError('CHALLENGE_REPLAYED', 'Pairing challenge was already consumed.', 403);
      }
      if (nowFn() > Number(ch.expiresAtMs || 0)) {
        await invalidateChallenge();
        throw new BrowserPairingError('CHALLENGE_EXPIRED', 'Pairing challenge expired.', 403);
      }
      if (ch.browserId !== browserId) {
        await invalidateChallenge();
        throw new BrowserPairingError('BROWSER_IDENTITY_MISMATCH', 'Challenge browser identity mismatch.', 403);
      }
      const normalizedExt = String(extensionId || '').trim().toLowerCase();
      const expectedList = Array.isArray(ch.expectedExtensionIds)
        ? ch.expectedExtensionIds.map((x) => x.toLowerCase())
        : [];
      if (!normalizedExt || !expectedList.includes(normalizedExt)) {
        await invalidateChallenge();
        throw new BrowserPairingError('EXTENSION_IDENTITY_MISMATCH', 'Extension identity does not match pairing challenge.', 403);
      }
      if (!timingSafeHexEqual(String(challengeId || ''), ch.challengeId) || !timingSafeHexEqual(String(nonce || ''), ch.nonce)) {
        await invalidateChallenge();
        throw new BrowserPairingError('INVALID_CHALLENGE_PROOF', 'Invalid pairing challenge proof.', 403);
      }

      const store = await loadPairingsUnlocked();
      if (!store.ok) {
        await invalidateChallenge();
        throw new BrowserPairingError('PAIRING_STORE_CORRUPT', store.error || 'Pairing store is corrupt.', 409);
      }

      await invalidateChallenge();

      const adapter = BROWSER_ADAPTERS[browserId];
      const nowIso = new Date(nowFn()).toISOString();
      const record = {
        pairingId: `pair_${browserId}_${crypto.randomBytes(8).toString('hex')}`,
        browserId,
        extensionId: adapter.family === 'gecko' ? String(extensionId).trim() : normalizedExt,
        allowedOrigin: adapter.family === 'gecko' ? String(extensionId).trim() : `chrome-extension://${normalizedExt}/`,
        pairedAt: nowIso,
        pairedBy: 'owner',
        lastConnectedAt: nowIso,
      };
      store.browsers[browserId] = record;
      await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, {
        schemaVersion: 1,
        browsers: store.browsers,
      });

      await fs.promises.mkdir(presenceDir, { recursive: true });
      writeJsonAtomic(path.join(presenceDir, `${browserId}.json`), {
        browserId,
        extensionId: record.extensionId,
        hostPid,
        browserPid,
        phase: 'CONNECTED',
        updatedAtMs: nowFn(),
      });

      return {
        ok: true,
        browserId,
        pairingState: PAIRING_STATES.PAIRED_CONNECTED,
        pairedAt: record.pairedAt,
      };
    });
  }

  async function touchPresence({ browserId, extensionId, hostPid = process.pid, browserPid = null, phase = 'CONNECTED' }) {
    resolveAdapter(browserId);
    await fs.promises.mkdir(presenceDir, { recursive: true });
    writeJsonAtomic(path.join(presenceDir, `${browserId}.json`), {
      browserId,
      extensionId: String(extensionId || ''),
      hostPid,
      browserPid,
      phase,
      updatedAtMs: nowFn(),
    });

    if (phase === 'CONNECTED') {
      await withLock(async () => {
        const store = await loadPairingsUnlocked();
        if (!store.ok) return;
        const rec = store.browsers[browserId];
        if (!rec) return;
        const prevMs = rec.lastConnectedAt ? Date.parse(rec.lastConnectedAt) : 0;
        if (!prevMs || nowFn() - prevMs >= LAST_CONNECTED_THROTTLE_MS) {
          rec.lastConnectedAt = new Date(nowFn()).toISOString();
          await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, {
            schemaVersion: 1,
            browsers: store.browsers,
          });
        }
      });
    }
  }

  async function clearPresence(browserId, hostPid = process.pid) {
    if (!browserId || !Object.prototype.hasOwnProperty.call(BROWSER_ADAPTERS, browserId)) return;
    const file = path.join(presenceDir, `${browserId}.json`);
    try {
      if (!fs.existsSync(file)) return;
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cur && cur.hostPid === hostPid) {
        fs.unlinkSync(file);
      }
    } catch {}
  }

  async function resolveBrowserStatus(browserId, { integrationEnabled = null } = {}) {
    const adapter = resolveAdapter(browserId);
    const [installedInfo, nm, store, challenges] = await Promise.all([
      detectInstalledBrowser(browserId, adapterIoOpts),
      inspectBrowserNativeMessaging(browserId, adapterIoOpts),
      withLock(() => loadPairingsUnlocked()),
      withLock(() => loadChallengesUnlocked()),
    ]);

    const record = store.ok ? store.browsers[browserId] || null : null;
    const pending = challenges[browserId] && !challenges[browserId].consumed && nowFn() <= Number(challenges[browserId].expiresAtMs || 0)
      ? challenges[browserId]
      : null;

    const rawPresence = readPresence(browserId);
    const alive = await isPresenceAlive(rawPresence);

    let pairingState = PAIRING_STATES.UNPAIRED;
    let recoveryAction = null;
    let recoveryGuidance = null;

    if (!store.ok) {
      pairingState = PAIRING_STATES.PAIRING_INVALID;
      recoveryAction = 'REPAIR';
      recoveryGuidance = 'Saved browser pairing could not be verified. Click Reconnect to reset and pair again.';
    } else if (pending) {
      pairingState = PAIRING_STATES.PAIRING_PENDING;
      recoveryGuidance = `Open ${adapter.displayName} with the Governance extension installed to complete pairing.`;
    } else if (!record) {
      pairingState = PAIRING_STATES.UNPAIRED;
    } else {
      const regMatchesRecord = nm.status === 'VERIFIED_OK' &&
        nm.allowedExtensionIds.some((id) => id.toLowerCase() === String(record.extensionId).toLowerCase());
      if (!regMatchesRecord) {
        pairingState = PAIRING_STATES.REPAIR_REQUIRED;
        recoveryAction = 'REPAIR';
        recoveryGuidance = `${adapter.displayName} integration registration needs repair. Click Reconnect to restore it without re-pairing.`;
      } else if (alive && rawPresence && String(rawPresence.extensionId).toLowerCase() !== String(record.extensionId).toLowerCase()) {
        pairingState = PAIRING_STATES.REPAIR_REQUIRED;
        recoveryAction = 'REPAIR';
        recoveryGuidance = `${adapter.displayName} extension identity changed. Click Reconnect to pair the reinstalled extension.`;
      } else if (alive && rawPresence && rawPresence.phase === 'CONNECTING') {
        pairingState = PAIRING_STATES.PAIRED_CONNECTING;
      } else if (alive && rawPresence && rawPresence.phase === 'CONNECTED') {
        pairingState = PAIRING_STATES.PAIRED_CONNECTED;
      } else {
        pairingState = PAIRING_STATES.PAIRED_OFFLINE;
      }
    }

    return {
      browserId,
      displayName: adapter.displayName,
      family: adapter.family,
      installed: Boolean(installedInfo.installed),
      registrationStatus: nm.status,
      pairingState,
      paired: Boolean(record && pairingState !== PAIRING_STATES.PAIRING_INVALID),
      connected: pairingState === PAIRING_STATES.PAIRED_CONNECTED,
      integrationEnabled: typeof integrationEnabled === 'boolean' ? integrationEnabled : null,
      pairedAt: record ? record.pairedAt : null,
      lastConnectedAt: record ? record.lastConnectedAt : null,
      challengeExpiresAt: pending ? pending.expiresAt : null,
      installGuidance: adapter.installGuidance,
      recoveryAction,
      recoveryGuidance,
    };
  }

  async function listBrowsersStatus(opts = {}) {
    const items = [];
    for (const id of BROWSER_IDS) {
      items.push(await resolveBrowserStatus(id, opts));
    }
    return items;
  }

  async function verifyCallerPairing({ browserId, extensionId }) {
    resolveAdapter(browserId);
    return withLock(async () => {
      const store = await loadPairingsUnlocked();
      if (!store.ok) {
        return { ok: false, pairingState: PAIRING_STATES.PAIRING_INVALID, code: 'PAIRING_INVALID', error: store.error };
      }
      const record = store.browsers[browserId];
      if (!record) {
        return { ok: false, pairingState: PAIRING_STATES.UNPAIRED, code: 'BROWSER_NOT_PAIRED', error: 'This browser is not paired with Governance Desktop.' };
      }
      if (String(record.extensionId).toLowerCase() !== String(extensionId || '').trim().toLowerCase()) {
        return { ok: false, pairingState: PAIRING_STATES.REPAIR_REQUIRED, code: 'REPAIR_REQUIRED', error: 'Extension identity changed; reconnect required in Governance Desktop.' };
      }
      return { ok: true, pairingState: PAIRING_STATES.PAIRED_CONNECTED, record };
    });
  }

  async function repairBrowser(browserId) {
    resolveAdapter(browserId);
    const nm = await registerBrowserNativeMessaging(browserId, adapterIoOpts);
    return withLock(async () => {
      const store = await loadPairingsUnlocked();
      if (!store.ok) {
        await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, { schemaVersion: 1, browsers: {} });
        return { ok: true, browserId, repaired: true, resetCorruptStore: true, registrationStatus: nm.status };
      }
      const rec = store.browsers[browserId];
      if (rec && !nm.allowedExtensionIds.some((id) => id.toLowerCase() === String(rec.extensionId).toLowerCase())) {
        delete store.browsers[browserId];
        await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, { schemaVersion: 1, browsers: store.browsers });
        return { ok: true, browserId, repaired: true, pairingClearedForNewIdentity: true, registrationStatus: nm.status };
      }
      return { ok: true, browserId, repaired: true, pairingPreserved: Boolean(rec), registrationStatus: nm.status };
    });
  }

  async function forgetBrowser(browserId) {
    resolveAdapter(browserId);
    await withLock(async () => {
      const store = await loadPairingsUnlocked();
      if (store.ok && store.browsers[browserId]) {
        delete store.browsers[browserId];
        await writeDpapiStoreFile(pairingsFile, PAIRINGS_ENTROPY_TAG, { schemaVersion: 1, browsers: store.browsers });
      }
      const challenges = await loadChallengesUnlocked();
      if (challenges[browserId]) {
        delete challenges[browserId];
        await saveChallengesUnlocked(challenges);
      }
      try {
        const pf = path.join(presenceDir, `${browserId}.json`);
        if (fs.existsSync(pf)) fs.unlinkSync(pf);
      } catch {}
    });
    await unregisterBrowserNativeMessaging(browserId, adapterIoOpts);
    return { ok: true, browserId, forgotten: true };
  }

  return {
    pairingDir,
    startPairing,
    cancelPairing,
    discoverPendingChallenge,
    completePairing,
    touchPresence,
    clearPresence,
    resolveBrowserStatus,
    listBrowsersStatus,
    verifyCallerPairing,
    repairBrowser,
    forgetBrowser,
  };
}

module.exports = {
  HOST_NAME,
  FIREFOX_GECKO_ID,
  DEFAULT_PINNED_EDGE_EXTENSION_ID,
  BROWSER_IDS,
  PAIRING_STATES,
  BROWSER_ADAPTERS,
  BrowserPairingError,
  getDefaultManifestDir,
  getDefaultPairingDir,
  getDefaultLauncherPath,
  getDefaultExtensionPaths,
  isValidGovernanceExtensionDir,
  resolveAdapter,
  computeChromiumUnpackedExtensionId,
  resolveExpectedExtensionIds,
  detectInstalledBrowser,
  buildNativeMessagingManifest,
  inspectBrowserNativeMessaging,
  registerBrowserNativeMessaging,
  unregisterBrowserNativeMessaging,
  rollbackC2R1Registrations,
  parseCallerOriginArg,
  classifyBrowserExecutable,
  detectCallerBrowserIdentity,
  createBrowserPairingStore,
};

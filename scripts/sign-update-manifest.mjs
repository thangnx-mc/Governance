import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1] ?? null;
}

const installerPath = parseArg('--installer');
const version = parseArg('--version');
const privateKeyFile = parseArg('--private-key-file');
const outPath = parseArg('--out');
const notes = parseArg('--notes') ?? undefined;

if (!installerPath || !version || !privateKeyFile || !outPath) {
  console.error(
    'Usage: node scripts/sign-update-manifest.mjs --installer <path> --version <semver> --private-key-file <pem-path> --out <manifest.json>',
  );
  process.exit(1);
}

const resolvedInstaller = path.resolve(installerPath);
const resolvedKey = path.resolve(privateKeyFile);
const resolvedOut = path.resolve(outPath);

const bytes = fs.readFileSync(resolvedInstaller);
const sha256Hex = crypto.createHash('sha256').update(bytes).digest('hex');
const payload = {
  version,
  artifactName: path.basename(resolvedInstaller),
  sha256Hex,
  sizeBytes: bytes.length,
  releasedAtUtc: new Date().toISOString(),
  ...(notes ? { notes } : {}),
};

const sortedKeys = Object.keys(payload).sort();
const canonical = `{${sortedKeys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(payload[k])}`).join(',')}}`;
const privateKeyPem = fs.readFileSync(resolvedKey, 'utf8');
const signatureBase64 = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKeyPem).toString('base64');

const manifest = {
  payload,
  algorithm: 'Ed25519',
  signatureBase64,
};

fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
fs.writeFileSync(resolvedOut, JSON.stringify(manifest, null, 2), 'utf8');
console.log(JSON.stringify({ ok: true, outPath: resolvedOut, sha256Hex, sizeBytes: bytes.length }));

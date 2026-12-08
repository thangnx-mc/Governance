// Credential provider abstraction for the Native Messaging Host.
// Production default uses Windows DPAPI (CurrentUser) + restrictive NTFS ACLs.
// Note: DPAPI CurrentUser is NOT an isolation boundary against malicious local processes
// running under the same Windows user account.
// Env and static providers are preserved strictly for explicit dependency injection in tests.

const fs = require('node:fs');
const {
  DPAPI_ENTROPY_TAG,
  CredentialProviderError,
  getDefaultPetCredentialPath,
  dpapiUnprotect,
  validateEnvelope,
} = require('./dpapi');

function createDpapiCredentialProvider(options = {}) {
  const filePath = typeof options.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : getDefaultPetCredentialPath();
  const entropyTag = typeof options.entropyTag === 'string' && options.entropyTag.trim()
    ? options.entropyTag.trim()
    : DPAPI_ENTROPY_TAG;
  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;

  let cachedToken = null;
  let inFlight = null;

  async function loadAndDecrypt() {
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw new CredentialProviderError('CREDENTIAL_NOT_PROVISIONED', 'PET credential is not provisioned.');
      }
      throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Unable to read PET credential file.');
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'PET credential file contains invalid JSON.');
    }

    const envelope = validateEnvelope(parsed, entropyTag);
    const token = await unprotectFn(envelope.ciphertextBase64, envelope.entropyTag);
    if (typeof token !== 'string' || !token.trim()) {
      throw new CredentialProviderError('CREDENTIAL_CORRUPT', 'Decrypted PET credential is empty.');
    }
    cachedToken = token.trim();
    return cachedToken;
  }

  return {
    source: 'dpapi:CurrentUser',
    async getToken() {
      if (cachedToken !== null) return cachedToken;
      if (!inFlight) {
        inFlight = loadAndDecrypt().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
    invalidate() {
      cachedToken = null;
    },
  };
}

function createEnvCredentialProvider(options = {}) {
  const envVar = typeof options.envVar === 'string' && options.envVar.trim()
    ? options.envVar.trim()
    : 'BROKER_PET_TOKEN';
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;

  return {
    source: `env:${envVar}`,
    getToken() {
      const raw = env[envVar];
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    },
  };
}

function createStaticTestCredentialProvider(token) {
  const normalized = typeof token === 'string' && token.trim() ? token.trim() : null;
  return {
    source: 'static-test',
    getToken() {
      return normalized;
    },
  };
}

module.exports = {
  CredentialProviderError,
  createDpapiCredentialProvider,
  createEnvCredentialProvider,
  createStaticTestCredentialProvider,
};

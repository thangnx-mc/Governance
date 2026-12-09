// Credential provider abstraction for the Native Messaging Host and Governance Broker tools.
// Production default uses Windows DPAPI (CurrentUser) + restrictive NTFS ACLs.
// Note: DPAPI CurrentUser is NOT an isolation boundary against malicious local processes
// running under the same Windows user account.
// Env and static providers are preserved strictly for explicit dependency injection in tests.

const {
  CredentialProviderError,
  resolveRoleConfig,
  getRoleCredentialPath,
  dpapiUnprotect,
  readAndDecryptRoleFile,
} = require('./dpapi');

function createRoleDpapiCredentialProvider(role, options = {}) {
  resolveRoleConfig(role);
  const filePath = typeof options.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : getRoleCredentialPath(role, options.dir);
  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;

  let cachedToken = null;
  let inFlight = null;

  return {
    role,
    source: `dpapi:CurrentUser:${role}`,
    async getToken() {
      if (cachedToken !== null) return cachedToken;
      if (!inFlight) {
        inFlight = readAndDecryptRoleFile(role, filePath, unprotectFn)
          .then((tok) => {
            cachedToken = tok;
            return tok;
          })
          .finally(() => {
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

function createDpapiCredentialProvider(options = {}) {
  return createRoleDpapiCredentialProvider('pet', options);
}

function createExtensionDpapiCredentialProvider(options = {}) {
  return createRoleDpapiCredentialProvider('extension', options);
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
  createRoleDpapiCredentialProvider,
  createDpapiCredentialProvider,
  createExtensionDpapiCredentialProvider,
  createEnvCredentialProvider,
  createStaticTestCredentialProvider,
};

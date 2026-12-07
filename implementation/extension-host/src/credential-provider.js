// Credential provider abstraction for the Native Messaging Host.
// NOTE: Reading from process environment variables or local files does NOT provide an absolute
// security boundary against same-user local processes on Windows. This abstraction exists so a
// future task can plug in Windows DPAPI (CurrentUser) + restrictive NTFS ACL storage without
// redesigning the Host.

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
  createEnvCredentialProvider,
  createStaticTestCredentialProvider,
};

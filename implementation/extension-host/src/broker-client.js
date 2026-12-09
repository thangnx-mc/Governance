// Loopback-only HTTP GET client for Governance Broker (127.0.0.1).
// Never sends an Origin header (Broker rejects Origin headers with 403).
// Never logs or returns Bearer tokens.

const http = require('node:http');

const { CredentialProviderError } = require('./credential-provider');

const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;
const SENSITIVE_VALUE_RE = /(whsec_[A-Za-z0-9+/=_-]+|Bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+|(?:own|wrk|pet|ext)_[A-Za-z0-9_-]{16,})/gi;

function redactText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(SENSITIVE_VALUE_RE, '[REDACTED]');
}

class BrokerClientError extends Error {
  constructor(code, statusCode, message) {
    super(redactText(message));
    this.name = 'BrokerClientError';
    this.code = code;
    this.statusCode = statusCode || null;
  }
}

function createBrokerClient(options = {}) {
  const host = options.host || '127.0.0.1';
  if (host !== '127.0.0.1') {
    throw new BrokerClientError('INVALID_HOST', null, 'Broker client only permits loopback host 127.0.0.1.');
  }
  const rawPort = options.port !== undefined ? options.port : Number(process.env.BROKER_PORT || 5761);
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    throw new BrokerClientError('INVALID_PORT', null, 'Broker port must be an integer between 1 and 65535.');
  }
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = Number.isInteger(options.maxResponseBytes) && options.maxResponseBytes > 0
    ? options.maxResponseBytes
    : DEFAULT_MAX_RESPONSE_BYTES;
  const credentialProvider = options.credentialProvider;

  const roleLabel = credentialProvider && credentialProvider.role === 'extension' ? 'Extension' : 'PET';

  async function resolveToken() {
    if (!credentialProvider || typeof credentialProvider.getToken !== 'function') {
      throw new BrokerClientError('CREDENTIAL_NOT_PROVISIONED', null, `${roleLabel} credential is not provisioned.`);
    }
    let token;
    try {
      token = await Promise.resolve(credentialProvider.getToken());
    } catch (err) {
      if (err instanceof CredentialProviderError || err?.code === 'CREDENTIAL_NOT_PROVISIONED' || err?.code === 'CREDENTIAL_CORRUPT') {
        throw new BrokerClientError(err.code, null, err.message);
      }
      throw new BrokerClientError('CREDENTIAL_CORRUPT', null, `Failed to resolve ${roleLabel} credential.`);
    }
    if (typeof token !== 'string' || !token.trim()) {
      throw new BrokerClientError('CREDENTIAL_NOT_PROVISIONED', null, `${roleLabel} credential is not provisioned.`);
    }
    return token.trim();
  }

  function sendSingleGet(reqPath, token) {
    return new Promise((resolve, reject) => {
      const headers = {
        host: `${host}:${rawPort}`,
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      };

      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        fn(val);
      };

      const req = http.request(
        {
          hostname: host,
          port: rawPort,
          path: reqPath,
          method: 'GET',
          headers,
          agent: false,
        },
        (res) => {
          let byteCount = 0;
          const chunks = [];
          res.on('data', (chunk) => {
            byteCount += chunk.length;
            if (byteCount > maxResponseBytes) {
              req.destroy();
              done(
                reject,
                new BrokerClientError(
                  'RESPONSE_TOO_LARGE',
                  res.statusCode,
                  `Broker response exceeded ${maxResponseBytes} byte limit.`
                )
              );
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            if (settled) return;
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed;
            try {
              parsed = raw ? JSON.parse(raw) : null;
            } catch {
              done(
                reject,
                new BrokerClientError('INVALID_BROKER_RESPONSE', res.statusCode, 'Broker returned invalid JSON.')
              );
              return;
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              done(
                reject,
                new BrokerClientError(
                  'INVALID_BROKER_RESPONSE',
                  res.statusCode,
                  'Broker response must be a JSON object.'
                )
              );
              return;
            }

            if (res.statusCode >= 200 && res.statusCode < 300) {
              done(resolve, { statusCode: res.statusCode, data: parsed });
              return;
            }

            const errMsg = typeof parsed.error === 'string' && parsed.error
              ? redactText(parsed.error)
              : `Broker HTTP ${res.statusCode}`;
            const code = res.statusCode === 401
              ? 'UNAUTHORIZED'
              : (res.statusCode === 403
                ? (parsed.code === 'EXTENSION_DISABLED'
                  ? 'EXTENSION_DISABLED'
                  : (parsed.code === 'PET_DISABLED' ? 'PET_DISABLED' : 'FORBIDDEN'))
                : (res.statusCode === 404 ? 'NOT_FOUND' : 'BROKER_HTTP_ERROR'));
            done(reject, new BrokerClientError(code, res.statusCode, errMsg));
          });
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(new BrokerClientError('BROKER_TIMEOUT', null, `Broker request timed out after ${timeoutMs}ms.`));
      });

      req.on('error', (err) => {
        if (err instanceof BrokerClientError) {
          done(reject, err);
          return;
        }
        const msg = err && err.code === 'ECONNREFUSED'
          ? `Broker unavailable (${host}:${rawPort} connection refused).`
          : `Broker connection failed: ${redactText(err && err.message ? err.message : 'unknown error')}`;
        done(reject, new BrokerClientError('BROKER_UNAVAILABLE', null, msg));
      });

      req.end();
    });
  }

  async function requestGet(reqPath) {
    if (typeof reqPath !== 'string' || !reqPath.startsWith('/')) {
      throw new BrokerClientError('INVALID_PATH', null, 'Broker request path must start with /.');
    }

    const token = await resolveToken();
    try {
      return await sendSingleGet(reqPath, token);
    } catch (err) {
      if (
        err instanceof BrokerClientError &&
        err.statusCode === 401 &&
        credentialProvider &&
        typeof credentialProvider.invalidate === 'function'
      ) {
        credentialProvider.invalidate();
        const reloadedToken = await resolveToken();
        return sendSingleGet(reqPath, reloadedToken);
      }
      throw err;
    }
  }

  return { requestGet };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  BrokerClientError,
  createBrokerClient,
  redactText,
};

// Read-only HTTP client for Governance Broker (127.0.0.1:5761).
// Never sends an Origin header (Broker rejects Origin headers with 403).
// Never exposes BROKER_OWNER_TOKEN to browser clients.

const http = require('node:http');

function createBrokerClient(options = {}) {
  const host = options.brokerHost || '127.0.0.1';
  const port = Number.isInteger(options.brokerPort) ? options.brokerPort : Number(process.env.BROKER_PORT || 5761);
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 2500;
  const getToken = typeof options.getToken === 'function'
    ? options.getToken
    : () => (options.ownerToken !== undefined ? String(options.ownerToken) : (process.env.BROKER_OWNER_TOKEN || '')).trim();

  let asyncTokenResolver = typeof options.getAsyncToken === 'function' ? options.getAsyncToken : null;

  function setAsyncTokenResolver(fn) {
    asyncTokenResolver = typeof fn === 'function' ? fn : null;
  }

  async function resolveToken(overrideToken) {
    if (typeof overrideToken === 'string' && overrideToken.trim()) {
      return overrideToken.trim();
    }
    const syncTok = getToken();
    if (syncTok) return syncTok;
    if (asyncTokenResolver) {
      const asyncTok = await asyncTokenResolver();
      return typeof asyncTok === 'string' ? asyncTok.trim() : '';
    }
    return '';
  }

  async function requestBroker(method, reqPath, overrideToken = null, bodyObj = undefined) {
    const startedAt = Date.now();
    const token = await resolveToken(overrideToken);
    const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    return new Promise((resolve) => {
      const headers = {
        host: `${host}:${port}`,
        accept: 'application/json',
        ...(bodyBuf ? { 'content-type': 'application/json', 'content-length': bodyBuf.length } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      };

      const req = http.request(
        {
          hostname: host,
          port,
          path: reqPath,
          method,
          headers,
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            const latencyMs = Date.now() - startedAt;
            let body = null;
            let jsonValid = false;
            try {
              body = raw ? JSON.parse(raw) : null;
              jsonValid = body !== null && typeof body === 'object';
            } catch {
              jsonValid = false;
            }
            const statusCode = res.statusCode || 500;
            if (statusCode >= 200 && statusCode < 300 && jsonValid) {
              resolve({
                ok: true,
                tcpReachable: true,
                serviceResponding: true,
                protocolValid: true,
                statusCode,
                latencyMs,
                data: body,
                error: null,
                errorCode: null,
              });
            } else {
              const errMsg = (body && body.error) ? String(body.error) : `HTTP ${statusCode}${jsonValid ? '' : ' (invalid JSON)'}`;
              resolve({
                ok: false,
                tcpReachable: true,
                serviceResponding: true,
                protocolValid: jsonValid,
                statusCode,
                latencyMs,
                data: body,
                error: errMsg,
                errorCode: statusCode === 401 || statusCode === 403 ? 'AUTH_OR_ORIGIN_REJECTED' : `HTTP_${statusCode}`,
              });
            }
          });
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(Object.assign(new Error(`Broker request timed out after ${timeoutMs} ms.`), { code: 'ETIMEDOUT' }));
      });

      req.on('error', (err) => {
        const latencyMs = Date.now() - startedAt;
        const code = err && err.code ? String(err.code) : 'NETWORK_ERROR';
        resolve({
          ok: false,
          tcpReachable: false,
          serviceResponding: false,
          protocolValid: false,
          statusCode: null,
          latencyMs,
          data: null,
          error: err ? String(err.message || code) : 'Connection failed.',
          errorCode: code,
        });
      });

      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  return {
    target: `http://${host}:${port}`,
    hasTokenConfigured: () => Boolean(getToken()),
    setAsyncTokenResolver,
    getHealth: (overrideToken) => requestBroker('GET', '/health', overrideToken),
    getTasks: (overrideToken) => requestBroker('GET', '/tasks', overrideToken),
    getTask: (id, overrideToken) => requestBroker('GET', `/tasks/${encodeURIComponent(id)}`, overrideToken),
    getEvents: (sinceSeq = 0, limit = 100, overrideToken) =>
      requestBroker('GET', `/events?sinceSeq=${Number(sinceSeq) || 0}&limit=${Number(limit) || 100}`, overrideToken),
    getSubscriptions: (overrideToken) => requestBroker('GET', '/subscriptions', overrideToken),
    getPetPolicy: (overrideToken) => requestBroker('GET', '/policy/pet', overrideToken),
    setPetPolicy: (enabled, overrideToken) => requestBroker('POST', '/policy/pet', overrideToken, { enabled: Boolean(enabled) }),
    getExtensionPolicy: (overrideToken) => requestBroker('GET', '/policy/extension', overrideToken),
    setExtensionPolicy: (enabled, overrideToken) => requestBroker('POST', '/policy/extension', overrideToken, { enabled: Boolean(enabled) }),
    postShutdown: (overrideToken) => requestBroker('POST', '/shutdown', overrideToken, {}),
  };
}

module.exports = { createBrokerClient };

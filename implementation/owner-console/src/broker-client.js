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

  function requestGet(reqPath) {
    const startedAt = Date.now();
    const token = getToken();
    return new Promise((resolve) => {
      const headers = {
        host: `${host}:${port}`,
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      };

      const req = http.request(
        {
          hostname: host,
          port,
          path: reqPath,
          method: 'GET',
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

      req.end();
    });
  }

  return {
    target: `http://${host}:${port}`,
    hasTokenConfigured: () => Boolean(getToken()),
    getHealth: () => requestGet('/health'),
    getTasks: () => requestGet('/tasks'),
    getTask: (id) => requestGet(`/tasks/${encodeURIComponent(id)}`),
    getEvents: (sinceSeq = 0, limit = 100) => requestGet(`/events?sinceSeq=${Number(sinceSeq) || 0}&limit=${Number(limit) || 100}`),
    getSubscriptions: () => requestGet('/subscriptions'),
  };
}

module.exports = { createBrokerClient };

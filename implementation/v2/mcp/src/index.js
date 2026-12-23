'use strict';

const gateway = require('./mcp-gateway');
const stdioServer = require('./mcp-stdio-server');
const httpServer = require('./mcp-http-server');
const oauthStore = require('./oauth-store');
const originGuard = require('./origin-guard');
const mcpHealth = require('./mcp-health');
const tunnelSupervisor = require('./https-tunnel-supervisor');
const watchdog = require('./mcp-watchdog');
const serviceRunner = require('./mcp-service-runner');

module.exports = {
  ...gateway,
  ...stdioServer,
  ...httpServer,
  ...oauthStore,
  ...originGuard,
  ...mcpHealth,
  ...tunnelSupervisor,
  ...watchdog,
  ...serviceRunner,
};

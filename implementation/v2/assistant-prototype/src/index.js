'use strict';

const telemetry = require('./resource-telemetry');
const admission = require('./resource-admission');
const supervisor = require('./runtime-supervisor');
const mockBridge = require('./mock-core-bridge');
const sidecarRunner = require('./sidecar-runner');

module.exports = {
  ...telemetry,
  ...admission,
  ...supervisor,
  ...mockBridge,
  ...sidecarRunner,
};

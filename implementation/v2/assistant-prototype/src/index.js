'use strict';

const telemetry = require('./resource-telemetry');
const admission = require('./resource-admission');
const supervisor = require('./runtime-supervisor');

module.exports = {
  ...telemetry,
  ...admission,
  ...supervisor,
};

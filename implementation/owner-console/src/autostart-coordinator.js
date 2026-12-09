// Auto-start All Coordinator & Session manualStopFlags (GOV-P2-4.2 & GOV-P2-4.3).
// Reuses the single approved createBrokerSupervisor() instance and short-lived read-only bridge probes.
// Session manualStopFlags live strictly in Owner Console server memory and reset on a fresh server process.

const { LIFECYCLE_STATES } = require('./broker-supervisor');
const { redactString } = require('./sanitize');

function createAutostartCoordinator(options = {}) {
  const supervisor = options.supervisor;
  if (!supervisor || typeof supervisor.getStatus !== 'function') {
    throw new Error('createAutostartCoordinator requires a valid brokerSupervisor instance.');
  }
  const bridgeProbes = options.bridgeProbes || null;
  const brokerClient = options.brokerClient || null;

  // Session-only manual stop flags (never persisted to disk, DPAPI, Registry, env, or Broker state).
  // For mcp & extension, true means session monitoring probes are paused (external client/browser untouched).
  const manualStopFlags = {
    broker: false,
    mcp: false,
    extension: false,
  };

  let brokerManualEpoch = 0;
  let mcpManualEpoch = 0;
  let extensionManualEpoch = 0;
  let autostartInFlight = null;
  let mcpProbeInFlight = null;
  let extensionProbeInFlight = null;
  let petPolicyInFlight = Promise.resolve();
  let extensionPolicyInFlight = Promise.resolve();
  let lastAutostartResult = null;

  const petPolicy = {
    petEnabled: null,
    updatedAt: null,
    updatedBy: null,
    authoritative: false,
    error: null,
  };

  const extensionPolicy = {
    browserExtensionEnabled: null,
    updatedAt: null,
    updatedBy: null,
    authoritative: false,
    error: null,
  };

  const mcpStatus = {
    state: 'STOPPED',
    lastProbedAt: null,
    lastOperation: null,
    lastError: null,
    healthVerified: false,
    details: null,
  };

  const extensionStatus = {
    state: 'STOPPED',
    lastProbedAt: null,
    lastOperation: null,
    lastError: null,
    healthVerified: false,
    details: null,
  };

  function getManualStopFlags() {
    return { ...manualStopFlags };
  }

  function isBrokerHealthyStatus(brokerStatus) {
    return Boolean(
      brokerStatus &&
      (brokerStatus.state === LIFECYCLE_STATES.RUNNING_SUPERVISED ||
        brokerStatus.state === LIFECYCLE_STATES.ATTACHED_EXTERNAL) &&
      brokerStatus.health &&
      brokerStatus.health.ok === true
    );
  }

  function mapBrokerCapabilities(state) {
    return {
      canStart: state === LIFECYCLE_STATES.STOPPED,
      canStop: state === LIFECYCLE_STATES.RUNNING_SUPERVISED || state === LIFECYCLE_STATES.ATTACHED_EXTERNAL,
      canRestart: state === LIFECYCLE_STATES.RUNNING_SUPERVISED,
    };
  }

  function formatBrokerComponent(brokerStatus) {
    const state = brokerStatus && brokerStatus.state ? brokerStatus.state : LIFECYCLE_STATES.ERROR;
    const healthVerified = Boolean(
      brokerStatus &&
      brokerStatus.health &&
      brokerStatus.health.ok === true &&
      (state === LIFECYCLE_STATES.RUNNING_SUPERVISED || state === LIFECYCLE_STATES.ATTACHED_EXTERNAL)
    );
    return {
      state,
      ownership: (brokerStatus && brokerStatus.ownership) || 'NONE',
      manuallyStoppedInSession: manualStopFlags.broker,
      healthVerified,
      pid: brokerStatus && brokerStatus.pid ? brokerStatus.pid : null,
      port: brokerStatus && brokerStatus.port ? brokerStatus.port : null,
      credentialsOk: Boolean(brokerStatus && brokerStatus.credentialsOk),
      lastOperation: (brokerStatus && brokerStatus.lastOperation) || null,
      lastError: (brokerStatus && brokerStatus.lastError) || null,
      recoveryGuidance: (brokerStatus && brokerStatus.recoveryGuidance) || null,
      staleLock: (brokerStatus && brokerStatus.staleLock) || null,
      portConflict: (brokerStatus && brokerStatus.portConflict) || null,
      capabilities: mapBrokerCapabilities(state),
    };
  }

  function formatMcpComponent() {
    return {
      state: mcpStatus.state,
      ownership: 'EXTERNAL_CLIENT_MANAGED',
      probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
      manuallyStoppedInSession: manualStopFlags.mcp,
      monitoringPaused: manualStopFlags.mcp,
      healthVerified: mcpStatus.healthVerified,
      externalClientConnected: null,
      lastProbedAt: mcpStatus.lastProbedAt,
      lastOperation: mcpStatus.lastOperation,
      lastError: mcpStatus.lastError,
      details: mcpStatus.details,
      note: 'Probe verifies broker-mcp.js + worker DPAPI + Broker connectivity only; Antigravity Desktop MCP client lifecycle is externally owned.',
      capabilities: {
        canStart: true,
        canStop: !manualStopFlags.mcp,
        canRestart: true,
      },
    };
  }

  function formatExtensionComponent() {
    return {
      state: extensionStatus.state,
      ownership: 'BROWSER_MANAGED',
      probeOwnership: 'GOVERNANCE_SHORT_LIVED_STDIO',
      manuallyStoppedInSession: manualStopFlags.extension,
      monitoringPaused: manualStopFlags.extension,
      healthVerified: extensionStatus.healthVerified,
      extensionConnected: null,
      lastProbedAt: extensionStatus.lastProbedAt,
      lastOperation: extensionStatus.lastOperation,
      lastError: extensionStatus.lastError,
      details: extensionStatus.details,
      petEnabled: petPolicy.petEnabled,
      petPolicyUpdatedAt: petPolicy.updatedAt,
      petPolicyAuthoritative: petPolicy.authoritative,
      petPolicyError: petPolicy.error,
      browserExtensionEnabled: extensionPolicy.browserExtensionEnabled,
      extensionPolicyUpdatedAt: extensionPolicy.updatedAt,
      extensionPolicyAuthoritative: extensionPolicy.authoritative,
      extensionPolicyError: extensionPolicy.error,
      note: 'Probe verifies Edge HKCU Native Messaging + host.js + extension DPAPI + Broker health only; Edge Extension lifecycle is browser-managed.',
      capabilities: {
        canStart: true,
        canStop: !manualStopFlags.extension,
        canRestart: true,
      },
    };
  }

  function getPetPolicySnapshot() {
    return { ...petPolicy };
  }

  function getExtensionPolicySnapshot() {
    return { ...extensionPolicy };
  }

  async function refreshPetPolicy(brokerStatus) {
    if (!brokerClient || typeof brokerClient.getPetPolicy !== 'function' || !isBrokerHealthyStatus(brokerStatus)) {
      petPolicy.petEnabled = null;
      petPolicy.authoritative = false;
      petPolicy.error = isBrokerHealthyStatus(brokerStatus) ? null : 'Broker is not running and healthy.';
      return getPetPolicySnapshot();
    }
    try {
      const res = await brokerClient.getPetPolicy();
      if (res && res.ok && res.data && typeof res.data.petEnabled === 'boolean') {
        petPolicy.petEnabled = res.data.petEnabled;
        petPolicy.updatedAt = res.data.updatedAt || null;
        petPolicy.updatedBy = res.data.updatedBy || null;
        petPolicy.authoritative = true;
        petPolicy.error = null;
      } else {
        petPolicy.petEnabled = null;
        petPolicy.authoritative = false;
        petPolicy.error = redactString((res && res.error) || 'Failed to read PET policy from Broker.');
      }
    } catch (err) {
      petPolicy.petEnabled = null;
      petPolicy.authoritative = false;
      petPolicy.error = redactString((err && err.message) || 'Failed to read PET policy from Broker.');
    }
    return getPetPolicySnapshot();
  }

  async function refreshExtensionPolicy(brokerStatus) {
    if (!brokerClient || typeof brokerClient.getExtensionPolicy !== 'function' || !isBrokerHealthyStatus(brokerStatus)) {
      extensionPolicy.browserExtensionEnabled = null;
      extensionPolicy.authoritative = false;
      extensionPolicy.error = isBrokerHealthyStatus(brokerStatus) ? null : 'Broker is not running and healthy.';
      return getExtensionPolicySnapshot();
    }
    try {
      const res = await brokerClient.getExtensionPolicy();
      if (res && res.ok && res.data && typeof res.data.browserExtensionEnabled === 'boolean') {
        extensionPolicy.browserExtensionEnabled = res.data.browserExtensionEnabled;
        extensionPolicy.updatedAt = res.data.updatedAt || null;
        extensionPolicy.updatedBy = res.data.updatedBy || null;
        extensionPolicy.authoritative = true;
        extensionPolicy.error = null;
      } else {
        extensionPolicy.browserExtensionEnabled = null;
        extensionPolicy.authoritative = false;
        extensionPolicy.error = redactString((res && res.error) || 'Failed to read Browser Extension policy from Broker.');
      }
    } catch (err) {
      extensionPolicy.browserExtensionEnabled = null;
      extensionPolicy.authoritative = false;
      extensionPolicy.error = redactString((err && err.message) || 'Failed to read Browser Extension policy from Broker.');
    }
    return getExtensionPolicySnapshot();
  }

  function setPetEnabled(enabled) {
    const run = async () => {
      if (typeof enabled !== 'boolean') {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_INPUT',
          error: 'enabled must be a boolean.',
          policy: getPetPolicySnapshot(),
        };
      }
      if (!brokerClient || typeof brokerClient.setPetPolicy !== 'function') {
        return {
          ok: false,
          statusCode: 501,
          code: 'PET_POLICY_UNSUPPORTED',
          error: 'Broker client does not support PET policy updates.',
          policy: getPetPolicySnapshot(),
        };
      }
      const res = await brokerClient.setPetPolicy(enabled);
      if (!res || !res.ok || !res.data || typeof res.data.petEnabled !== 'boolean') {
        return {
          ok: false,
          statusCode: (res && res.statusCode) || 502,
          code: (res && res.data && res.data.code) || (res && res.errorCode) || 'PET_POLICY_UPDATE_FAILED',
          error: redactString((res && res.error) || 'Failed to persist PET policy on Broker.'),
          policy: getPetPolicySnapshot(),
        };
      }
      petPolicy.petEnabled = res.data.petEnabled;
      petPolicy.updatedAt = res.data.updatedAt || null;
      petPolicy.updatedBy = res.data.updatedBy || null;
      petPolicy.authoritative = true;
      petPolicy.error = null;

      return {
        ok: true,
        statusCode: 200,
        policy: getPetPolicySnapshot(),
        component: formatExtensionComponent(),
      };
    };
    const next = petPolicyInFlight.then(run, run);
    petPolicyInFlight = next.catch(() => {});
    return next;
  }

  function setExtensionEnabled(enabled) {
    const run = async () => {
      if (typeof enabled !== 'boolean') {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_INPUT',
          error: 'enabled must be a boolean.',
          policy: getExtensionPolicySnapshot(),
        };
      }
      if (!brokerClient || typeof brokerClient.setExtensionPolicy !== 'function') {
        return {
          ok: false,
          statusCode: 501,
          code: 'EXTENSION_POLICY_UNSUPPORTED',
          error: 'Broker client does not support Browser Extension policy updates.',
          policy: getExtensionPolicySnapshot(),
        };
      }
      const res = await brokerClient.setExtensionPolicy(enabled);
      if (!res || !res.ok || !res.data || typeof res.data.browserExtensionEnabled !== 'boolean') {
        return {
          ok: false,
          statusCode: (res && res.statusCode) || 502,
          code: (res && res.data && res.data.code) || (res && res.errorCode) || 'EXTENSION_POLICY_UPDATE_FAILED',
          error: redactString((res && res.error) || 'Failed to persist Browser Extension policy on Broker.'),
          policy: getExtensionPolicySnapshot(),
        };
      }
      extensionPolicy.browserExtensionEnabled = res.data.browserExtensionEnabled;
      extensionPolicy.updatedAt = res.data.updatedAt || null;
      extensionPolicy.updatedBy = res.data.updatedBy || null;
      extensionPolicy.authoritative = true;
      extensionPolicy.error = null;

      if (bridgeProbes && typeof bridgeProbes.probeExtensionBridge === 'function' && !manualStopFlags.extension) {
        await probeExtension({ clearPause: false });
      }
      return {
        ok: true,
        statusCode: 200,
        policy: getExtensionPolicySnapshot(),
        component: formatExtensionComponent(),
      };
    };
    const next = extensionPolicyInFlight.then(run, run);
    extensionPolicyInFlight = next.catch(() => {});
    return next;
  }

  async function getComponentsStatus({ forceRefresh = false } = {}) {
    let brokerStatus;
    try {
      brokerStatus = await supervisor.getStatus({ forceRefresh });
    } catch (err) {
      brokerStatus = {
        state: LIFECYCLE_STATES.ERROR,
        ownership: 'NONE',
        credentialsOk: false,
        lastOperation: null,
        lastError: {
          code: err && err.code ? err.code : 'INSPECTION_FAILED',
          message: redactString(err && err.message ? err.message : 'Failed to inspect Broker status.'),
        },
      };
    }

    await Promise.all([refreshPetPolicy(brokerStatus), refreshExtensionPolicy(brokerStatus)]);

    return {
      checkedAt: new Date().toISOString(),
      manualStopFlags: getManualStopFlags(),
      autostartInFlight: Boolean(autostartInFlight),
      lastAutostart: lastAutostartResult,
      policies: {
        pet: getPetPolicySnapshot(),
        extension: getExtensionPolicySnapshot(),
      },
      components: {
        broker: formatBrokerComponent(brokerStatus),
        mcp: formatMcpComponent(),
        extension: formatExtensionComponent(),
      },
    };
  }

  async function executeMcpProbe({ clearPause = false } = {}) {
    if (clearPause) {
      manualStopFlags.mcp = false;
      mcpManualEpoch += 1;
    }
    const epochAtStart = mcpManualEpoch;
    const nowIso = new Date().toISOString();

    if (!bridgeProbes || typeof bridgeProbes.probeMcpBridge !== 'function') {
      mcpStatus.state = 'STOPPED';
      mcpStatus.healthVerified = false;
      mcpStatus.lastError = { code: 'PROBE_UNCONFIGURED', message: 'MCP probe runner not configured.' };
      mcpStatus.lastOperation = { action: 'probe', status: 'FAILED', at: nowIso };
      return { ok: false, statusCode: 409, component: formatMcpComponent(), manualStopFlags: getManualStopFlags() };
    }

    mcpStatus.state = 'PROBING';
    mcpStatus.healthVerified = false;

    let brokerStatus;
    try {
      brokerStatus = await supervisor.getStatus();
    } catch (err) {
      brokerStatus = { state: LIFECYCLE_STATES.ERROR, health: null, lastError: { message: err.message } };
    }
    await Promise.all([refreshPetPolicy(brokerStatus), refreshExtensionPolicy(brokerStatus)]);

    let res;
    try {
      res = await bridgeProbes.probeMcpBridge({ brokerStatus });
    } catch (err) {
      res = {
        ok: false,
        state: 'ERROR',
        code: (err && err.code) || 'MCP_PROBE_EXCEPTION',
        error: redactString(err && err.message ? err.message : 'MCP probe failed unexpectedly.'),
      };
    }

    const doneIso = new Date().toISOString();
    if (manualStopFlags.mcp || mcpManualEpoch !== epochAtStart) {
      return { ok: true, statusCode: 200, skipped: 'paused_during_probe', component: formatMcpComponent(), manualStopFlags: getManualStopFlags() };
    }

    mcpStatus.lastProbedAt = doneIso;
    if (res && res.ok === true) {
      mcpStatus.state = 'READY';
      mcpStatus.healthVerified = true;
      mcpStatus.lastError = null;
      mcpStatus.details = res.details || null;
      mcpStatus.lastOperation = { action: 'probe', status: 'SUCCESS', at: doneIso };
      return { ok: true, statusCode: 200, component: formatMcpComponent(), manualStopFlags: getManualStopFlags() };
    }

    mcpStatus.state = res && res.state ? res.state : 'ERROR';
    mcpStatus.healthVerified = false;
    mcpStatus.details = (res && res.details) || null;
    mcpStatus.lastError = {
      code: (res && res.code) || 'MCP_PROBE_FAILED',
      message: redactString((res && res.error) || 'MCP bridge probe failed.'),
    };
    mcpStatus.lastOperation = { action: 'probe', status: 'FAILED', at: doneIso };
    return { ok: false, statusCode: 409, component: formatMcpComponent(), manualStopFlags: getManualStopFlags() };
  }

  function probeMcp(opts = {}) {
    if (opts.clearPause) {
      manualStopFlags.mcp = false;
      mcpManualEpoch += 1;
    }
    if (mcpProbeInFlight) return mcpProbeInFlight;
    mcpProbeInFlight = executeMcpProbe(opts).finally(() => {
      mcpProbeInFlight = null;
    });
    return mcpProbeInFlight;
  }

  function pauseMcpMonitoring() {
    manualStopFlags.mcp = true;
    mcpManualEpoch += 1;
    mcpStatus.state = 'STOPPED';
    mcpStatus.healthVerified = false;
    mcpStatus.lastError = null;
    mcpStatus.lastOperation = { action: 'pause_monitoring', status: 'SUCCESS', at: new Date().toISOString() };
    return { ok: true, statusCode: 200, component: formatMcpComponent(), manualStopFlags: getManualStopFlags() };
  }

  async function executeExtensionProbe({ clearPause = false } = {}) {
    if (clearPause) {
      manualStopFlags.extension = false;
      extensionManualEpoch += 1;
    }
    const epochAtStart = extensionManualEpoch;
    const nowIso = new Date().toISOString();

    if (!bridgeProbes || typeof bridgeProbes.probeExtensionBridge !== 'function') {
      extensionStatus.state = 'UNKNOWN';
      extensionStatus.healthVerified = false;
      extensionStatus.lastError = { code: 'PROBE_UNCONFIGURED', message: 'Extension probe runner not configured.' };
      extensionStatus.lastOperation = { action: 'probe', status: 'FAILED', at: nowIso };
      return { ok: false, statusCode: 409, component: formatExtensionComponent(), manualStopFlags: getManualStopFlags() };
    }

    extensionStatus.state = 'PROBING';
    extensionStatus.healthVerified = false;

    let brokerStatus;
    try {
      brokerStatus = await supervisor.getStatus();
    } catch (err) {
      brokerStatus = { state: LIFECYCLE_STATES.ERROR, health: null, lastError: { message: err.message } };
    }
    await Promise.all([refreshPetPolicy(brokerStatus), refreshExtensionPolicy(brokerStatus)]);

    let res;
    try {
      res = await bridgeProbes.probeExtensionBridge({ brokerStatus });
    } catch (err) {
      res = {
        ok: false,
        state: 'ERROR',
        code: (err && err.code) || 'HOST_PROBE_EXCEPTION',
        error: redactString(err && err.message ? err.message : 'Extension Host probe failed unexpectedly.'),
      };
    }

    const doneIso = new Date().toISOString();
    if (manualStopFlags.extension || extensionManualEpoch !== epochAtStart) {
      return { ok: true, statusCode: 200, skipped: 'paused_during_probe', component: formatExtensionComponent(), manualStopFlags: getManualStopFlags() };
    }

    extensionStatus.lastProbedAt = doneIso;
    if (res && res.ok === true) {
      extensionStatus.state = 'READY';
      extensionStatus.healthVerified = true;
      extensionStatus.lastError = null;
      extensionStatus.details = res.details || null;
      extensionStatus.lastOperation = { action: 'probe', status: 'SUCCESS', at: doneIso };
      return { ok: true, statusCode: 200, component: formatExtensionComponent(), manualStopFlags: getManualStopFlags() };
    }

    extensionStatus.state = res && res.state ? res.state : 'ERROR';
    extensionStatus.healthVerified = false;
    extensionStatus.details = (res && res.details) || null;
    extensionStatus.lastError = {
      code: (res && res.code) || 'HOST_PROBE_FAILED',
      message: redactString((res && res.error) || 'Extension Host probe failed.'),
    };
    extensionStatus.lastOperation = { action: 'probe', status: 'FAILED', at: doneIso };
    return { ok: false, statusCode: 409, component: formatExtensionComponent(), manualStopFlags: getManualStopFlags() };
  }

  function probeExtension(opts = {}) {
    if (opts.clearPause) {
      manualStopFlags.extension = false;
      extensionManualEpoch += 1;
    }
    if (extensionProbeInFlight) return extensionProbeInFlight;
    extensionProbeInFlight = executeExtensionProbe(opts).finally(() => {
      extensionProbeInFlight = null;
    });
    return extensionProbeInFlight;
  }

  function pauseExtensionMonitoring() {
    manualStopFlags.extension = true;
    extensionManualEpoch += 1;
    extensionStatus.state = 'STOPPED';
    extensionStatus.healthVerified = false;
    extensionStatus.lastError = null;
    extensionStatus.lastOperation = { action: 'pause_monitoring', status: 'SUCCESS', at: new Date().toISOString() };
    return { ok: true, statusCode: 200, component: formatExtensionComponent(), manualStopFlags: getManualStopFlags() };
  }

  async function executeAutostart() {
    const epochAtStart = brokerManualEpoch;
    let brokerOutcome;

    try {
      if (manualStopFlags.broker === true) {
        const status = await supervisor.getStatus();
        brokerOutcome = {
          ok: true,
          action: 'skipped_manual_stop',
          state: status.state,
          ownership: status.ownership,
          error: null,
          code: null,
        };
      } else {
        const status = await supervisor.getStatus();
        if (status.state === LIFECYCLE_STATES.RUNNING_SUPERVISED) {
          brokerOutcome = {
            ok: true,
            action: 'reused_supervised',
            state: status.state,
            ownership: status.ownership,
            error: null,
            code: null,
          };
        } else if (status.state === LIFECYCLE_STATES.ATTACHED_EXTERNAL) {
          brokerOutcome = {
            ok: true,
            action: 'reused_external',
            state: status.state,
            ownership: status.ownership,
            error: null,
            code: null,
          };
        } else if (
          status.state === LIFECYCLE_STATES.STARTING ||
          status.state === LIFECYCLE_STATES.RESTARTING ||
          status.state === LIFECYCLE_STATES.STOPPING
        ) {
          brokerOutcome = {
            ok: true,
            action: 'in_progress',
            state: status.state,
            ownership: status.ownership,
            error: null,
            code: null,
          };
        } else if (status.state === LIFECYCLE_STATES.STOPPED) {
          if (manualStopFlags.broker === true || brokerManualEpoch !== epochAtStart) {
            const latest = await supervisor.getStatus();
            brokerOutcome = {
              ok: true,
              action: 'skipped_manual_stop',
              state: latest.state,
              ownership: latest.ownership,
              error: null,
              code: null,
            };
          } else {
            const startRes = await supervisor.startBrokerProcess({ confirm: true });
            if (startRes && startRes.ok === true) {
              const latest = startRes.status || (await supervisor.getStatus());
              brokerOutcome = {
                ok: true,
                action: 'started',
                state: latest.state,
                ownership: latest.ownership,
                error: null,
                code: null,
              };
            } else {
              const errMsg = redactString((startRes && startRes.error) || 'Broker Auto-start failed.');
              const errCode = (startRes && startRes.code) || 'BROKER_AUTOSTART_FAILED';
              const latest = (startRes && startRes.status) || (await supervisor.getStatus());
              brokerOutcome = {
                ok: false,
                statusCode: (startRes && startRes.statusCode) || 409,
                action: 'start_failed',
                state: latest.state,
                ownership: latest.ownership,
                code: errCode,
                error: errMsg,
              };
            }
          }
        } else {
          const errCode = (status.lastError && status.lastError.code) || status.state;
          const errMsg = redactString(
            (status.lastError && status.lastError.message) ||
            status.recoveryGuidance ||
            `Broker is in unsafe state ${status.state}; manual recovery required.`
          );
          brokerOutcome = {
            ok: false,
            statusCode: 409,
            action: 'blocked_unsafe_state',
            state: status.state,
            ownership: status.ownership,
            code: errCode,
            error: errMsg,
          };
        }
      }
    } catch (err) {
      brokerOutcome = {
        ok: false,
        statusCode: 500,
        action: 'autostart_exception',
        state: LIFECYCLE_STATES.ERROR,
        ownership: 'NONE',
        code: (err && err.code) || 'INSPECTION_FAILED',
        error: redactString(err && err.message ? err.message : 'Auto-start failed unexpectedly.'),
      };
    }

    // Dependent MCP & Extension Host readiness probes (GOV-P2-4.3).
    if (bridgeProbes) {
      const postBrokerStatus = await supervisor.getStatus().catch(() => null);
      if (isBrokerHealthyStatus(postBrokerStatus)) {
        if (!manualStopFlags.mcp) {
          await probeMcp({ clearPause: false });
        }
        if (!manualStopFlags.extension) {
          await probeExtension({ clearPause: false });
        }
      } else {
        if (!manualStopFlags.mcp) {
          mcpStatus.state = 'DEGRADED';
          mcpStatus.healthVerified = false;
          mcpStatus.lastError = { code: 'BROKER_UNAVAILABLE', message: 'Broker is unavailable; MCP probe halted fail-closed.' };
        }
        if (!manualStopFlags.extension) {
          extensionStatus.state = 'DEGRADED';
          extensionStatus.healthVerified = false;
          extensionStatus.lastError = { code: 'BROKER_UNAVAILABLE', message: 'Broker is unavailable; Extension Host probe halted fail-closed.' };
        }
      }
    }

    const componentsPayload = await getComponentsStatus();
    const result = {
      ok: Boolean(brokerOutcome && brokerOutcome.ok),
      statusCode: brokerOutcome && brokerOutcome.ok ? 200 : (brokerOutcome.statusCode || 409),
      checkedAt: componentsPayload.checkedAt,
      broker: brokerOutcome,
      manualStopFlags: componentsPayload.manualStopFlags,
      components: componentsPayload.components,
    };
    lastAutostartResult = result;
    return result;
  }

  function runAutostart() {
    if (autostartInFlight) {
      return autostartInFlight;
    }
    autostartInFlight = executeAutostart().finally(() => {
      autostartInFlight = null;
    });
    return autostartInFlight;
  }

  async function runBrokerAction(action, fn) {
    if (action === 'stop') {
      brokerManualEpoch += 1;
    }
    const result = await fn();
    if (result && result.ok === true) {
      if (action === 'stop') {
        manualStopFlags.broker = true;
        brokerManualEpoch += 1;
      } else if (action === 'start' || action === 'restart') {
        manualStopFlags.broker = false;
      }
    }
    return result;
  }

  async function waitForIdle() {
    for (const p of [autostartInFlight, mcpProbeInFlight, extensionProbeInFlight, petPolicyInFlight, extensionPolicyInFlight]) {
      if (p) {
        try { await p; } catch {}
      }
    }
  }

  return {
    getManualStopFlags,
    getPetPolicySnapshot,
    getExtensionPolicySnapshot,
    setPetEnabled,
    setExtensionEnabled,
    getComponentsStatus,
    runAutostart,
    runBrokerAction,
    probeMcp,
    pauseMcpMonitoring,
    probeExtension,
    pauseExtensionMonitoring,
    waitForIdle,
  };
}

module.exports = { createAutostartCoordinator };

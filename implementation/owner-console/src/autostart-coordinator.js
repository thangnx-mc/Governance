// Auto-start All Coordinator & Session manualStopFlags (GOV-P2-4.2).
// Reuses the single approved createBrokerSupervisor() instance without duplicating supervision.
// Session manualStopFlags live strictly in Owner Console server memory and reset on a fresh server process.

const { LIFECYCLE_STATES } = require('./broker-supervisor');
const { redactString } = require('./sanitize');

function createAutostartCoordinator(options = {}) {
  const supervisor = options.supervisor;
  if (!supervisor || typeof supervisor.getStatus !== 'function') {
    throw new Error('createAutostartCoordinator requires a valid brokerSupervisor instance.');
  }

  // Session-only manual stop flags (never persisted to disk, DPAPI, Registry, env, or Broker state).
  const manualStopFlags = {
    broker: false,
    mcp: false,
    extension: false,
  };

  let brokerManualEpoch = 0;
  let autostartInFlight = null;
  let lastAutostartResult = null;

  function getManualStopFlags() {
    return { ...manualStopFlags };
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

  function formatDeferredMcpComponent() {
    return {
      state: 'UNKNOWN',
      ownership: 'EXTERNAL_CLIENT_MANAGED',
      manuallyStoppedInSession: manualStopFlags.mcp,
      healthVerified: false,
      lastOperation: null,
      lastError: null,
      note: 'MCP readiness probes are deferred to GOV-P2-4.3; Antigravity Desktop MCP client lifecycle is externally owned.',
      capabilities: {
        canStart: false,
        canStop: false,
        canRestart: false,
      },
    };
  }

  function formatDeferredExtensionComponent() {
    return {
      state: 'UNKNOWN',
      ownership: 'BROWSER_MANAGED',
      manuallyStoppedInSession: manualStopFlags.extension,
      healthVerified: false,
      lastOperation: null,
      lastError: null,
      note: 'Extension Host readiness probes are deferred to GOV-P2-4.3; Edge Extension lifecycle is browser-managed.',
      capabilities: {
        canStart: false,
        canStop: false,
        canRestart: false,
      },
    };
  }

  async function getComponentsStatus() {
    let brokerStatus;
    try {
      brokerStatus = await supervisor.getStatus();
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

    return {
      checkedAt: new Date().toISOString(),
      manualStopFlags: getManualStopFlags(),
      autostartInFlight: Boolean(autostartInFlight),
      lastAutostart: lastAutostartResult,
      components: {
        broker: formatBrokerComponent(brokerStatus),
        mcp: formatDeferredMcpComponent(),
        extension: formatDeferredExtensionComponent(),
      },
    };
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
          // Re-check manualStopFlags & epoch immediately before spawning so a concurrent manual Stop wins.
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
              const errMsg = redactString(
                (startRes && startRes.error) || 'Broker Auto-start failed.'
              );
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
          // Unsafe or error state: STALE_LOCK_DETECTED, PORT_CONFLICT, CREDENTIAL_ERROR, ERROR.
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
      // Increment epoch before awaiting stop so any concurrent in-flight autostart cannot spawn afterward.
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
    if (autostartInFlight) {
      try { await autostartInFlight; } catch {}
    }
  }

  return {
    getManualStopFlags,
    getComponentsStatus,
    runAutostart,
    runBrokerAction,
    waitForIdle,
  };
}

module.exports = { createAutostartCoordinator };

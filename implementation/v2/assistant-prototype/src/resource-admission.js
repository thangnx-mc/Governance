'use strict';

const { METRIC_STATUS, DEFAULT_MAX_AGE_MS, isMetricFresh } = require('./resource-telemetry');

const HEALTH_DECISIONS = Object.freeze({
  HEALTHY: 'HEALTHY',
  WARNING: 'WARNING',
  RESOURCE_BLOCKED: 'RESOURCE_BLOCKED',
});

const ADMISSION_OUTCOMES = Object.freeze({
  ADMITTED: 'ADMITTED',
  DENIED: 'DENIED',
});

const PROFILES = Object.freeze({
  GPU_Q4: 'GPU_Q4',
  GPU_Q8: 'GPU_Q8',
  CPU_Q4: 'CPU_Q4',
  CPU_Q8: 'CPU_Q8',
});

// Provisional [ESTIMATE] engineering thresholds from approved GOV-P2-3-PROTOTYPE-PLAN (R1).
// Not empirically calibrated guarantees.
const PROVISIONAL_THRESHOLDS = Object.freeze({
  [PROFILES.GPU_Q4]: Object.freeze({
    mode: 'GPU',
    cpuFallbackProfile: PROFILES.CPU_Q4,
    vramMinMiB: 2000,
    vramHealthyMiB: 2400,
    physRamMinMiB: 1800,
    physRamHealthyMiB: 2400,
    commitMinMiB: 2000,
    commitHealthyMiB: 2500,
  }),
  [PROFILES.GPU_Q8]: Object.freeze({
    mode: 'GPU',
    cpuFallbackProfile: PROFILES.CPU_Q8,
    vramMinMiB: 2600,
    vramHealthyMiB: 2900,
    physRamMinMiB: 1800,
    physRamHealthyMiB: 2400,
    commitMinMiB: 2000,
    commitHealthyMiB: 2500,
  }),
  [PROFILES.CPU_Q4]: Object.freeze({
    mode: 'CPU',
    cpuFallbackProfile: null,
    vramMinMiB: null,
    vramHealthyMiB: null,
    physRamMinMiB: 3200,
    physRamHealthyMiB: 3600,
    commitMinMiB: 3200,
    commitHealthyMiB: 3600,
  }),
  [PROFILES.CPU_Q8]: Object.freeze({
    mode: 'CPU',
    cpuFallbackProfile: null,
    vramMinMiB: null,
    vramHealthyMiB: null,
    physRamMinMiB: 4000,
    physRamHealthyMiB: 4400,
    commitMinMiB: 4000,
    commitHealthyMiB: 4400,
  }),
});

const HYSTERESIS_DEFAULTS = Object.freeze({
  ramCommitRecoveryBufferMiB: 300,
  vramRecoveryBufferMiB: 250,
  requiredRecoveryPolls: 2,
  recoveryPollIntervalMs: 5000,
  cooldownMs: 15000,
});

function isValidObservedMetric(metric, nowMs, maxAgeMs) {
  if (!metric || typeof metric !== 'object') {
    return { ok: false, reason: 'MISSING' };
  }
  if (metric.status !== METRIC_STATUS.OBSERVED) {
    return { ok: false, reason: metric.status || 'UNKNOWN', errorCode: metric.errorCode || null };
  }
  if (typeof metric.value !== 'number' || !Number.isFinite(metric.value) || metric.value < 0) {
    return { ok: false, reason: 'INVALID_VALUE' };
  }
  if (!isMetricFresh(metric, nowMs, maxAgeMs)) {
    return { ok: false, reason: 'STALE_TIMESTAMP' };
  }
  return { ok: true, value: metric.value };
}

function evaluateProfileSnapshot({
  snapshot,
  profile,
  nowMs,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  recoveryBuffers = null,
  allowApproximateWmiCommit = false,
}) {
  const spec = PROVISIONAL_THRESHOLDS[profile];
  if (!spec) {
    throw new Error(`Unsupported admission profile: ${profile}`);
  }

  const ramBuf = recoveryBuffers ? recoveryBuffers.ramCommitRecoveryBufferMiB : 0;
  const vramBuf = recoveryBuffers ? recoveryBuffers.vramRecoveryBufferMiB : 0;

  const failedConditions = [];
  const warningConditions = [];

  const physCheck = isValidObservedMetric(snapshot && snapshot.physicalAvailRam, nowMs, maxAgeMs);
  if (!physCheck.ok) {
    failedConditions.push(`physicalAvailRam:${physCheck.reason}`);
  } else {
    const minReq = spec.physRamMinMiB + ramBuf;
    if (physCheck.value < minReq) {
      failedConditions.push(
        `physicalAvailRam:${physCheck.value}<${minReq}MiB`
      );
    } else if (physCheck.value < spec.physRamHealthyMiB) {
      warningConditions.push(
        `physicalAvailRam:${physCheck.value}<${spec.physRamHealthyMiB}MiB_HEALTHY`
      );
    }
  }

  const commitCheck = isValidObservedMetric(snapshot && snapshot.commitHeadroom, nowMs, maxAgeMs);
  if (!commitCheck.ok) {
    failedConditions.push(`commitHeadroom:${commitCheck.reason}`);
  } else if (
    !allowApproximateWmiCommit &&
    snapshot.commitHeadroom &&
    snapshot.commitHeadroom.semantics === 'wmi_approximate_not_exact_getperformanceinfo'
  ) {
    failedConditions.push('commitHeadroom:APPROXIMATE_WMI_COMMIT_NOT_AUTHORITATIVE');
  } else {
    const minReq = spec.commitMinMiB + ramBuf;
    if (commitCheck.value < minReq) {
      failedConditions.push(
        `commitHeadroom:${commitCheck.value}<${minReq}MiB`
      );
    } else if (commitCheck.value < spec.commitHealthyMiB) {
      warningConditions.push(
        `commitHeadroom:${commitCheck.value}<${spec.commitHealthyMiB}MiB_HEALTHY`
      );
    }
  }

  let gpuVramUnavailable = false;
  if (spec.mode === 'GPU') {
    const vramCheck = isValidObservedMetric(snapshot && snapshot.dedicatedVramFree, nowMs, maxAgeMs);
    if (!vramCheck.ok) {
      gpuVramUnavailable = true;
      failedConditions.push(`dedicatedVramFree:${vramCheck.reason}`);
    } else {
      const minReq = spec.vramMinMiB + vramBuf;
      if (vramCheck.value < minReq) {
        failedConditions.push(
          `dedicatedVramFree:${vramCheck.value}<${minReq}MiB`
        );
      } else if (vramCheck.value < spec.vramHealthyMiB) {
        warningConditions.push(
          `dedicatedVramFree:${vramCheck.value}<${spec.vramHealthyMiB}MiB_HEALTHY`
        );
      }
    }
  }

  let decision = HEALTH_DECISIONS.HEALTHY;
  if (failedConditions.length > 0) {
    decision = HEALTH_DECISIONS.RESOURCE_BLOCKED;
  } else if (warningConditions.length > 0) {
    decision = HEALTH_DECISIONS.WARNING;
  }

  return {
    decision,
    profile,
    gpuVramUnavailable,
    failedConditions,
    warningConditions,
  };
}

function buildAdmissionReport({
  decision,
  profile,
  evaluatedAtUtc,
  snapshot,
  failedConditions,
  warningConditions,
  admitted,
  admissionPolicy,
  admissionReason,
  phase,
  fallbackFromProfile = null,
  hysteresis = null,
}) {
  return {
    decision,
    profile,
    evaluatedAtUtc,
    metrics: {
      physicalAvailRam: snapshot.physicalAvailRam,
      commitLimit: snapshot.commitLimit,
      commitTotal: snapshot.commitTotal,
      commitHeadroom: snapshot.commitHeadroom,
      pagefileStatus: snapshot.pagefileStatus,
      dedicatedVramFree: snapshot.dedicatedVramFree,
      sharedGpuMemory: snapshot.sharedGpuMemory,
      processMemory: snapshot.processMemory,
    },
    failedConditions,
    warningConditions,
    admitted,
    admissionOutcome: admitted ? ADMISSION_OUTCOMES.ADMITTED : ADMISSION_OUTCOMES.DENIED,
    admissionPolicy,
    admissionReason,
    thresholdStatus: 'PROVISIONAL_ESTIMATE',
    phase,
    fallbackFromProfile,
    hysteresis,
  };
}

function createResourceAdmissionController({
  telemetryProvider,
  nowMsFn = () => Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  allowOnWarning = true,
  allowCpuFallback = false,
  allowApproximateWmiCommit = false,
  hysteresisConfig = {},
} = {}) {
  if (typeof telemetryProvider !== 'function') {
    throw new Error('telemetryProvider function is required');
  }

  const hCfg = { ...HYSTERESIS_DEFAULTS, ...hysteresisConfig };
  const state = {
    blocked: false,
    blockedSinceMs: null,
    consecutiveRecoveryPolls: 0,
    lastRecoveryPollMs: null,
  };

  function resolveAdmissionPolicy(decision) {
    if (decision === HEALTH_DECISIONS.HEALTHY) {
      return { admitted: true, reason: 'HEALTHY_THRESHOLDS_SATISFIED' };
    }
    if (decision === HEALTH_DECISIONS.WARNING) {
      return allowOnWarning
        ? { admitted: true, reason: 'WARNING_ADMITTED_BY_POLICY' }
        : { admitted: false, reason: 'WARNING_DENIED_BY_POLICY' };
    }
    return { admitted: false, reason: 'HARD_MINIMUM_OR_METRIC_FAILED' };
  }

  function evaluate({ profile = PROFILES.GPU_Q4, phase = 'pre_start', trackedPids = [process.pid] } = {}) {
    const nowMs = nowMsFn();
    const evaluatedAtUtc = new Date(nowMs).toISOString();
    const snapshot = telemetryProvider({ trackedPids, nowMs });

    const recoveryBuffers = state.blocked ? hCfg : null;
    let evalResult = evaluateProfileSnapshot({
      snapshot,
      profile,
      nowMs,
      maxAgeMs,
      recoveryBuffers,
      allowApproximateWmiCommit,
    });
    let activeProfile = profile;
    let fallbackFromProfile = null;

    const spec = PROVISIONAL_THRESHOLDS[profile];
    if (
      evalResult.decision === HEALTH_DECISIONS.RESOURCE_BLOCKED &&
      evalResult.gpuVramUnavailable &&
      allowCpuFallback &&
      spec &&
      spec.cpuFallbackProfile
    ) {
      const cpuEval = evaluateProfileSnapshot({
        snapshot,
        profile: spec.cpuFallbackProfile,
        nowMs,
        maxAgeMs,
        recoveryBuffers,
        allowApproximateWmiCommit,
      });
      if (cpuEval.decision !== HEALTH_DECISIONS.RESOURCE_BLOCKED) {
        fallbackFromProfile = profile;
        activeProfile = spec.cpuFallbackProfile;
        evalResult = cpuEval;
        evalResult.warningConditions = [
          `GPU_VRAM_UNAVAILABLE_FALLBACK_TO_${activeProfile}`,
          ...evalResult.warningConditions,
        ];
      } else {
        evalResult.failedConditions = [
          ...evalResult.failedConditions,
          ...cpuEval.failedConditions.map((c) => `cpuFallback:${c}`),
        ];
      }
    }

    const policyOutcome = resolveAdmissionPolicy(evalResult.decision);

    if (evalResult.decision === HEALTH_DECISIONS.RESOURCE_BLOCKED || !policyOutcome.admitted) {
      if (!state.blocked) {
        state.blocked = true;
        state.blockedSinceMs = nowMs;
      }
      state.consecutiveRecoveryPolls = 0;
      state.lastRecoveryPollMs = null;

      return buildAdmissionReport({
        decision: evalResult.decision,
        profile: activeProfile,
        evaluatedAtUtc,
        snapshot,
        failedConditions: evalResult.failedConditions,
        warningConditions: evalResult.warningConditions,
        admitted: false,
        admissionPolicy: { allowOnWarning, allowCpuFallback },
        admissionReason: policyOutcome.reason,
        phase,
        fallbackFromProfile,
        hysteresis: {
          blocked: true,
          cooldownRemainingMs: hCfg.cooldownMs,
          consecutiveRecoveryPolls: 0,
          requiredRecoveryPolls: hCfg.requiredRecoveryPolls,
        },
      });
    }

    if (state.blocked) {
      const elapsedSinceBlock = nowMs - state.blockedSinceMs;
      if (elapsedSinceBlock < hCfg.cooldownMs) {
        const remaining = hCfg.cooldownMs - elapsedSinceBlock;
        return buildAdmissionReport({
          decision: evalResult.decision,
          profile: activeProfile,
          evaluatedAtUtc,
          snapshot,
          failedConditions: [`HYSTERESIS_COOLDOWN_ACTIVE:${remaining}ms`],
          warningConditions: evalResult.warningConditions,
          admitted: false,
          admissionPolicy: { allowOnWarning, allowCpuFallback },
          admissionReason: 'HYSTERESIS_COOLDOWN_ACTIVE',
          phase,
          fallbackFromProfile,
          hysteresis: {
            blocked: true,
            cooldownRemainingMs: remaining,
            consecutiveRecoveryPolls: 0,
            requiredRecoveryPolls: hCfg.requiredRecoveryPolls,
          },
        });
      }

      if (
        state.lastRecoveryPollMs === null ||
        nowMs - state.lastRecoveryPollMs >= hCfg.recoveryPollIntervalMs
      ) {
        state.consecutiveRecoveryPolls += 1;
        state.lastRecoveryPollMs = nowMs;
      }

      if (state.consecutiveRecoveryPolls < hCfg.requiredRecoveryPolls) {
        return buildAdmissionReport({
          decision: evalResult.decision,
          profile: activeProfile,
          evaluatedAtUtc,
          snapshot,
          failedConditions: [
            `HYSTERESIS_RECOVERY_POLLS:${state.consecutiveRecoveryPolls}/${hCfg.requiredRecoveryPolls}`,
          ],
          warningConditions: evalResult.warningConditions,
          admitted: false,
          admissionPolicy: { allowOnWarning, allowCpuFallback },
          admissionReason: 'HYSTERESIS_RECOVERY_PENDING',
          phase,
          fallbackFromProfile,
          hysteresis: {
            blocked: true,
            cooldownRemainingMs: 0,
            consecutiveRecoveryPolls: state.consecutiveRecoveryPolls,
            requiredRecoveryPolls: hCfg.requiredRecoveryPolls,
          },
        });
      }

      state.blocked = false;
      state.blockedSinceMs = null;
      state.consecutiveRecoveryPolls = 0;
      state.lastRecoveryPollMs = null;
    }

    return buildAdmissionReport({
      decision: evalResult.decision,
      profile: activeProfile,
      evaluatedAtUtc,
      snapshot,
      failedConditions: [],
      warningConditions: evalResult.warningConditions,
      admitted: true,
      admissionPolicy: { allowOnWarning, allowCpuFallback },
      admissionReason: policyOutcome.reason,
      phase,
      fallbackFromProfile,
      hysteresis: {
        blocked: false,
        cooldownRemainingMs: 0,
        consecutiveRecoveryPolls: 0,
        requiredRecoveryPolls: hCfg.requiredRecoveryPolls,
      },
    });
  }

  return {
    evaluatePreStart: (opts = {}) => evaluate({ ...opts, phase: 'pre_start' }),
    evaluateStartupRecheck: (opts = {}) => evaluate({ ...opts, phase: 'startup_recheck' }),
    evaluatePreWork: (opts = {}) => evaluate({ ...opts, phase: 'pre_work' }),
    getHysteresisState: () => ({ ...state }),
  };
}

function formatAdmissionReport(report) {
  const m = report.metrics;
  const fmt = (env) =>
    env && env.status === METRIC_STATUS.OBSERVED ? `${env.value} ${env.unit} [${env.source}]` : `${env ? env.status : 'UNKNOWN'} (${env ? env.errorCode : 'MISSING'})`;
  const lines = [
    `Decision: ${report.decision} | Outcome: ${report.admissionOutcome} (${report.admissionReason}) | Profile: ${report.profile}`,
    `Physical RAM Available: ${fmt(m.physicalAvailRam)}`,
    `Commit Limit: ${fmt(m.commitLimit)} | Commit Total: ${fmt(m.commitTotal)} | Commit Headroom: ${fmt(m.commitHeadroom)}`,
    `Pagefile (Diagnostic Only): ${fmt(m.pagefileStatus)}`,
    `Dedicated VRAM Free: ${fmt(m.dedicatedVramFree)}`,
    `Shared GPU Memory (Diagnostic Only): ${fmt(m.sharedGpuMemory)}`,
  ];
  if (m.processMemory && Array.isArray(m.processMemory.processes)) {
    for (const p of m.processMemory.processes) {
      lines.push(
        `Process PID ${p.pid} (${p.processName || 'unknown'}): WorkingSet=${p.workingSetMiB ?? 'UNKNOWN'} MiB, PrivateBytes=${p.privateBytesMiB ?? 'UNKNOWN'} MiB`
      );
    }
  }
  return lines.join('\n');
}

module.exports = {
  HEALTH_DECISIONS,
  ADMISSION_OUTCOMES,
  PROFILES,
  PROVISIONAL_THRESHOLDS,
  HYSTERESIS_DEFAULTS,
  evaluateProfileSnapshot,
  createResourceAdmissionController,
  formatAdmissionReport,
};

(function () {
  const VIEW_TITLES = {
    dashboard: 'Dashboard',
    connections: 'Connections',
    tasks: 'Task Monitor',
    events: 'Event Timeline',
    diagnostics: 'Diagnostics',
  };

  let activeView = 'dashboard';
  let latestDiagnostics = null;
  let csrfToken = null;
  let refreshSeq = 0;
  let hasQuit = false;
  let transientPollTimer = null;
  const inFlightOps = {
    broker: false,
    mcp: false,
    extension: false,
    autostart: false,
    quit: false,
  };
  let lastDashboardSnapshot = null;

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) {
      if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else if (child) node.appendChild(child);
    }
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function badge(label) {
    const s = String(label || 'UNKNOWN');
    let cls = 'badge badge-unk';
    if (/^(VERIFIED_OK|PASS|HEALTHY|REACHABLE_LISTENER|ACTIVE|OBSERVED|committed|true|RUNNING_SUPERVISED|PROVISIONED|REGISTERED|READY|REGISTERED_VALID)$/i.test(s)) cls = 'badge badge-ok';
    else if (/^(PAUSED|PAUSED_IN_SESSION|STALE|OFFLINE|EXPIRATION_PENDING|NONE_REGISTERED|HALTED|ATTACHED_EXTERNAL|STARTING|STOPPING|RESTARTING|PROBING|DEGRADED|STALE_LOCK_DETECTED|NOT_REGISTERED)$/i.test(s)) cls = 'badge badge-warn';
    else if (/^(FAIL|UNREACHABLE|ERROR|AUTH_OR_PROTOCOL_ERROR|AUTH_ERROR|failure_or_halt|false|PORT_CONFLICT|CREDENTIAL_ERROR|CREDENTIAL_NOT_PROVISIONED|CREDENTIAL_CORRUPT|CREDENTIAL_ACL_INVALID|MANIFEST_MISSING|MANIFEST_INVALID|LAUNCHER_MISSING|EXTENSION_ID_MISMATCH|HOST_NAME_MISMATCH)$/i.test(s)) cls = 'badge badge-err';
    return el('span', { className: cls, text: s });
  }

  function clearTransientPoll() {
    if (transientPollTimer !== null) {
      clearTimeout(transientPollTimer);
      transientPollTimer = null;
    }
  }

  function scheduleTransientPoll(componentsData) {
    clearTransientPoll();
    if (hasQuit || activeView !== 'dashboard' || !componentsData) return;
    const comps = componentsData.components || {};
    const brokerSt = comps.broker && comps.broker.state;
    const mcpSt = comps.mcp && comps.mcp.state;
    const extSt = comps.extension && comps.extension.state;
    const isTransient = Boolean(
      componentsData.autostartInFlight ||
      brokerSt === 'STARTING' || brokerSt === 'STOPPING' || brokerSt === 'RESTARTING' ||
      mcpSt === 'PROBING' || extSt === 'PROBING'
    );
    if (isTransient) {
      transientPollTimer = setTimeout(() => {
        transientPollTimer = null;
        if (!hasQuit && activeView === 'dashboard') {
          refreshActiveView().catch(() => {});
        }
      }, 1500);
    }
  }

  function setBanner(msg, isError) {
    const banner = document.getElementById('global-banner');
    if (!msg) {
      banner.className = 'banner hidden';
      banner.textContent = '';
      return;
    }
    banner.className = isError ? 'banner error' : 'banner';
    banner.textContent = msg;
  }

  function setAuthenticatedUi(isAuthed) {
    const authPanel = document.getElementById('auth-panel');
    const quitScreen = document.getElementById('quit-screen');
    const mainViews = document.getElementById('main-views');
    const logoutBtn = document.getElementById('logout-btn');
    const quitBtn = document.getElementById('quit-governance-btn');
    const refreshBtn = document.getElementById('refresh-btn');
    if (hasQuit) {
      clearTransientPoll();
      if (authPanel) authPanel.classList.add('hidden');
      if (mainViews) mainViews.classList.add('hidden');
      if (logoutBtn) logoutBtn.classList.add('hidden');
      if (quitBtn) quitBtn.classList.add('hidden');
      if (refreshBtn) refreshBtn.disabled = true;
      if (quitScreen) quitScreen.classList.remove('hidden');
      return;
    }
    if (quitScreen) quitScreen.classList.add('hidden');
    if (authPanel) authPanel.classList.toggle('hidden', isAuthed);
    if (mainViews) mainViews.classList.toggle('hidden', !isAuthed);
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !isAuthed);
    if (quitBtn) quitBtn.classList.toggle('hidden', !isAuthed);
    if (refreshBtn) refreshBtn.disabled = !isAuthed;
    if (!isAuthed) clearTransientPoll();
  }

  async function apiGet(path) {
    const res = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
    if (res.status === 401) {
      csrfToken = null;
      setAuthenticatedUi(false);
      throw new Error('Authentication required.');
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, bodyObj) {
    const headers = { 'content-type': 'application/json' };
    if (csrfToken) headers['x-governance-csrf'] = csrfToken;
    const res = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(bodyObj || {}),
    });
    if (res.status === 401 && path !== '/api/auth/bootstrap') {
      csrfToken = null;
      setAuthenticatedUi(false);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  function rerenderLastDashboardIfActive() {
    if (activeView === 'dashboard' && lastDashboardSnapshot && !hasQuit) {
      const s = lastDashboardSnapshot;
      renderDashboard(s.overview, s.broker, s.cred, s.edge, s.componentsData);
    }
  }

  async function runGuardedOp(opKey, fn) {
    if (hasQuit || inFlightOps[opKey] || inFlightOps.quit) return;
    if (opKey !== 'autostart' && inFlightOps.autostart) return;
    if (opKey === 'autostart' && (inFlightOps.broker || inFlightOps.mcp || inFlightOps.extension)) return;
    inFlightOps[opKey] = true;
    rerenderLastDashboardIfActive();
    try {
      await fn();
    } finally {
      inFlightOps[opKey] = false;
      if (!hasQuit) {
        rerenderLastDashboardIfActive();
      }
    }
  }

  async function runLifecycleAction(path, bodyObj, confirmMsg) {
    if (confirmMsg && typeof window.confirm === 'function' && !window.confirm(confirmMsg)) {
      return;
    }
    await runGuardedOp('broker', async () => {
      try {
        setBanner(null, false);
        const res = await apiPost(path, bodyObj || {});
        if (res && res.usedFallbackTermination) {
          setBanner('Broker stopped via Owner-confirmed fallback PID termination after graceful shutdown timeout.', false);
        }
        await refreshActiveView();
      } catch (err) {
        setBanner(`Lifecycle action failed: ${err.message}`, true);
        await refreshActiveView().catch(() => {});
      }
    });
  }

  async function runComponentAction(opKey, path, bodyObj, confirmMsg, actionLabel) {
    if (confirmMsg && typeof window.confirm === 'function' && !window.confirm(confirmMsg)) {
      return;
    }
    await runGuardedOp(opKey, async () => {
      try {
        setBanner(null, false);
        await apiPost(path, bodyObj || {});
        await refreshActiveView();
      } catch (err) {
        setBanner(`${actionLabel} failed: ${err.message}`, true);
        await refreshActiveView().catch(() => {});
      }
    });
  }

  function renderBrokerLifecycleCard(status, brokerComp, manualStopFlags) {
    const compState = (status && status.state) || (brokerComp && brokerComp.state) || 'UNKNOWN';
    const panel = el('div', { className: 'panel', id: 'broker-lifecycle-card' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Governance Broker' }),
        badge(compState),
      ]),
    ]);
    if (!status && !brokerComp) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Broker lifecycle status unavailable.' }));
      return panel;
    }

    const st = compState;
    const isSupervised = st === 'RUNNING_SUPERVISED';
    const isExternal = st === 'ATTACHED_EXTERNAL';
    const isStopped = st === 'STOPPED' || st === 'ERROR' || st === 'CREDENTIAL_ERROR';
    const isStaleLock = st === 'STALE_LOCK_DETECTED';
    const isExternalOrConflict = isExternal || st === 'PORT_CONFLICT';
    const canForceTimeout = Boolean(status && status.lastError && status.lastError.code === 'GRACEFUL_SHUTDOWN_TIMEOUT');
    const brokerBusy = Boolean(inFlightOps.broker || inFlightOps.autostart || inFlightOps.quit);
    const ownership = (status && status.ownership) || (brokerComp && brokerComp.ownership) || 'NONE';
    const pid = (status && status.pid) ?? (brokerComp && brokerComp.pid) ?? null;
    const port = (status && status.port) ?? (brokerComp && brokerComp.port) ?? 5761;
    const healthObj = status && status.health ? status.health : null;
    const healthLabel = healthObj
      ? (healthObj.paused ? 'PAUSED' : 'VERIFIED_OK')
      : (brokerComp && brokerComp.healthVerified ? 'VERIFIED_OK' : 'UNREACHABLE');
    const lastOp = (status && status.lastOperation) || (brokerComp && brokerComp.lastOperation) || null;
    const manualStopped = Boolean(
      (manualStopFlags && manualStopFlags.broker) ||
      (brokerComp && brokerComp.manuallyStoppedInSession)
    );

    const kv = el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Lifecycle State' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership' }),
        badge(ownership),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'PID / Port' }),
        el('div', { className: 'mono', text: `${pid ?? '—'} @ ${(status && status.host) || '127.0.0.1'}:${port}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Authenticated Health' }),
        badge(healthLabel),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Session Auto-start' }),
        badge(manualStopped ? 'PAUSED_IN_SESSION' : 'ACTIVE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Queue / Tasks' }),
        el('div', { className: 'mono', text: healthObj ? `paused=${healthObj.paused}, tasks=${healthObj.taskCount}` : '—' }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Operation' }),
        el('div', { className: 'mono', text: lastOp ? `${lastOp.action} (${lastOp.status})` : 'NONE' }),
      ]),
    ]);
    panel.appendChild(kv);

    if (status && status.processIdentity) {
      panel.appendChild(el('p', {
        className: 'mono muted',
        text: `Verified Process: PID ${status.processIdentity.pid} | SID ${status.processIdentity.ownerSid || 'UNKNOWN'} | StateDir ${status.processIdentity.stateDir}`,
      }));
    }

    const staleLock = (status && status.staleLock) || (brokerComp && brokerComp.staleLock) || null;
    if (staleLock) {
      panel.appendChild(el('p', {
        className: 'mono',
        text: `Stale Lock: PID=${staleLock.pid ?? 'unknown'}, startedAt=${staleLock.startedAt || 'unknown'}, pidAlive=${staleLock.pidAlive}, pidReused=${staleLock.pidReused}`,
      }));
    }

    const startBtn = el('button', { className: 'btn', id: 'btn-broker-start', type: 'button', text: inFlightOps.broker ? 'Working...' : 'Start Broker' });
    startBtn.disabled = brokerBusy || !isStopped;
    startBtn.addEventListener('click', () => runLifecycleAction('/api/broker/start', { confirm: true }));

    const stopBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-stop', type: 'button', text: 'Stop Broker' });
    stopBtn.disabled = brokerBusy || !isSupervised;
    stopBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/stop',
      { confirm: true },
      `Stop supervised Governance Broker (PID ${pid}) gracefully?`
    ));

    const restartBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-restart', type: 'button', text: 'Restart Broker' });
    restartBtn.disabled = brokerBusy || !isSupervised;
    restartBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/restart',
      { confirm: true },
      `Restart supervised Governance Broker (PID ${pid})?`
    ));

    const adoptBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-adopt', type: 'button', text: 'Adopt / Inspect External' });
    adoptBtn.disabled = brokerBusy || !isExternalOrConflict;
    adoptBtn.addEventListener('click', () => runLifecycleAction('/api/broker/adopt', {}));

    const recoverBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-recover-lock', type: 'button', text: 'Recover Stale Lock' });
    recoverBtn.disabled = brokerBusy || !isStaleLock;
    recoverBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/recover-stale-lock',
      { confirm: true },
      `Archive and remove stale .broker.lock (PID ${staleLock ? staleLock.pid : 'unknown'})?`
    ));

    const btnRow = el('div', { className: 'btn-row' }, [startBtn, stopBtn, restartBtn, adoptBtn, recoverBtn]);

    if (isExternal) {
      const extStopBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-stop-external', type: 'button', text: 'Explicit External Stop...' });
      extStopBtn.disabled = brokerBusy;
      extStopBtn.addEventListener('click', () => runLifecycleAction(
        '/api/broker/stop',
        { confirm: true, allowExternalStop: true },
        `WARNING: Broker PID ${pid} is externally owned (${(status && status.stateDir) || 'external'}). Re-verify identity and send graceful shutdown?`
      ));
      btnRow.appendChild(extStopBtn);
    }

    if (canForceTimeout) {
      const forceBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-force-stop', type: 'button', text: 'Force Stop After Timeout...' });
      forceBtn.disabled = brokerBusy;
      forceBtn.addEventListener('click', () => runLifecycleAction(
        '/api/broker/stop',
        { confirm: true, allowExternalStop: isExternal, forceAfterTimeout: true },
        `Graceful shutdown timed out for PID ${pid}. Re-verify process identity and terminate PID?`
      ));
      btnRow.appendChild(forceBtn);
    }

    panel.appendChild(btnRow);

    const lastError = (status && status.lastError) || (brokerComp && brokerComp.lastError) || null;
    const recoveryGuidance = (status && status.recoveryGuidance) || (brokerComp && brokerComp.recoveryGuidance) || null;
    if (lastError || recoveryGuidance) {
      const errText = lastError ? `${lastError.code}: ${lastError.message}` : '';
      const recText = recoveryGuidance ? `Recovery: ${recoveryGuidance}` : '';
      panel.appendChild(el('div', {
        className: 'recovery-box',
        text: [errText, recText].filter(Boolean).join(' — '),
      }));
    }

    return panel;
  }

  function renderMcpBridgeCard(mcp, manualStopFlags) {
    const st = (mcp && mcp.state) || 'UNKNOWN';
    const paused = Boolean((mcp && mcp.monitoringPaused) || (manualStopFlags && manualStopFlags.mcp));
    const probing = st === 'PROBING' || inFlightOps.mcp;
    const busy = Boolean(probing || inFlightOps.autostart || inFlightOps.quit);

    const panel = el('div', { className: 'panel', id: 'mcp-bridge-card' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'MCP Bridge (broker-mcp.js)' }),
        badge(st),
      ]),
    ]);

    if (!mcp) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'MCP bridge status unavailable.' }));
      return panel;
    }

    const clientStatusText = mcp.externalClientConnected === true
      ? 'VERIFIED_OK'
      : 'UNKNOWN';

    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Probe State' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Monitoring' }),
        badge(paused ? 'PAUSED_IN_SESSION' : 'ACTIVE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Antigravity Desktop Connection' }),
        badge(clientStatusText),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership (Client / Probe)' }),
        el('div', { className: 'mono', text: `${mcp.ownership || 'EXTERNAL_CLIENT_MANAGED'} / ${mcp.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Probed' }),
        el('div', { className: 'mono', text: mcp.lastProbedAt || 'NONE' }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Operation' }),
        el('div', { className: 'mono', text: mcp.lastOperation ? `${mcp.lastOperation.action} (${mcp.lastOperation.status})` : 'NONE' }),
      ]),
    ]));

    if (mcp.details) {
      const d = mcp.details;
      panel.appendChild(el('p', {
        className: 'mono muted',
        text: `Last Probe Result: tools=${Array.isArray(d.toolNames) ? d.toolNames.length : (d.toolsCount ?? '—')}, broker_task_state=${Boolean(d.brokerTaskStateOk)}`,
      }));
    }

    const probeBtn = el('button', {
      className: 'btn',
      id: paused ? 'btn-mcp-resume' : 'btn-mcp-probe',
      type: 'button',
      text: probing ? 'Probing...' : (paused ? 'Resume Monitoring' : 'Probe MCP'),
    });
    probeBtn.disabled = busy;
    probeBtn.addEventListener('click', () => runComponentAction('mcp', '/api/mcp/probe', {}, null, 'MCP probe'));

    const btnRow = el('div', { className: 'btn-row' }, [probeBtn]);

    if (!paused) {
      const pauseBtn = el('button', {
        className: 'btn btn-secondary',
        id: 'btn-mcp-pause',
        type: 'button',
        text: 'Pause Monitoring',
      });
      pauseBtn.disabled = busy;
      pauseBtn.addEventListener('click', () => runComponentAction(
        'mcp',
        '/api/mcp/stop',
        { confirm: true },
        'Pause MCP readiness monitoring for this Governance session? This stops automatic MCP probes only and does NOT stop Antigravity Desktop.',
        'Pause MCP monitoring'
      ));
      btnRow.appendChild(pauseBtn);
    }

    panel.appendChild(btnRow);

    if (mcp.lastError) {
      panel.appendChild(el('div', {
        className: 'recovery-box',
        text: `${mcp.lastError.code || 'ERROR'}: ${mcp.lastError.message || 'MCP bridge probe failed.'}`,
      }));
    }

    panel.appendChild(el('div', {
      className: 'boundary-note',
      text: mcp.note || 'A READY probe verifies broker-mcp.js + worker DPAPI + Broker connectivity only. Governance cannot start, stop, or verify live Antigravity Desktop MCP attachment.',
    }));

    return panel;
  }

  function renderExtensionBridgeCard(ext, edgeStatus, manualStopFlags) {
    const st = (ext && ext.state) || 'UNKNOWN';
    const paused = Boolean((ext && ext.monitoringPaused) || (manualStopFlags && manualStopFlags.extension));
    const probing = st === 'PROBING' || inFlightOps.extension;
    const busy = Boolean(probing || inFlightOps.autostart || inFlightOps.quit);

    const panel = el('div', { className: 'panel', id: 'extension-bridge-card' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Extension Bridge (Native Messaging Host)' }),
        badge(st),
      ]),
    ]);

    if (!ext) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Extension bridge status unavailable.' }));
      return panel;
    }

    const nmStatus = (edgeStatus && edgeStatus.status) ||
      (ext.details && ext.details.registryStatus) ||
      'UNKNOWN';
    const extConnectedText = ext.extensionConnected === true
      ? 'VERIFIED_OK'
      : 'UNKNOWN';

    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Probe State' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Edge NM Registration' }),
        badge(nmStatus),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Monitoring' }),
        badge(paused ? 'PAUSED_IN_SESSION' : 'ACTIVE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Edge Extension Connection' }),
        badge(extConnectedText),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership (Ext / Probe)' }),
        el('div', { className: 'mono', text: `${ext.ownership || 'BROWSER_MANAGED'} / ${ext.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Probed' }),
        el('div', { className: 'mono', text: ext.lastProbedAt || 'NONE' }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Operation' }),
        el('div', { className: 'mono', text: ext.lastOperation ? `${ext.lastOperation.action} (${ext.lastOperation.status})` : 'NONE' }),
      ]),
    ]));

    if (ext.details) {
      const d = ext.details;
      panel.appendChild(el('p', {
        className: 'mono muted',
        text: `Last Host Probe: hostOk=${Boolean(d.hostOk)}, brokerOk=${Boolean(d.brokerOk)}, reg=${d.registryStatus || nmStatus}`,
      }));
    }

    const probeBtn = el('button', {
      className: 'btn',
      id: paused ? 'btn-extension-resume' : 'btn-extension-probe',
      type: 'button',
      text: probing ? 'Probing...' : (paused ? 'Resume Monitoring' : 'Probe Extension Host'),
    });
    probeBtn.disabled = busy;
    probeBtn.addEventListener('click', () => runComponentAction('extension', '/api/extension/probe', {}, null, 'Extension probe'));

    const btnRow = el('div', { className: 'btn-row' }, [probeBtn]);

    if (!paused) {
      const pauseBtn = el('button', {
        className: 'btn btn-secondary',
        id: 'btn-extension-pause',
        type: 'button',
        text: 'Pause Monitoring',
      });
      pauseBtn.disabled = busy;
      pauseBtn.addEventListener('click', () => runComponentAction(
        'extension',
        '/api/extension/stop',
        { confirm: true },
        'Pause Extension Host readiness monitoring for this Governance session? This stops automatic Host probes only and does NOT disable the Edge Extension.',
        'Pause Extension monitoring'
      ));
      btnRow.appendChild(pauseBtn);
    }

    panel.appendChild(btnRow);

    if (ext.lastError) {
      panel.appendChild(el('div', {
        className: 'recovery-box',
        text: `${ext.lastError.code || 'ERROR'}: ${ext.lastError.message || 'Extension Host probe failed.'}`,
      }));
    }

    panel.appendChild(el('div', {
      className: 'boundary-note',
      text: ext.note || 'A READY probe verifies Edge HKCU Native Messaging registration + host.js + pet DPAPI + Broker health only. Governance cannot enable/disable the Edge Extension or force connectNative.',
    }));

    return panel;
  }

  function renderOperationalControlsBar(componentsData) {
    const anyBusy = Boolean(
      inFlightOps.autostart || inFlightOps.broker || inFlightOps.mcp || inFlightOps.extension || inFlightOps.quit
    );
    const autoBtn = el('button', {
      className: 'btn btn-secondary',
      id: 'btn-run-autostart',
      type: 'button',
      text: inFlightOps.autostart ? 'Running Auto-start All...' : 'Run Auto-start All',
    });
    autoBtn.disabled = anyBusy;
    autoBtn.addEventListener('click', () => runComponentAction('autostart', '/api/lifecycle/autostart', {}, null, 'Auto-start All'));

    const summaryText = componentsData && componentsData.lastAutostart
      ? `Last Auto-start: ${componentsData.lastAutostart.ok ? 'OK' : 'DEGRADED'} @ ${componentsData.lastAutostart.completedAt || componentsData.checkedAt || '—'}`
      : 'Session controls respect manualStopFlags until Governance restarts.';

    return el('div', { className: 'panel status-strip', id: 'operational-controls-bar' }, [
      el('div', {}, [
        el('strong', { text: 'Session Operational Control' }),
        el('div', { className: 'mono muted', text: summaryText }),
      ]),
      el('div', { className: 'btn-row', style: 'margin-top:0' }, [autoBtn]),
    ]);
  }

  function renderCredentialsCard(credStatus) {
    const panel = el('div', { className: 'panel', id: 'credentials-status-card' }, [
      el('h2', { text: 'DPAPI Credential Store Status' }),
    ]);
    if (!credStatus || !credStatus.roles) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Credential metadata unavailable.' }));
      return panel;
    }
    const rows = ['owner', 'worker', 'pet'].map((role) => {
      const r = credStatus.roles[role] || {};
      return el('tr', {}, [
        el('td', { className: 'mono', text: role }),
        el('td', {}, [badge(r.status || 'UNKNOWN')]),
        el('td', { className: 'mono', text: r.keyId || '—' }),
        el('td', { className: 'mono', text: r.createdAt || '—' }),
        el('td', {}, [badge(String(Boolean(r.aclOk)))]),
      ]);
    });
    panel.appendChild(el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Role' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'keyId' }),
          el('th', { text: 'createdAt' }),
          el('th', { text: 'ACL Healthy' }),
        ]),
      ]),
      el('tbody', {}, rows),
    ]));
    return panel;
  }

  function renderEdgeNativeMessagingCard(edgeStatus) {
    const panel = el('div', { className: 'panel', id: 'edge-nm-status-card' }, [
      el('h2', { text: 'Edge Native Messaging Status (Read-Only)' }),
    ]);
    if (!edgeStatus) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Edge Native Messaging status unavailable.' }));
      return panel;
    }
    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Overall Status' }),
        badge(edgeStatus.status || 'UNKNOWN'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'HKCU Registration' }),
        badge(edgeStatus.registryStatus || 'UNKNOWN'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Manifest Exists' }),
        badge(String(Boolean(edgeStatus.manifestExists))),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Launcher Exists' }),
        badge(String(Boolean(edgeStatus.launcherExists))),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Extension ID Consistent' }),
        badge(edgeStatus.extensionIdConsistent === null ? 'UNKNOWN' : String(Boolean(edgeStatus.extensionIdConsistent))),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Host Name' }),
        el('div', { className: 'mono', text: edgeStatus.manifestHostName || '—' }),
      ]),
    ]));
    panel.appendChild(el('p', {
      className: 'mono muted',
      text: `Allowed Extension IDs: ${(edgeStatus.allowedExtensionIds && edgeStatus.allowedExtensionIds.length > 0) ? edgeStatus.allowedExtensionIds.join(', ') : 'NONE'} | ${edgeStatus.detail || ''}`,
    }));
    return panel;
  }

  function renderDashboard(data, brokerStatus, credStatus, edgeStatus, componentsData) {
    lastDashboardSnapshot = {
      overview: data,
      broker: brokerStatus,
      cred: credStatus,
      edge: edgeStatus,
      componentsData,
    };
    const root = document.getElementById('view-dashboard');
    clear(root);

    document.getElementById('broker-target').textContent = (data && data.brokerTarget) || 'http://127.0.0.1:5761';
    document.getElementById('last-poll').textContent = `Checked ${(data && data.checkedAt) || (componentsData && componentsData.checkedAt) || 'now'}`;

    if (data && data.warnings && data.warnings.length > 0) {
      setBanner(data.warnings.join(' | '), !(data.brokerLayers && data.brokerLayers.requestSucceeded));
    } else if (!inFlightOps.broker && !inFlightOps.mcp && !inFlightOps.extension && !inFlightOps.autostart) {
      setBanner(null, false);
    }

    const comps = (componentsData && componentsData.components) || {};
    const manualStopFlags = (componentsData && componentsData.manualStopFlags) || {};
    root.appendChild(renderOperationalControlsBar(componentsData));
    const cardsGrid = el('div', { className: 'component-cards-grid', id: 'component-cards-grid' }, [
      renderBrokerLifecycleCard(brokerStatus, comps.broker || null, manualStopFlags),
      renderMcpBridgeCard(comps.mcp || null, manualStopFlags),
      renderExtensionBridgeCard(comps.extension || null, edgeStatus, manualStopFlags),
    ]);
    root.appendChild(cardsGrid);
    scheduleTransientPoll(componentsData);

    root.appendChild(renderCredentialsCard(credStatus));
    root.appendChild(renderEdgeNativeMessagingCard(edgeStatus));

    const layers = (data && data.brokerLayers) || {};
    const cards = el('div', { className: 'grid-4' }, [
      el('div', { className: 'panel' }, [
        el('div', { className: 'metric-label', text: '1. Process / TCP Listener' }),
        badge(layers.processAlive || 'UNKNOWN'),
      ]),
      el('div', { className: 'panel' }, [
        el('div', { className: 'metric-label', text: '2. Service Responding' }),
        badge(String(Boolean(layers.serviceResponding))),
      ]),
      el('div', { className: 'panel' }, [
        el('div', { className: 'metric-label', text: '3. Protocol Handshake (JSON)' }),
        badge(String(Boolean(layers.protocolHandshake))),
      ]),
      el('div', { className: 'panel' }, [
        el('div', { className: 'metric-label', text: '4. Verified Request Success' }),
        badge(String(Boolean(layers.requestSucceeded))),
      ]),
    ]);
    root.appendChild(cards);

    const summaryPanel = el('div', { className: 'panel' }, [
      el('h2', { text: 'Integration & Daemon Availability' }),
    ]);
    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Component' }),
          el('th', { text: 'State' }),
          el('th', { text: 'Observed Detail' }),
        ]),
      ]),
      el('tbody', {}, (data.components || []).map((c) => el('tr', {}, [
        el('td', { text: c.name }),
        el('td', {}, [badge(c.state)]),
        el('td', { className: 'mono', text: c.detail || '—' }),
      ]))),
    ]);
    summaryPanel.appendChild(table);
    root.appendChild(summaryPanel);

    const commPanel = el('div', { className: 'panel' }, [
      el('h2', { text: 'Communication Evidence & Missing Broker Contracts' }),
      el('p', { className: 'mono', text: `Last Successful Broker Request: ${data.lastSuccessfulCommunicationAt || 'NONE'}` }),
      el('p', { className: 'mono', text: `Last Error: ${data.lastErrorAt ? `${data.lastErrorAt} (${data.lastError})` : 'NONE'}` }),
      el('div', { className: 'metric-label', text: 'Missing Broker Interfaces (Reported as Gaps, Never Faked):' }),
      el('ul', { className: 'clean-list' }, (data.missingInterfaces || []).map((m) => el('li', { className: 'mono', text: m }))),
    ]);
    root.appendChild(commPanel);
  }

  function renderConnections(data) {
    const root = document.getElementById('view-connections');
    clear(root);
    const panel = el('div', { className: 'panel' }, [
      el('h2', { text: `Known Integrations (${(data.connections || []).length})` }),
    ]);
    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Component' }),
          el('th', { text: 'Transport / Protocol' }),
          el('th', { text: 'Endpoint / Identity (No Secrets)' }),
          el('th', { text: 'Verified State' }),
          el('th', { text: 'Layers (Proc / Svc / Proto / Req)' }),
          el('th', { text: 'Last Success' }),
          el('th', { text: 'Last Error' }),
        ]),
      ]),
      el('tbody', {}, (data.connections || []).map((c) => {
        const l = c.layers || {};
        const layerStr = `${l.processAlive} / ${l.serviceResponding} / ${l.protocolHandshake} / ${l.requestSucceeded}`;
        return el('tr', {}, [
          el('td', { text: c.component }),
          el('td', { text: c.transport }),
          el('td', { className: 'mono', text: c.endpointIdentity }),
          el('td', {}, [badge(c.verifiedState)]),
          el('td', { className: 'mono', text: layerStr }),
          el('td', { className: 'mono', text: c.lastSuccessfulRequestAt || 'NONE' }),
          el('td', { className: 'mono', text: c.lastError ? `${c.lastErrorAt || ''} ${c.lastError}`.trim() : 'NONE' }),
        ]);
      })),
    ]);
    panel.appendChild(table);
    root.appendChild(panel);
  }

  function renderTasks(data) {
    const root = document.getElementById('view-tasks');
    clear(root);
    const panel = el('div', { className: 'panel' }, [
      el('h2', { text: `Task Monitor (${(data.tasks || []).length} non-terminal / retained)` }),
    ]);
    if (!data.ok && data.error) {
      panel.appendChild(el('p', { className: 'mono', text: `Broker error: ${data.error}` }));
    }
    if (!data.tasks || data.tasks.length === 0) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'No tasks returned by Broker.' }));
      root.appendChild(panel);
      return;
    }
    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Task ID' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'Created / Updated' }),
          el('th', { text: 'Execution Component' }),
          el('th', { text: 'Summary / Result' }),
          el('th', { text: 'Failure / Interrupt Info' }),
        ]),
      ]),
      el('tbody', {}, data.tasks.map((t) => el('tr', {}, [
        el('td', { className: 'mono', text: `${t.id} (gen ${t.executionGen ?? '-'})` }),
        el('td', {}, [badge(t.state)]),
        el('td', { className: 'mono', text: `${t.createdAt || '-'}\n${t.updatedAt || '-'}` }),
        el('td', { className: 'mono', text: t.state === 'RUNNING' ? 'worker (via Broker lease)' : 'UNASSIGNED / NOT EXPOSED' }),
        el('td', { text: t.resultSummary || t.summary || '—' }),
        el('td', { className: 'mono', text: t.interruptedReason || 'NONE' }),
      ]))),
    ]);
    panel.appendChild(table);
    root.appendChild(panel);
  }

  function renderEvents(data) {
    const root = document.getElementById('view-events');
    clear(root);
    const panel = el('div', { className: 'panel' }, [
      el('h2', { text: `Event Timeline (${(data.events || []).length} sanitized events)` }),
    ]);

    if (data.cursorRecoveryState === 'RECOVERED' || data.recoveredFromCursorExpired) {
      panel.appendChild(el('div', {
        className: 'banner',
        text: `Cursor expired; recovered event stream from sinceSeq=${data.recoveredSinceSeq} (oldestAvailableSeq=${data.oldestAvailableSeq}).`,
      }));
    } else if (data.resyncRequired || data.cursorRecoveryState === 'RECOVERY_FAILED') {
      const cachedNote = data.events && data.events.length > 0 ? ' Showing cached events.' : '';
      panel.appendChild(el('div', {
        className: 'banner error',
        text: `Cursor expired (${data.reason || 'CURSOR_EXPIRED'}): recovery failed (${data.error || 'unknown error'}).${cachedNote}`,
      }));
    } else if (!data.ok && data.error) {
      panel.appendChild(el('p', { className: 'mono', text: `Broker error: ${data.error}` }));
    }

    if (!data.events || data.events.length === 0) {
      const emptyMsg = (data.resyncRequired || data.cursorRecoveryState === 'RECOVERY_FAILED')
        ? 'Event cursor expired and recovery failed; no cached events available.'
        : 'No events returned by Broker.';
      panel.appendChild(el('div', { className: 'empty-state', text: emptyMsg }));
      root.appendChild(panel);
      return;
    }
    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Timestamp' }),
          el('th', { text: 'Source → Destination' }),
          el('th', { text: 'Event Type' }),
          el('th', { text: 'Correlation ID' }),
          el('th', { text: 'Outcome' }),
          el('th', { text: 'Sanitized Summary' }),
        ]),
      ]),
      el('tbody', {}, data.events.map((e) => el('tr', {}, [
        el('td', { className: 'mono', text: `#${e.seq} · ${e.timestamp || '-'}` }),
        el('td', { className: 'mono', text: `${e.source} → ${e.destination}` }),
        el('td', { className: 'mono', text: e.eventType }),
        el('td', { className: 'mono', text: e.correlationId || '—' }),
        el('td', {}, [badge(e.outcome)]),
        el('td', { className: 'mono', text: e.summary || '—' }),
      ]))),
    ]);
    panel.appendChild(table);
    root.appendChild(panel);
  }

  function renderDiagnostics(data) {
    const root = document.getElementById('view-diagnostics');
    clear(root);
    const btn = el('button', { className: 'btn', type: 'button', text: 'Run Read-Only Diagnostics' });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Running...';
      try {
        latestDiagnostics = await apiPost('/api/diagnostics/run', {});
        renderDiagnostics(latestDiagnostics);
      } catch (err) {
        setBanner(`Diagnostics failed: ${err.message}`, true);
      } finally {
        btn.disabled = false;
      }
    });

    const panel = el('div', { className: 'panel' }, [
      el('h2', { text: 'Safe Read-Only Diagnostics' }),
      el('p', { className: 'muted', text: 'Executes only supported read-only Broker checks. Arbitrary commands and direct probing are disabled.' }),
      btn,
    ]);

    if (data && Array.isArray(data.checks)) {
      panel.appendChild(el('p', { className: 'mono muted', text: `Last run: ${data.executedAt}` }));
      const table = el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Check' }),
            el('th', { text: 'Supported' }),
            el('th', { text: 'Status' }),
            el('th', { text: 'Latency' }),
            el('th', { text: 'Detail' }),
          ]),
        ]),
        el('tbody', {}, data.checks.map((c) => el('tr', {}, [
          el('td', { text: c.name }),
          el('td', { className: 'mono', text: c.supported ? 'YES' : 'MISSING_CONTRACT' }),
          el('td', {}, [badge(c.status)]),
          el('td', { className: 'mono', text: c.latencyMs !== null ? `${c.latencyMs} ms` : '—' }),
          el('td', { className: 'mono', text: c.detail }),
        ]))),
      ]);
      panel.appendChild(table);
    }
    root.appendChild(panel);
  }

  async function refreshActiveView() {
    if (hasQuit) return;
    const seq = ++refreshSeq;
    const view = activeView;
    try {
      if (view === 'dashboard') {
        const [overviewRes, brokerRes, credRes, edgeRes, componentsRes] = await Promise.all([
          apiGet('/api/overview'),
          apiGet('/api/broker/status').catch(() => null),
          apiGet('/api/credentials/status').catch(() => null),
          apiGet('/api/edge/native-messaging/status').catch(() => null),
          apiGet('/api/lifecycle/components').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderDashboard(overviewRes, brokerRes, credRes, edgeRes, componentsRes);
      } else if (view === 'connections') {
        clearTransientPoll();
        const connRes = await apiGet('/api/connections');
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderConnections(connRes);
      } else if (view === 'tasks') {
        clearTransientPoll();
        const taskRes = await apiGet('/api/tasks');
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderTasks(taskRes);
      } else if (view === 'events') {
        clearTransientPoll();
        const evRoot = document.getElementById('view-events');
        if (!evRoot.hasChildNodes()) {
          evRoot.appendChild(el('div', { className: 'panel' }, [
            el('div', { className: 'empty-state', text: 'Loading events (recovering expired cursor if needed)...' }),
          ]));
        }
        const evRes = await apiGet('/api/events');
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderEvents(evRes);
      } else if (view === 'diagnostics') {
        clearTransientPoll();
        renderDiagnostics(latestDiagnostics);
      }
    } catch (err) {
      if (seq !== refreshSeq || hasQuit) return;
      setBanner(`Owner Console API error: ${err.message}`, true);
    }
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeView = btn.getAttribute('data-view');
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${activeView}`));
      document.getElementById('view-title').textContent = VIEW_TITLES[activeView] || 'Owner Console';
      refreshActiveView();
    });
  });

  async function initSession() {
    setAuthenticatedUi(false);
    try {
      const sess = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
      if (sess.ok) {
        const data = await sess.json();
        csrfToken = data.csrfToken || null;
        setAuthenticatedUi(true);
        setBanner(null, false);
        await refreshActiveView();
        return;
      }
      if (sess.status === 401) {
        const exch = await fetch('/api/auth/launcher-exchange', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (exch.ok) {
          const exchData = await exch.json();
          csrfToken = exchData.csrfToken || null;
          setAuthenticatedUi(true);
          setBanner(null, false);
          await refreshActiveView();
          return;
        }
      }
    } catch {}
    setAuthenticatedUi(false);
  }

  const bootstrapForm = document.getElementById('bootstrap-form');
  if (bootstrapForm) {
    bootstrapForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = document.getElementById('bootstrap-code');
      const code = input ? input.value : '';
      try {
        const res = await apiPost('/api/auth/bootstrap', { code });
        if (input) input.value = '';
        csrfToken = res.csrfToken || null;
        setAuthenticatedUi(true);
        setBanner(null, false);
        await refreshActiveView();
      } catch (err) {
        if (input) input.value = '';
        setBanner(`Unlock failed: ${err.message}`, true);
      }
    });
  }

  const requestBootstrapBtn = document.getElementById('request-bootstrap-btn');
  if (requestBootstrapBtn) {
    requestBootstrapBtn.addEventListener('click', async () => {
      const msgEl = document.getElementById('auth-fallback-msg');
      try {
        const res = await fetch('/api/auth/request-bootstrap-dialog', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (msgEl) msgEl.textContent = data.error || `Request failed (${res.status}).`;
          return;
        }
        if (msgEl) msgEl.textContent = 'A local Bootstrap code dialog has been requested on your desktop.';
      } catch (err) {
        if (msgEl) msgEl.textContent = `Request failed: ${err.message || 'Network error'}`;
      }
    });
  }

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try { await apiPost('/api/auth/logout', {}); } catch {}
      csrfToken = null;
      setAuthenticatedUi(false);
      setBanner('Session logged out.', false);
    });
  }

  const quitBtn = document.getElementById('quit-governance-btn');
  if (quitBtn) {
    quitBtn.addEventListener('click', async () => {
      if (hasQuit || inFlightOps.quit) return;
      const confirmMsg = 'Quit Governance Owner Console?\n\nThis stops the Owner Console backend and launcher coordinator and closes this window.\nGovernance Broker will continue running in the background (use Stop Broker separately to stop Broker).';
      if (typeof window.confirm === 'function' && !window.confirm(confirmMsg)) {
        return;
      }
      inFlightOps.quit = true;
      rerenderLastDashboardIfActive();
      try {
        setBanner(null, false);
        const res = await apiPost('/api/lifecycle/quit', { confirm: true });
        hasQuit = true;
        csrfToken = null;
        clearTransientPoll();
        const quitMsgEl = document.getElementById('quit-screen-msg');
        if (quitMsgEl && res && res.message) {
          quitMsgEl.textContent = res.message;
        }
        setAuthenticatedUi(false);
        setBanner('Governance Owner Console exited. Governance Broker remains running.', false);
        try {
          if (typeof window.close === 'function') window.close();
        } catch {}
      } catch (err) {
        inFlightOps.quit = false;
        setBanner(`Quit Governance failed: ${err.message}`, true);
        await refreshActiveView().catch(() => {});
      }
    });
  }

  document.getElementById('refresh-btn').addEventListener('click', refreshActiveView);
  initSession();
})();

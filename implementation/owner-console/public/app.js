(function () {
  const VIEW_TITLES = {
    dashboard: 'Dashboard',
    connections: 'Connections',
    operations: 'Operations',
    credentials: 'Credentials & Security',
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
  let sessionRecoverInFlight = null;

  const inFlightOps = {
    broker: false,
    mcp: false,
    extension: false,
    autostart: false,
    quit: false,
  };

  const stateCache = {
    dashboard: null,
    connections: null,
    operations: null,
    credentials: null,
    tasks: null,
    selectedTaskId: null,
    taskStateFilter: 'ALL',
    events: null,
    eventSearch: '',
    eventOutcomeFilter: 'ALL',
    diagnostics: null,
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (v !== undefined && v !== null) node.setAttribute(k, v);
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
    if (/^(VERIFIED_OK|PASS|HEALTHY|REACHABLE_LISTENER|ACTIVE|OBSERVED|committed|true|RUNNING_SUPERVISED|PROVISIONED|REGISTERED|READY|REGISTERED_VALID|COMPLETED)$/i.test(s)) cls = 'badge badge-ok';
    else if (/^(PAUSED|PAUSED_IN_SESSION|STALE|OFFLINE|EXPIRATION_PENDING|NONE_REGISTERED|HALTED|ATTACHED_EXTERNAL|STARTING|STOPPING|RESTARTING|PROBING|DEGRADED|STALE_LOCK_DETECTED|NOT_REGISTERED|RUNNING|PENDING|INTERRUPTED|CANCELLING)$/i.test(s)) cls = 'badge badge-warn';
    else if (/^(FAIL|UNREACHABLE|ERROR|AUTH_OR_PROTOCOL_ERROR|AUTH_ERROR|failure_or_halt|false|PORT_CONFLICT|CREDENTIAL_ERROR|CREDENTIAL_NOT_PROVISIONED|CREDENTIAL_CORRUPT|CREDENTIAL_ACL_INVALID|MANIFEST_MISSING|MANIFEST_INVALID|LAUNCHER_MISSING|EXTENSION_ID_MISMATCH|HOST_NAME_MISMATCH|FAILED|CANCELLED)$/i.test(s)) cls = 'badge badge-err';
    return el('span', { className: cls, text: s });
  }

  function setBanner(msg, isError) {
    const banner = document.getElementById('global-banner');
    if (!banner) return;
    if (!msg) {
      banner.className = 'banner hidden';
      banner.textContent = '';
      return;
    }
    banner.className = isError ? 'banner error' : 'banner';
    banner.textContent = msg;
  }

  function clearTransientPoll() {
    if (transientPollTimer !== null) {
      clearTimeout(transientPollTimer);
      transientPollTimer = null;
    }
  }

  function scheduleTransientPoll(componentsData) {
    clearTransientPoll();
    if (hasQuit || !componentsData) return;
    if (activeView !== 'dashboard' && activeView !== 'connections' && activeView !== 'operations') return;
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
        if (!hasQuit && (activeView === 'dashboard' || activeView === 'connections' || activeView === 'operations')) {
          refreshActiveView().catch(() => {});
        }
      }, 1500);
    }
  }

  function setAuthenticatedUi(isAuthed) {
    const authPanel = document.getElementById('auth-panel');
    const quitScreen = document.getElementById('quit-screen');
    const mainViews = document.getElementById('main-views');
    const quitBtn = document.getElementById('quit-governance-btn');
    const refreshBtn = document.getElementById('refresh-btn');
    if (hasQuit) {
      clearTransientPoll();
      if (authPanel) authPanel.classList.add('hidden');
      if (mainViews) mainViews.classList.add('hidden');
      if (quitBtn) quitBtn.classList.add('hidden');
      if (refreshBtn) refreshBtn.disabled = true;
      if (quitScreen) quitScreen.classList.remove('hidden');
      return;
    }
    if (quitScreen) quitScreen.classList.add('hidden');
    if (authPanel) authPanel.classList.toggle('hidden', isAuthed);
    if (mainViews) mainViews.classList.toggle('hidden', !isAuthed);
    if (quitBtn) quitBtn.classList.toggle('hidden', !isAuthed);
    if (refreshBtn) refreshBtn.disabled = !isAuthed;
    if (!isAuthed) clearTransientPoll();
  }

  async function tryLauncherExchangeOnce() {
    if (sessionRecoverInFlight) return sessionRecoverInFlight;
    sessionRecoverInFlight = (async () => {
      try {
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
          return true;
        }
      } catch {}
      return false;
    })().finally(() => {
      sessionRecoverInFlight = null;
    });
    return sessionRecoverInFlight;
  }

  async function apiGet(path, allowRetry = true) {
    const res = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
    if (res.status === 401) {
      if (allowRetry && !hasQuit) {
        const recovered = await tryLauncherExchangeOnce();
        if (recovered) return apiGet(path, false);
      }
      csrfToken = null;
      setAuthenticatedUi(false);
      throw new Error('Authentication required.');
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, bodyObj, allowRetry = true) {
    const buildHeaders = () => {
      const h = { 'content-type': 'application/json' };
      if (csrfToken) h['x-governance-csrf'] = csrfToken;
      return h;
    };
    const res = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: buildHeaders(),
      body: JSON.stringify(bodyObj || {}),
    });
    if (res.status === 401 && path !== '/api/auth/bootstrap' && path !== '/api/auth/launcher-exchange') {
      if (allowRetry && !hasQuit) {
        const recovered = await tryLauncherExchangeOnce();
        if (recovered) return apiPost(path, bodyObj, false);
      }
      csrfToken = null;
      setAuthenticatedUi(false);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  function navigateTo(viewName) {
    if (!VIEW_TITLES[viewName] || hasQuit) return;
    activeView = viewName;
    document.querySelectorAll('.nav-btn').forEach((b) => {
      const isMatch = b.getAttribute('data-view') === viewName;
      b.classList.toggle('active', isMatch);
      if (isMatch) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('.view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${viewName}`);
    });
    const titleEl = document.getElementById('view-title');
    if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || 'Owner Console';
    refreshActiveView();
  }

  function rerenderActiveFromCache() {
    if (hasQuit) return;
    if (activeView === 'connections' && stateCache.connections) {
      const c = stateCache.connections;
      renderConnections(c.connData, c.componentsData, c.edgeStatus);
    } else if (activeView === 'operations' && stateCache.operations) {
      const o = stateCache.operations;
      renderOperations(o.brokerStatus, o.componentsData);
    }
  }

  async function runGuardedOp(opKey, fn) {
    if (hasQuit || inFlightOps[opKey] || inFlightOps.quit) return;
    if (opKey !== 'autostart' && inFlightOps.autostart) return;
    if (opKey === 'autostart' && (inFlightOps.broker || inFlightOps.mcp || inFlightOps.extension)) return;
    inFlightOps[opKey] = true;
    rerenderActiveFromCache();
    try {
      await fn();
    } finally {
      inFlightOps[opKey] = false;
      if (!hasQuit) rerenderActiveFromCache();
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

  function makeNavButton(label, targetView, id) {
    const attrs = { className: 'btn btn-secondary btn-sm', type: 'button', text: label };
    if (id) attrs.id = id;
    const btn = el('button', attrs);
    btn.addEventListener('click', () => navigateTo(targetView));
    return btn;
  }

  function computeOverallStatus(brokerComp, mcpComp, extComp, componentsData) {
    const bState = (brokerComp && brokerComp.state) || 'UNKNOWN';
    const mState = (mcpComp && mcpComp.state) || 'UNKNOWN';
    const eState = (extComp && extComp.state) || 'UNKNOWN';

    if (componentsData && componentsData.autostartInFlight ||
      bState === 'STARTING' || bState === 'STOPPING' || bState === 'RESTARTING' ||
      mState === 'PROBING' || eState === 'PROBING') {
      return {
        badge: 'STARTING',
        summary: 'Governance is actively starting or verifying local components.',
        targetView: 'operations',
        actionLabel: 'Open Operations',
      };
    }
    if (bState === 'CREDENTIAL_ERROR') {
      return {
        badge: 'DEGRADED',
        summary: 'Broker startup is blocked by missing or invalid DPAPI credentials.',
        targetView: 'credentials',
        actionLabel: 'Review Credentials',
      };
    }
    if (bState === 'RUNNING_SUPERVISED' || bState === 'ATTACHED_EXTERNAL') {
      const manualStop = (componentsData && componentsData.manualStopFlags) || {};
      const mcpPaused = Boolean((mcpComp && mcpComp.monitoringPaused) || manualStop.mcp);
      const extPaused = Boolean((extComp && extComp.monitoringPaused) || manualStop.extension);
      if (!mcpPaused && !extPaused && mState === 'READY' && eState === 'READY') {
        return {
          badge: 'READY',
          summary: 'Governance Broker is running and local readiness probes are healthy. External Desktop and Edge runtime attachment remain UNKNOWN until independently observed.',
          targetView: 'operations',
          actionLabel: 'Open Operations',
        };
      }
      if (mcpPaused || extPaused) {
        const pausedNames = [
          mcpPaused ? 'MCP Bridge' : null,
          extPaused ? 'Extension Bridge' : null,
        ].filter(Boolean).join(' and ');
        const otherUnhealthy = (!mcpPaused && mState !== 'READY') || (!extPaused && eState !== 'READY');
        if (otherUnhealthy) {
          return {
            badge: 'DEGRADED',
            summary: `Broker is running, monitoring is paused for ${pausedNames}, and the remaining bridge readiness check requires attention. External Desktop and Edge runtime attachment remain UNKNOWN.`,
            targetView: 'connections',
            actionLabel: 'Inspect Connections',
          };
        }
        return {
          badge: 'PAUSED_IN_SESSION',
          summary: `Broker is running, but readiness monitoring is paused for ${pausedNames}; current bridge readiness is unverified. External Desktop and Edge runtime attachment remain UNKNOWN.`,
          targetView: 'connections',
          actionLabel: 'Inspect Connections',
        };
      }
      return {
        badge: 'DEGRADED',
        summary: 'Broker is running, but one or more bridge readiness checks require attention.',
        targetView: 'connections',
        actionLabel: 'Inspect Connections',
      };
    }
    if (bState === 'STOPPED') {
      return {
        badge: 'STOPPED',
        summary: 'Governance Broker is currently stopped.',
        targetView: 'operations',
        actionLabel: 'Start in Operations',
      };
    }
    return {
      badge: 'DEGRADED',
      summary: `Broker requires attention (${bState}).`,
      targetView: 'operations',
      actionLabel: 'Open Operations',
    };
  }

  // Page A: Dashboard (concise overview only)
  function renderDashboard(overview, componentsData, edgeStatus, eventsSnap) {
    stateCache.dashboard = { overview, componentsData, edgeStatus, eventsSnap };
    const root = document.getElementById('view-dashboard');
    clear(root);

    const brokerTargetEl = document.getElementById('broker-target');
    if (brokerTargetEl) brokerTargetEl.textContent = (overview && overview.brokerTarget) || 'http://127.0.0.1:5761';
    const lastPollEl = document.getElementById('last-poll');
    if (lastPollEl) lastPollEl.textContent = `Checked ${(overview && overview.checkedAt) || (componentsData && componentsData.checkedAt) || 'now'}`;

    setBanner(null, false);

    const comps = (componentsData && componentsData.components) || {};
    const brokerComp = comps.broker || null;
    const mcpComp = comps.mcp || null;
    const extComp = comps.extension || null;
    const manualStop = (componentsData && componentsData.manualStopFlags) || {};

    // 1. Overall Governance status
    const overall = computeOverallStatus(brokerComp, mcpComp, extComp, componentsData);
    root.appendChild(el('div', { className: 'panel status-strip', id: 'dashboard-overall-card' }, [
      el('div', {}, [
        el('div', { className: 'component-card-header' }, [
          el('h2', { text: 'Overall Governance Status' }),
          badge(overall.badge),
        ]),
        el('p', { className: 'muted', text: overall.summary }),
      ]),
      makeNavButton(overall.actionLabel, overall.targetView, 'dash-overall-action'),
    ]));

    // 2. Concise Component Summary Cards (linking to Operations / Connections)
    const bState = (brokerComp && brokerComp.state) || 'UNKNOWN';
    const bHealth = brokerComp && brokerComp.healthVerified ? 'Authenticated health verified' : 'Health unverified / stopped';
    const mState = (mcpComp && mcpComp.state) || 'UNKNOWN';
    const mNote = (mcpComp && mcpComp.monitoringPaused) || manualStop.mcp ? 'Monitoring paused in session' : 'Local stdio readiness probe';
    const eState = (extComp && extComp.state) || 'UNKNOWN';
    const nmState = (edgeStatus && edgeStatus.status) || 'UNKNOWN';

    const summaryGrid = el('div', { className: 'summary-grid', id: 'dashboard-summary-grid' }, [
      el('div', { className: 'panel summary-card', id: 'dash-card-broker' }, [
        el('div', {}, [
          el('div', { className: 'component-card-header' }, [
            el('h2', { text: 'Governance Broker' }),
            badge(bState),
          ]),
          el('div', { className: 'muted', text: `${bHealth}${(brokerComp && brokerComp.ownership) ? ` · ${brokerComp.ownership}` : ''}` }),
        ]),
        makeNavButton('Manage in Operations', 'operations', 'dash-nav-operations'),
      ]),
      el('div', { className: 'panel summary-card', id: 'dash-card-mcp' }, [
        el('div', {}, [
          el('div', { className: 'component-card-header' }, [
            el('h2', { text: 'MCP Bridge' }),
            badge(mState),
          ]),
          el('div', { className: 'muted', text: mNote }),
        ]),
        makeNavButton('View in Connections', 'connections', 'dash-nav-mcp-conn'),
      ]),
      el('div', { className: 'panel summary-card', id: 'dash-card-extension' }, [
        el('div', {}, [
          el('div', { className: 'component-card-header' }, [
            el('h2', { text: 'Extension & Native Messaging' }),
            badge(eState),
          ]),
          el('div', { className: 'muted', text: `Edge registration: ${nmState}` }),
        ]),
        makeNavButton('View in Connections', 'connections', 'dash-nav-ext-conn'),
      ]),
      el('div', { className: 'panel summary-card', id: 'dash-card-antigravity' }, [
        el('div', {}, [
          el('div', { className: 'component-card-header' }, [
            el('h2', { text: 'Antigravity Desktop' }),
            badge('UNKNOWN'),
          ]),
          el('div', { className: 'muted', text: 'Externally managed client; attachment not exposed.' }),
        ]),
        makeNavButton('View in Connections', 'connections', 'dash-nav-agy-conn'),
      ]),
    ]);
    root.appendChild(summaryGrid);

    // 3. Current Warnings & Actionable Errors
    const alerts = [];
    if (overview && Array.isArray(overview.warnings)) {
      for (const w of overview.warnings) {
        const target = /credential|dpapi/i.test(w) ? 'credentials' : 'diagnostics';
        alerts.push({ text: w, view: target, label: target === 'credentials' ? 'Open Credentials' : 'Open Diagnostics' });
      }
    }
    if (brokerComp && brokerComp.lastError) {
      const target = brokerComp.state === 'CREDENTIAL_ERROR' ? 'credentials' : 'operations';
      alerts.push({
        text: `Broker: ${brokerComp.lastError.code || 'ERROR'} — ${brokerComp.lastError.message}`,
        view: target,
        label: target === 'credentials' ? 'Review Credentials' : 'Open Operations',
      });
    }
    if (mcpComp && mcpComp.lastError) {
      const target = /credential/i.test(mcpComp.lastError.code || '') ? 'credentials' : 'diagnostics';
      alerts.push({
        text: `MCP Bridge: ${mcpComp.lastError.code || 'ERROR'} — ${mcpComp.lastError.message}`,
        view: target,
        label: target === 'credentials' ? 'Review Credentials' : 'Open Diagnostics',
      });
    }
    if (extComp && extComp.lastError) {
      const target = /credential/i.test(extComp.lastError.code || '') ? 'credentials' : 'diagnostics';
      alerts.push({
        text: `Extension Bridge: ${extComp.lastError.code || 'ERROR'} — ${extComp.lastError.message}`,
        view: target,
        label: target === 'credentials' ? 'Review Credentials' : 'Open Diagnostics',
      });
    }

    const alertsPanel = el('div', { className: 'panel', id: 'dashboard-alerts-card' }, [
      el('h2', { text: 'Current Warnings & Actionable Errors' }),
    ]);
    if (alerts.length === 0) {
      alertsPanel.appendChild(el('div', { className: 'empty-state', text: 'No active warnings or errors.' }));
    } else {
      for (const a of alerts.slice(0, 6)) {
        alertsPanel.appendChild(el('div', { className: 'alert-row' }, [
          el('span', { text: a.text }),
          makeNavButton(a.label, a.view),
        ]));
      }
    }
    root.appendChild(alertsPanel);

    // 4. Recent Operations & Recent Events
    const recentOps = [];
    if (componentsData && componentsData.lastAutostart) {
      recentOps.push(`Auto-start All: ${componentsData.lastAutostart.ok ? 'OK' : 'DEGRADED'} (${componentsData.lastAutostart.completedAt || '—'})`);
    }
    if (brokerComp && brokerComp.lastOperation) {
      recentOps.push(`Broker: ${brokerComp.lastOperation.action} (${brokerComp.lastOperation.status})`);
    }
    if (mcpComp && mcpComp.lastOperation) {
      recentOps.push(`MCP Probe: ${mcpComp.lastOperation.action} (${mcpComp.lastOperation.status})`);
    }
    if (extComp && extComp.lastOperation) {
      recentOps.push(`Extension Host Probe: ${extComp.lastOperation.action} (${extComp.lastOperation.status})`);
    }

    const opsBox = el('div', { className: 'panel', id: 'dashboard-recent-ops' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Recent Operations' }),
        makeNavButton('Operations', 'operations'),
      ]),
    ]);
    if (recentOps.length === 0) {
      opsBox.appendChild(el('div', { className: 'empty-state', text: 'No lifecycle operations recorded in this session.' }));
    } else {
      opsBox.appendChild(el('ul', { className: 'clean-list' }, recentOps.map((line) => el('li', { className: 'mono', text: line }))));
    }

    const evList = (eventsSnap && Array.isArray(eventsSnap.events)) ? eventsSnap.events.slice(0, 5) : [];
    const evBox = el('div', { className: 'panel', id: 'dashboard-recent-events' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Recent Events' }),
        makeNavButton('Event Timeline', 'events'),
      ]),
    ]);
    if (evList.length === 0) {
      evBox.appendChild(el('div', { className: 'empty-state', text: (eventsSnap && eventsSnap.error) ? `Unavailable: ${eventsSnap.error}` : 'No recent Broker events.' }));
    } else {
      evBox.appendChild(el('ul', { className: 'clean-list' }, evList.map((ev) => el('li', {
        className: 'mono',
        text: `#${ev.seq ?? '-'} · ${ev.eventType} (${ev.outcome || 'UNKNOWN'})`,
      }))));
    }

    root.appendChild(el('div', { className: 'two-col-grid', id: 'dashboard-recent-grid' }, [opsBox, evBox]));
    scheduleTransientPoll(componentsData);
  }

  // Page B: Connections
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

    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Probe Status' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Monitoring' }),
        badge(paused ? 'PAUSED_IN_SESSION' : 'ACTIVE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership (Client / Probe)' }),
        el('div', { className: 'mono', text: `${mcp.ownership || 'EXTERNAL_CLIENT_MANAGED'} / ${mcp.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Successful Probe' }),
        el('div', { className: 'mono', text: mcp.lastProbedAt || 'NONE' }),
      ]),
    ]));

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
      text: 'A READY probe verifies broker-mcp.js + worker DPAPI + Broker connectivity only; it does not establish Antigravity Desktop attachment.',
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
        el('h2', { text: 'Native Messaging Host (host.js)' }),
        badge(st),
      ]),
    ]);

    if (!ext) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Native Messaging Host status unavailable.' }));
      return panel;
    }

    const nmStatus = (edgeStatus && edgeStatus.status) ||
      (ext.details && ext.details.registryStatus) ||
      'UNKNOWN';

    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Probe Status' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Edge HKCU Registration' }),
        badge(nmStatus),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Monitoring' }),
        badge(paused ? 'PAUSED_IN_SESSION' : 'ACTIVE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership (Ext / Probe)' }),
        el('div', { className: 'mono', text: `${ext.ownership || 'BROWSER_MANAGED'} / ${ext.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Successful Probe' }),
        el('div', { className: 'mono', text: ext.lastProbedAt || 'NONE' }),
      ]),
    ]));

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
      text: 'A READY Host probe verifies Edge HKCU registration + host.js + pet DPAPI + Broker health only; it does not establish live Edge Extension connectNative.',
    }));
    return panel;
  }

  function renderConnections(connData, componentsData, edgeStatus) {
    stateCache.connections = { connData, componentsData, edgeStatus };
    const root = document.getElementById('view-connections');
    clear(root);

    const comps = (componentsData && componentsData.components) || {};
    const manualStop = (componentsData && componentsData.manualStopFlags) || {};
    const brokerComp = comps.broker || null;
    const mcpComp = comps.mcp || null;
    const extComp = comps.extension || null;
    const connRows = (connData && Array.isArray(connData.connections)) ? connData.connections : [];
    const brokerApiRow = connRows.find((c) => /Governance Broker HTTP API/i.test(c.component || '')) || null;

    const brokerConnCard = el('div', { className: 'panel', id: 'conn-card-broker' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Governance Broker' }),
        badge((brokerApiRow && brokerApiRow.verifiedState) || (brokerComp && brokerComp.healthVerified ? 'VERIFIED_OK' : 'UNREACHABLE')),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Ownership' }),
          badge((brokerComp && brokerComp.ownership) || 'NONE'),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Endpoint' }),
          el('div', { className: 'mono', text: (brokerApiRow && brokerApiRow.endpointIdentity) || 'http://127.0.0.1:5761' }),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Last Verified' }),
          el('div', { className: 'mono', text: (brokerApiRow && brokerApiRow.lastSuccessfulRequestAt) || 'NONE' }),
        ]),
      ]),
      brokerApiRow && brokerApiRow.lastError
        ? el('div', { className: 'recovery-box', text: brokerApiRow.lastError })
        : el('div', { className: 'boundary-note', text: 'Central orchestration and task persistence authority.' }),
    ]);

    const agyCard = el('div', { className: 'panel', id: 'conn-card-antigravity' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Antigravity Desktop' }),
        badge(mcpComp && mcpComp.externalClientConnected === true ? 'VERIFIED_OK' : 'UNKNOWN'),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Ownership' }),
          badge('EXTERNAL_CLIENT_MANAGED'),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Live Attachment' }),
          badge('UNKNOWN'),
        ]),
      ]),
      el('div', {
        className: 'boundary-note',
        text: 'Antigravity Desktop manages its own MCP client session. A successful MCP Bridge configuration or probe never implies live Desktop attachment.',
      }),
    ]);

    const edgeExtCard = el('div', { className: 'panel', id: 'conn-card-edge-extension' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Edge Extension' }),
        badge(extComp && extComp.extensionConnected === true ? 'VERIFIED_OK' : 'UNKNOWN'),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Ownership' }),
          badge('BROWSER_MANAGED'),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Live connectNative' }),
          badge('UNKNOWN'),
        ]),
      ]),
      el('div', {
        className: 'boundary-note',
        text: 'Microsoft Edge manages Extension activation and connectNative. HKCU registration or Host probe READY never proves the Edge Extension is actively connected.',
      }),
    ]);

    root.appendChild(el('div', { className: 'component-cards-grid', id: 'connections-primary-grid' }, [
      brokerConnCard,
      renderMcpBridgeCard(mcpComp, manualStop),
      agyCard,
      edgeExtCard,
      renderExtensionBridgeCard(extComp, edgeStatus, manualStop),
    ]));

    const webhookRows = connRows.filter((c) => /^Webhook Consumer/i.test(c.component || ''));
    const subsPanel = el('div', { className: 'panel', id: 'connections-webhooks-panel' }, [
      el('h2', { text: `Webhook Consumers (${webhookRows.length})` }),
    ]);
    if (webhookRows.length === 0) {
      subsPanel.appendChild(el('div', { className: 'empty-state', text: 'No webhook consumers registered.' }));
    } else {
      subsPanel.appendChild(el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Consumer' }),
            el('th', { text: 'Endpoint' }),
            el('th', { text: 'State' }),
            el('th', { text: 'Last Delivery' }),
            el('th', { text: 'Error / Retry' }),
          ]),
        ]),
        el('tbody', {}, webhookRows.map((w) => el('tr', {}, [
          el('td', { text: w.component }),
          el('td', { className: 'mono', text: w.endpointIdentity }),
          el('td', {}, [badge(w.verifiedState)]),
          el('td', { className: 'mono', text: w.lastSuccessfulRequestAt || 'NONE' }),
          el('td', { className: 'mono', text: w.lastError || 'NONE' }),
        ]))),
      ]));
    }
    root.appendChild(subsPanel);
    scheduleTransientPoll(componentsData);
  }

  // Page C: Operations
  function renderOperationalControlsBar(componentsData) {
    const anyBusy = Boolean(
      inFlightOps.autostart || inFlightOps.broker || inFlightOps.mcp || inFlightOps.extension || inFlightOps.quit
    );
    const autoBtn = el('button', {
      className: 'btn',
      id: 'btn-run-autostart',
      type: 'button',
      text: inFlightOps.autostart ? 'Running Auto-start All...' : 'Run Auto-start All',
    });
    autoBtn.disabled = anyBusy;
    autoBtn.addEventListener('click', () => runComponentAction('autostart', '/api/lifecycle/autostart', {}, null, 'Auto-start All'));

    const flags = (componentsData && componentsData.manualStopFlags) || {};
    const summaryText = componentsData && componentsData.lastAutostart
      ? `Last Auto-start: ${componentsData.lastAutostart.ok ? 'OK' : 'DEGRADED'} @ ${componentsData.lastAutostart.completedAt || componentsData.checkedAt || '—'} | Manual flags: broker=${Boolean(flags.broker)}, mcp=${Boolean(flags.mcp)}, ext=${Boolean(flags.extension)}`
      : `Session controls respect manualStopFlags (broker=${Boolean(flags.broker)}, mcp=${Boolean(flags.mcp)}, ext=${Boolean(flags.extension)}).`;

    return el('div', { className: 'panel status-strip', id: 'operational-controls-bar' }, [
      el('div', {}, [
        el('h2', { text: 'Auto-start & Session Coordinator', style: 'margin:0 0 4px' }),
        el('div', { className: 'mono muted', text: summaryText }),
      ]),
      el('div', { className: 'btn-row', style: 'margin-top:0' }, [autoBtn]),
    ]);
  }

  function renderBrokerLifecycleCard(status, brokerComp, manualStopFlags) {
    const compState = (status && status.state) || (brokerComp && brokerComp.state) || 'UNKNOWN';
    const panel = el('div', { className: 'panel', id: 'broker-lifecycle-card' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: 'Broker Lifecycle Supervisor' }),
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

    panel.appendChild(el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Lifecycle State' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Supervisor Ownership' }),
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
    ]));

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

  function renderOperations(brokerStatus, componentsData) {
    stateCache.operations = { brokerStatus, componentsData };
    const root = document.getElementById('view-operations');
    clear(root);

    const comps = (componentsData && componentsData.components) || {};
    const manualStop = (componentsData && componentsData.manualStopFlags) || {};

    root.appendChild(renderOperationalControlsBar(componentsData));
    root.appendChild(renderBrokerLifecycleCard(brokerStatus, comps.broker || null, manualStop));

    const rows = [];
    if (componentsData && componentsData.lastAutostart) {
      rows.push({
        target: 'Auto-start All',
        action: 'autostart',
        status: componentsData.lastAutostart.ok ? 'OK' : 'DEGRADED',
        at: componentsData.lastAutostart.completedAt || componentsData.checkedAt || '—',
        note: componentsData.lastAutostart.error || 'Respects session manualStopFlags',
      });
    }
    const bOp = (brokerStatus && brokerStatus.lastOperation) || (comps.broker && comps.broker.lastOperation);
    if (bOp) {
      rows.push({
        target: 'Broker Supervisor',
        action: bOp.action || '—',
        status: bOp.status || '—',
        at: bOp.at || '—',
        note: (brokerStatus && brokerStatus.lastError && brokerStatus.lastError.message) || '—',
      });
    }
    if (comps.mcp && comps.mcp.lastOperation) {
      rows.push({
        target: 'MCP Bridge',
        action: comps.mcp.lastOperation.action || '—',
        status: comps.mcp.lastOperation.status || '—',
        at: comps.mcp.lastOperation.at || comps.mcp.lastProbedAt || '—',
        note: (comps.mcp.lastError && comps.mcp.lastError.message) || '—',
      });
    }
    if (comps.extension && comps.extension.lastOperation) {
      rows.push({
        target: 'Extension Host',
        action: comps.extension.lastOperation.action || '—',
        status: comps.extension.lastOperation.status || '—',
        at: comps.extension.lastOperation.at || comps.extension.lastProbedAt || '—',
        note: (comps.extension.lastError && comps.extension.lastError.message) || '—',
      });
    }

    const recentPanel = el('div', { className: 'panel', id: 'operations-recent-card' }, [
      el('h2', { text: 'Recent Operational Actions' }),
    ]);
    if (rows.length === 0) {
      recentPanel.appendChild(el('div', { className: 'empty-state', text: 'No recent operational actions recorded.' }));
    } else {
      recentPanel.appendChild(el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Component' }),
            el('th', { text: 'Action' }),
            el('th', { text: 'Outcome' }),
            el('th', { text: 'Timestamp' }),
            el('th', { text: 'Detail' }),
          ]),
        ]),
        el('tbody', {}, rows.map((r) => el('tr', {}, [
          el('td', { text: r.target }),
          el('td', { className: 'mono', text: r.action }),
          el('td', {}, [badge(r.status)]),
          el('td', { className: 'mono', text: r.at }),
          el('td', { className: 'mono', text: r.note }),
        ]))),
      ]));
    }
    root.appendChild(recentPanel);
    scheduleTransientPoll(componentsData);
  }

  // Page D: Credentials & Security
  function renderCredentials(credStatus, brokerStatus) {
    stateCache.credentials = { credStatus, brokerStatus };
    const root = document.getElementById('view-credentials');
    clear(root);

    const card = el('div', { className: 'panel', id: 'credentials-status-card' }, [
      el('h2', { text: 'DPAPI Credential Store Status' }),
    ]);

    if (!credStatus || !credStatus.roles) {
      card.appendChild(el('div', { className: 'empty-state', text: 'Credential metadata unavailable.' }));
      root.appendChild(card);
      return;
    }

    const roleDescriptions = {
      owner: 'Broker supervision & Owner Console -> Broker auth',
      worker: 'MCP Bridge (broker-mcp.js) & task execution auth',
      pet: 'Edge Native Messaging Host (host.js) read-only auth',
    };
    const issueRoles = [];
    const rows = ['owner', 'worker', 'pet'].map((role) => {
      const r = credStatus.roles[role] || {};
      const st = r.status || 'UNKNOWN';
      if (st !== 'PROVISIONED' || !r.aclOk) {
        issueRoles.push({ role, status: st, aclOk: Boolean(r.aclOk) });
      }
      return el('tr', {}, [
        el('td', { className: 'mono', text: role }),
        el('td', {}, [badge(st)]),
        el('td', { className: 'mono', text: r.keyId || '—' }),
        el('td', { className: 'mono', text: r.createdAt || '—' }),
        el('td', {}, [badge(String(Boolean(r.aclOk)))]),
        el('td', { className: 'muted', text: roleDescriptions[role] }),
      ]);
    });

    card.appendChild(el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Role' }),
          el('th', { text: 'DPAPI Status' }),
          el('th', { text: 'Key ID' }),
          el('th', { text: 'Created' }),
          el('th', { text: 'ACL Healthy' }),
          el('th', { text: 'Purpose' }),
        ]),
      ]),
      el('tbody', {}, rows),
    ]));
    root.appendChild(card);

    const guidance = el('div', {
      className: `panel guidance-card${issueRoles.length > 0 ? ' warn' : ''}`,
      id: 'credentials-guidance-card',
    }, [
      el('h2', { text: 'Security Posture & Credential Guidance' }),
    ]);

    if (issueRoles.length > 0) {
      guidance.appendChild(el('p', {
        text: 'One or more DPAPI credential roles require attention before the affected components can operate:',
      }));
      guidance.appendChild(el('ul', { className: 'clean-list' }, issueRoles.map((ir) => {
        const action = ir.status === 'CREDENTIAL_NOT_PROVISIONED' ? 'provision' : 'rotate';
        return el('li', {
          className: 'mono',
          text: `${ir.role} (${ir.status}, aclOk=${ir.aclOk}): run "node implementation/extension-host/bin/manage-credential.js ${ir.role} ${action}" from an Owner shell.`,
        });
      })));
    } else {
      guidance.appendChild(el('p', {
        text: 'All three CurrentUser DPAPI roles (owner, worker, pet) are provisioned with restrictive NTFS ACLs.',
      }));
    }

    guidance.appendChild(el('div', {
      className: 'boundary-note',
      text: 'Plaintext credentials are never displayed, logged, or stored in browser JavaScript. Owner Console authenticates via CurrentUser Named Pipe unlock, HttpOnly SameSite=Strict session cookie, and in-memory CSRF.',
    }));
    root.appendChild(guidance);
  }

  // Page E: Task Monitor
  function renderTasks(data) {
    stateCache.tasks = data;
    const root = document.getElementById('view-tasks');
    clear(root);

    const allTasks = (data && Array.isArray(data.tasks)) ? data.tasks : [];
    const filterVal = stateCache.taskStateFilter || 'ALL';
    const filteredTasks = allTasks.filter((t) => {
      if (filterVal === 'ALL') return true;
      if (filterVal === 'NON_TERMINAL') {
        return t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELLED';
      }
      return t.state === filterVal;
    });

    if (filteredTasks.length > 0 && !filteredTasks.some((t) => t.id === stateCache.selectedTaskId)) {
      stateCache.selectedTaskId = filteredTasks[0].id;
    }

    const selectEl = el('select', { className: 'filter-select', id: 'task-state-filter', 'aria-label': 'Filter tasks by state' }, [
      el('option', { value: 'ALL', text: 'All states' }),
      el('option', { value: 'NON_TERMINAL', text: 'Active / Non-terminal' }),
      el('option', { value: 'COMPLETED', text: 'Completed' }),
      el('option', { value: 'FAILED', text: 'Failed' }),
      el('option', { value: 'CANCELLED', text: 'Cancelled' }),
    ]);
    selectEl.value = filterVal;
    selectEl.addEventListener('change', () => {
      stateCache.taskStateFilter = selectEl.value;
      renderTasks(stateCache.tasks);
    });

    const panel = el('div', { className: 'panel', id: 'task-list-panel' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: `Task Monitor (${filteredTasks.length} of ${allTasks.length})` }),
        badge(data && data.paused ? 'PAUSED' : (data && data.ok ? 'ACTIVE' : 'UNKNOWN')),
      ]),
      el('div', { className: 'filter-bar' }, [
        selectEl,
        el('span', { className: 'mono muted', text: data && data.checkedAt ? `Updated ${data.checkedAt}` : '' }),
      ]),
    ]);

    if (data && !data.ok && data.error) {
      panel.appendChild(el('div', { className: 'recovery-box', text: `Broker error: ${data.error}` }));
    }

    if (filteredTasks.length === 0) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'No matching tasks returned by Broker.' }));
      root.appendChild(panel);
      return;
    }

    panel.appendChild(el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Task ID' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'Updated' }),
          el('th', { text: 'Summary' }),
        ]),
      ]),
      el('tbody', {}, filteredTasks.map((t) => {
        const isSel = t.id === stateCache.selectedTaskId;
        const viewBtn = el('button', {
          className: 'btn btn-secondary btn-sm',
          type: 'button',
          text: `${t.id} (gen ${t.executionGen ?? '-'})`,
        });
        viewBtn.addEventListener('click', () => {
          stateCache.selectedTaskId = t.id;
          renderTasks(stateCache.tasks);
        });
        return el('tr', { className: isSel ? 'row-selected' : '' }, [
          el('td', {}, [viewBtn]),
          el('td', {}, [badge(t.state)]),
          el('td', { className: 'mono', text: t.updatedAt || t.createdAt || '—' }),
          el('td', { text: t.resultSummary || t.summary || '—' }),
        ]);
      })),
    ]));
    root.appendChild(panel);

    const selected = filteredTasks.find((t) => t.id === stateCache.selectedTaskId) || filteredTasks[0];
    const detailPanel = el('div', { className: 'panel', id: 'task-detail-panel' }, [
      el('div', { className: 'component-card-header' }, [
        el('h2', { text: `Task Detail: ${selected.id}` }),
        badge(selected.state),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Execution Gen' }),
          el('div', { className: 'mono', text: String(selected.executionGen ?? '—') }),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Execution Lease' }),
          el('div', { className: 'mono', text: selected.state === 'RUNNING' ? 'worker (via Broker lease)' : 'UNASSIGNED / NOT EXPOSED' }),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Created' }),
          el('div', { className: 'mono', text: selected.createdAt || '—' }),
        ]),
        el('div', {}, [
          el('div', { className: 'metric-label', text: 'Updated' }),
          el('div', { className: 'mono', text: selected.updatedAt || '—' }),
        ]),
      ]),
      el('p', { className: 'mono', text: `Summary / Result: ${selected.resultSummary || selected.summary || '—'}` }),
      el('p', { className: 'mono muted', text: `Failure / Interrupt Info: ${selected.interruptedReason || 'NONE'}` }),
    ]);
    root.appendChild(detailPanel);
  }

  // Page F: Event Timeline
  function renderEvents(data) {
    stateCache.events = data;
    const root = document.getElementById('view-events');
    clear(root);

    const allEvents = (data && Array.isArray(data.events)) ? data.events : [];
    const searchVal = String(stateCache.eventSearch || '').trim().toLowerCase();
    const outcomeVal = stateCache.eventOutcomeFilter || 'ALL';

    const filteredEvents = allEvents.filter((e) => {
      if (outcomeVal === 'SUCCESS' && !/^(committed|ok|success|pass|verified_ok)$/i.test(String(e.outcome || ''))) {
        return false;
      }
      if (outcomeVal === 'ISSUE' && /^(committed|ok|success|pass|verified_ok)$/i.test(String(e.outcome || ''))) {
        return false;
      }
      if (!searchVal) return true;
      const hay = [e.eventType, e.correlationId, e.source, e.destination, e.summary, String(e.seq ?? '')]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(searchVal);
    });

    const searchInput = el('input', {
      className: 'filter-input',
      id: 'event-search-input',
      type: 'search',
      placeholder: 'Filter by event type, correlation ID, source, or summary...',
      'aria-label': 'Filter events',
    });
    searchInput.value = stateCache.eventSearch || '';
    searchInput.addEventListener('input', () => {
      stateCache.eventSearch = searchInput.value;
      renderEvents(stateCache.events);
    });

    const outcomeSelect = el('select', {
      className: 'filter-select',
      id: 'event-outcome-filter',
      'aria-label': 'Filter events by outcome',
    }, [
      el('option', { value: 'ALL', text: 'All outcomes' }),
      el('option', { value: 'SUCCESS', text: 'Committed / OK' }),
      el('option', { value: 'ISSUE', text: 'Failures / Other' }),
    ]);
    outcomeSelect.value = outcomeVal;
    outcomeSelect.addEventListener('change', () => {
      stateCache.eventOutcomeFilter = outcomeSelect.value;
      renderEvents(stateCache.events);
    });

    const panel = el('div', { className: 'panel', id: 'event-timeline-panel' }, [
      el('h2', { text: `Event Timeline (${filteredEvents.length} of ${allEvents.length} sanitized events)` }),
      el('div', { className: 'filter-bar' }, [searchInput, outcomeSelect]),
    ]);

    if (data && (data.cursorRecoveryState === 'RECOVERED' || data.recoveredFromCursorExpired)) {
      panel.appendChild(el('div', {
        className: 'banner',
        style: 'margin:0 0 12px',
        text: `Cursor expired; recovered event stream from sinceSeq=${data.recoveredSinceSeq} (oldestAvailableSeq=${data.oldestAvailableSeq}).`,
      }));
    } else if (data && (data.resyncRequired || data.cursorRecoveryState === 'RECOVERY_FAILED')) {
      const cachedNote = allEvents.length > 0 ? ' Showing cached events.' : '';
      panel.appendChild(el('div', {
        className: 'banner error',
        style: 'margin:0 0 12px',
        text: `Cursor expired (${data.reason || 'CURSOR_EXPIRED'}): recovery failed (${data.error || 'unknown error'}).${cachedNote}`,
      }));
    } else if (data && !data.ok && data.error) {
      panel.appendChild(el('div', { className: 'recovery-box', text: `Broker error: ${data.error}` }));
    }

    if (filteredEvents.length === 0) {
      const emptyMsg = (data && (data.resyncRequired || data.cursorRecoveryState === 'RECOVERY_FAILED'))
        ? 'Event cursor expired and recovery failed; no cached events available.'
        : 'No matching events returned by Broker.';
      panel.appendChild(el('div', { className: 'empty-state', text: emptyMsg }));
      root.appendChild(panel);
      return;
    }

    panel.appendChild(el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Seq & Time' }),
          el('th', { text: 'Event Type' }),
          el('th', { text: 'Flow' }),
          el('th', { text: 'Outcome' }),
          el('th', { text: 'Detail' }),
        ]),
      ]),
      el('tbody', {}, filteredEvents.map((e) => {
        const detailToggle = el('details', {}, [
          el('summary', { className: 'mono', text: e.summary ? e.summary.slice(0, 60) : 'Inspect' }),
          el('div', { className: 'mono muted', text: `Correlation ID: ${e.correlationId || '—'}` }),
          el('div', { className: 'mono', text: `Summary: ${e.summary || '—'}` }),
        ]);
        return el('tr', {}, [
          el('td', { className: 'mono', text: `#${e.seq ?? '-'} · ${e.timestamp || '-'}` }),
          el('td', { className: 'mono', text: e.eventType }),
          el('td', { className: 'mono', text: `${e.source} → ${e.destination}` }),
          el('td', {}, [badge(e.outcome)]),
          el('td', {}, [detailToggle]),
        ]);
      })),
    ]));
    root.appendChild(panel);
  }

  // Page G: Diagnostics
  function renderEdgeNativeMessagingCard(edgeStatus) {
    const panel = el('div', { id: 'edge-nm-status-card' });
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

  function renderDiagnostics(overview, brokerStatus, edgeStatus, componentsData, diagRunData) {
    stateCache.diagnostics = { overview, brokerStatus, edgeStatus, componentsData, diagRunData };
    const root = document.getElementById('view-diagnostics');
    clear(root);

    const layers = (overview && overview.brokerLayers) || {};
    const comps = (componentsData && componentsData.components) || {};
    const mcp = comps.mcp || null;
    const ext = comps.extension || null;

    // Group 1: Broker Transport & Protocol Layers
    const layersGroup = el('details', { className: 'diag-group', id: 'diag-group-layers', open: 'open' }, [
      el('summary', { className: 'diag-summary' }, [
        el('span', { text: '1. Broker Transport, Protocol & Communication Evidence' }),
        badge(layers.requestSucceeded ? 'VERIFIED_OK' : (layers.serviceResponding ? 'ERROR' : 'UNREACHABLE')),
      ]),
      el('div', { className: 'grid-4' }, [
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
      ]),
      el('p', { className: 'mono', text: `Last Successful Broker Request: ${(overview && overview.lastSuccessfulCommunicationAt) || 'NONE'}` }),
      el('p', { className: 'mono', text: `Last Error: ${(overview && overview.lastErrorAt) ? `${overview.lastErrorAt} (${overview.lastError})` : 'NONE'}` }),
    ]);
    root.appendChild(layersGroup);

    // Group 2: Edge Native Messaging Registration & Manifest Verification
    const edgeBad = edgeStatus && edgeStatus.status !== 'REGISTERED_VALID';
    const edgeAttrs = { className: 'diag-group', id: 'diag-group-edge-nm' };
    if (edgeBad) edgeAttrs.open = 'open';
    const edgeGroup = el('details', edgeAttrs, [
      el('summary', { className: 'diag-summary' }, [
        el('span', { text: '2. Edge Native Messaging Registration & Manifest Verification' }),
        badge((edgeStatus && edgeStatus.status) || 'UNKNOWN'),
      ]),
      renderEdgeNativeMessagingCard(edgeStatus),
    ]);
    root.appendChild(edgeGroup);

    // Group 3: Detailed MCP & Extension Host Probe Results
    const probeHasIssue = Boolean((mcp && mcp.lastError) || (ext && ext.lastError));
    const probesAttrs = { className: 'diag-group', id: 'diag-group-probes' };
    if (probeHasIssue || (mcp && mcp.details) || (ext && ext.details)) probesAttrs.open = 'open';
    const probesBody = el('div', { id: 'diagnostics-probes-section' }, [
      el('p', {
        className: 'mono',
        text: mcp
          ? `MCP Bridge (${mcp.state}): probedAt=${mcp.lastProbedAt || 'NONE'}, ownership=${mcp.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}, details=${mcp.details ? JSON.stringify(mcp.details) : 'NONE'}`
          : 'MCP Bridge: unavailable',
      }),
      mcp && mcp.lastError
        ? el('div', { className: 'recovery-box', text: `MCP Error (${mcp.lastError.code || 'ERROR'}): ${mcp.lastError.message}` })
        : null,
      el('p', {
        className: 'mono',
        text: ext
          ? `Extension Host (${ext.state}): probedAt=${ext.lastProbedAt || 'NONE'}, ownership=${ext.probeOwnership || 'GOVERNANCE_SHORT_LIVED_STDIO'}, details=${ext.details ? JSON.stringify(ext.details) : 'NONE'}`
          : 'Extension Host: unavailable',
      }),
      ext && ext.lastError
        ? el('div', { className: 'recovery-box', text: `Host Error (${ext.lastError.code || 'ERROR'}): ${ext.lastError.message}` })
        : null,
    ]);
    const probesGroup = el('details', probesAttrs, [
      el('summary', { className: 'diag-summary' }, [
        el('span', { text: '3. Detailed Bridge Probe Output & Technical Errors' }),
        badge(probeHasIssue ? 'ERROR' : ((mcp && mcp.state) || 'UNKNOWN')),
      ]),
      probesBody,
    ]);
    root.appendChild(probesGroup);

    // Group 4: On-Demand Read-Only Diagnostics Runner & Missing Broker Interfaces
    const runBtn = el('button', { className: 'btn', id: 'btn-run-diagnostics', type: 'button', text: 'Run Read-Only Diagnostics' });
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      runBtn.textContent = 'Running...';
      try {
        latestDiagnostics = await apiPost('/api/diagnostics/run', {});
        renderDiagnostics(
          overview,
          brokerStatus,
          edgeStatus,
          componentsData,
          latestDiagnostics
        );
      } catch (err) {
        setBanner(`Diagnostics failed: ${err.message}`, true);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = 'Run Read-Only Diagnostics';
      }
    });

    const runnerAttrs = { className: 'diag-group', id: 'diag-group-runner', open: 'open' };
    const runnerGroup = el('details', runnerAttrs, [
      el('summary', { className: 'diag-summary' }, [
        el('span', { text: '4. Read-Only Diagnostics Runner & Contract Gaps' }),
        badge(diagRunData && diagRunData.executedAt ? 'OBSERVED' : 'READY'),
      ]),
      el('p', { className: 'muted', text: 'Executes only supported read-only Broker checks. Arbitrary commands and direct probing are disabled.' }),
      runBtn,
    ]);

    if (diagRunData && Array.isArray(diagRunData.checks)) {
      runnerGroup.appendChild(el('p', { className: 'mono muted', text: `Last run: ${diagRunData.executedAt}` }));
      runnerGroup.appendChild(el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Check' }),
            el('th', { text: 'Supported' }),
            el('th', { text: 'Status' }),
            el('th', { text: 'Latency' }),
            el('th', { text: 'Detail' }),
          ]),
        ]),
        el('tbody', {}, diagRunData.checks.map((c) => el('tr', {}, [
          el('td', { text: c.name }),
          el('td', { className: 'mono', text: c.supported ? 'YES' : 'MISSING_CONTRACT' }),
          el('td', {}, [badge(c.status)]),
          el('td', { className: 'mono', text: c.latencyMs !== null ? `${c.latencyMs} ms` : '—' }),
          el('td', { className: 'mono', text: c.detail }),
        ]))),
      ]));
    }

    if (overview && Array.isArray(overview.missingInterfaces) && overview.missingInterfaces.length > 0) {
      runnerGroup.appendChild(el('details', { style: 'margin-top:12px' }, [
        el('summary', { className: 'mono muted', text: `Missing Broker Interfaces (${overview.missingInterfaces.length})` }),
        el('ul', { className: 'clean-list', style: 'margin-top:8px' }, overview.missingInterfaces.map((m) => el('li', { className: 'mono', text: m }))),
      ]));
    }

    root.appendChild(runnerGroup);
  }

  async function refreshActiveView() {
    if (hasQuit) return;
    const seq = ++refreshSeq;
    const view = activeView;
    try {
      if (view === 'dashboard') {
        const [overviewRes, componentsRes, edgeRes, eventsRes] = await Promise.all([
          apiGet('/api/overview'),
          apiGet('/api/lifecycle/components').catch(() => null),
          apiGet('/api/edge/native-messaging/status').catch(() => null),
          apiGet('/api/events?limit=5').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderDashboard(overviewRes, componentsRes, edgeRes, eventsRes);
      } else if (view === 'connections') {
        const [connRes, componentsRes, edgeRes] = await Promise.all([
          apiGet('/api/connections'),
          apiGet('/api/lifecycle/components').catch(() => null),
          apiGet('/api/edge/native-messaging/status').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderConnections(connRes, componentsRes, edgeRes);
      } else if (view === 'operations') {
        const [brokerRes, componentsRes] = await Promise.all([
          apiGet('/api/broker/status').catch(() => null),
          apiGet('/api/lifecycle/components').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderOperations(brokerRes, componentsRes);
      } else if (view === 'credentials') {
        clearTransientPoll();
        const [credRes, brokerRes] = await Promise.all([
          apiGet('/api/credentials/status'),
          apiGet('/api/broker/status').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderCredentials(credRes, brokerRes);
      } else if (view === 'tasks') {
        clearTransientPoll();
        const taskRes = await apiGet('/api/tasks');
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderTasks(taskRes);
      } else if (view === 'events') {
        clearTransientPoll();
        const evRoot = document.getElementById('view-events');
        if (evRoot && !evRoot.hasChildNodes()) {
          evRoot.appendChild(el('div', { className: 'panel' }, [
            el('div', { className: 'empty-state', text: 'Loading events (recovering expired cursor if needed)...' }),
          ]));
        }
        const evRes = await apiGet('/api/events');
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderEvents(evRes);
      } else if (view === 'diagnostics') {
        clearTransientPoll();
        const [overviewRes, brokerRes, edgeRes, componentsRes] = await Promise.all([
          apiGet('/api/overview'),
          apiGet('/api/broker/status').catch(() => null),
          apiGet('/api/edge/native-messaging/status').catch(() => null),
          apiGet('/api/lifecycle/components').catch(() => null),
        ]);
        if (seq !== refreshSeq || view !== activeView || hasQuit) return;
        renderDiagnostics(overviewRes, brokerRes, edgeRes, componentsRes, latestDiagnostics);
      }
    } catch (err) {
      if (seq !== refreshSeq || hasQuit) return;
      setBanner(`Owner Console API error: ${err.message}`, true);
    }
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.getAttribute('data-view'));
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
        const recovered = await tryLauncherExchangeOnce();
        if (recovered) {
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
        const res = await apiPost('/api/auth/bootstrap', { code }, false);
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

  const quitBtn = document.getElementById('quit-governance-btn');
  if (quitBtn) {
    quitBtn.addEventListener('click', async () => {
      if (hasQuit || inFlightOps.quit) return;
      const confirmMsg = 'Quit Governance Owner Console?\n\nThis stops the Owner Console backend and launcher coordinator and closes this window.\nGovernance Broker will continue running in the background (use Stop Broker separately to stop Broker).';
      if (typeof window.confirm === 'function' && !window.confirm(confirmMsg)) {
        return;
      }
      inFlightOps.quit = true;
      rerenderActiveFromCache();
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

  const refreshBtn = document.getElementById('refresh-btn');
  if (refreshBtn) refreshBtn.addEventListener('click', refreshActiveView);
  initSession();
})();

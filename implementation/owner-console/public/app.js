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
    if (/^(VERIFIED_OK|PASS|HEALTHY|REACHABLE_LISTENER|ACTIVE|OBSERVED|committed|true|RUNNING_SUPERVISED|PROVISIONED|REGISTERED)$/i.test(s)) cls = 'badge badge-ok';
    else if (/^(PAUSED|STALE|OFFLINE|EXPIRATION_PENDING|NONE_REGISTERED|HALTED|ATTACHED_EXTERNAL|STARTING|STOPPING|RESTARTING|STALE_LOCK_DETECTED|NOT_REGISTERED)$/i.test(s)) cls = 'badge badge-warn';
    else if (/^(FAIL|UNREACHABLE|ERROR|AUTH_OR_PROTOCOL_ERROR|AUTH_ERROR|failure_or_halt|false|PORT_CONFLICT|CREDENTIAL_ERROR|CREDENTIAL_NOT_PROVISIONED|CREDENTIAL_CORRUPT|CREDENTIAL_ACL_INVALID|MANIFEST_MISSING|MANIFEST_INVALID|LAUNCHER_MISSING|EXTENSION_ID_MISMATCH|HOST_NAME_MISMATCH)$/i.test(s)) cls = 'badge badge-err';
    return el('span', { className: cls, text: s });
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
    const mainViews = document.getElementById('main-views');
    const logoutBtn = document.getElementById('logout-btn');
    const refreshBtn = document.getElementById('refresh-btn');
    if (authPanel) authPanel.classList.toggle('hidden', isAuthed);
    if (mainViews) mainViews.classList.toggle('hidden', !isAuthed);
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !isAuthed);
    if (refreshBtn) refreshBtn.disabled = !isAuthed;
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

  async function runLifecycleAction(path, bodyObj, confirmMsg) {
    if (confirmMsg && typeof window.confirm === 'function' && !window.confirm(confirmMsg)) {
      return;
    }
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
  }

  function renderBrokerLifecycleCard(status) {
    const panel = el('div', { className: 'panel', id: 'broker-lifecycle-card' }, [
      el('h2', { text: 'Broker Lifecycle Supervisor' }),
    ]);
    if (!status) {
      panel.appendChild(el('div', { className: 'empty-state', text: 'Broker lifecycle status unavailable.' }));
      return panel;
    }

    const st = status.state || 'UNKNOWN';
    const isSupervised = st === 'RUNNING_SUPERVISED';
    const isExternal = st === 'ATTACHED_EXTERNAL';
    const isStopped = st === 'STOPPED' || st === 'ERROR' || st === 'CREDENTIAL_ERROR';
    const isStaleLock = st === 'STALE_LOCK_DETECTED';
    const isExternalOrConflict = isExternal || st === 'PORT_CONFLICT';
    const canForceTimeout = Boolean(status.lastError && status.lastError.code === 'GRACEFUL_SHUTDOWN_TIMEOUT');

    const kv = el('div', { className: 'kv-grid' }, [
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Lifecycle State' }),
        badge(st),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Ownership' }),
        badge(status.ownership || 'NONE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'PID / Port' }),
        el('div', { className: 'mono', text: `${status.pid ?? '—'} @ ${status.host || '127.0.0.1'}:${status.port ?? 5761}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Authenticated Health' }),
        status.health
          ? badge(status.health.paused ? 'PAUSED' : 'VERIFIED_OK')
          : badge('UNREACHABLE'),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Queue / Tasks' }),
        el('div', { className: 'mono', text: status.health ? `paused=${status.health.paused}, tasks=${status.health.taskCount}` : '—' }),
      ]),
      el('div', {}, [
        el('div', { className: 'metric-label', text: 'Last Operation' }),
        el('div', { className: 'mono', text: status.lastOperation ? `${status.lastOperation.action} (${status.lastOperation.status})` : 'NONE' }),
      ]),
    ]);
    panel.appendChild(kv);

    if (status.processIdentity) {
      panel.appendChild(el('p', {
        className: 'mono muted',
        text: `Verified Process: PID ${status.processIdentity.pid} | SID ${status.processIdentity.ownerSid || 'UNKNOWN'} | StateDir ${status.processIdentity.stateDir}`,
      }));
    }

    if (status.staleLock) {
      panel.appendChild(el('p', {
        className: 'mono',
        text: `Stale Lock: PID=${status.staleLock.pid ?? 'unknown'}, startedAt=${status.staleLock.startedAt || 'unknown'}, pidAlive=${status.staleLock.pidAlive}, pidReused=${status.staleLock.pidReused}`,
      }));
    }

    const startBtn = el('button', { className: 'btn', id: 'btn-broker-start', type: 'button', text: 'Start Broker' });
    startBtn.disabled = !isStopped;
    startBtn.addEventListener('click', () => runLifecycleAction('/api/broker/start', { confirm: true }));

    const stopBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-stop', type: 'button', text: 'Stop Broker' });
    stopBtn.disabled = !isSupervised;
    stopBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/stop',
      { confirm: true },
      `Stop supervised Governance Broker (PID ${status.pid}) gracefully?`
    ));

    const restartBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-restart', type: 'button', text: 'Restart Broker' });
    restartBtn.disabled = !isSupervised;
    restartBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/restart',
      { confirm: true },
      `Restart supervised Governance Broker (PID ${status.pid})?`
    ));

    const adoptBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-adopt', type: 'button', text: 'Adopt / Inspect External' });
    adoptBtn.disabled = !isExternalOrConflict;
    adoptBtn.addEventListener('click', () => runLifecycleAction('/api/broker/adopt', {}));

    const recoverBtn = el('button', { className: 'btn btn-secondary', id: 'btn-broker-recover-lock', type: 'button', text: 'Recover Stale Lock' });
    recoverBtn.disabled = !isStaleLock;
    recoverBtn.addEventListener('click', () => runLifecycleAction(
      '/api/broker/recover-stale-lock',
      { confirm: true },
      `Archive and remove stale .broker.lock (PID ${status.staleLock ? status.staleLock.pid : 'unknown'})?`
    ));

    const btnRow = el('div', { className: 'btn-row' }, [startBtn, stopBtn, restartBtn, adoptBtn, recoverBtn]);

    if (isExternal) {
      const extStopBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-stop-external', type: 'button', text: 'Explicit External Stop...' });
      extStopBtn.addEventListener('click', () => runLifecycleAction(
        '/api/broker/stop',
        { confirm: true, allowExternalStop: true },
        `WARNING: Broker PID ${status.pid} is externally owned (${status.stateDir}). Re-verify identity and send graceful shutdown?`
      ));
      btnRow.appendChild(extStopBtn);
    }

    if (canForceTimeout) {
      const forceBtn = el('button', { className: 'btn btn-danger', id: 'btn-broker-force-stop', type: 'button', text: 'Force Stop After Timeout...' });
      forceBtn.addEventListener('click', () => runLifecycleAction(
        '/api/broker/stop',
        { confirm: true, allowExternalStop: isExternal, forceAfterTimeout: true },
        `Graceful shutdown timed out for PID ${status.pid}. Re-verify process identity and terminate PID?`
      ));
      btnRow.appendChild(forceBtn);
    }

    panel.appendChild(btnRow);

    if (status.lastError || status.recoveryGuidance) {
      const errText = status.lastError
        ? `${status.lastError.code}: ${status.lastError.message}`
        : '';
      const recText = status.recoveryGuidance ? `Recovery: ${status.recoveryGuidance}` : '';
      panel.appendChild(el('div', {
        className: 'recovery-box',
        text: [errText, recText].filter(Boolean).join(' — '),
      }));
    }

    return panel;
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

  function renderDashboard(data, brokerStatus, credStatus, edgeStatus) {
    const root = document.getElementById('view-dashboard');
    clear(root);

    document.getElementById('broker-target').textContent = data.brokerTarget || 'http://127.0.0.1:5761';
    document.getElementById('last-poll').textContent = `Checked ${data.checkedAt}`;

    if (data.warnings && data.warnings.length > 0) {
      setBanner(data.warnings.join(' | '), !data.brokerLayers.requestSucceeded);
    } else {
      setBanner(null, false);
    }

    root.appendChild(renderBrokerLifecycleCard(brokerStatus));
    root.appendChild(renderCredentialsCard(credStatus));
    root.appendChild(renderEdgeNativeMessagingCard(edgeStatus));

    const layers = data.brokerLayers || {};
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
    try {
      if (activeView === 'dashboard') {
        const [overviewRes, brokerRes, credRes, edgeRes] = await Promise.all([
          apiGet('/api/overview'),
          apiGet('/api/broker/status').catch(() => null),
          apiGet('/api/credentials/status').catch(() => null),
          apiGet('/api/edge/native-messaging/status').catch(() => null),
        ]);
        renderDashboard(overviewRes, brokerRes, credRes, edgeRes);
      }
      else if (activeView === 'connections') renderConnections(await apiGet('/api/connections'));
      else if (activeView === 'tasks') renderTasks(await apiGet('/api/tasks'));
      else if (activeView === 'events') {
        const evRoot = document.getElementById('view-events');
        if (!evRoot.hasChildNodes()) {
          evRoot.appendChild(el('div', { className: 'panel' }, [
            el('div', { className: 'empty-state', text: 'Loading events (recovering expired cursor if needed)...' }),
          ]));
        }
        renderEvents(await apiGet('/api/events'));
      } else if (activeView === 'diagnostics') renderDiagnostics(latestDiagnostics);
    } catch (err) {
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

  document.getElementById('refresh-btn').addEventListener('click', refreshActiveView);
  initSession();
})();

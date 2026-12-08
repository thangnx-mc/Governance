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
    if (/^(VERIFIED_OK|PASS|HEALTHY|REACHABLE_LISTENER|ACTIVE|OBSERVED|committed|true)$/i.test(s)) cls = 'badge badge-ok';
    else if (/^(PAUSED|STALE|OFFLINE|EXPIRATION_PENDING|NONE_REGISTERED|HALTED)$/i.test(s)) cls = 'badge badge-warn';
    else if (/^(FAIL|UNREACHABLE|ERROR|AUTH_OR_PROTOCOL_ERROR|AUTH_ERROR|failure_or_halt|false)$/i.test(s)) cls = 'badge badge-err';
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

  function renderDashboard(data) {
    const root = document.getElementById('view-dashboard');
    clear(root);

    document.getElementById('broker-target').textContent = data.brokerTarget || 'http://127.0.0.1:5761';
    document.getElementById('last-poll').textContent = `Checked ${data.checkedAt}`;

    if (data.warnings && data.warnings.length > 0) {
      setBanner(data.warnings.join(' | '), !data.brokerLayers.requestSucceeded);
    } else {
      setBanner(null, false);
    }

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
      if (activeView === 'dashboard') renderDashboard(await apiGet('/api/overview'));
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

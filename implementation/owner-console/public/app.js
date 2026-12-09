(function () {
  const VIEW_META = {
    overview: {
      title: 'Overview',
      subtitle: 'System health, active integrations, and required Owner actions',
    },
    services: {
      title: 'Services & Integrations',
      subtitle: 'Lifecycle controls for Broker, PET Extension Bridge, and MCP Bridge',
    },
    activity: {
      title: 'Activity',
      subtitle: 'Live task queue and audited Event Foundation timeline',
    },
    security: {
      title: 'Security & Credentials',
      subtitle: 'Windows DPAPI role credentials, NTFS ACL health, and session boundaries',
    },
    diagnostics: {
      title: 'Diagnostics & Recovery',
      subtitle: 'Connectivity layers, Native Messaging inspection, and recovery tools',
    },
  };

  let activeView = 'overview';
  let activeActivityTab = 'tasks';
  let latestDiagnostics = null;
  let csrfToken = null;
  let refreshSeq = 0;
  let hasQuit = false;
  let transientPollTimer = null;
  let sessionRecoverInFlight = null;
  let activeTheme = 'dark';
  let confirmResolver = null;

  const inFlightOps = {
    broker: false,
    mcp: false,
    extension: false,
    autostart: false,
    quit: false,
    diagnostics: false,
  };

  const stateCache = {
    overview: null,
    componentsData: null,
    edgeStatus: null,
    brokerStatus: null,
    credsStatus: null,
    connData: null,
    petStatus: null,
    tasks: null,
    selectedTaskId: null,
    taskStateFilter: 'ALL',
    events: null,
    eventSearch: '',
    eventOutcomeFilter: 'ALL',
    expandedEventSeq: null,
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
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function badge(label, toneOverride = null) {
    const s = String(label || 'UNKNOWN');
    let cls = 'badge badge-unk';
    if (toneOverride) {
      cls = `badge badge-${toneOverride}`;
    } else if (/^(VERIFIED_OK|PASS|HEALTHY|REACHABLE_LISTENER|ACTIVE|OBSERVED|committed|true|RUNNING_SUPERVISED|PROVISIONED|REGISTERED|READY|COMPLETED|ENABLED|SYSTEM READY)$/i.test(s)) {
      cls = 'badge badge-ok';
    } else if (/^(PAUSED|PAUSED_IN_SESSION|STALE|OFFLINE|EXPIRATION_PENDING|NONE_REGISTERED|HALTED|ATTACHED_EXTERNAL|STARTING|STOPPING|RESTARTING|PROBING|DEGRADED|STALE_LOCK_DETECTED|NOT_REGISTERED|RUNNING|PENDING|INTERRUPTED|CANCELLING|DISABLED_BY_OWNER|ATTENTION_REQUIRED)$/i.test(s)) {
      cls = 'badge badge-warn';
    } else if (/^(FAIL|UNREACHABLE|ERROR|AUTH_OR_PROTOCOL_ERROR|AUTH_ERROR|failure_or_halt|false|PORT_CONFLICT|CREDENTIAL_ERROR|CREDENTIAL_NOT_PROVISIONED|CREDENTIAL_CORRUPT|CREDENTIAL_ACL_INVALID|MANIFEST_MISSING|MANIFEST_INVALID|LAUNCHER_MISSING|EXTENSION_ID_MISMATCH|HOST_NAME_MISMATCH|FAILED|CANCELLED|DISABLED|PET_DISABLED|STOPPED)$/i.test(s)) {
      cls = 'badge badge-err';
    }
    return el('span', { className: cls, text: s });
  }

  function setDotClass(elId, tone) {
    const dot = document.getElementById(elId);
    if (!dot) return;
    dot.className = `status-dot dot-${tone || 'unk'}`;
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

  function pushToast(message, isError = false) {
    const region = document.getElementById('toast-region');
    if (!region || !message) return;
    const toast = el('div', {
      className: `toast ${isError ? 'toast-err' : 'toast-ok'}`,
      text: message,
    });
    region.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 4500);
  }

  function openConfirmDialog({ title, body, meta, confirmLabel = 'Confirm', danger = false }) {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const bodyEl = document.getElementById('confirm-modal-body');
    const metaEl = document.getElementById('confirm-modal-meta');
    const confirmBtn = document.getElementById('confirm-modal-confirm');
    const cancelBtn = document.getElementById('confirm-modal-cancel');
    if (!modal || !titleEl || !bodyEl || !confirmBtn || !cancelBtn) {
      return Promise.resolve(false);
    }

    if (confirmResolver) {
      confirmResolver(false);
      confirmResolver = null;
    }

    titleEl.textContent = title || 'Confirm Action';
    bodyEl.textContent = body || '';
    if (metaEl) {
      metaEl.textContent = meta || '';
      metaEl.classList.toggle('hidden', !meta);
    }
    confirmBtn.textContent = confirmLabel;
    confirmBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    modal.classList.remove('hidden');

    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function settleConfirmDialog(accepted) {
    const modal = document.getElementById('confirm-modal');
    if (modal) modal.classList.add('hidden');
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(Boolean(accepted));
    }
  }

  function getPaletteCommands() {
    const commands = [
      { id: 'nav-overview', label: 'Go to Overview', hint: 'View', run: () => switchView('overview') },
      { id: 'nav-services', label: 'Go to Services & Integrations', hint: 'View', run: () => switchView('services') },
      { id: 'nav-activity', label: 'Go to Activity (Tasks & Events)', hint: 'View', run: () => switchView('activity') },
      { id: 'nav-security', label: 'Go to Security & Credentials', hint: 'View', run: () => switchView('security') },
      { id: 'nav-diagnostics', label: 'Go to Diagnostics & Recovery', hint: 'View', run: () => switchView('diagnostics') },
      { id: 'act-refresh', label: 'Refresh All Status', hint: 'Action', run: () => refreshCurrentView({ forceRefresh: true }) },
      { id: 'act-autostart', label: 'Run Auto-start All', hint: 'Lifecycle', run: () => runLifecycleAction('/api/lifecycle/autostart', {}, 'autostart', 'Auto-start All completed.') },
      { id: 'act-probe-mcp', label: 'Probe MCP Bridge', hint: 'Probe', run: () => runLifecycleAction('/api/mcp/probe', {}, 'mcp', 'MCP Bridge probe completed.') },
      { id: 'act-probe-ext', label: 'Probe Extension Host (PET)', hint: 'Probe', run: () => runLifecycleAction('/api/extension/probe', {}, 'extension', 'Extension Host probe completed.') },
      { id: 'act-diag', label: 'Run Full Diagnostics', hint: 'Diagnostics', run: () => runDiagnosticsAction() },
      { id: 'act-theme', label: activeTheme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme', hint: 'Appearance', run: () => toggleTheme() },
      { id: 'act-quit', label: 'Quit Governance Owner Console', hint: 'Session', run: () => handleQuitGovernance() },
    ];
    return commands;
  }

  function renderCommandList(filterText = '') {
    const list = document.getElementById('cmd-list');
    if (!list) return;
    clear(list);
    const q = String(filterText || '').trim().toLowerCase();
    const matches = getPaletteCommands().filter((c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
    if (matches.length === 0) {
      list.appendChild(el('div', { className: 'muted', text: 'No matching commands.' }));
      return;
    }
    for (const item of matches) {
      const btn = el('button', { className: 'cmd-item', type: 'button', 'data-cmd-id': item.id }, [
        el('span', { text: item.label }),
        el('span', { className: 'pill-mono mono', text: item.hint }),
      ]);
      btn.addEventListener('click', () => {
        closeCommandPalette();
        void item.run();
      });
      list.appendChild(btn);
    }
  }

  function openCommandPalette() {
    const modal = document.getElementById('cmd-modal');
    const input = document.getElementById('cmd-search');
    if (!modal || !input) return;
    modal.classList.remove('hidden');
    input.value = '';
    renderCommandList('');
    if (typeof input.focus === 'function') input.focus();
  }

  function closeCommandPalette() {
    const modal = document.getElementById('cmd-modal');
    if (modal) modal.classList.add('hidden');
  }

  function toggleTheme() {
    activeTheme = activeTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', activeTheme);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) btn.textContent = activeTheme === 'dark' ? 'Light Mode' : 'Dark Mode';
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
    const b = componentsData.components && componentsData.components.broker;
    const m = componentsData.components && componentsData.components.mcp;
    const e = componentsData.components && componentsData.components.extension;
    const isTransient = Boolean(
      componentsData.autostartInFlight ||
      (b && (b.state === 'STARTING' || b.state === 'STOPPING' || b.state === 'RESTARTING')) ||
      (m && m.state === 'PROBING') ||
      (e && e.state === 'PROBING')
    );
    if (isTransient) {
      transientPollTimer = setTimeout(() => {
        transientPollTimer = null;
        if (!hasQuit) void refreshCurrentView();
      }, 900);
    }
  }

  function showAuth(message, isError = false) {
    document.getElementById('auth-panel').classList.remove('hidden');
    document.getElementById('main-views').classList.add('hidden');
    const quitBtn = document.getElementById('quit-governance-btn');
    if (quitBtn) quitBtn.classList.add('hidden');
    const msgEl = document.getElementById('auth-fallback-msg');
    if (msgEl) msgEl.textContent = message || '';
    setBanner(message || '', isError);
  }

  function showMain() {
    document.getElementById('auth-panel').classList.add('hidden');
    document.getElementById('quit-screen').classList.add('hidden');
    document.getElementById('main-views').classList.remove('hidden');
    const quitBtn = document.getElementById('quit-governance-btn');
    if (quitBtn) quitBtn.classList.remove('hidden');
    setBanner('', false);
  }

  function showQuitScreen(message) {
    hasQuit = true;
    clearTransientPoll();
    csrfToken = null;
    document.getElementById('auth-panel').classList.add('hidden');
    document.getElementById('main-views').classList.add('hidden');
    const quitBtn = document.getElementById('quit-governance-btn');
    if (quitBtn) quitBtn.classList.add('hidden');
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) refreshBtn.disabled = true;
    const screen = document.getElementById('quit-screen');
    const msgEl = document.getElementById('quit-screen-msg');
    if (msgEl && message) msgEl.textContent = message;
    if (screen) screen.classList.remove('hidden');
    setBanner('', false);
  }

  async function apiFetch(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      if (csrfToken) headers['x-governance-csrf'] = csrfToken;
    }
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && options.allowSessionRecover !== false && !hasQuit) {
      const recovered = await tryRecoverSession();
      if (recovered) {
        return apiFetch(url, { ...options, allowSessionRecover: false });
      }
      csrfToken = null;
      showAuth('Owner session expired or locked. Request or enter a Named Pipe bootstrap code to unlock.', false);
      const authErr = new Error(data.error || 'Authentication required.');
      authErr.statusCode = 401;
      throw authErr;
    }
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.statusCode = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function tryRecoverSession() {
    if (sessionRecoverInFlight) return sessionRecoverInFlight;
    sessionRecoverInFlight = (async () => {
      try {
        const ex = await apiFetch('/api/auth/launcher-exchange', {
          method: 'POST',
          body: {},
          allowSessionRecover: false,
        });
        if (ex && ex.ok && ex.csrfToken) {
          csrfToken = ex.csrfToken;
          return true;
        }
      } catch {}
      return false;
    })().finally(() => {
      sessionRecoverInFlight = null;
    });
    return sessionRecoverInFlight;
  }

  function updateSidebarIndicators(componentsData, credsStatus) {
    const broker = componentsData?.components?.broker;
    const mcp = componentsData?.components?.mcp;
    const ext = componentsData?.components?.extension;

    const engineEl = document.getElementById('sidebar-engine-status');
    if (engineEl) {
      clear(engineEl);
      let tone = 'unk';
      let label = 'Engine: Checking...';
      if (broker) {
        if (broker.healthVerified && (broker.state === 'RUNNING_SUPERVISED' || broker.state === 'ATTACHED_EXTERNAL')) {
          tone = 'ok';
          label = `Broker Running (${broker.pid || 'OK'})`;
        } else if (broker.state === 'STOPPED') {
          tone = 'warn';
          label = 'Broker Stopped';
        } else {
          tone = 'err';
          label = `Broker: ${broker.state}`;
        }
      }
      engineEl.appendChild(el('span', { className: `status-dot dot-${tone}`, 'aria-hidden': 'true' }));
      engineEl.appendChild(el('span', { className: 'engine-pill-text', text: label }));
    }

    const overall = computeOverallStatus(componentsData, stateCache.edgeStatus);
    setDotClass('nav-dot-overview', overall.tone);

    const anySvcIssue = !broker || !broker.healthVerified || (mcp && mcp.state !== 'READY') || (ext && ext.state !== 'READY');
    setDotClass('nav-dot-services', broker && broker.healthVerified && !anySvcIssue ? 'ok' : (broker && broker.healthVerified ? 'warn' : 'err'));

    if (credsStatus && credsStatus.roles) {
      const allCredOk = ['owner', 'worker', 'pet'].every((r) => credsStatus.roles[r]?.ok);
      setDotClass('nav-dot-security', allCredOk ? 'ok' : 'err');
    }

    const nmOk = stateCache.edgeStatus && stateCache.edgeStatus.status === 'VERIFIED_OK';
    setDotClass('nav-dot-diagnostics', broker && broker.healthVerified && nmOk ? 'ok' : 'warn');
  }

  function computeOverallStatus(componentsData, edgeStatus) {
    const broker = componentsData?.components?.broker;
    const mcp = componentsData?.components?.mcp;
    const ext = componentsData?.components?.extension;
    const flags = componentsData?.manualStopFlags || {};

    if (!broker) return { label: 'UNKNOWN', tone: 'unk', detail: 'Broker status unavailable.' };
    if (broker.state === 'RUNNING_SUPERVISED' || broker.state === 'ATTACHED_EXTERNAL') {
      const mcpPaused = Boolean(flags.mcp || mcp?.monitoringPaused);
      const extPaused = Boolean(flags.extension || ext?.monitoringPaused);
      const mcpReady = Boolean(mcp && mcp.state === 'READY' && !mcpPaused);
      const extDisabled = Boolean(ext && (ext.state === 'DISABLED_BY_OWNER' || ext.petEnabled === false));
      const extReady = Boolean(ext && ext.state === 'READY' && !extPaused && !extDisabled);

      if (mcpReady && extReady && (!edgeStatus || edgeStatus.status === 'VERIFIED_OK')) {
        return {
          label: 'READY',
          tone: 'ok',
          detail: 'Broker, MCP Bridge, and PET Extension Host are healthy. External Antigravity Desktop and Edge Extension remain UNKNOWN.',
        };
      }
      if (extDisabled) {
        return {
          label: 'DEGRADED',
          tone: 'warn',
          detail: 'Broker is running, but PET access is DISABLED_BY_OWNER. External Antigravity Desktop and Edge Extension remain UNKNOWN.',
        };
      }
      if (mcpPaused || extPaused) {
        const pausedNames = [];
        if (mcpPaused) pausedNames.push('MCP Bridge');
        if (extPaused) pausedNames.push('Extension Bridge');
        const otherDegraded = (!mcpPaused && !mcpReady) || (!extPaused && !extReady);
        return {
          label: otherDegraded ? 'DEGRADED' : 'PAUSED_IN_SESSION',
          tone: 'warn',
          detail: `Broker is running; ${pausedNames.join(' and ')} readiness monitoring is paused for this session. External Antigravity Desktop and Edge Extension remain UNKNOWN.`,
        };
      }
      if (flags.broker) {
        return { label: 'PAUSED_IN_SESSION', tone: 'warn', detail: 'Broker manually stopped in current session.' };
      }
      return {
        label: 'DEGRADED',
        tone: 'warn',
        detail: 'Broker is running; review Services & Integrations or Diagnostics for integration status.',
      };
    }
    if (broker.state === 'STOPPED') {
      return {
        label: flags.broker ? 'PAUSED_IN_SESSION' : 'STOPPED',
        tone: 'warn',
        detail: flags.broker ? 'Broker manually stopped in this session.' : 'Governance Broker is stopped.',
      };
    }
    return {
      label: broker.state || 'ERROR',
      tone: 'err',
      detail: broker.recoveryGuidance || (broker.lastError && broker.lastError.message) || 'Broker requires attention.',
    };
  }

  function renderOverview(overview, componentsData, edgeStatus, tasksSnap, eventsSnap) {
    stateCache.overview = overview;
    stateCache.componentsData = componentsData;
    stateCache.edgeStatus = edgeStatus;

    const root = document.getElementById('view-overview');
    clear(root);

    const broker = componentsData?.components?.broker;
    const mcp = componentsData?.components?.mcp;
    const ext = componentsData?.components?.extension;
    const overall = computeOverallStatus(componentsData, edgeStatus);

    // 1. System Verdict Header Card
    const verdictBtnRow = el('div', { className: 'btn-row' });
    if (broker && broker.state === 'STOPPED') {
      const autoBtn = el('button', {
        id: 'overview-autostart-btn',
        className: 'btn btn-primary btn-sm',
        type: 'button',
        text: 'Start Governance',
      });
      autoBtn.disabled = inFlightOps.autostart;
      autoBtn.addEventListener('click', () => runLifecycleAction('/api/lifecycle/autostart', {}, 'autostart', 'Auto-start All completed.'));
      verdictBtnRow.appendChild(autoBtn);
    }
    const goSvcBtn = el('button', {
      id: 'ov-nav-services',
      className: 'btn btn-secondary btn-sm',
      type: 'button',
      text: 'Manage Services',
    });
    goSvcBtn.addEventListener('click', () => switchView('services'));
    verdictBtnRow.appendChild(goSvcBtn);

    root.appendChild(el('div', { className: 'verdict-card', id: 'overview-verdict-card' }, [
      el('div', {}, [
        el('div', { className: 'btn-row' }, [
          el('span', { className: 'muted', text: 'System Verdict' }),
          badge(overall.label, overall.tone),
        ]),
        el('div', { className: 'verdict-title', text: overall.label === 'READY' ? 'Governance is operational' : `Governance requires review (${overall.label})` }),
        el('div', { className: 'muted', text: overall.detail }),
      ]),
      verdictBtnRow,
    ]));

    // 2. Concise 4-Row Core Status Strip (no credential dumps, no key IDs, no NM diagnostics)
    const statusList = el('div', { className: 'status-list', id: 'overview-status-list' });

    const rows = [
      {
        id: 'ov-row-broker',
        title: 'Governance Broker',
        sub: broker
          ? `Ownership: ${broker.ownership}${broker.pid ? ` · PID ${broker.pid}` : ''}${overview?.brokerHealth ? ` · ${overview.brokerHealth.latencyMs} ms` : ''}`
          : 'Status unavailable',
        state: broker ? broker.state : 'UNKNOWN',
        view: 'services',
      },
      {
        id: 'ov-row-pet',
        title: 'PET & Edge Extension Bridge',
        sub: ext
          ? `Policy: ${ext.petEnabled === true ? 'Enabled' : (ext.petEnabled === false ? 'Disabled by Owner' : 'Unknown')} · Edge NM: ${(edgeStatus && edgeStatus.status) || 'UNKNOWN'} · Extension Attachment: UNKNOWN`
          : 'Status unavailable',
        state: ext ? ext.state : 'UNKNOWN',
        view: 'services',
      },
      {
        id: 'ov-row-mcp',
        title: 'MCP Bridge (broker-mcp.js)',
        sub: mcp
          ? `Readiness Probe: ${mcp.state}${mcp.details?.toolCount ? ` (${mcp.details.toolCount} tools)` : ''} · Antigravity Client: UNKNOWN`
          : 'Status unavailable',
        state: mcp ? mcp.state : 'UNKNOWN',
        view: 'services',
      },
      {
        id: 'ov-row-antigravity',
        title: 'Antigravity Desktop',
        sub: 'External client lifecycle is unmanaged by Governance',
        state: mcp && mcp.externalClientConnected === true ? 'VERIFIED_OK' : 'UNKNOWN',
        view: 'services',
      },
    ];

    for (const r of rows) {
      const btn = el('button', { className: 'btn btn-ghost btn-sm', type: 'button', text: 'Open' });
      btn.addEventListener('click', () => switchView(r.view));
      statusList.appendChild(el('div', { className: 'status-row', id: r.id }, [
        el('div', { className: 'status-row-main' }, [
          el('div', { className: 'status-row-title', text: r.title }),
          el('div', { className: 'status-row-sub', text: r.sub }),
        ]),
        el('div', { className: 'status-row-right' }, [
          badge(r.state),
          btn,
        ]),
      ]));
    }
    root.appendChild(statusList);

    // 3. Actionable Warnings (only when present)
    const warnings = [];
    if (overview && Array.isArray(overview.warnings)) {
      for (const w of overview.warnings) warnings.push({ text: w, view: 'security' });
    }
    if (ext && ext.petEnabled === false) {
      warnings.push({ text: 'PET access is currently disabled by Owner policy (Broker rejects pet role with 403 PET_DISABLED).', view: 'services' });
    }
    if (edgeStatus && edgeStatus.status && edgeStatus.status !== 'VERIFIED_OK') {
      warnings.push({ text: `Edge Native Messaging requires attention (${edgeStatus.status}).`, view: 'diagnostics' });
    }
    if (broker && broker.lastError && broker.lastError.message) {
      warnings.push({ text: `Broker error: ${broker.lastError.message}`, view: 'diagnostics' });
    }
    if (warnings.length > 0) {
      const warnPanel = el('div', { className: 'panel', id: 'overview-warnings' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', text: 'Actionable Warnings' }),
        ]),
      ]);
      const list = el('div', { style: 'display:flex;flex-direction:column;gap:8px;' });
      for (const w of warnings) {
        const inspectBtn = el('button', { className: 'btn btn-secondary btn-sm', type: 'button', text: 'Inspect' });
        inspectBtn.addEventListener('click', () => switchView(w.view));
        list.appendChild(el('div', { className: 'warning-item' }, [
          el('span', { text: w.text }),
          inspectBtn,
        ]));
      }
      warnPanel.appendChild(list);
      root.appendChild(warnPanel);
    }

    // 4. Compact Recent Activity Summary
    const actPanel = el('div', { className: 'panel', id: 'overview-recent-activity' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', text: 'Recent Activity' }),
        el('button', {
          id: 'ov-nav-activity',
          className: 'btn btn-ghost btn-sm',
          type: 'button',
          text: 'View All Activity',
        }),
      ]),
    ]);
    actPanel.querySelector('#ov-nav-activity')?.addEventListener?.('click', () => switchView('activity'));
    // In fake DOM harness querySelector may not exist; attach listener directly:
    const actBtn = actPanel.children[0].children[1];
    actBtn.addEventListener('click', () => switchView('activity'));

    const recentEvents = Array.isArray(eventsSnap?.events) ? eventsSnap.events.slice(0, 5) : [];
    const activeTasks = Array.isArray(tasksSnap?.tasks)
      ? tasksSnap.tasks.filter((t) => t.state === 'RUNNING' || t.state === 'QUEUED' || t.state === 'AWAITING_APPROVAL')
      : [];
    actPanel.appendChild(el('div', { className: 'muted', text: `Active queue tasks: ${activeTasks.length} · Recent events: ${recentEvents.length}` }));
    if (recentEvents.length > 0) {
      const table = el('table', { className: 'table', style: 'margin-top:8px;' });
      const tbody = el('tbody');
      for (const ev of recentEvents) {
        tbody.appendChild(el('tr', {}, [
          el('td', { className: 'mono', text: `#${ev.seq ?? '-'}` }),
          el('td', { text: ev.eventType || 'EVENT' }),
          el('td', {}, [badge(ev.outcome || 'UNKNOWN')]),
          el('td', { className: 'muted', text: ev.summary || '' }),
        ]));
      }
      table.appendChild(tbody);
      actPanel.appendChild(table);
    }
    root.appendChild(actPanel);
  }

  function renderServices(componentsData, brokerStatus, edgeStatus, connData, petStatus) {
    stateCache.componentsData = componentsData;
    stateCache.brokerStatus = brokerStatus;
    stateCache.edgeStatus = edgeStatus;
    stateCache.connData = connData;
    stateCache.petStatus = petStatus;

    const root = document.getElementById('view-services');
    clear(root);

    const broker = componentsData?.components?.broker || {};
    const mcp = componentsData?.components?.mcp || {};
    const ext = componentsData?.components?.extension || {};
    const flags = componentsData?.manualStopFlags || {};

    // 1. Governance Broker Lifecycle Card
    const brokerCard = el('div', { className: 'panel', id: 'broker-lifecycle-card' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', text: 'Governance Broker' }),
        el('div', { className: 'btn-row' }, [
          badge(broker.state || 'UNKNOWN'),
          badge(broker.ownership || 'NONE', 'unk'),
        ]),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', { className: 'kv-key', text: 'Endpoint' }),
        el('div', { className: 'mono', text: `http://127.0.0.1:${broker.port || brokerStatus?.port || 5761}` }),
        el('div', { className: 'kv-key', text: 'Process ID' }),
        el('div', { className: 'mono', text: broker.pid ? String(broker.pid) : 'Not running' }),
        el('div', { className: 'kv-key', text: 'Session Policy' }),
        el('div', { text: flags.broker ? 'Manually stopped in this session (auto-start suppressed)' : 'Auto-start enabled on launch' }),
        el('div', { className: 'kv-key', text: 'Last Operation' }),
        el('div', { className: 'muted', text: broker.lastOperation ? `${broker.lastOperation.action} (${broker.lastOperation.status}) — ${broker.lastOperation.detail || ''}` : 'None' }),
      ]),
    ]);

    const brokerBtns = el('div', { className: 'btn-row', style: 'margin-top:14px;' });
    const startBtn = el('button', { id: 'btn-broker-start', className: 'btn btn-primary btn-sm', type: 'button', text: 'Start Broker' });
    startBtn.disabled = inFlightOps.broker || !broker.capabilities?.canStart;
    startBtn.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: 'Start Governance Broker',
        body: 'Start the supervised Governance Broker process on 127.0.0.1:5761 using the Owner DPAPI credential.',
        meta: 'Reversible: Yes (can be stopped at any time). Clears session manual-stop flag.',
        confirmLabel: 'Start Broker',
      });
      if (ok) void runLifecycleAction('/api/broker/start', { confirm: true }, 'broker', 'Broker started.');
    });

    const stopBtn = el('button', { id: 'btn-broker-stop', className: 'btn btn-danger btn-sm', type: 'button', text: 'Stop Broker' });
    stopBtn.disabled = inFlightOps.broker || !broker.capabilities?.canStop;
    stopBtn.addEventListener('click', async () => {
      const isExternal = broker.state === 'ATTACHED_EXTERNAL';
      const ok = await openConfirmDialog({
        title: isExternal ? 'Stop Externally Owned Broker?' : 'Stop Governance Broker?',
        body: isExternal
          ? 'This Broker was started externally outside Owner Console supervision. Stopping it disconnects all active clients (Owner, Worker, PET).'
          : 'Stopping Governance Broker disconnects all clients (Owner, Worker, PET) and sets the session manual-stop flag so it will not auto-restart until you start it.',
        meta: 'Reversible: Yes (Start Broker remains available).',
        confirmLabel: isExternal ? 'Stop External Broker' : 'Stop Broker',
        danger: true,
      });
      if (ok) {
        void runLifecycleAction(
          '/api/broker/stop',
          { confirm: true, allowExternalStop: isExternal },
          'broker',
          'Broker stopped.'
        );
      }
    });

    const restartBtn = el('button', { id: 'btn-broker-restart', className: 'btn btn-secondary btn-sm', type: 'button', text: 'Restart Broker' });
    restartBtn.disabled = inFlightOps.broker || !broker.capabilities?.canRestart;
    restartBtn.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: 'Restart Governance Broker?',
        body: 'Gracefully stop and relaunch the supervised Broker process. Persisted tasks, events, and PET policy remain intact.',
        meta: 'Brief interruption while Broker restarts.',
        confirmLabel: 'Restart Broker',
      });
      if (ok) void runLifecycleAction('/api/broker/restart', { confirm: true }, 'broker', 'Broker restarted.');
    });

    const autoBtn = el('button', { id: 'btn-run-autostart', className: 'btn btn-secondary btn-sm', type: 'button', text: 'Run Auto-start All' });
    autoBtn.disabled = inFlightOps.autostart;
    autoBtn.addEventListener('click', () => runLifecycleAction('/api/lifecycle/autostart', {}, 'autostart', 'Auto-start All completed.'));

    brokerBtns.appendChild(startBtn);
    brokerBtns.appendChild(stopBtn);
    brokerBtns.appendChild(restartBtn);
    brokerBtns.appendChild(autoBtn);

    if (broker.state === 'ATTACHED_EXTERNAL') {
      const adoptBtn = el('button', { id: 'btn-broker-adopt', className: 'btn btn-secondary btn-sm', type: 'button', text: 'Verify External Identity' });
      adoptBtn.disabled = inFlightOps.broker;
      adoptBtn.addEventListener('click', () => runLifecycleAction('/api/broker/adopt', {}, 'broker', 'External Broker verified.'));
      brokerBtns.appendChild(adoptBtn);
    }
    if (broker.state === 'STALE_LOCK_DETECTED') {
      const recBtn = el('button', { id: 'btn-broker-recover-lock', className: 'btn btn-danger btn-sm', type: 'button', text: 'Recover Stale Lock' });
      recBtn.disabled = inFlightOps.broker;
      recBtn.addEventListener('click', async () => {
        const ok = await openConfirmDialog({
          title: 'Recover Stale Broker Lock?',
          body: 'Verify the recorded lock PID no longer exists and remove the stale .broker.lock file so Broker can start cleanly.',
          meta: 'Fails closed if a live process is still detected.',
          confirmLabel: 'Recover Stale Lock',
          danger: true,
        });
        if (ok) void runLifecycleAction('/api/broker/recover-stale-lock', { confirm: true }, 'broker', 'Stale lock recovered.');
      });
      brokerBtns.appendChild(recBtn);
    }

    brokerCard.appendChild(brokerBtns);
    if (broker.lastError && broker.lastError.message) {
      brokerCard.appendChild(el('div', { className: 'recovery-box', text: `${broker.lastError.code || 'ERROR'}: ${broker.lastError.message}` }));
    }
    root.appendChild(brokerCard);

    // 2. Dedicated PET & Edge Extension Operational Management Card
    const petPolicy = petStatus?.policy || {
      petEnabled: ext.petEnabled,
      updatedAt: ext.petPolicyUpdatedAt,
      authoritative: Boolean(ext.petPolicyAuthoritative),
      error: ext.petPolicyError,
    };
    const petEnabled = petPolicy.petEnabled;
    const policyBadgeLabel = petEnabled === true ? 'ENABLED' : (petEnabled === false ? 'DISABLED_BY_OWNER' : 'UNKNOWN');
    const nmStatusLabel = (edgeStatus && edgeStatus.status) || 'UNKNOWN';

    const petCard = el('div', { className: 'panel', id: 'pet-management-card' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', text: 'PET & Edge Extension Bridge' }),
          el('div', { className: 'muted', text: 'Separates Broker PET access policy, DPAPI credential health, Edge registration, and short-lived Host probe.' }),
        ]),
        badge(ext.state || 'UNKNOWN'),
      ]),
      el('div', { className: 'subgrid-4' }, [
        el('div', { className: 'mini-box', id: 'pet-box-policy' }, [
          el('div', { className: 'mini-label', text: '1. Broker Access Policy' }),
          badge(policyBadgeLabel),
          el('div', { className: 'muted', style: 'font-size:11px;', text: petEnabled === false ? 'Broker returns 403 PET_DISABLED' : (petEnabled === true ? 'Broker allows read-only PET role' : 'Requires healthy Broker') }),
        ]),
        el('div', { className: 'mini-box', id: 'pet-box-probe' }, [
          el('div', { className: 'mini-label', text: '2. Native Host Probe (host.js)' }),
          badge(ext.monitoringPaused ? 'PAUSED_IN_SESSION' : (ext.state || 'STOPPED')),
          el('div', { className: 'muted', style: 'font-size:11px;', text: ext.lastProbedAt ? `Last probe: ${ext.lastProbedAt}` : 'Not probed yet' }),
        ]),
        el('div', { className: 'mini-box', id: 'pet-box-nm' }, [
          el('div', { className: 'mini-label', text: '3. Edge Native Messaging' }),
          badge(nmStatusLabel),
          el('div', { className: 'muted', style: 'font-size:11px;', text: edgeStatus?.registryStatus === 'REGISTERED' ? 'HKCU manifest & ID valid' : 'Check Diagnostics' }),
        ]),
        el('div', { className: 'mini-box', id: 'pet-box-attachment' }, [
          el('div', { className: 'mini-label', text: '4. Edge Extension Attachment' }),
          badge(ext.extensionConnected === true ? 'VERIFIED_OK' : 'UNKNOWN'),
          el('div', { className: 'muted', style: 'font-size:11px;', text: 'Browser-managed MV3 lifecycle' }),
        ]),
      ]),
    ]);

    const petActions = el('div', { className: 'btn-row' });

    const extProbeBtn = el('button', { id: 'btn-ext-probe', className: 'btn btn-secondary btn-sm', type: 'button', text: 'Probe Host' });
    extProbeBtn.disabled = inFlightOps.extension;
    extProbeBtn.addEventListener('click', () => runLifecycleAction('/api/extension/probe', {}, 'extension', 'Extension Host probe completed.'));

    const extPauseBtn = el('button', { id: 'btn-ext-pause', className: 'btn btn-ghost btn-sm', type: 'button', text: ext.monitoringPaused ? 'Monitoring Paused' : 'Pause Monitoring' });
    extPauseBtn.disabled = inFlightOps.extension || Boolean(ext.monitoringPaused);
    extPauseBtn.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: 'Pause Extension Monitoring?',
        body: 'Pauses periodic Host readiness probes in this Owner Console session only. Does NOT disable PET on Broker or stop Edge Extension.',
        meta: 'Reversible: Click Probe Host to resume monitoring.',
        confirmLabel: 'Pause Monitoring',
      });
      if (ok) void runLifecycleAction('/api/extension/stop', { confirm: true }, 'extension', 'Extension monitoring paused.');
    });

    petActions.appendChild(extProbeBtn);
    petActions.appendChild(extPauseBtn);
    petCard.appendChild(petActions);

    if (ext.lastError && ext.lastError.message) {
      petCard.appendChild(el('div', { className: 'recovery-box', text: `${ext.lastError.code || 'ERROR'}: ${ext.lastError.message}` }));
    }
    root.appendChild(petCard);

    // 3. MCP Bridge & Antigravity Desktop Card
    const mcpCard = el('div', { className: 'panel', id: 'mcp-bridge-card' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', text: 'MCP Bridge & Antigravity Desktop' }),
          el('div', { className: 'muted', text: 'Verifies local broker-mcp.js + Worker DPAPI + Broker connectivity. Antigravity Desktop lifecycle is externally managed.' }),
        ]),
        badge(mcp.monitoringPaused ? 'PAUSED_IN_SESSION' : (mcp.state || 'STOPPED')),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', { className: 'kv-key', text: 'Local Bridge Probe' }),
        el('div', { className: 'mono', text: mcp.details ? `${mcp.details.serverName || 'broker-mcp'} · ${mcp.details.toolCount || 0} tools · protocol ${mcp.details.protocolVersion || '-'}` : (mcp.state || 'STOPPED') }),
        el('div', { className: 'kv-key', text: 'Antigravity Desktop' }),
        el('div', {}, [badge(mcp.externalClientConnected === true ? 'VERIFIED_OK' : 'UNKNOWN'), ' ', el('span', { className: 'muted', text: 'External client cannot be remotely started or stopped' })]),
      ]),
    ]);
    const mcpBtns = el('div', { className: 'btn-row', style: 'margin-top:12px;' });
    const mcpProbeBtn = el('button', { id: 'btn-mcp-probe', className: 'btn btn-secondary btn-sm', type: 'button', text: 'Probe MCP' });
    mcpProbeBtn.disabled = inFlightOps.mcp;
    mcpProbeBtn.addEventListener('click', () => runLifecycleAction('/api/mcp/probe', {}, 'mcp', 'MCP Bridge probe completed.'));
    const mcpPauseBtn = el('button', { id: 'btn-mcp-pause', className: 'btn btn-ghost btn-sm', type: 'button', text: mcp.monitoringPaused ? 'Monitoring Paused' : 'Pause Monitoring' });
    mcpPauseBtn.disabled = inFlightOps.mcp || Boolean(mcp.monitoringPaused);
    mcpPauseBtn.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: 'Pause MCP Monitoring?',
        body: 'Pauses MCP readiness probes in this Owner Console session only. Does NOT affect Antigravity Desktop.',
        meta: 'Reversible: Click Probe MCP to resume.',
        confirmLabel: 'Pause Monitoring',
      });
      if (ok) void runLifecycleAction('/api/mcp/stop', { confirm: true }, 'mcp', 'MCP monitoring paused.');
    });
    mcpBtns.appendChild(mcpProbeBtn);
    mcpBtns.appendChild(mcpPauseBtn);
    mcpCard.appendChild(mcpBtns);
    if (mcp.lastError && mcp.lastError.message) {
      mcpCard.appendChild(el('div', { className: 'recovery-box', text: `${mcp.lastError.code || 'ERROR'}: ${mcp.lastError.message}` }));
    }
    root.appendChild(mcpCard);

    // 4. Webhook Subscriptions (if any)
    const subs = Array.isArray(connData?.connections)
      ? connData.connections.filter((c) => String(c.component || '').startsWith('Webhook Consumer'))
      : [];
    if (subs.length > 0) {
      const subPanel = el('div', { className: 'panel', id: 'webhooks-card' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', text: 'Webhook Subscriptions' }),
        ]),
      ]);
      const table = el('table', { className: 'table' });
      const tbody = el('tbody');
      for (const s of subs) {
        tbody.appendChild(el('tr', {}, [
          el('td', { text: s.component }),
          el('td', { className: 'mono', text: s.endpointIdentity || '' }),
          el('td', {}, [badge(s.verifiedState || 'UNKNOWN')]),
        ]));
      }
      table.appendChild(tbody);
      subPanel.appendChild(table);
      root.appendChild(subPanel);
    }
  }

  function renderActivity(tasksSnap, eventsSnap) {
    stateCache.tasks = tasksSnap;
    stateCache.events = eventsSnap;

    const root = document.getElementById('view-activity');
    clear(root);

    const tabBar = el('div', { className: 'seg-tabs' });
    const tasksTabBtn = el('button', {
      id: 'activity-tab-tasks',
      className: `seg-btn ${activeActivityTab === 'tasks' ? 'active' : ''}`,
      type: 'button',
      text: `Tasks (${Array.isArray(tasksSnap?.tasks) ? tasksSnap.tasks.length : 0})`,
    });
    const eventsTabBtn = el('button', {
      id: 'activity-tab-events',
      className: `seg-btn ${activeActivityTab === 'events' ? 'active' : ''}`,
      type: 'button',
      text: `Events (${Array.isArray(eventsSnap?.events) ? eventsSnap.events.length : 0})`,
    });
    tasksTabBtn.addEventListener('click', () => {
      activeActivityTab = 'tasks';
      renderActivity(stateCache.tasks, stateCache.events);
    });
    eventsTabBtn.addEventListener('click', () => {
      activeActivityTab = 'events';
      renderActivity(stateCache.tasks, stateCache.events);
    });
    tabBar.appendChild(tasksTabBtn);
    tabBar.appendChild(eventsTabBtn);
    root.appendChild(tabBar);

    if (activeActivityTab === 'tasks') {
      const panel = el('div', { className: 'panel', id: 'tasks-panel' });
      const filterRow = el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', text: 'Broker Task Queue' }),
      ]);
      const sel = el('select', { id: 'task-state-filter', className: 'select' }, [
        el('option', { value: 'ALL', text: 'All states' }),
        el('option', { value: 'AWAITING_APPROVAL', text: 'AWAITING_APPROVAL' }),
        el('option', { value: 'QUEUED', text: 'QUEUED' }),
        el('option', { value: 'RUNNING', text: 'RUNNING' }),
        el('option', { value: 'COMPLETED', text: 'COMPLETED' }),
        el('option', { value: 'FAILED', text: 'FAILED' }),
        el('option', { value: 'CANCELLED', text: 'CANCELLED' }),
      ]);
      sel.value = stateCache.taskStateFilter;
      sel.addEventListener('change', () => {
        stateCache.taskStateFilter = sel.value;
        renderActivity(stateCache.tasks, stateCache.events);
      });
      filterRow.appendChild(sel);
      panel.appendChild(filterRow);

      const tasks = Array.isArray(tasksSnap?.tasks) ? tasksSnap.tasks : [];
      const filtered = stateCache.taskStateFilter === 'ALL'
        ? tasks
        : tasks.filter((t) => t.state === stateCache.taskStateFilter);

      if (filtered.length === 0) {
        panel.appendChild(el('p', { className: 'muted', text: tasksSnap && !tasksSnap.ok ? (tasksSnap.error || 'Tasks unavailable.') : 'No tasks match the current filter.' }));
      } else {
        const table = el('table', { className: 'table' });
        table.appendChild(el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Task ID' }),
            el('th', { text: 'Gen' }),
            el('th', { text: 'State' }),
            el('th', { text: 'Updated' }),
            el('th', { text: 'Summary' }),
          ]),
        ]));
        const tbody = el('tbody');
        for (const t of filtered) {
          const tr = el('tr', { className: 'clickable' }, [
            el('td', { className: 'mono', text: t.id }),
            el('td', { className: 'mono', text: String(t.executionGen ?? 1) }),
            el('td', {}, [badge(t.state)]),
            el('td', { className: 'mono muted', text: t.updatedAt || t.createdAt || '-' }),
            el('td', { text: t.resultSummary || t.summary || '-' }),
          ]);
          tr.addEventListener('click', () => {
            stateCache.selectedTaskId = t.id;
            renderActivity(stateCache.tasks, stateCache.events);
          });
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        panel.appendChild(table);
      }

      const selected = tasks.find((t) => t.id === stateCache.selectedTaskId) || filtered[0] || null;
      if (selected) {
        panel.appendChild(el('div', { id: 'task-detail-panel', style: 'margin-top:14px;' }, [
          el('h3', { className: 'panel-title', text: `Task Detail: ${selected.id}` }),
          el('pre', { className: 'code-block', text: JSON.stringify(selected, null, 2) }),
        ]));
      }
      root.appendChild(panel);
      return;
    }

    // Events Tab
    const evPanel = el('div', { className: 'panel', id: 'events-panel' });
    const head = el('div', { className: 'panel-head' }, [
      el('h2', { className: 'panel-title', text: 'Event Timeline' }),
    ]);
    const controls = el('div', { className: 'inline-form' });
    const searchInput = el('input', {
      id: 'event-search-input',
      className: 'input',
      type: 'text',
      placeholder: 'Search seq, type, object, summary...',
      value: stateCache.eventSearch,
    });
    searchInput.addEventListener('input', () => {
      stateCache.eventSearch = searchInput.value;
      renderActivity(stateCache.tasks, stateCache.events);
    });
    const outSel = el('select', { id: 'event-outcome-filter', className: 'select' }, [
      el('option', { value: 'ALL', text: 'All outcomes' }),
      el('option', { value: 'SUCCESS', text: 'Success / Committed' }),
      el('option', { value: 'ISSUE', text: 'Failures / Halts' }),
    ]);
    outSel.value = stateCache.eventOutcomeFilter;
    outSel.addEventListener('change', () => {
      stateCache.eventOutcomeFilter = outSel.value;
      renderActivity(stateCache.tasks, stateCache.events);
    });
    controls.appendChild(searchInput);
    controls.appendChild(outSel);
    head.appendChild(controls);
    evPanel.appendChild(head);

    if (eventsSnap && eventsSnap.recoveredFromCursorExpired) {
      evPanel.appendChild(el('div', { className: 'warning-item', style: 'margin-bottom:10px;', text: `Cursor expired; automatically recovered from seq ${eventsSnap.recoveredSinceSeq}.` }));
    }

    const rawEvents = Array.isArray(eventsSnap?.events) ? eventsSnap.events : [];
    const q = stateCache.eventSearch.trim().toLowerCase();
    const filteredEvents = rawEvents.filter((e) => {
      if (stateCache.eventOutcomeFilter === 'SUCCESS' && !/^(committed|ok|success|pass|verified_ok)$/i.test(String(e.outcome || ''))) {
        return false;
      }
      if (stateCache.eventOutcomeFilter === 'ISSUE' && /^(committed|ok|success|pass|verified_ok)$/i.test(String(e.outcome || ''))) {
        return false;
      }
      if (!q) return true;
      return JSON.stringify(e).toLowerCase().includes(q);
    });

    if (filteredEvents.length === 0) {
      evPanel.appendChild(el('p', { className: 'muted', text: 'No events match the current filter.' }));
    } else {
      const table = el('table', { className: 'table' });
      table.appendChild(el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Seq' }),
          el('th', { text: 'Timestamp' }),
          el('th', { text: 'Type' }),
          el('th', { text: 'Outcome' }),
          el('th', { text: 'Summary' }),
        ]),
      ]));
      const tbody = el('tbody');
      for (const e of filteredEvents) {
        const tr = el('tr', { className: 'clickable' }, [
          el('td', { className: 'mono', text: String(e.seq ?? '-') }),
          el('td', { className: 'mono muted', text: e.timestamp || '-' }),
          el('td', { text: e.eventType || '-' }),
          el('td', {}, [badge(e.outcome || 'UNKNOWN')]),
          el('td', { text: e.summary || '-' }),
        ]);
        tr.addEventListener('click', () => {
          stateCache.expandedEventSeq = stateCache.expandedEventSeq === e.seq ? null : e.seq;
          renderActivity(stateCache.tasks, stateCache.events);
        });
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      evPanel.appendChild(table);

      const expanded = filteredEvents.find((e) => e.seq === stateCache.expandedEventSeq) || null;
      if (expanded) {
        evPanel.appendChild(el('pre', { id: 'event-detail-panel', className: 'code-block', text: JSON.stringify(expanded, null, 2) }));
      }
    }
    root.appendChild(evPanel);
  }

  function renderSecurity(credsStatus) {
    stateCache.credsStatus = credsStatus;
    const root = document.getElementById('view-security');
    clear(root);

    const credPanel = el('div', { className: 'panel', id: 'credentials-status-card' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', text: 'Windows DPAPI Role Credentials' }),
          el('div', { className: 'muted', text: 'Protected under CurrentUser DPAPI and restrictive NTFS ACLs. Plaintext tokens are never exposed to the browser.' }),
        ]),
      ]),
    ]);

    const grid = el('div', { className: 'grid-3' });
    for (const role of ['owner', 'worker', 'pet']) {
      const info = credsStatus?.roles?.[role] || { status: 'UNKNOWN', aclOk: false };
      const card = el('div', { className: 'mini-box', id: `cred-card-${role}` }, [
        el('div', { className: 'btn-row', style: 'justify-content:space-between;' }, [
          el('strong', { text: `${role.toUpperCase()} Role` }),
          badge(info.status || 'UNKNOWN'),
        ]),
        el('div', { className: 'kv-grid', style: 'margin-top:6px;grid-template-columns:86px 1fr;' }, [
          el('div', { className: 'kv-key', text: 'Key ID' }),
          el('div', { className: 'mono', text: info.keyId || '—' }),
          el('div', { className: 'kv-key', text: 'Created' }),
          el('div', { className: 'mono muted', text: info.createdAt || '—' }),
          el('div', { className: 'kv-key', text: 'NTFS ACL' }),
          el('div', {}, [badge(info.aclOk ? 'HEALTHY' : 'ACL_UNHEALTHY', info.aclOk ? 'ok' : 'err')]),
        ]),
      ]);
      if (!info.ok) {
        card.appendChild(el('div', {
          className: 'recovery-box mono',
          text: info.recovery || `node implementation/extension-host/bin/manage-credential.js ${role} provision`,
        }));
      }
      grid.appendChild(card);
    }
    credPanel.appendChild(grid);
    root.appendChild(credPanel);

    root.appendChild(el('div', { className: 'panel', id: 'security-posture-card' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', text: 'Session & Authorization Boundaries' }),
      ]),
      el('div', { className: 'kv-grid' }, [
        el('div', { className: 'kv-key', text: 'Transport Scope' }),
        el('div', { className: 'mono', text: '127.0.0.1 loopback only (Host + Origin validated)' }),
        el('div', { className: 'kv-key', text: 'Session Protection' }),
        el('div', { text: 'HttpOnly + SameSite=Strict session cookie + in-memory CSRF token' }),
        el('div', { className: 'kv-key', text: 'Authorization Plane' }),
        el('div', { text: 'Governance Broker enforces role separation (owner / worker / pet) and PET policy' }),
      ]),
    ]));
  }

  function renderDiagnostics(overview, brokerStatus, edgeStatus, componentsData, diagRunData) {
    stateCache.diagnostics = { overview, brokerStatus, edgeStatus, componentsData, diagRunData };
    const root = document.getElementById('view-diagnostics');
    clear(root);

    const headPanel = el('div', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', text: 'Read-Only Diagnostics & Inspection' }),
          el('div', { className: 'muted', text: 'Executes non-mutating Broker health, task, subscription, and Edge Native Messaging checks.' }),
        ]),
        el('button', {
          id: 'run-diagnostics-btn',
          className: 'btn btn-primary btn-sm',
          type: 'button',
          text: inFlightOps.diagnostics ? 'Running...' : 'Run Diagnostics',
        }),
      ]),
    ]);
    const runBtn = headPanel.children[0].children[1];
    runBtn.disabled = inFlightOps.diagnostics;
    runBtn.addEventListener('click', () => runDiagnosticsAction());

    if (diagRunData && Array.isArray(diagRunData.checks)) {
      const table = el('table', { className: 'table' });
      const tbody = el('tbody');
      for (const chk of diagRunData.checks) {
        tbody.appendChild(el('tr', {}, [
          el('td', { text: chk.name }),
          el('td', {}, [badge(chk.status)]),
          el('td', { className: 'mono', text: chk.latencyMs !== null ? `${chk.latencyMs} ms` : '—' }),
          el('td', { className: 'muted', text: chk.detail || '' }),
        ]));
      }
      table.appendChild(tbody);
      headPanel.appendChild(table);
    }
    root.appendChild(headPanel);

    // 1. 4-Layer Broker Communication Trace
    const layers = overview?.brokerLayers || {};
    root.appendChild(el('div', { className: 'panel', id: 'diag-broker-layers' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', text: '1. Broker 4-Layer Communication Trace' }),
        badge(layers.requestSucceeded ? 'VERIFIED_OK' : (layers.serviceResponding ? 'ERROR' : 'UNREACHABLE')),
      ]),
      el('div', { className: 'grid-4' }, [
        el('div', { className: 'mini-box' }, [el('div', { className: 'mini-label', text: 'Listener' }), badge(layers.processAlive || 'UNKNOWN')]),
        el('div', { className: 'mini-box' }, [el('div', { className: 'mini-label', text: 'Service Responding' }), badge(String(Boolean(layers.serviceResponding)))]),
        el('div', { className: 'mini-box' }, [el('div', { className: 'mini-label', text: 'Protocol Handshake' }), badge(String(Boolean(layers.protocolHandshake)))]),
        el('div', { className: 'mini-box' }, [el('div', { className: 'mini-label', text: 'Verified Request' }), badge(String(Boolean(layers.requestSucceeded)))]),
      ]),
      el('div', { className: 'mono muted', style: 'margin-top:10px;font-size:12px;', text: `Last Success: ${overview?.lastSuccessfulCommunicationAt || 'NONE'} | Last Error: ${overview?.lastErrorAt ? `${overview.lastErrorAt} (${overview.lastError})` : 'NONE'}` }),
    ]));

    // 2. Edge Native Messaging Detailed Inspector (collapsed when VERIFIED_OK, expanded otherwise)
    const edgeBad = edgeStatus && edgeStatus.status !== 'VERIFIED_OK';
    const edgeAttrs = { className: 'diag-group', id: 'diag-group-edge-nm' };
    if (edgeBad) edgeAttrs.open = 'open';
    root.appendChild(el('details', edgeAttrs, [
      el('summary', { className: 'diag-summary' }, [
        el('span', { text: '2. Edge Native Messaging Registration & Manifest Inspection' }),
        badge((edgeStatus && edgeStatus.status) || 'UNKNOWN'),
      ]),
      el('div', { id: 'edge-nm-status-card', style: 'margin-top:10px;' }, [
        el('div', { className: 'kv-grid' }, [
          el('div', { className: 'kv-key', text: 'Registry Status' }),
          el('div', {}, [badge(edgeStatus?.registryStatus || 'UNKNOWN')]),
          el('div', { className: 'kv-key', text: 'Manifest Exists' }),
          el('div', {}, [badge(String(Boolean(edgeStatus?.manifestExists)))]),
          el('div', { className: 'kv-key', text: 'Launcher Exists' }),
          el('div', {}, [badge(String(Boolean(edgeStatus?.launcherExists)))]),
          el('div', { className: 'kv-key', text: 'Extension ID Match' }),
          el('div', {}, [badge(edgeStatus?.extensionIdConsistent === null ? 'UNKNOWN' : String(Boolean(edgeStatus?.extensionIdConsistent)))]),
          el('div', { className: 'kv-key', text: 'Allowed Extensions' }),
          el('div', { className: 'mono', text: (edgeStatus?.allowedExtensionIds && edgeStatus.allowedExtensionIds.length > 0) ? edgeStatus.allowedExtensionIds.join(', ') : 'NONE' }),
          el('div', { className: 'kv-key', text: 'Detail' }),
          el('div', { className: 'muted', text: edgeStatus?.detail || '—' }),
        ]),
      ]),
    ]));

    // 3. Detailed MCP & Extension Probe Telemetry (collapsed by default)
    const mcp = componentsData?.components?.mcp;
    const ext = componentsData?.components?.extension;
    const telemetryJson = JSON.stringify({ mcp, extension: ext, missingInterfaces: overview?.missingInterfaces || [] }, null, 2);
    const copyTelemetryBtn = el('button', {
      id: 'btn-copy-telemetry',
      className: 'btn btn-secondary btn-sm',
      type: 'button',
      text: 'Copy Telemetry',
    });
    copyTelemetryBtn.addEventListener('click', async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(telemetryJson);
        }
        copyTelemetryBtn.textContent = 'Copied';
        pushToast('Bridge telemetry copied to clipboard.');
        setTimeout(() => {
          copyTelemetryBtn.textContent = 'Copy Telemetry';
        }, 1800);
      } catch (err) {
        pushToast((err && err.message) || 'Failed to copy telemetry.', true);
      }
    });

    const telemetryBadgeLabel = (mcp?.state === 'READY' && ext?.state === 'READY')
      ? 'READY'
      : (ext?.state || mcp?.state || 'UNKNOWN');

    root.appendChild(el('details', { className: 'diag-group', id: 'diagnostics-probes-section' }, [
      el('summary', { className: 'diag-summary', id: 'diagnostics-probes-summary' }, [
        el('span', { text: '3. Bridge Readiness Probe Telemetry' }),
        badge(telemetryBadgeLabel),
      ]),
      el('div', { style: 'margin-top:10px;' }, [
        el('div', { className: 'btn-row', style: 'justify-content:flex-end;' }, [copyTelemetryBtn]),
        el('pre', {
          id: 'diagnostics-probes-pre',
          className: 'code-block telemetry-pre',
          text: telemetryJson,
        }),
      ]),
    ]));
  }

  async function runLifecycleAction(endpoint, body, opKey, successMsg) {
    if (inFlightOps[opKey]) return;
    inFlightOps[opKey] = true;
    if (activeView === 'services' && stateCache.componentsData) {
      renderServices(stateCache.componentsData, stateCache.brokerStatus, stateCache.edgeStatus, stateCache.connData, stateCache.petStatus);
    } else if (activeView === 'overview' && stateCache.overview && stateCache.componentsData) {
      renderOverview(stateCache.overview, stateCache.componentsData, stateCache.edgeStatus, stateCache.tasks, stateCache.events);
    }
    try {
      const res = await apiFetch(endpoint, { method: 'POST', body });
      if (res && res.ok === false) {
        setBanner(res.error || 'Operation failed.', true);
        pushToast(res.error || 'Operation failed.', true);
      } else {
        setBanner('', false);
        pushToast(successMsg || 'Operation completed.');
      }
    } catch (err) {
      if (err && err.statusCode !== 401) {
        setBanner(err.message || 'Operation failed.', true);
        pushToast(err.message || 'Operation failed.', true);
      }
    } finally {
      inFlightOps[opKey] = false;
      if (!hasQuit) await refreshCurrentView();
    }
  }

  async function runDiagnosticsAction() {
    if (inFlightOps.diagnostics) return;
    inFlightOps.diagnostics = true;
    try {
      latestDiagnostics = await apiFetch('/api/diagnostics/run', { method: 'POST', body: {} });
      pushToast('Diagnostics run completed.');
    } catch (err) {
      if (err && err.statusCode !== 401) {
        setBanner(err.message || 'Diagnostics run failed.', true);
        pushToast(err.message || 'Diagnostics run failed.', true);
      }
    } finally {
      inFlightOps.diagnostics = false;
      if (!hasQuit) await refreshCurrentView();
    }
  }

  async function handleQuitGovernance() {
    if (hasQuit || inFlightOps.quit) return;
    const confirmed = await openConfirmDialog({
      title: 'Quit Governance Owner Console?',
      body: 'Shuts down the Owner Console backend and launcher coordinator. Governance Broker (if running) continues running independently.',
      meta: 'Reversible: Relaunch Governance from the Desktop or Start Menu shortcut.',
      confirmLabel: 'Quit Governance',
      danger: true,
    });
    if (!confirmed) return;

    inFlightOps.quit = true;
    try {
      const res = await apiFetch('/api/lifecycle/quit', { method: 'POST', body: { confirm: true } });
      showQuitScreen((res && res.message) || 'Owner Console shut down cleanly. Governance Broker remains running.');
    } catch (err) {
      if (err && err.statusCode !== 401) {
        setBanner(err.message || 'Failed to quit Governance.', true);
      }
    } finally {
      inFlightOps.quit = false;
    }
  }

  async function refreshCurrentView({ forceRefresh = false } = {}) {
    if (hasQuit) return;
    const seq = ++refreshSeq;
    const q = forceRefresh ? '?forceRefresh=1' : '';
    try {
      const [overview, componentsData, edgeStatus] = await Promise.all([
        apiFetch(`/api/overview${q}`),
        apiFetch(`/api/lifecycle/components${q}`),
        apiFetch(`/api/edge/native-messaging/status${q}`),
      ]);
      if (seq !== refreshSeq) return;

      const credsStatus = await apiFetch(`/api/credentials/status${q}`).catch(() => stateCache.credsStatus);
      if (seq !== refreshSeq) return;

      showMain();
      document.getElementById('broker-target').textContent = overview.brokerTarget || '127.0.0.1:5761';
      document.getElementById('last-poll').textContent = `Updated ${new Date(overview.checkedAt).toLocaleTimeString()}`;

      stateCache.overview = overview;
      stateCache.componentsData = componentsData;
      stateCache.edgeStatus = edgeStatus;
      stateCache.credsStatus = credsStatus;
      updateSidebarIndicators(componentsData, credsStatus);
      scheduleTransientPoll(componentsData);

      if (activeView === 'overview') {
        const [tasksSnap, eventsSnap] = await Promise.all([
          apiFetch('/api/tasks').catch(() => stateCache.tasks),
          apiFetch('/api/events?sinceSeq=0&limit=25').catch(() => stateCache.events),
        ]);
        if (seq !== refreshSeq) return;
        renderOverview(overview, componentsData, edgeStatus, tasksSnap, eventsSnap);
      } else if (activeView === 'services') {
        const [brokerStatus, connData, petStatus] = await Promise.all([
          apiFetch(`/api/broker/status${q}`),
          apiFetch('/api/connections'),
          apiFetch(`/api/pet/status${q}`).catch(() => stateCache.petStatus),
        ]);
        if (seq !== refreshSeq) return;
        renderServices(componentsData, brokerStatus, edgeStatus, connData, petStatus);
      } else if (activeView === 'activity') {
        const [tasksSnap, eventsSnap] = await Promise.all([
          apiFetch('/api/tasks'),
          apiFetch('/api/events?sinceSeq=0&limit=100'),
        ]);
        if (seq !== refreshSeq) return;
        renderActivity(tasksSnap, eventsSnap);
      } else if (activeView === 'security') {
        renderSecurity(credsStatus);
      } else if (activeView === 'diagnostics') {
        const brokerStatus = await apiFetch(`/api/broker/status${q}`);
        if (seq !== refreshSeq) return;
        renderDiagnostics(overview, brokerStatus, edgeStatus, componentsData, latestDiagnostics);
      }
    } catch (err) {
      if (err && err.statusCode !== 401) {
        setBanner(err.message || 'Failed to refresh Owner Console.', true);
      }
    }
  }

  function renderActiveViewFromCache(view) {
    if (view === 'overview' && stateCache.overview && stateCache.componentsData) {
      renderOverview(stateCache.overview, stateCache.componentsData, stateCache.edgeStatus, stateCache.tasks, stateCache.events);
    } else if (view === 'services' && stateCache.componentsData) {
      renderServices(stateCache.componentsData, stateCache.brokerStatus, stateCache.edgeStatus, stateCache.connData, stateCache.petStatus);
    } else if (view === 'activity' && (stateCache.tasks || stateCache.events)) {
      renderActivity(stateCache.tasks, stateCache.events);
    } else if (view === 'security' && stateCache.credsStatus) {
      renderSecurity(stateCache.credsStatus);
    } else if (view === 'diagnostics' && (stateCache.overview || stateCache.componentsData)) {
      renderDiagnostics(stateCache.overview, stateCache.brokerStatus, stateCache.edgeStatus, stateCache.componentsData, latestDiagnostics);
    }
  }

  function switchView(view) {
    if (!VIEW_META[view] || hasQuit) return;
    activeView = view;
    for (const btn of document.querySelectorAll('.nav-btn')) {
      const isAct = btn.dataset.view === view;
      btn.classList.toggle('active', isAct);
      if (isAct) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
    for (const sec of document.querySelectorAll('.view')) {
      sec.classList.toggle('active', sec.id === `view-${view}`);
    }
    document.getElementById('view-title').textContent = VIEW_META[view].title;
    const subEl = document.getElementById('view-subtitle');
    if (subEl) subEl.textContent = VIEW_META[view].subtitle;
    renderActiveViewFromCache(view);
    void refreshCurrentView({ forceRefresh: false });
  }

  async function init() {
    for (const btn of document.querySelectorAll('.nav-btn')) {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    }
    document.getElementById('refresh-btn').addEventListener('click', () => { void refreshCurrentView({ forceRefresh: true }); });
    document.getElementById('quit-governance-btn').addEventListener('click', () => { void handleQuitGovernance(); });
    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => toggleTheme());
    document.getElementById('cmd-palette-btn')?.addEventListener('click', () => openCommandPalette());
    document.getElementById('cmd-close')?.addEventListener('click', () => closeCommandPalette());
    document.getElementById('cmd-search')?.addEventListener('input', (e) => renderCommandList(e.target.value));
    document.getElementById('confirm-modal-cancel')?.addEventListener('click', () => settleConfirmDialog(false));
    document.getElementById('confirm-modal-confirm')?.addEventListener('click', () => settleConfirmDialog(true));

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        openCommandPalette();
      } else if (e.key === 'Escape') {
        closeCommandPalette();
        settleConfirmDialog(false);
      }
    });

    document.getElementById('request-bootstrap-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/auth/request-bootstrap-dialog', { method: 'POST', body: {}, allowSessionRecover: false });
        showAuth('Bootstrap dialog requested. Enter the single-use code shown in the local Governance dialog.', false);
      } catch (err) {
        showAuth(err.message || 'Unable to request Bootstrap dialog.', true);
      }
    });

    document.getElementById('bootstrap-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('bootstrap-code');
      const code = input.value.trim();
      if (!code) return;
      try {
        const res = await apiFetch('/api/auth/bootstrap', { method: 'POST', body: { code }, allowSessionRecover: false });
        csrfToken = res.csrfToken;
        input.value = '';
        await refreshCurrentView();
      } catch (err) {
        showAuth(err.message || 'Bootstrap unlock failed.', true);
      }
    });

    let authenticated = false;
    try {
      const s = await apiFetch('/api/session', { allowSessionRecover: false });
      if (s && s.authenticated && s.csrfToken) {
        csrfToken = s.csrfToken;
        authenticated = true;
      }
    } catch {}
    if (!authenticated) {
      authenticated = await tryRecoverSession();
    }
    if (authenticated) {
      await refreshCurrentView();
    } else {
      showAuth('Owner session locked. Click "Request Bootstrap Code" or enter the code from the local dialog.', false);
    }
  }

  init();
})();

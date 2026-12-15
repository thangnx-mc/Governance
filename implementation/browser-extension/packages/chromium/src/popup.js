// Consumer-oriented read-only popup script for Governance Browser Extension.
// Renders all untrusted Governance data strictly via textContent (never raw HTML injection).

import {
  CONNECTION_STATES,
  BROKER_HEALTH_STATES,
  EXTENSION_INTEGRATION_STATES,
  PET_FEATURE_STATES,
  PAIRING_STATES,
  redactSensitiveText,
} from './protocol.js';

function mapStateLabel(summaryState) {
  if (summaryState === 'RUNNING' || summaryState === 'QUEUED') return 'In Progress';
  if (summaryState === 'AWAITING_APPROVAL') return 'Needs Approval';
  if (summaryState === 'COMPLETED') return 'Completed';
  if (summaryState === 'FAILED') return 'Failed';
  if (summaryState === 'CANCELLED') return 'Cancelled';
  if (summaryState === 'INTERRUPTED') return 'Paused';
  return String(summaryState || 'Unknown');
}

function mapEventLabel(eventType) {
  const raw = String(eventType || '');
  if (raw === 'pet.policy_enabled') return 'PET enabled';
  if (raw === 'pet.policy_disabled') return 'PET disabled';
  if (raw === 'extension.policy_enabled') return 'Browser Extension enabled';
  if (raw === 'extension.policy_disabled') return 'Browser Extension disabled';
  if (raw === 'broker.paused') return 'Governance paused';
  if (raw === 'broker.resumed') return 'Governance resumed';
  if (raw === 'task.created') return 'Task created';
  if (raw === 'task.approved') return 'Task approved';
  if (raw === 'task.completed') return 'Task completed';
  if (raw === 'task.failed') return 'Task failed';
  return raw || 'Activity update';
}

export function derivePopupViewModel(status) {
  const s = status || {};
  const hostConn = s.hostConnection || CONNECTION_STATES.DISCONNECTED;
  const brokerHealth = s.brokerHealth || BROKER_HEALTH_STATES.UNKNOWN;
  const extIntegration = s.extensionIntegration || EXTENSION_INTEGRATION_STATES.UNKNOWN;
  const petFeature = s.petFeature || PET_FEATURE_STATES.UNKNOWN;
  const pairingState = s.pairingState || PAIRING_STATES.UNKNOWN;
  const errCode = s.lastErrorCode || '';
  const errMsg = s.lastError ? redactSensitiveText(String(s.lastError)) : '';

  let overall = { label: 'Checking...', tone: 'muted' };
  let governance = { label: 'Checking', tone: 'muted' };
  let pairing = { label: 'Checking', tone: 'muted' };
  let connection = { label: 'Disconnected', tone: 'muted' };
  let extension = { label: 'Unknown', tone: 'muted' };
  let pet = { label: 'Unknown', tone: 'muted' };
  let notice = null;

  if (pairingState === PAIRING_STATES.PAIRED_CONNECTED) {
    pairing = { label: 'Paired', tone: 'ok' };
  } else if (pairingState === PAIRING_STATES.PAIRED_OFFLINE || pairingState === PAIRING_STATES.PAIRED_CONNECTING) {
    pairing = { label: 'Paired', tone: 'ok' };
  } else if (pairingState === PAIRING_STATES.PAIRING_PENDING) {
    pairing = { label: 'Pairing...', tone: 'warn' };
  } else if (pairingState === PAIRING_STATES.UNPAIRED) {
    pairing = { label: 'Not Paired', tone: 'warn' };
  } else if (pairingState === PAIRING_STATES.REPAIR_REQUIRED) {
    pairing = { label: 'Repair Needed', tone: 'warn' };
  } else if (pairingState === PAIRING_STATES.PAIRING_INVALID) {
    pairing = { label: 'Pairing Invalid', tone: 'err' };
  } else {
    pairing = { label: 'Checking', tone: 'muted' };
  }

  if (hostConn === CONNECTION_STATES.CONNECTED) {
    connection = pairingState === PAIRING_STATES.PAIRED_CONNECTING
      ? { label: 'Connecting...', tone: 'muted' }
      : { label: 'Connected', tone: 'ok' };
  } else if (hostConn === CONNECTION_STATES.ERROR) {
    connection = { label: 'Unavailable', tone: 'err' };
  } else if (pairingState === PAIRING_STATES.PAIRED_CONNECTING) {
    connection = { label: 'Reconnecting...', tone: 'muted' };
  } else if (pairingState === PAIRING_STATES.PAIRED_OFFLINE) {
    connection = { label: 'Offline', tone: 'muted' };
  } else {
    connection = { label: 'Disconnected', tone: 'muted' };
  }

  if (extIntegration === EXTENSION_INTEGRATION_STATES.DISABLED || errCode === 'EXTENSION_DISABLED') {
    extension = { label: 'Disabled in Desktop', tone: 'warn' };
  } else if (extIntegration === EXTENSION_INTEGRATION_STATES.ENABLED && hostConn === CONNECTION_STATES.CONNECTED) {
    extension = { label: 'Enabled', tone: 'ok' };
  } else {
    extension = { label: 'Unknown', tone: 'muted' };
  }

  if (petFeature === PET_FEATURE_STATES.ENABLED && hostConn === CONNECTION_STATES.CONNECTED && brokerHealth === BROKER_HEALTH_STATES.HEALTHY) {
    pet = { label: 'Enabled', tone: 'ok' };
  } else if (petFeature === PET_FEATURE_STATES.DISABLED) {
    pet = { label: 'Disabled', tone: 'warn' };
  } else {
    pet = { label: 'Unknown', tone: 'muted' };
  }

  if (pairingState === PAIRING_STATES.PAIRING_INVALID) {
    overall = { label: 'Pairing Invalid', tone: 'err' };
    governance = brokerHealth === BROKER_HEALTH_STATES.HEALTHY
      ? { label: 'Available', tone: 'ok' }
      : { label: 'Unavailable', tone: 'muted' };
    notice = {
      tone: 'err',
      title: 'Browser pairing needs reset',
      body: 'Open Governance Desktop -> Browser Extensions and click Reconnect for this browser.',
    };
  } else if (pairingState === PAIRING_STATES.REPAIR_REQUIRED) {
    overall = { label: 'Repair Needed', tone: 'warn' };
    governance = brokerHealth === BROKER_HEALTH_STATES.HEALTHY
      ? { label: 'Available', tone: 'ok' }
      : { label: 'Unavailable', tone: 'muted' };
    notice = {
      tone: 'warn',
      title: 'Browser integration needs repair',
      body: 'Open Governance Desktop -> Browser Extensions and click Reconnect for this browser.',
    };
  } else if (pairingState === PAIRING_STATES.PAIRING_PENDING) {
    overall = { label: 'Pairing...', tone: 'warn' };
    governance = brokerHealth === BROKER_HEALTH_STATES.HEALTHY
      ? { label: 'Available', tone: 'ok' }
      : { label: 'Checking', tone: 'muted' };
    notice = {
      tone: 'warn',
      title: 'Finishing one-time pairing',
      body: 'Connecting this browser with Governance Desktop...',
    };
  } else if (pairingState === PAIRING_STATES.UNPAIRED) {
    overall = { label: 'Not Paired', tone: 'warn' };
    governance = brokerHealth === BROKER_HEALTH_STATES.HEALTHY
      ? { label: 'Available', tone: 'ok' }
      : { label: 'Unavailable', tone: 'muted' };
    notice = {
      tone: 'warn',
      title: 'This browser is not paired',
      body: 'Open Governance Desktop -> Browser Extensions and click Connect for this browser.',
    };
  } else if (hostConn === CONNECTION_STATES.CONNECTED && brokerHealth === BROKER_HEALTH_STATES.HEALTHY) {
    if (extIntegration === EXTENSION_INTEGRATION_STATES.DISABLED || errCode === 'EXTENSION_DISABLED') {
      overall = { label: 'Disabled', tone: 'warn' };
      governance = { label: 'Available', tone: 'ok' };
      notice = {
        tone: 'warn',
        title: 'Browser Extension is disabled',
        body: 'Turn on Browser Extensions in Governance Desktop to resume browser integration.',
      };
    } else if (s.brokerPaused === true) {
      overall = { label: 'Paused', tone: 'warn' };
      governance = { label: 'Paused', tone: 'warn' };
      notice = {
        tone: 'warn',
        title: 'Governance is paused',
        body: 'Resume Governance in Governance Desktop when you are ready for new activity.',
      };
    } else {
      overall = { label: 'Ready', tone: 'ok' };
      governance = { label: 'Available', tone: 'ok' };
    }
  } else if (hostConn === CONNECTION_STATES.ERROR || brokerHealth === BROKER_HEALTH_STATES.ERROR || brokerHealth === BROKER_HEALTH_STATES.UNHEALTHY) {
    overall = { label: 'Offline', tone: 'err' };
    governance = { label: 'Unavailable', tone: 'err' };
    notice = {
      tone: 'err',
      title: 'Governance is unavailable',
      body: errMsg || 'Open Governance Desktop to start Governance, then click Refresh.',
    };
  } else {
    overall = { label: 'Offline', tone: 'muted' };
    governance = { label: 'Unavailable', tone: 'muted' };
    notice = {
      tone: 'warn',
      title: pairingState === PAIRING_STATES.PAIRED_OFFLINE ? 'Reconnecting to Governance' : 'Not connected to Governance',
      body: pairingState === PAIRING_STATES.PAIRED_OFFLINE
        ? 'This browser is paired and will reconnect automatically when Governance is running.'
        : 'Make sure Governance Desktop is running, then click Refresh.',
    };
  }

  if (!notice && errMsg) {
    notice = {
      tone: 'err',
      title: 'Connection notice',
      body: errMsg,
    };
  }

  return {
    overall,
    governance,
    pairing,
    connection,
    extension,
    pet,
    taskCount: Number.isInteger(s.taskCount) ? s.taskCount : 0,
    notice,
    canLoadActivity: (overall.label === 'Ready' || overall.label === 'Paused') &&
      (pairingState === PAIRING_STATES.PAIRED_CONNECTED || pairingState === PAIRING_STATES.UNKNOWN),
    lastUpdatedText: s.lastUpdatedAt ? 'Read-only status updated' : 'Read-only view',
  };
}

function setClassSafe(el, className) {
  if (!el) return;
  if (el.className !== undefined || typeof el.setAttribute !== 'function') {
    el.className = className;
  } else {
    el.setAttribute('class', className);
  }
}

export function renderStatus(doc, status) {
  const vm = derivePopupViewModel(status);

  const pill = doc.getElementById('overall-pill');
  if (pill) {
    pill.textContent = vm.overall.label;
    setClassSafe(pill, `pill pill-${vm.overall.tone}`);
  }

  const setRow = (id, item) => {
    const el = doc.getElementById(id);
    if (!el) return;
    el.textContent = item.label;
    setClassSafe(el, `row-value tone-${item.tone}`);
  };

  setRow('governance-state', vm.governance);
  setRow('pairing-state', vm.pairing);
  setRow('connection-state', vm.connection);
  setRow('extension-state', vm.extension);
  setRow('pet-state', vm.pet);

  const taskCountEl = doc.getElementById('task-count');
  if (taskCountEl) {
    taskCountEl.textContent = String(vm.taskCount);
  }

  const banner = doc.getElementById('notice-banner');
  const noticeTitle = doc.getElementById('notice-title');
  const noticeBody = doc.getElementById('notice-body');
  if (banner && noticeTitle && noticeBody) {
    if (vm.notice) {
      noticeTitle.textContent = vm.notice.title;
      noticeBody.textContent = vm.notice.body;
      setClassSafe(banner, `notice-banner tone-${vm.notice.tone}`);
    } else {
      noticeTitle.textContent = '';
      noticeBody.textContent = '';
      setClassSafe(banner, 'notice-banner hidden');
    }
  }

  const activityBtn = doc.getElementById('btn-activity');
  if (activityBtn && 'disabled' in activityBtn) {
    activityBtn.disabled = !vm.canLoadActivity;
  }

  const footerNote = doc.getElementById('last-updated');
  if (footerNote) {
    footerNote.textContent = vm.lastUpdatedText;
  }

  return vm;
}

export function renderTasks(doc, tasks) {
  const listEl = doc.getElementById('tasks-list');
  if (!listEl) return;
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!Array.isArray(tasks) || tasks.length === 0) {
    const empty = doc.createElement('li');
    setClassSafe(empty, 'empty-item');
    empty.textContent = 'No active or recent tasks.';
    listEl.appendChild(empty);
    return;
  }

  for (const t of tasks.slice(0, 25)) {
    const li = doc.createElement('li');
    const summary = t && typeof t.summary === 'string' && t.summary.trim()
      ? redactSensitiveText(t.summary.trim())
      : (t && typeof t.id === 'string' ? t.id : 'Task');
    const state = mapStateLabel(t && typeof t.state === 'string' ? t.state : 'Unknown');
    li.textContent = `${summary} — ${state}`;
    listEl.appendChild(li);
  }
}

export function renderEvents(doc, events) {
  const listEl = doc.getElementById('events-list');
  if (!listEl) return;
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!Array.isArray(events) || events.length === 0) {
    const empty = doc.createElement('li');
    setClassSafe(empty, 'empty-item');
    empty.textContent = 'No recent activity recorded.';
    listEl.appendChild(empty);
    return;
  }

  for (const e of events.slice(-20).reverse()) {
    const li = doc.createElement('li');
    const label = mapEventLabel(e && typeof e.eventType === 'string' ? e.eventType : '');
    const taskId = e && typeof e.taskId === 'string' && e.taskId ? ` (${e.taskId})` : '';
    li.textContent = `${label}${taskId}`;
    listEl.appendChild(li);
  }
}

export function createDefaultSendMessage(env = globalThis) {
  return (msg) => {
    const rt = env?.browser?.runtime || env?.chrome?.runtime;
    return rt.sendMessage(msg);
  };
}

export function initPopup(
  doc = globalThis.document,
  sendMessage = createDefaultSendMessage()
) {
  let activeTab = 'tasks';

  function switchTab(tab) {
    activeTab = tab;
    const tasksTab = doc.getElementById('tab-tasks');
    const eventsTab = doc.getElementById('tab-events');
    const tasksList = doc.getElementById('tasks-list');
    const eventsList = doc.getElementById('events-list');
    if (tasksTab && eventsTab && tasksList && eventsList) {
      setClassSafe(tasksTab, tab === 'tasks' ? 'tab-btn active' : 'tab-btn');
      setClassSafe(eventsTab, tab === 'events' ? 'tab-btn active' : 'tab-btn');
      setClassSafe(tasksList, tab === 'tasks' ? 'item-list' : 'item-list hidden');
      setClassSafe(eventsList, tab === 'events' ? 'item-list' : 'item-list hidden');
    }
  }

  async function runQuery(op, params = {}) {
    try {
      const res = await sendMessage({ type: 'governance.query', op, params });
      if (res?.status) renderStatus(doc, res.status);
      if (res?.ok && op === 'tasks.list') {
        renderTasks(doc, res.data?.tasks);
      } else if (res?.ok && op === 'events.list') {
        renderEvents(doc, res.data?.events);
      } else if (!res?.ok && !res?.status) {
        renderStatus(doc, {
          hostConnection: CONNECTION_STATES.ERROR,
          brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
          lastError: res?.error?.message || 'Unable to reach Governance.',
          lastErrorCode: res?.error?.code || 'BRIDGE_ERROR',
        });
      }
    } catch (err) {
      renderStatus(doc, {
        hostConnection: CONNECTION_STATES.ERROR,
        brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
        lastError: err?.message || 'Communication failed.',
        lastErrorCode: 'BRIDGE_ERROR',
      });
    }
  }

  async function refreshAll() {
    const syncRes = await sendMessage({ type: 'governance.sync' }).catch((err) => ({
      ok: false,
      error: { code: 'BRIDGE_ERROR', message: err?.message || 'Communication failed.' },
    }));
    const effectiveRes = syncRes?.error?.code === 'UNKNOWN_MESSAGE_TYPE'
      ? await sendMessage({ type: 'governance.query', op: 'health', params: {} }).catch((err) => ({
          ok: false,
          error: { code: 'BRIDGE_ERROR', message: err?.message || 'Communication failed.' },
        }))
      : syncRes;
    if (effectiveRes?.status) {
      renderStatus(doc, effectiveRes.status);
    } else if (!effectiveRes?.ok) {
      renderStatus(doc, {
        hostConnection: CONNECTION_STATES.ERROR,
        brokerHealth: BROKER_HEALTH_STATES.UNKNOWN,
        lastError: effectiveRes?.error?.message || 'Unable to reach Governance.',
        lastErrorCode: effectiveRes?.error?.code || 'BRIDGE_ERROR',
      });
    }
    if (effectiveRes?.ok && effectiveRes?.status?.pairingState !== PAIRING_STATES.UNPAIRED && effectiveRes?.status?.extensionIntegration !== EXTENSION_INTEGRATION_STATES.DISABLED) {
      await runQuery(activeTab === 'tasks' ? 'tasks.list' : 'events.list', activeTab === 'events' ? { limit: 20 } : {});
    }
  }

  doc.getElementById('btn-refresh')?.addEventListener('click', () => { void refreshAll(); });
  doc.getElementById('btn-activity')?.addEventListener('click', () => {
    void runQuery(activeTab === 'tasks' ? 'tasks.list' : 'events.list', activeTab === 'events' ? { limit: 20 } : {});
  });
  doc.getElementById('tab-tasks')?.addEventListener('click', () => switchTab('tasks'));
  doc.getElementById('tab-events')?.addEventListener('click', () => switchTab('events'));

  renderTasks(doc, []);
  renderEvents(doc, []);
  sendMessage({ type: 'governance.getStatus' })
    .then((res) => {
      if (res?.status) renderStatus(doc, res.status);
      return refreshAll();
    })
    .catch(() => {});

  return { runQuery, refreshAll, switchTab };
}

if (typeof globalThis.document !== 'undefined' && typeof (globalThis.browser?.runtime || globalThis.chrome?.runtime) !== 'undefined') {
  initPopup();
}

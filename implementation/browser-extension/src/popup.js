// Minimal read-only popup script for Governance Browser Extension.
// Renders all untrusted Broker/Host data strictly via textContent (never raw HTML injection).

import { redactSensitiveText } from './protocol.js';

export function renderStatus(doc, status) {
  const s = status || {};
  doc.getElementById('host-state').textContent = String(s.hostConnection || 'UNKNOWN');
  doc.getElementById('broker-state').textContent = String(s.brokerHealth || 'UNKNOWN');
  doc.getElementById('paused-state').textContent = typeof s.brokerPaused === 'boolean'
    ? String(s.brokerPaused)
    : 'UNKNOWN';
  doc.getElementById('task-count').textContent = Number.isInteger(s.taskCount)
    ? String(s.taskCount)
    : '-';
  doc.getElementById('last-error').textContent = s.lastError
    ? redactSensitiveText(String(s.lastError))
    : 'None';
}

export function renderTasks(doc, tasks) {
  const listEl = doc.getElementById('tasks-list');
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!Array.isArray(tasks) || tasks.length === 0) {
    const empty = doc.createElement('li');
    empty.textContent = 'No tasks.';
    listEl.appendChild(empty);
    return;
  }

  for (const t of tasks.slice(0, 50)) {
    const li = doc.createElement('li');
    const id = t && typeof t.id === 'string' ? t.id : 'unknown';
    const state = t && typeof t.state === 'string' ? t.state : 'UNKNOWN';
    const summary = t && typeof t.summary === 'string' ? redactSensitiveText(t.summary) : '';
    li.textContent = `${id} [${state}]${summary ? ` — ${summary}` : ''}`;
    listEl.appendChild(li);
  }
}

export function renderEvents(doc, events) {
  const listEl = doc.getElementById('events-list');
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!Array.isArray(events) || events.length === 0) {
    const empty = doc.createElement('li');
    empty.textContent = 'No events.';
    listEl.appendChild(empty);
    return;
  }

  for (const e of events.slice(-20).reverse()) {
    const li = doc.createElement('li');
    const seq = e && Number.isInteger(e.seq) ? e.seq : '?';
    const type = e && typeof e.eventType === 'string' ? e.eventType : 'unknown';
    const taskId = e && typeof e.taskId === 'string' ? ` (${e.taskId})` : '';
    li.textContent = `#${seq} ${type}${taskId}`;
    listEl.appendChild(li);
  }
}

export function initPopup(doc = globalThis.document, sendMessage = (msg) => globalThis.chrome.runtime.sendMessage(msg)) {
  async function runQuery(op, params = {}) {
    try {
      const res = await sendMessage({ type: 'governance.query', op, params });
      if (res?.status) renderStatus(doc, res.status);
      if (res?.ok && op === 'tasks.list') {
        renderTasks(doc, res.data?.tasks);
      } else if (res?.ok && op === 'events.list') {
        renderEvents(doc, res.data?.events);
      } else if (!res?.ok && res?.error?.message) {
        doc.getElementById('last-error').textContent = redactSensitiveText(res.error.message);
      }
    } catch (err) {
      doc.getElementById('last-error').textContent = redactSensitiveText(err?.message || 'Communication failed.');
    }
  }

  doc.getElementById('btn-health').addEventListener('click', () => runQuery('health'));
  doc.getElementById('btn-tasks').addEventListener('click', () => runQuery('tasks.list'));
  doc.getElementById('btn-events').addEventListener('click', () => runQuery('events.list', { limit: 20 }));

  sendMessage({ type: 'governance.getStatus' })
    .then((res) => { if (res?.status) renderStatus(doc, res.status); })
    .catch(() => {});

  return { runQuery };
}

if (typeof globalThis.document !== 'undefined' && typeof globalThis.chrome !== 'undefined') {
  initPopup();
}

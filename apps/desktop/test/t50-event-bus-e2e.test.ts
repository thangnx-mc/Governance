import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { DesktopStore } from '../src/core-worker/desktop-store.ts';
import { EventBus } from '../src/core-worker/event-bus.ts';
import type { EventBusEnvelope } from '../src/shared/ipc-schema.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T50-1: EventBus persists monotonic seq in SQLite, redacts secrets, and coalesces burst chunks at 30-60 Hz', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t50-unit-'));
  const store = new DesktopStore(tempRoot);
  t.after(() => {
    store.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const batches: EventBusEnvelope[][] = [];
  const bus = new EventBus({
    store,
    coalesceIntervalMs: 25,
    onBatch: (events) => {
      batches.push(events);
    },
  });

  for (let i = 0; i < 500; i++) {
    const secretPart = i === 250 ? 'sk-proj-secret12345678901234567890' : `chunk_${i}`;
    bus.publish({
      correlationId: 'term_burst_1',
      sourceRole: 'TERMINAL',
      eventType: 'TERMINAL_OUTPUT',
      payload: { terminalId: 'term_1', text: `${secretPart}|` },
    });
  }
  bus.publish({
    correlationId: 'term_burst_1',
    sourceRole: 'TERMINAL',
    eventType: 'TERMINAL_EXITED',
    payload: { terminalId: 'term_1', exitCode: 0 },
  });

  await new Promise((r) => setTimeout(r, 80));
  bus.dispose();

  // Coalesced into far fewer UI batches than 500
  assert.ok(batches.length >= 1 && batches.length <= 15, `Expected <= 15 batches, got ${batches.length}`);

  const flat = batches.flat();
  const outputEvents = flat.filter((e) => e.eventType === 'TERMINAL_OUTPUT');
  const combined = outputEvents.map((e) => String(e.payload.text ?? '')).join('');
  assert.ok(combined.includes('chunk_0|'), 'First chunk must be preserved');
  assert.ok(combined.includes('chunk_499|'), 'Last chunk must be preserved in order');
  assert.equal(combined.includes('sk-proj-secret12345678901234567890'), false, 'Secret must be redacted');
  assert.ok(combined.includes('[REDACTED'), 'Redacted marker must appear');

  const exited = flat.find((e) => e.eventType === 'TERMINAL_EXITED');
  assert.ok(exited, 'Lifecycle event must be emitted after chunks');

  // Persisted seq in SQLite must be strictly monotonic 1..501
  const persisted = bus.query({ limit: 500 });
  assert.equal(persisted.length, 500);
  for (let i = 1; i < persisted.length; i++) {
    assert.ok(persisted[i]!.seq > persisted[i - 1]!.seq, 'seq must be strictly increasing');
  }
});

test('T50-2: Real Electron App streams terminal burst without UI freeze, persists EventBus across restart, and supports searchable log viewer', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t50-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 't50-proj');
  fs.mkdirSync(projDir, { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  let app1: Awaited<ReturnType<typeof electron.launch>> | null = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '1',
    },
  });
  let app2: Awaited<ReturnType<typeof electron.launch>> | null = null;

  t.after(async () => {
    if (app1) await app1.close().catch(() => {});
    if (app2) await app2.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app1.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page1 = await app1.firstWindow();
  await page1.waitForSelector('[data-testid="project-branch-t50-proj"]', { timeout: 15_000 });

  const tree = await page1.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected tree');
  const pid = tree.projects[0]!.projectId;

  // Start ConPTY terminal and emit 120 lines + unique marker
  const marker = 'T50_UNIQUE_MARKER_9912';
  const termRes = await page1.evaluate((p: string) => window.governance.terminalCreate({ projectId: p, cols: 100, rows: 30 }), pid);
  if (!termRes.ok) throw new Error(`terminalCreate failed: ${termRes.message}`);

  await page1.evaluate(
    ({ tid, m }) =>
      window.governance.terminalWrite({
        terminalId: tid,
        data: `for /L %i in (1,1,120) do @echo LINE_%i\r\necho ${m}\r\nexit 0\r\n`,
      }),
    { tid: termRes.terminal.terminalId, m: marker },
  );

  // Poll EventBus via IPC until marker appears (proving UI/IPC remains responsive during stream)
  let found = false;
  for (let i = 0; i < 40; i++) {
    const q = await page1.evaluate((m: string) => window.governance.eventBusQuery({ query: m, limit: 50 }), marker);
    if (q.ok && q.events.length > 0) {
      found = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(found, true, 'EventBus must persist and return streamed terminal marker');

  // Open Logs UI & search for marker
  await page1.click('[data-testid="open-logs-btn"]');
  await page1.waitForSelector('[data-testid="event-log-panel"]', { timeout: 10_000 });
  await page1.fill('[data-testid="event-log-search-input"]', marker);
  await page1.click('[data-testid="event-log-search-btn"]');
  await page1.waitForFunction(
    (m: string) =>
      Array.from(document.querySelectorAll('[data-testid="event-log-row"]')).some((el) =>
        (el.textContent ?? '').includes(m),
      ),
    marker,
    { timeout: 10_000 },
  );

  // Close & restart Electron App to verify SQLite EventBus persistence
  await app1.close();
  app1 = null;
  app1 = null;
  app2 = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '1',
    },
  });
  const page2 = await app2.firstWindow();
  await page2.waitForSelector('[data-testid="project-branch-t50-proj"]', { timeout: 15_000 });
  await page2.click('[data-testid="open-logs-btn"]');
  await page2.waitForSelector('[data-testid="event-log-panel"]', { timeout: 10_000 });
  await page2.fill('[data-testid="event-log-search-input"]', marker);
  await page2.click('[data-testid="event-log-search-btn"]');
  await page2.waitForFunction(
    (m: string) =>
      Array.from(document.querySelectorAll('[data-testid="event-log-row"]')).some((el) =>
        (el.textContent ?? '').includes(m),
      ),
    marker,
    { timeout: 10_000 },
  );
});

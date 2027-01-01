import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), 'latency test\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

test('T74: Streaming token delivery latency from SSE emit to DOM render is < 100 ms (p95)', async (t) => {
  const chunkCount = 15;
  const emitTimes = new Map<string, number>();

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      req.on('data', () => {});
      req.on('end', () => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        let idx = 1;
        const timer = setInterval(() => {
          if (idx <= chunkCount) {
            const marker = `[CHUNK_${String(idx).padStart(2, '0')}]`;
            emitTimes.set(marker, Date.now());
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: `${marker} ` }, finish_reason: null }],
              })}\n\n`,
            );
            idx += 1;
            return;
          }
          clearInterval(timer);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }, 45);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind SSE server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t74-latency-'));
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'lat-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: path.join(tempRoot, 'app-data'),
      GOVERNANCE_MCP_DATA_DIR: path.join(tempRoot, 'mcp-data'),
      GOVERNANCE_BRIDGE_DIR: path.join(tempRoot, 'bridge'),
      GOVERNANCE_HEADLESS: '0',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }).catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-lat-proj"]');

  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');

  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-chat-btn"]');
  await page.waitForSelector('[data-testid="chat-panel"]');

  // Install DOM MutationObserver in renderer to timestamp every chunk arrival
  await page.evaluate((total: number) => {
    const g = globalThis as unknown as { __t74Seen?: Record<string, number> };
    g.__t74Seen = {};
    const record = () => {
      const el = document.querySelector('[data-testid="chat-msg-assistant"]');
      const txt = el?.textContent ?? '';
      for (let i = 1; i <= total; i += 1) {
        const marker = `[CHUNK_${String(i).padStart(2, '0')}]`;
        if (!g.__t74Seen![marker] && txt.includes(marker)) {
          g.__t74Seen![marker] = Date.now();
        }
      }
    };
    const obs = new MutationObserver(record);
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, chunkCount);

  await page.fill('[data-testid="chat-input"]', 'Measure streaming latency');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForSelector('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]', {
    timeout: 15_000,
  });

  const renderTimes = await page.evaluate(() => {
    const g = globalThis as unknown as { __t74Seen?: Record<string, number> };
    return g.__t74Seen ?? {};
  });

  const latencies: number[] = [];
  for (let i = 1; i <= chunkCount; i += 1) {
    const marker = `[CHUNK_${String(i).padStart(2, '0')}]`;
    const emitted = emitTimes.get(marker);
    const rendered = renderTimes[marker];
    assert.ok(typeof emitted === 'number', `Missing emit timestamp for ${marker}`);
    assert.ok(typeof rendered === 'number', `Missing render timestamp for ${marker}`);
    latencies.push(Math.max(0, rendered - emitted));
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  const minMs = sorted[0]!;
  const medianMs = sorted[Math.floor(sorted.length / 2)]!;
  const p95Ms = sorted[p95Idx]!;
  const maxMs = sorted[sorted.length - 1]!;
  console.log(`T74_STREAMING_LATENCY_MS min=${minMs} median=${medianMs} p95=${p95Ms} max=${maxMs}`);
  assert.ok(p95Ms < 100, `Expected p95 streaming latency < 100ms, got ${p95Ms}ms (all=${latencies.join(',')})`);
});

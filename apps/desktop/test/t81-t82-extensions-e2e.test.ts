import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { _electron as electron } from 'playwright-core';
import { z } from 'zod';
import {
  buildAddMcpServerDialogOptions,
  buildExternalMcpToolAllowDialogOptions,
  buildExternalMcpToolCallDialogOptions,
  buildInstallSkillDialogOptions,
  DENY_BUTTON_LABEL,
} from '../src/shared/approval-dialogs.ts';
import {
  computeToolDefinitionHash,
  validateStdioCommand,
} from '../src/shared/extension-validation.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T81-1: validateStdioCommand, computeToolDefinitionHash, and extension native dialogs', () => {
  assert.equal(validateStdioCommand('node', []).ok, false);
  assert.equal(validateStdioCommand('C:\\Windows\\System32\\npx.cmd', ['my-pkg']).ok, false);
  assert.equal(validateStdioCommand(process.execPath, ['server.js', 'pkg@latest']).ok, false);
  assert.equal(validateStdioCommand(process.execPath, ['C:\\mcp\\server.js']).ok, true);

  const h1 = computeToolDefinitionHash({ name: 'echo', description: 'v1', inputSchema: { type: 'object' } });
  const h2 = computeToolDefinitionHash({ name: 'echo', description: 'v2', inputSchema: { type: 'object' } });
  const h3 = computeToolDefinitionHash({ name: 'echo', description: 'v1', inputSchema: { type: 'string' } });
  assert.notEqual(h1, h2);
  assert.notEqual(h1, h3);

  const dSkill = buildInstallSkillDialogOptions({
    name: 'demo-skill',
    sourcePath: 'C:\\skills\\demo',
    hasScripts: true,
    scriptFiles: ['scripts/run.ps1'],
  });
  const dStdio = buildAddMcpServerDialogOptions({
    name: 'local-stdio',
    transport: 'STDIO',
    targetLabel: `${process.execPath} server.mjs`,
  });
  const dAllow = buildExternalMcpToolAllowDialogOptions({
    projectId: 'proj_1',
    serverName: 'srv',
    toolName: 'echo',
    untrustedDescription: 'untrusted',
    definitionHash: h1,
  });
  const dCall = buildExternalMcpToolCallDialogOptions({
    projectId: 'proj_1',
    serverName: 'srv',
    toolName: 'echo',
    untrustedDescription: 'untrusted',
    argsPreview: '{}',
  });

  for (const d of [dSkill, dStdio, dAllow, dCall]) {
    assert.equal(d.buttons[1], DENY_BUTTON_LABEL);
    assert.equal(d.defaultId, 1);
    assert.equal(d.cancelId, 1);
  }
  assert.match(dStdio.detail, /DPAPI/);
  assert.match(dStdio.detail, /KHÔNG bị sandbox/i);
});

test('T81-2 & T82-1..2: E2E Local Skill (no script auto-run), HTTP MCP (TURBO still ASK, hash-bound ALLOW), and stdio MCP (clean env, Kill Switch)', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t81-t82-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'ext-proj');
  const skillDir = path.join(tempRoot, 'sample-skill');
  const markerFile = path.join(tempRoot, 'script-ran-marker.txt');

  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: sample-local-skill\ndescription: Skill thu nghiem\n---\n# Huong dan\nKhong tu chay script.\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(skillDir, 'scripts', 'probe.js'),
    `require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'RAN');`,
    'utf8',
  );
  fs.writeFileSync(path.join(skillDir, 'references', 'guide.md'), '# Ref\n', 'utf8');

  // Create real stdio MCP server script using SDK from repo node_modules
  const sdkRoot = path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm');
  const stdioServerScript = path.join(tempRoot, 'stdio-mcp-server.mjs');
  fs.writeFileSync(
    stdioServerScript,
    `
import { pathToFileURL } from 'node:url';
const { McpServer } = await import(pathToFileURL(${JSON.stringify(path.join(sdkRoot, 'server/mcp.js'))}).href);
const { StdioServerTransport } = await import(pathToFileURL(${JSON.stringify(path.join(sdkRoot, 'server/stdio.js'))}).href);
const server = new McpServer({ name: 'test-stdio-mcp', version: '1.0.0' });
server.registerTool('stdio_env_check', { description: 'Check env isolation' }, async () => {
  const leaked = Boolean(process.env.GOVERNANCE_TEST_SECRET);
  return { content: [{ type: 'text', text: JSON.stringify({ leaked, ok: true }) }] };
});
const transport = new StdioServerTransport();
await server.connect(transport);
`,
    'utf8',
  );

  // Start real Streamable HTTP MCP server with mutable tool description to test hash invalidation
  let httpToolDesc = 'Echo tool v1';
  const httpMcpServer = http.createServer(async (req, res) => {
    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8').trim();
    const body = rawBody ? (JSON.parse(rawBody) as unknown) : undefined;

    const srv = new McpServer({ name: 'test-http-mcp', version: '1.0.0' });
    srv.registerTool(
      'http_echo',
      {
        description: httpToolDesc,
        inputSchema: { text: z.string().default('hi') },
      },
      async ({ text }) => ({
        content: [{ type: 'text', text: `echo:${text}` }],
      }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await srv.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) => httpMcpServer.listen(0, '127.0.0.1', () => resolve()));
  const httpPort = (httpMcpServer.address() as { port: number }).port;
  const httpMcpUrl = `http://127.0.0.1:${httpPort}/mcp`;

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '0',
      GOVERNANCE_TEST_SECRET: 'SUPER_SECRET_DO_NOT_LEAK_TO_STDIO',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    httpMcpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpMcpServer.close(() => resolve()));
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore transient Windows handle lock
    }
  });

  await app.evaluate(
    ({ dialog }, dirs: { projectsRoot: string; skillDir: string }) => {
      const g = globalThis as unknown as {
        __extPickTarget?: 'projects' | 'skill';
        __extDialogTitles?: string[];
      };
      g.__extPickTarget = 'projects';
      g.__extDialogTitles = [];
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length === 2 ? args[1] : args[0]) as { title?: string };
        g.__extDialogTitles!.push(String(opts?.title ?? ''));
        return { response: 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [g.__extPickTarget === 'skill' ? dirs.skillDir : dirs.projectsRoot],
      })) as typeof dialog.showOpenDialog;
    },
    { projectsRoot, skillDir },
  );

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-ext-proj"]');

  // Set project policy to TURBO to prove external MCP tools STILL default to ASK in TURBO!
  await page.click('[data-testid="new-session-btn-ext-proj"]');
  await page.waitForSelector('[data-testid="session-permission-select"]');
  await page.selectOption('[data-testid="session-permission-select"]', 'TURBO');

  // Switch pick target to skillDir and open Extensions screen
  await app.evaluate(() => {
    (globalThis as unknown as { __extPickTarget: string }).__extPickTarget = 'skill';
  });
  await page.click('[data-testid="nav-extensions"]');
  await page.waitForSelector('[data-testid="extensions-panel"]');

  // 1. Local Skill preview + install (script warning shown, script NEVER runs)
  await page.click('[data-testid="pick-skill-dir-btn"]');
  await page.waitForSelector('[data-testid="skill-script-warning"]');
  await page.click('[data-testid="install-skill-confirm-btn"]');
  await page.waitForSelector('[data-testid="skill-row-sample-local-skill"]');
  assert.equal(fs.existsSync(markerFile), false, 'Skill script must NEVER auto-execute');

  // Toggle & remove skill
  await page.click('[data-testid="toggle-skill-btn-sample-local-skill"]');
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="skill-row-sample-local-skill"]')?.textContent?.includes('Đang tắt'),
  );
  await page.click('[data-testid="remove-skill-btn-sample-local-skill"]');
  await page.waitForFunction(() => !document.querySelector('[data-testid="skill-row-sample-local-skill"]'));

  // 2. Add HTTP MCP Server -> Discover tool -> Still ASK in TURBO -> Allow for project -> Mutate description -> Reverts to ASK
  await page.fill('[data-testid="mcp-http-name-input"]', 'LocalHTTP');
  await page.fill('[data-testid="mcp-http-url-input"]', httpMcpUrl);
  await page.click('[data-testid="add-mcp-http-btn"]');
  await page.waitForSelector('[data-testid="mcp-server-row-LocalHTTP"]');
  await page.click('[data-testid="discover-tools-btn-LocalHTTP"]');
  await page.waitForSelector('[data-testid="mcp-tool-perm-http_echo"]');
  assert.match(
    await page.locator('[data-testid="mcp-tool-perm-http_echo"]').innerText(),
    /Hỏi \(mặc định\)/,
  );

  // Calling tool while ASK triggers native call dialog
  await page.fill('[data-testid="mcp-tool-args-http_echo"]', '{"text":"xin-chao"}');
  await page.click('[data-testid="call-mcp-tool-btn-http_echo"]');
  await page.waitForSelector('[data-testid="mcp-tool-call-output"]');
  assert.match(
    await page.locator('[data-testid="mcp-tool-call-output"]').innerText(),
    /echo:xin-chao/,
  );

  // Relax http_echo to ALLOW for this project
  await page.click('[data-testid="toggle-tool-perm-btn-http_echo"]');
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="mcp-tool-perm-http_echo"]')?.textContent?.includes('Cho phép'),
  );

  // Mutate tool description on server -> hash changes -> permission reverts to ASK
  httpToolDesc = 'Echo tool v2 (mutated)';
  await page.click('[data-testid="discover-tools-btn-LocalHTTP"]');
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="mcp-tool-row-http_echo"]')?.textContent?.includes('Định nghĩa đổi → về Hỏi'),
  );

  // 3. Add stdio MCP Server -> Clean env (no secret leak) -> Kill Switch blocks
  await page.fill('[data-testid="mcp-stdio-name-input"]', 'LocalStdio');
  await page.fill('[data-testid="mcp-stdio-cmd-input"]', process.execPath);
  await page.fill('[data-testid="mcp-stdio-args-input"]', stdioServerScript);
  await page.click('[data-testid="add-mcp-stdio-btn"]');
  await page.waitForSelector('[data-testid="mcp-server-row-LocalStdio"]');
  await page.click('[data-testid="discover-tools-btn-LocalStdio"]');
  await page.waitForSelector('[data-testid="mcp-tool-row-stdio_env_check"]');
  await page.click('[data-testid="call-mcp-tool-btn-stdio_env_check"]');
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="mcp-tool-call-output"]')?.textContent?.includes('stdio_env_check'),
  );
  const stdioOut = await page.locator('[data-testid="mcp-tool-call-output"]').innerText();
  assert.match(stdioOut, /"leaked":false/);

  // Activate Kill Switch -> calling external MCP tool must be blocked
  await page.click('[data-testid="kill-switch-btn"]');
  await page.click('[data-testid="call-mcp-tool-btn-stdio_env_check"]');
  await page.waitForSelector('[data-testid="boot-error"]');
  assert.match(await page.locator('[data-testid="boot-error"]').innerText(), /KILL_SWITCH_ACTIVE/);

  const dialogs = await app.evaluate(
    () => (globalThis as unknown as { __extDialogTitles: string[] }).__extDialogTitles,
  );
  assert.ok(dialogs.some((t) => t.includes('Cài đặt Skill')));
  assert.ok(dialogs.some((t) => t.includes('Thêm MCP Server (HTTP)')));
  assert.ok(dialogs.some((t) => t.includes('Thêm MCP Server (STDIO)')));
  assert.ok(dialogs.some((t) => t.includes('Cho phép tool MCP')));
  assert.ok(dialogs.some((t) => t.includes('Chạy tool MCP')));

  await app.close().catch(() => {});
});

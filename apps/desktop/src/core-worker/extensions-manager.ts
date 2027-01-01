import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AuditAndEvidenceStore, SecretRedactor } from '@governance/core';
import { safeProviderFetch, validateProviderBaseUrl } from '@governance/providers';
import {
  computeToolDefinitionHash,
  parseSkillMarkdown,
  validateStdioCommand,
} from '../shared/extension-validation.ts';
import type {
  DiscoveredMcpTool,
  ExternalMcpServerRecord,
  ExternalMcpToolCallResult,
  InstalledSkillRecord,
  SkillPreviewSnapshot,
} from '../shared/ipc-schema.ts';
import type { DesktopStore } from './desktop-store.ts';

function buildMinimalCleanEnv(): Record<string, string> {
  const clean: Record<string, string> = {
    NoDefaultCurrentDirectoryInExePath: '1',
  };
  const allowKeys = ['SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'PATHEXT', 'WINDIR', 'OS'];
  for (const key of allowKeys) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) {
      clean[key] = val;
    }
  }
  const rawPath = process.env.PATH || process.env.Path || '';
  if (rawPath) {
    const cwdNorm = path.resolve(process.cwd()).toLowerCase();
    const parts = rawPath
      .split(path.delimiter)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && path.resolve(p).toLowerCase() !== cwdNorm);
    clean.PATH = parts.join(path.delimiter);
  }
  return clean;
}

function listRelativeFiles(rootDir: string, maxDepth = 3): string[] {
  const results: string[] = [];
  const walk = (dir: string, relPrefix: string, depth: number) => {
    if (depth > maxDepth || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  };
  walk(rootDir, '', 0);
  return results.sort((a, b) => a.localeCompare(b));
}

function copyDirectorySafeNoSymlinks(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectorySafeNoSymlinks(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function killPidTreeWindows(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const taskkill = path.join(sysRoot, 'System32', 'taskkill.exe');
    execFile(taskkill, ['/PID', String(pid), '/T', '/F'], () => {});
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

export class ExtensionsManager {
  readonly #store: DesktopStore;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor = new SecretRedactor();
  readonly #isKillSwitchActive: () => boolean;
  readonly #activeStdioTransports = new Set<StdioClientTransport>();

  constructor(deps: {
    store: DesktopStore;
    audit: AuditAndEvidenceStore;
    isKillSwitchActive: () => boolean;
  }) {
    this.#store = deps.store;
    this.#audit = deps.audit;
    this.#isKillSwitchActive = deps.isKillSwitchActive;
  }

  previewLocalSkill(sourcePath: string): SkillPreviewSnapshot {
    const resolved = path.resolve(sourcePath);
    if (!fs.existsSync(resolved) || !fs.lstatSync(resolved).isDirectory()) {
      throw new Error(`SKILL_DIR_NOT_FOUND: Thư mục skill không tồn tại: ${resolved}`);
    }
    const skillMdPath = path.join(resolved, 'SKILL.md');
    if (!fs.existsSync(skillMdPath) || !fs.lstatSync(skillMdPath).isFile()) {
      throw new Error(`SKILL_MD_MISSING: Không tìm thấy tệp SKILL.md trong ${resolved}`);
    }
    const raw = fs.readFileSync(skillMdPath, 'utf8');
    const parsed = parseSkillMarkdown(raw, path.basename(resolved));
    const allFiles = listRelativeFiles(resolved);
    const scriptFiles = allFiles.filter(
      (f) =>
        f.toLowerCase().startsWith('scripts/') ||
        /\.(ps1|bat|cmd|sh|py|js|mjs|cjs|exe)$/i.test(f),
    );
    const referenceFiles = allFiles.filter((f) => f.toLowerCase().startsWith('references/'));

    return {
      ok: true,
      name: parsed.name,
      description: parsed.description,
      sourcePath: resolved,
      hasScripts: scriptFiles.length > 0,
      scriptFiles,
      referenceFiles,
      bodyPreview: this.#redactor.redactString(parsed.body.slice(0, 600)),
    };
  }

  installLocalSkill(input: {
    sourcePath: string;
    ownerApproved: boolean;
  }): InstalledSkillRecord {
    if (!input.ownerApproved) {
      throw new Error('OWNER_APPROVAL_REQUIRED: Cần xác nhận native của Owner để cài Skill.');
    }
    const preview = this.previewLocalSkill(input.sourcePath);
    const skillId = `skill_${crypto
      .createHash('sha256')
      .update(preview.sourcePath.toLowerCase())
      .digest('hex')
      .slice(0, 12)}`;
    const installPath = path.join(this.#store.dataDir, 'extensions', 'skills', skillId);
    fs.rmSync(installPath, { recursive: true, force: true });
    fs.mkdirSync(installPath, { recursive: true });
    fs.copyFileSync(path.join(preview.sourcePath, 'SKILL.md'), path.join(installPath, 'SKILL.md'));
    const refsDir = path.join(preview.sourcePath, 'references');
    if (fs.existsSync(refsDir) && fs.lstatSync(refsDir).isDirectory()) {
      copyDirectorySafeNoSymlinks(refsDir, path.join(installPath, 'references'));
    }

    const record: InstalledSkillRecord = {
      skillId,
      name: preview.name,
      description: preview.description,
      sourcePath: preview.sourcePath,
      installPath,
      hasScripts: preview.hasScripts,
      scriptFiles: preview.scriptFiles,
      enabled: true,
      installedAtUtc: new Date().toISOString(),
    };
    this.#store.upsertInstalledSkill(record);
    this.#audit.appendAudit({
      correlationId: `ext_install_${skillId}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'INSTALLED_SKILL',
      details: {
        skillId,
        name: record.name,
        hasScripts: record.hasScripts,
        scriptsAutoExecuted: false,
      },
    });
    return record;
  }

  listSkills(): InstalledSkillRecord[] {
    return this.#store.listInstalledSkills();
  }

  toggleSkill(skillId: string, enabled: boolean): InstalledSkillRecord {
    return this.#store.setInstalledSkillEnabled(skillId, enabled);
  }

  removeSkill(skillId: string): { removed: boolean } {
    const removed = this.#store.deleteInstalledSkill(skillId);
    if (!removed) return { removed: false };
    fs.rmSync(removed.installPath, { recursive: true, force: true });
    this.#audit.appendAudit({
      correlationId: `ext_remove_${skillId}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'REMOVED_SKILL',
      details: { skillId, name: removed.name },
    });
    return { removed: true };
  }

  listMcpServers(): ExternalMcpServerRecord[] {
    return this.#store.listExternalMcpServers();
  }

  addMcpServer(input: {
    name: string;
    transport: 'HTTP' | 'STDIO';
    endpointUrl?: string;
    commandPath?: string;
    args?: readonly string[];
    ownerApproved: boolean;
  }): ExternalMcpServerRecord {
    if (!input.ownerApproved) {
      throw new Error('OWNER_APPROVAL_REQUIRED: Cần xác nhận native của Owner để thêm MCP Server.');
    }
    const cleanName = input.name.trim();
    if (!cleanName) {
      throw new Error('INVALID_MCP_SERVER: Tên MCP Server không được để trống.');
    }

    let endpointUrl: string | null = null;
    let commandPath: string | null = null;
    const args = (input.args ?? []).map((a) => String(a));

    if (input.transport === 'HTTP') {
      const urlCheck = validateProviderBaseUrl(input.endpointUrl ?? '');
      if (!urlCheck.ok) {
        throw new Error(`${urlCheck.code}: ${urlCheck.message}`);
      }
      endpointUrl = urlCheck.normalizedUrl;
    } else {
      const cmdCheck = validateStdioCommand(input.commandPath ?? '', args);
      if (!cmdCheck.ok) {
        throw new Error(`${cmdCheck.code}: ${cmdCheck.message}`);
      }
      if (!fs.existsSync(cmdCheck.normalizedCommand) || !fs.lstatSync(cmdCheck.normalizedCommand).isFile()) {
        throw new Error(
          `INVALID_STDIO_COMMAND: Không tìm thấy tệp thực thi tại đường dẫn tuyệt đối "${cmdCheck.normalizedCommand}".`,
        );
      }
      commandPath = cmdCheck.normalizedCommand;
    }

    const serverId = `mcp_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const record: ExternalMcpServerRecord = {
      serverId,
      name: cleanName,
      transport: input.transport,
      endpointUrl,
      commandPath,
      args,
      enabled: true,
      installedAtUtc: now,
      updatedAtUtc: now,
    };
    this.#store.insertExternalMcpServer(record);
    this.#audit.appendAudit({
      correlationId: `ext_mcp_add_${serverId}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'ADDED_MCP_SERVER',
      details: {
        serverId,
        name: cleanName,
        transport: input.transport,
        defaultToolPolicy: 'ASK',
      },
    });
    return record;
  }

  removeMcpServer(serverId: string): { removed: boolean } {
    const removed = this.#store.deleteExternalMcpServer(serverId);
    if (!removed) return { removed: false };
    this.#audit.appendAudit({
      correlationId: `ext_mcp_remove_${serverId}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: 'ALLOW',
      outcome: 'REMOVED_MCP_SERVER',
      details: { serverId, name: removed.name },
    });
    return { removed: true };
  }

  #createTransportForServer(server: ExternalMcpServerRecord): {
    transport: Transport;
    stdioTransport: StdioClientTransport | null;
  } {
    if (server.transport === 'HTTP') {
      const check = validateProviderBaseUrl(server.endpointUrl ?? '');
      if (!check.ok) {
        throw new Error(`${check.code}: ${check.message}`);
      }
      return {
        transport: new StreamableHTTPClientTransport(new URL(check.normalizedUrl), {
          fetch: safeProviderFetch as unknown as typeof fetch,
        }),
        stdioTransport: null,
      };
    }

    const cmdCheck = validateStdioCommand(server.commandPath ?? '', server.args);
    if (!cmdCheck.ok) {
      throw new Error(`${cmdCheck.code}: ${cmdCheck.message}`);
    }
    const stdio = new StdioClientTransport({
      command: cmdCheck.normalizedCommand,
      args: [...server.args],
      env: buildMinimalCleanEnv(),
      stderr: 'pipe',
    });
    this.#activeStdioTransports.add(stdio);
    return { transport: stdio, stdioTransport: stdio };
  }

  async #closeTransport(client: Client, stdio: StdioClientTransport | null): Promise<void> {
    await client.close().catch(() => {});
    if (stdio) {
      if (stdio.pid) {
        killPidTreeWindows(stdio.pid);
      }
      await stdio.close().catch(() => {});
      this.#activeStdioTransports.delete(stdio);
    }
  }

  async discoverMcpTools(serverId: string, projectId?: string): Promise<DiscoveredMcpTool[]> {
    if (this.#isKillSwitchActive()) {
      throw new Error('KILL_SWITCH_ACTIVE: Không thể kết nối MCP server khi Dừng khẩn cấp đang bật.');
    }
    const server = this.#store.getExternalMcpServer(serverId);
    if (!server) {
      throw new Error(`MCP_SERVER_NOT_FOUND: ${serverId}`);
    }
    const client = new Client({ name: 'governance-extensions-client', version: '1.0.0' });
    const { transport, stdioTransport } = this.#createTransportForServer(server);
    try {
      await client.connect(transport, { timeout: 10_000 });
      const listed = await client.listTools(undefined, { timeout: 10_000 });
      const tools = listed.tools ?? [];
      return tools.map((t) => {
        const description = this.#redactor.redactString(t.description ?? '');
        const definitionHash = computeToolDefinitionHash({
          name: t.name,
          description: t.description ?? '',
          inputSchema: t.inputSchema ?? null,
        });
        const stored = projectId
          ? this.#store.getExternalMcpToolApproval(projectId, serverId, t.name)
          : null;
        const hashChanged = Boolean(stored && stored.definitionHash !== definitionHash);
        const effectivePermission: 'ASK' | 'ALLOW' =
          stored && stored.decision === 'ALLOW' && !hashChanged ? 'ALLOW' : 'ASK';
        return {
          toolName: t.name,
          description,
          descriptionUntrusted: true as const,
          inputSchema: t.inputSchema ?? null,
          definitionHash,
          effectivePermission,
          hashChanged,
        };
      });
    } finally {
      await this.#closeTransport(client, stdioTransport);
    }
  }

  setExternalToolPermission(input: {
    projectId: string;
    serverId: string;
    toolName: string;
    definitionHash: string;
    decision: 'ASK' | 'ALLOW';
    ownerApproved: boolean;
  }): { ok: true; decision: 'ASK' | 'ALLOW' } {
    if (input.decision === 'ALLOW' && !input.ownerApproved) {
      throw new Error('OWNER_APPROVAL_REQUIRED: Nới quyền tool MCP ngoài lên ALLOW cần xác nhận native.');
    }
    const server = this.#store.getExternalMcpServer(input.serverId);
    if (!server) {
      throw new Error(`MCP_SERVER_NOT_FOUND: ${input.serverId}`);
    }
    this.#store.setExternalMcpToolApproval({
      projectId: input.projectId,
      serverId: input.serverId,
      toolName: input.toolName,
      definitionHash: input.definitionHash,
      decision: input.decision,
    });
    this.#audit.appendAudit({
      correlationId: `ext_perm_${input.serverId}_${input.toolName}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'PERMISSION_EVALUATED',
      decision: input.decision === 'ALLOW' ? 'ALLOW' : 'ASK',
      outcome: `EXTERNAL_TOOL_POLICY_${input.decision}`,
      details: {
        projectId: input.projectId,
        serverId: input.serverId,
        toolName: input.toolName,
        definitionHash: input.definitionHash,
      },
    });
    return { ok: true, decision: input.decision };
  }

  async callExternalMcpTool(input: {
    projectId: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    ownerApproved: boolean;
  }): Promise<
    | ExternalMcpToolCallResult
    | {
        readonly ok: false;
        readonly code: 'APPROVAL_REQUIRED';
        readonly serverName: string;
        readonly toolName: string;
        readonly untrustedDescription: string;
        readonly definitionHash: string;
      }
  > {
    if (this.#isKillSwitchActive()) {
      throw new Error('KILL_SWITCH_ACTIVE: Dừng khẩn cấp đang bật, chặn gọi tool MCP ngoài.');
    }
    const server = this.#store.getExternalMcpServer(input.serverId);
    if (!server) {
      throw new Error(`MCP_SERVER_NOT_FOUND: ${input.serverId}`);
    }
    const client = new Client({ name: 'governance-extensions-client', version: '1.0.0' });
    const { transport, stdioTransport } = this.#createTransportForServer(server);
    try {
      await client.connect(transport, { timeout: 15_000 });
      const listed = await client.listTools(undefined, { timeout: 10_000 });
      const liveTool = (listed.tools ?? []).find((t) => t.name === input.toolName);
      if (!liveTool) {
        throw new Error(`EXTERNAL_MCP_TOOL_NOT_FOUND: ${input.toolName}`);
      }
      const liveHash = computeToolDefinitionHash({
        name: liveTool.name,
        description: liveTool.description ?? '',
        inputSchema: liveTool.inputSchema ?? null,
      });
      const untrustedDescription = this.#redactor.redactString(liveTool.description ?? '');
      const stored = this.#store.getExternalMcpToolApproval(
        input.projectId,
        input.serverId,
        input.toolName,
      );
      const isAllowedForProject =
        stored !== null && stored.decision === 'ALLOW' && stored.definitionHash === liveHash;

      // External MCP tools ALWAYS default to ASK across ALL permission modes (even AUTO and TURBO).
      if (!isAllowedForProject && !input.ownerApproved) {
        return {
          ok: false,
          code: 'APPROVAL_REQUIRED',
          serverName: server.name,
          toolName: input.toolName,
          untrustedDescription,
          definitionHash: liveHash,
        };
      }

      const result = await client.callTool(
        { name: input.toolName, arguments: input.arguments },
        undefined,
        { timeout: 15_000 },
      );

      const textParts: string[] = [];
      if (Array.isArray(result.content)) {
        for (const item of result.content) {
          if (
            item &&
            typeof item === 'object' &&
            (item as { type?: unknown }).type === 'text' &&
            typeof (item as { text?: unknown }).text === 'string'
          ) {
            textParts.push((item as { text: string }).text);
          }
        }
      }
      const redactedBody = this.#redactor.redactString(textParts.join('\n'));
      const framedOutput = `[UNTRUSTED_TOOL_OUTPUT tool="ext:${server.name}:${input.toolName}"]\n${redactedBody}\n[/UNTRUSTED_TOOL_OUTPUT]`;

      const evidence = this.#audit.writeEvidence({
        producedByRole: 'OWNER',
        executionPath: 'CORE_LOCAL',
        sessionId: `ext_${input.projectId}`,
        correlationId: `ext_call_${server.serverId}_${crypto.randomUUID().slice(0, 8)}`,
        integrityStatus: 'VERIFIED',
        payload: {
          action: `Gọi tool MCP "${input.toolName}" (${server.name})`,
          serverId: server.serverId,
          toolName: input.toolName,
          definitionHash: liveHash,
          isError: result.isError === true,
        },
      });

      this.#audit.appendAudit({
        correlationId: evidence.correlationId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'ALLOW',
        outcome: result.isError === true ? 'MCP_TOOL_ERROR' : 'MCP_TOOL_OK',
        details: {
          projectId: input.projectId,
          serverId: server.serverId,
          toolName: input.toolName,
          definitionHash: liveHash,
        },
      });

      return {
        ok: true,
        serverId: server.serverId,
        toolName: input.toolName,
        framedOutput,
        isError: result.isError === true,
        evidenceId: evidence.evidenceId,
      };
    } finally {
      await this.#closeTransport(client, stdioTransport);
    }
  }

  terminateAllStdio(): void {
    for (const stdio of this.#activeStdioTransports) {
      if (stdio.pid) {
        killPidTreeWindows(stdio.pid);
      }
      void stdio.close().catch(() => {});
    }
    this.#activeStdioTransports.clear();
  }
}

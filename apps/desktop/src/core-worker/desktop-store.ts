import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { writeSecretDpapiFile } from '@governance/core';
import { assertDataDirOutsideProjectsRoot } from '../shared/data-dir-guard.ts';
import {
  CONTEXT_WARNING_RATIO,
  estimateTokensFromText,
  getKnownContextWindowTokens,
} from '../shared/context-limits.ts';
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  extractBaseUrlHost,
  validateProviderBaseUrl,
  validateProviderModelPair,
  validateRoleBindings,
} from '../shared/provider-validation.ts';
import type {
  ChatMessageRecord,
  EventBusEnvelope,
  EventBusQueryRequest,
  EventBusSourceRole,
  ExternalMcpServerRecord,
  InstalledSkillRecord,
  PermissionMode,
  ProjectPolicyRecord,
  ProjectRecord,
  SaveProviderSecretResponse,
  SessionContextStatus,
  SessionRecord,
  SettingsSnapshot,
  UsageBreakdownRow,
  UsageSummarySnapshot,
  WorkspaceTreeResponse,
} from '../shared/ipc-schema.ts';

export const DESKTOP_SCHEMA_VERSION = 8;

function normalizeCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * SQLite WAL persistence for Desktop Projects Root, discovered projects,
 * and root/nested/forked/archived session trees.
 */
export class DesktopStore {
  readonly db: DatabaseSync;
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const dbPath = path.join(this.dataDir, 'desktop.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    try {
      this.#migrate();
    } catch (err) {
      try {
        this.db.close();
      } catch {
        // ignore close errors
      }
      throw err;
    }
  }

  #migrate(): void {
    const row = this.db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
    const currentVersion = Number(row?.user_version ?? 0);
    if (currentVersion > DESKTOP_SCHEMA_VERSION) {
      throw new Error(`UNSUPPORTED_DESKTOP_SCHEMA_VERSION: ${currentVersion}`);
    }
    if (currentVersion < 1) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS app_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS projects (
            project_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            canonical_path TEXT NOT NULL UNIQUE,
            mcp_approved INTEGER NOT NULL DEFAULT 0,
            created_at_utc TEXT NOT NULL,
            updated_at_utc TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS sessions (
            session_id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(project_id),
            parent_session_id TEXT,
            root_session_id TEXT NOT NULL,
            forked_from_session_id TEXT,
            forked_from_turn_id TEXT,
            title TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('ORCHESTRATOR', 'EXECUTOR')),
            archived INTEGER NOT NULL DEFAULT 0,
            created_at_utc TEXT NOT NULL,
            updated_at_utc TEXT NOT NULL
          );

          PRAGMA user_version = 1;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 2) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'AUTO';
          ALTER TABLE sessions ADD COLUMN permission_mode_source TEXT NOT NULL DEFAULT 'INHERITED_DEFAULT';

          CREATE TABLE IF NOT EXISTS project_policies (
            project_id TEXT PRIMARY KEY REFERENCES projects(project_id),
            permission_mode TEXT NOT NULL DEFAULT 'AUTO',
            allow_rules_json TEXT NOT NULL DEFAULT '[]',
            ask_rules_json TEXT NOT NULL DEFAULT '[]',
            deny_rules_json TEXT NOT NULL DEFAULT '[]',
            updated_at_utc TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS provider_secrets_meta (
            provider_id TEXT PRIMARY KEY,
            configured INTEGER NOT NULL DEFAULT 1,
            updated_at_utc TEXT NOT NULL
          );

          INSERT OR IGNORE INTO app_config (key, value) VALUES ('global_default_permission_mode', 'AUTO');
          INSERT OR IGNORE INTO app_config (key, value) VALUES ('active_provider_id', 'antigravity-cli');
          INSERT OR IGNORE INTO app_config (key, value) VALUES ('active_model_id', 'agy-plan-only');
          INSERT OR IGNORE INTO app_config (key, value) VALUES ('role_bindings_json', '{"ORCHESTRATOR":"antigravity-cli","EXECUTOR":""}');

          PRAGMA user_version = 2;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 3) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS chat_messages (
            message_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(session_id),
            seq INTEGER NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
            content TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('STREAMING', 'COMPLETED', 'CANCELLED', 'ERROR')),
            provider_id TEXT,
            created_at_utc TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_chat_messages_session_seq
            ON chat_messages(session_id, seq);

          PRAGMA user_version = 3;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 4) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS event_bus (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT NOT NULL UNIQUE,
            timestamp_utc TEXT NOT NULL,
            project_id TEXT,
            session_id TEXT,
            parent_session_id TEXT,
            correlation_id TEXT NOT NULL,
            source_role TEXT NOT NULL,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_event_bus_session_seq
            ON event_bus(session_id, seq);
          CREATE INDEX IF NOT EXISTS idx_event_bus_parent_seq
            ON event_bus(parent_session_id, seq);
          CREATE INDEX IF NOT EXISTS idx_event_bus_type_seq
            ON event_bus(event_type, seq);

          PRAGMA user_version = 4;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 5) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const cols = this.db.prepare('PRAGMA table_info(provider_secrets_meta)').all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === 'bound_host')) {
          this.db.exec('ALTER TABLE provider_secrets_meta ADD COLUMN bound_host TEXT;');
        }
        this.db.exec('PRAGMA user_version = 5;');
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 6) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS usage_events (
            usage_id TEXT PRIMARY KEY,
            timestamp_utc TEXT NOT NULL,
            local_day TEXT NOT NULL,
            session_id TEXT,
            project_id TEXT,
            provider_id TEXT NOT NULL,
            model_id TEXT NOT NULL,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            estimated INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL CHECK (status IN ('OK', 'ERROR')),
            error_code TEXT
          );
          CREATE INDEX IF NOT EXISTS idx_usage_events_day ON usage_events(local_day);
          CREATE INDEX IF NOT EXISTS idx_usage_events_session ON usage_events(session_id);
          CREATE INDEX IF NOT EXISTS idx_usage_events_provider ON usage_events(provider_id);
          PRAGMA user_version = 6;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 7) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS installed_skills (
            skill_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL,
            source_path TEXT NOT NULL,
            install_path TEXT NOT NULL,
            has_scripts INTEGER NOT NULL DEFAULT 0,
            script_files_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            installed_at_utc TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS external_mcp_servers (
            server_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            transport TEXT NOT NULL CHECK (transport IN ('HTTP', 'STDIO')),
            endpoint_url TEXT,
            command_path TEXT,
            args_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            installed_at_utc TEXT NOT NULL,
            updated_at_utc TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS external_mcp_tool_approvals (
            project_id TEXT NOT NULL,
            server_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            definition_hash TEXT NOT NULL,
            decision TEXT NOT NULL CHECK (decision IN ('ASK', 'ALLOW')),
            updated_at_utc TEXT NOT NULL,
            PRIMARY KEY (project_id, server_id, tool_name)
          );

          PRAGMA user_version = 7;
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    if (currentVersion < 8) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === 'pinned')) {
          this.db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;');
        }
        this.db.exec('PRAGMA user_version = 8;');
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  }

  getProjectsRootDir(): string | null {
    const row = this.db
      .prepare('SELECT value FROM app_config WHERE key = ?')
      .get('projects_root_dir') as { value: string } | undefined;
    return row ? row.value : null;
  }

  setProjectsRootDir(rootDir: string): string {
    const resolved = path.resolve(rootDir);
    assertDataDirOutsideProjectsRoot(this.dataDir, resolved);
    this.db
      .prepare(
        `INSERT INTO app_config (key, value) VALUES ('projects_root_dir', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(resolved);
    return resolved;
  }

  scanProjectsRoot(): ProjectRecord[] {
    const rootDir = this.getProjectsRootDir();
    if (rootDir && fs.existsSync(rootDir)) {
      const rootStat = fs.lstatSync(rootDir);
      if (rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
        const canonicalRoot = fs.realpathSync(rootDir);
        const normRoot = normalizeCompare(canonicalRoot);
        const entries = fs.readdirSync(canonicalRoot, { withFileTypes: true });
        const now = new Date().toISOString();

        for (const entry of entries) {
          if (entry.name.startsWith('.')) {
            continue;
          }
          if (entry.isSymbolicLink()) {
            continue;
          }
          const fullPath = path.join(canonicalRoot, entry.name);
          let st: fs.Stats;
          try {
            st = fs.lstatSync(fullPath);
          } catch {
            continue;
          }
          if (!st.isDirectory() || st.isSymbolicLink()) {
            continue;
          }
          const realChild = fs.realpathSync(fullPath);
          if (normalizeCompare(realChild) === normRoot) {
            continue;
          }
          const projectId = `proj_${crypto
            .createHash('sha256')
            .update(normalizeCompare(realChild))
            .digest('hex')
            .slice(0, 12)}`;
          this.db
            .prepare(
              `INSERT INTO projects (project_id, name, canonical_path, mcp_approved, created_at_utc, updated_at_utc)
               VALUES (?, ?, ?, 0, ?, ?)
               ON CONFLICT(canonical_path) DO UPDATE SET
                 name = excluded.name,
                 updated_at_utc = excluded.updated_at_utc`,
            )
            .run(projectId, entry.name, realChild, now, now);
        }
      }
    }

    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY name ASC, created_at_utc ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      projectId: String(r.project_id),
      name: String(r.name),
      canonicalPath: String(r.canonical_path),
      mcpApproved: Number(r.mcp_approved) === 1,
      createdAtUtc: String(r.created_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    }));
  }

  #getSessionRow(sessionId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  #mapSessionRow(r: Record<string, unknown>): SessionRecord {
    return {
      sessionId: String(r.session_id),
      projectId: String(r.project_id),
      parentSessionId: r.parent_session_id ? String(r.parent_session_id) : null,
      rootSessionId: String(r.root_session_id),
      forkedFromSessionId: r.forked_from_session_id ? String(r.forked_from_session_id) : null,
      forkedFromTurnId: r.forked_from_turn_id ? String(r.forked_from_turn_id) : null,
      title: String(r.title),
      role: String(r.role) as 'ORCHESTRATOR' | 'EXECUTOR',
      permissionMode: (r.permission_mode ? String(r.permission_mode) : 'AUTO') as PermissionMode,
      permissionModeSource: (r.permission_mode_source
        ? String(r.permission_mode_source)
        : 'INHERITED_DEFAULT') as 'INHERITED_DEFAULT' | 'EXPLICIT_OVERRIDE',
      archived: Number(r.archived) === 1,
      pinned: Number(r.pinned ?? 0) === 1,
      createdAtUtc: String(r.created_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    };
  }

  #getConfigValue(key: string, fallback: string): string {
    const row = this.db.prepare('SELECT value FROM app_config WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : fallback;
  }

  #setConfigValue(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  getGlobalDefaultPermissionMode(): PermissionMode {
    const val = this.#getConfigValue('global_default_permission_mode', 'AUTO');
    return val === 'REVIEW' || val === 'AUTO' || val === 'TURBO' ? val : 'AUTO';
  }

  getConnectionConfig(): {
    publicUrlMode: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | 'CUSTOM_PUBLIC_URL';
    customPublicBaseUrl: string | null;
  } {
    const rawMode = this.#getConfigValue('connection_public_url_mode', 'TAILSCALE_FUNNEL');
    const publicUrlMode =
      rawMode === 'CUSTOM_PUBLIC_URL'
        ? 'CUSTOM_PUBLIC_URL'
        : rawMode === 'QUICK_TUNNEL'
          ? 'QUICK_TUNNEL'
          : 'TAILSCALE_FUNNEL';
    const rawUrl = this.#getConfigValue('connection_custom_public_base_url', '').trim();
    return {
      publicUrlMode,
      customPublicBaseUrl: rawUrl.length > 0 ? rawUrl : null,
    };
  }

  setConnectionConfig(cfg: {
    publicUrlMode: 'TAILSCALE_FUNNEL' | 'QUICK_TUNNEL' | 'CUSTOM_PUBLIC_URL';
    customPublicBaseUrl: string | null;
  }): void {
    this.#setConfigValue('connection_public_url_mode', cfg.publicUrlMode);
    this.#setConfigValue('connection_custom_public_base_url', cfg.customPublicBaseUrl ?? '');
  }

  #getEffectiveProviderHost(
    providerId: string,
    providerConfigs?: Record<string, { baseUrl?: string; model?: string }>,
  ): string {
    const raw =
      providerConfigs?.[providerId]?.baseUrl?.trim() ||
      DEFAULT_BASE_URLS_BY_PROVIDER[providerId] ||
      '';
    return extractBaseUrlHost(raw);
  }

  getProviderSecretPath(providerId: string): string {
    return path.join(this.dataDir, 'secrets', `${providerId}.dpapi.json`);
  }

  hasProviderSecret(providerId: string): boolean {
    if (!fs.existsSync(this.getProviderSecretPath(providerId))) {
      return false;
    }
    const row = this.db
      .prepare('SELECT bound_host FROM provider_secrets_meta WHERE provider_id = ?')
      .get(providerId) as { bound_host: string | null } | undefined;
    const boundHost = (row?.bound_host ?? '').trim().toLowerCase();
    if (!boundHost) {
      return true;
    }
    const currentHost = this.#getEffectiveProviderHost(providerId, this.getSettings().providerConfigs);
    return currentHost.length > 0 && boundHost === currentHost;
  }

  getSettings(): SettingsSnapshot {
    const globalDefaultPermissionMode = this.getGlobalDefaultPermissionMode();
    const activeProviderId = this.#getConfigValue('active_provider_id', 'antigravity-cli');
    const activeModelId = this.#getConfigValue('active_model_id', 'agy-plan-only');
    let roleBindings = { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: '' };
    try {
      const parsed = JSON.parse(
        this.#getConfigValue('role_bindings_json', JSON.stringify(roleBindings)),
      ) as Partial<{ ORCHESTRATOR: string; EXECUTOR: string }>;
      if (typeof parsed.ORCHESTRATOR === 'string' && typeof parsed.EXECUTOR === 'string') {
        roleBindings = {
          ORCHESTRATOR: parsed.ORCHESTRATOR || 'antigravity-cli',
          EXECUTOR: parsed.EXECUTOR,
        };
      }
    } catch {
      // keep default
    }

    const defaultProviderConfigs: Record<string, { baseUrl?: string; model?: string }> = {
      'openai-compatible': { baseUrl: 'http://127.0.0.1:11434', model: '' },
      gemini: {
        baseUrl: DEFAULT_BASE_URLS_BY_PROVIDER.gemini,
        model: DEFAULT_MODELS_BY_PROVIDER.gemini,
      },
      anthropic: { baseUrl: 'https://api.anthropic.com', model: '' },
    };
    const providerConfigs: Record<string, { baseUrl?: string; model?: string }> = {
      'openai-compatible': { ...defaultProviderConfigs['openai-compatible'] },
      gemini: { ...defaultProviderConfigs.gemini },
      anthropic: { ...defaultProviderConfigs.anthropic },
    };
    try {
      const rawCfg = this.#getConfigValue('provider_configs_json', '{}');
      const parsedCfg = JSON.parse(rawCfg) as Record<string, { baseUrl?: string; model?: string }>;
      if (parsedCfg && typeof parsedCfg === 'object') {
        for (const [k, v] of Object.entries(parsedCfg)) {
          if (v && typeof v === 'object') {
            providerConfigs[k] = {
              ...(providerConfigs[k] ?? {}),
              ...(typeof v.baseUrl === 'string' ? { baseUrl: v.baseUrl } : {}),
              ...(typeof v.model === 'string' ? { model: v.model } : {}),
            };
          }
        }
      }
    } catch {
      // keep defaults
    }

    const metaRows = this.db
      .prepare('SELECT provider_id, configured FROM provider_secrets_meta ORDER BY provider_id ASC')
      .all() as Array<{ provider_id: string; configured: number }>;
    const configuredMap = new Map<string, boolean>();
    for (const r of metaRows) {
      configuredMap.set(r.provider_id, Number(r.configured) === 1);
    }
    const knownProviders = Array.from(
      new Set(['antigravity-cli', 'openai-compatible', 'gemini', 'anthropic', ...configuredMap.keys()]),
    );
    const providerSecrets = knownProviders.map((providerId) => {
      const secretPath = this.getProviderSecretPath(providerId);
      const currentHost = this.#getEffectiveProviderHost(providerId, providerConfigs);
      const row = this.db
        .prepare('SELECT bound_host FROM provider_secrets_meta WHERE provider_id = ?')
        .get(providerId) as { bound_host: string | null } | undefined;
      const boundHost = (row?.bound_host ?? '').trim().toLowerCase();
      const hostMatches = !boundHost || (currentHost.length > 0 && boundHost === currentHost);
      const configured = Boolean(configuredMap.get(providerId)) && fs.existsSync(secretPath) && hostMatches;
      return {
        providerId,
        configured,
        maskedPreview: configured ? '****' : null,
      };
    });

    return {
      ok: true,
      globalDefaultPermissionMode,
      activeProviderId,
      activeModelId,
      roleBindings,
      providerConfigs,
      providerSecrets,
    };
  }

  updateGlobalSettings(input: {
    globalDefaultPermissionMode?: PermissionMode;
    activeProviderId?: string;
    activeModelId?: string;
    roleBindings?: { ORCHESTRATOR: string; EXECUTOR: string };
    providerConfigs?: Record<string, { baseUrl?: string; model?: string }>;
  }): SettingsSnapshot {
    const current = this.getSettings();
    const nextProviderId = input.activeProviderId ?? current.activeProviderId;

    if (input.roleBindings) {
      const rbCheck = validateRoleBindings(input.roleBindings);
      if (!rbCheck.ok) {
        throw new Error(`${rbCheck.code}: ${rbCheck.message}`);
      }
    }

    const mergedConfigs: Record<string, { baseUrl?: string; model?: string }> = { ...current.providerConfigs };
    const hostChangedProviders: string[] = [];
    if (input.providerConfigs) {
      for (const [k, v] of Object.entries(input.providerConfigs)) {
        if (v.baseUrl !== undefined && v.baseUrl.trim() !== '') {
          const urlCheck = validateProviderBaseUrl(v.baseUrl);
          if (!urlCheck.ok) {
            throw new Error(`${urlCheck.code}: ${urlCheck.message}`);
          }
        }
        if (v.model !== undefined) {
          const pairCheck = validateProviderModelPair(k, v.model);
          if (!pairCheck.ok) {
            throw new Error(`${pairCheck.code}: ${pairCheck.message}`);
          }
        }
        const prevHost = this.#getEffectiveProviderHost(k, current.providerConfigs);
        mergedConfigs[k] = {
          ...(mergedConfigs[k] ?? {}),
          ...(v.baseUrl !== undefined ? { baseUrl: v.baseUrl } : {}),
          ...(v.model !== undefined ? { model: v.model } : {}),
        };
        const nextHost = this.#getEffectiveProviderHost(k, mergedConfigs);
        if (v.baseUrl !== undefined && nextHost !== prevHost) {
          hostChangedProviders.push(k);
        }
      }
    }

    if (input.activeModelId !== undefined) {
      const activePairCheck = validateProviderModelPair(nextProviderId, input.activeModelId);
      if (!activePairCheck.ok) {
        throw new Error(`${activePairCheck.code}: ${activePairCheck.message}`);
      }
    }

    if (input.globalDefaultPermissionMode) {
      this.#setConfigValue('global_default_permission_mode', input.globalDefaultPermissionMode);
    }
    if (input.activeProviderId) {
      this.#setConfigValue('active_provider_id', input.activeProviderId);
    }
    if (input.roleBindings) {
      this.#setConfigValue('role_bindings_json', JSON.stringify(input.roleBindings));
    }
    if (input.providerConfigs) {
      this.#setConfigValue('provider_configs_json', JSON.stringify(mergedConfigs));
      for (const pid of hostChangedProviders) {
        fs.rmSync(this.getProviderSecretPath(pid), { force: true });
        this.db.prepare('DELETE FROM provider_secrets_meta WHERE provider_id = ?').run(pid);
      }
    }

    if (input.activeModelId !== undefined) {
      this.#setConfigValue('active_model_id', input.activeModelId);
    } else if (input.activeProviderId || input.providerConfigs?.[nextProviderId]?.model !== undefined) {
      const syncedModel =
        mergedConfigs[nextProviderId]?.model?.trim() ||
        DEFAULT_MODELS_BY_PROVIDER[nextProviderId] ||
        '';
      this.#setConfigValue('active_model_id', syncedModel);
    }

    return this.getSettings();
  }

  saveProviderSecret(providerId: string, apiKey: string): SaveProviderSecretResponse {
    const secretPath = path.join(this.dataDir, 'secrets', `${providerId}.dpapi.json`);
    writeSecretDpapiFile(secretPath, apiKey);
    const boundHost = this.#getEffectiveProviderHost(providerId, this.getSettings().providerConfigs);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO provider_secrets_meta (provider_id, configured, bound_host, updated_at_utc)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET configured = 1, bound_host = excluded.bound_host, updated_at_utc = excluded.updated_at_utc`,
      )
      .run(providerId, boundHost || null, now);
    return {
      ok: true,
      providerId,
      configured: true,
      maskedPreview: '****',
    };
  }

  getProjectPolicy(projectId: string): ProjectPolicyRecord {
    const proj = this.db
      .prepare('SELECT project_id FROM projects WHERE project_id = ?')
      .get(projectId) as { project_id: string } | undefined;
    if (!proj) {
      throw new Error(`PROJECT_NOT_FOUND: ${projectId}`);
    }
    const row = this.db
      .prepare('SELECT * FROM project_policies WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    if (!row) {
      return {
        projectId,
        permissionMode: 'AUTO',
        allowRules: [],
        askRules: [],
        denyRules: [],
        updatedAtUtc: new Date(0).toISOString(),
      };
    }
    return {
      projectId,
      permissionMode: String(row.permission_mode) as PermissionMode,
      allowRules: JSON.parse(String(row.allow_rules_json)) as string[],
      askRules: JSON.parse(String(row.ask_rules_json)) as string[],
      denyRules: JSON.parse(String(row.deny_rules_json)) as string[],
      updatedAtUtc: String(row.updated_at_utc),
    };
  }

  updateProjectPolicy(input: {
    projectId: string;
    permissionMode: PermissionMode;
    allowRules: string[];
    askRules: string[];
    denyRules: string[];
  }): ProjectPolicyRecord {
    const proj = this.db
      .prepare('SELECT project_id FROM projects WHERE project_id = ?')
      .get(input.projectId) as { project_id: string } | undefined;
    if (!proj) {
      throw new Error(`PROJECT_NOT_FOUND: ${input.projectId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO project_policies (
          project_id, permission_mode, allow_rules_json, ask_rules_json, deny_rules_json, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          permission_mode = excluded.permission_mode,
          allow_rules_json = excluded.allow_rules_json,
          ask_rules_json = excluded.ask_rules_json,
          deny_rules_json = excluded.deny_rules_json,
          updated_at_utc = excluded.updated_at_utc`,
      )
      .run(
        input.projectId,
        input.permissionMode,
        JSON.stringify(input.allowRules),
        JSON.stringify(input.askRules),
        JSON.stringify(input.denyRules),
        now,
      );
    return this.getProjectPolicy(input.projectId);
  }

  setSessionPermissionMode(sessionId: string, mode: PermissionMode): SessionRecord {
    const existing = this.#getSessionRow(sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sessions
         SET permission_mode = ?, permission_mode_source = 'EXPLICIT_OVERRIDE', updated_at_utc = ?
         WHERE session_id = ?`,
      )
      .run(mode, now, sessionId);
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  resetSessionPermissionMode(sessionId: string): SessionRecord {
    const existing = this.#getSessionRow(sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    }
    const globalDefault = this.getGlobalDefaultPermissionMode();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sessions
         SET permission_mode = ?, permission_mode_source = 'INHERITED_DEFAULT', updated_at_utc = ?
         WHERE session_id = ?`,
      )
      .run(globalDefault, now, sessionId);
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  createRootSession(input: {
    projectId: string;
    title: string;
    role: 'ORCHESTRATOR' | 'EXECUTOR';
  }): SessionRecord {
    const proj = this.db
      .prepare('SELECT project_id FROM projects WHERE project_id = ?')
      .get(input.projectId) as { project_id: string } | undefined;
    if (!proj) {
      throw new Error(`PROJECT_NOT_FOUND: ${input.projectId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const defaultMode = this.getGlobalDefaultPermissionMode();
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, permission_mode, permission_mode_source,
          archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, NULL, ?, NULL, NULL, ?, ?, ?, 'INHERITED_DEFAULT', 0, ?, ?)`,
      )
      .run(sessionId, input.projectId, sessionId, input.title, input.role, defaultMode, now, now);
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  createNestedSession(input: {
    parentSessionId: string;
    title: string;
    role: 'ORCHESTRATOR' | 'EXECUTOR';
  }): SessionRecord {
    const parent = this.#getSessionRow(input.parentSessionId);
    if (!parent) {
      throw new Error(`PARENT_SESSION_NOT_FOUND: ${input.parentSessionId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const defaultMode = this.getGlobalDefaultPermissionMode();
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, permission_mode, permission_mode_source,
          archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, 'INHERITED_DEFAULT', 0, ?, ?)`,
      )
      .run(
        sessionId,
        String(parent.project_id),
        input.parentSessionId,
        String(parent.root_session_id),
        input.title,
        input.role,
        defaultMode,
        now,
        now,
      );
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  forkSession(input: {
    sourceSessionId: string;
    fromTurnId?: string;
    title: string;
  }): SessionRecord {
    const source = this.#getSessionRow(input.sourceSessionId);
    if (!source) {
      throw new Error(`SOURCE_SESSION_NOT_FOUND: ${input.sourceSessionId}`);
    }
    const sessionId = `sess_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const inheritedMode = (source.permission_mode ? String(source.permission_mode) : this.getGlobalDefaultPermissionMode()) as PermissionMode;
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, parent_session_id, root_session_id,
          forked_from_session_id, forked_from_turn_id, title, role, permission_mode, permission_mode_source,
          archived, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'INHERITED_DEFAULT', 0, ?, ?)`,
      )
      .run(
        sessionId,
        String(source.project_id),
        source.parent_session_id ? String(source.parent_session_id) : null,
        String(source.root_session_id),
        input.sourceSessionId,
        input.fromTurnId ?? null,
        input.title,
        String(source.role),
        inheritedMode,
        now,
        now,
      );
    return this.#mapSessionRow(this.#getSessionRow(sessionId)!);
  }

  getProjectById(projectId: string): ProjectRecord | null {
    const r = this.db
      .prepare('SELECT * FROM projects WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      projectId: String(r.project_id),
      name: String(r.name),
      canonicalPath: String(r.canonical_path),
      mcpApproved: Number(r.mcp_approved) === 1,
      createdAtUtc: String(r.created_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    };
  }

  getSessionById(sessionId: string): SessionRecord | null {
    const row = this.#getSessionRow(sessionId);
    return row ? this.#mapSessionRow(row) : null;
  }

  listSessionMessages(sessionId: string): ChatMessageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? ORDER BY seq ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      messageId: String(r.message_id),
      sessionId: String(r.session_id),
      seq: Number(r.seq),
      role: String(r.role) as 'user' | 'assistant' | 'system',
      content: String(r.content),
      status: String(r.status) as 'STREAMING' | 'COMPLETED' | 'CANCELLED' | 'ERROR',
      providerId: r.provider_id ? String(r.provider_id) : null,
      createdAtUtc: String(r.created_at_utc),
    }));
  }

  appendMessage(input: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    status?: 'STREAMING' | 'COMPLETED' | 'CANCELLED' | 'ERROR';
    providerId?: string | null;
  }): ChatMessageRecord {
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM chat_messages WHERE session_id = ?')
      .get(input.sessionId) as { max_seq: number } | undefined;
    const seq = Number(maxRow?.max_seq ?? 0) + 1;
    const messageId = `msg_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const status = input.status ?? 'COMPLETED';
    this.db
      .prepare(
        `INSERT INTO chat_messages (
          message_id, session_id, seq, role, content, status, provider_id, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(messageId, input.sessionId, seq, input.role, input.content, status, input.providerId ?? null, now);
    return {
      messageId,
      sessionId: input.sessionId,
      seq,
      role: input.role,
      content: input.content,
      status,
      providerId: input.providerId ?? null,
      createdAtUtc: now,
    };
  }

  updateMessage(
    messageId: string,
    patch: { content?: string; status?: 'STREAMING' | 'COMPLETED' | 'CANCELLED' | 'ERROR' },
  ): void {
    const row = this.db
      .prepare('SELECT content, status FROM chat_messages WHERE message_id = ?')
      .get(messageId) as { content: string; status: string } | undefined;
    if (!row) return;
    const nextContent = patch.content ?? row.content;
    const nextStatus = patch.status ?? row.status;
    this.db
      .prepare('UPDATE chat_messages SET content = ?, status = ? WHERE message_id = ?')
      .run(nextContent, nextStatus, messageId);
  }

  archiveSession(input: { sessionId: string; archived: boolean }): SessionRecord {
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET archived = ?, updated_at_utc = ? WHERE session_id = ?')
      .run(input.archived ? 1 : 0, now, input.sessionId);
    return this.#mapSessionRow(this.#getSessionRow(input.sessionId)!);
  }

  renameSession(input: { sessionId: string; title: string }): SessionRecord {
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    const cleanTitle = input.title.trim();
    if (!cleanTitle) {
      throw new Error('INVALID_SESSION_TITLE: Tên hội thoại không được để trống.');
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET title = ?, updated_at_utc = ? WHERE session_id = ?')
      .run(cleanTitle, now, input.sessionId);
    return this.#mapSessionRow(this.#getSessionRow(input.sessionId)!);
  }

  pinSession(input: { sessionId: string; pinned: boolean }): SessionRecord {
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${input.sessionId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET pinned = ?, updated_at_utc = ? WHERE session_id = ?')
      .run(input.pinned ? 1 : 0, now, input.sessionId);
    return this.#mapSessionRow(this.#getSessionRow(input.sessionId)!);
  }

  deleteSession(input: { sessionId: string; ownerApproved: boolean }): { deleted: boolean; sessionId: string } {
    if (!input.ownerApproved) {
      throw new Error('OWNER_APPROVAL_REQUIRED: Cần xác nhận native để xoá hội thoại.');
    }
    const existing = this.#getSessionRow(input.sessionId);
    if (!existing) {
      return { deleted: false, sessionId: input.sessionId };
    }
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.prepare('UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id = ?').run(input.sessionId);
      this.db.prepare('UPDATE sessions SET forked_from_session_id = NULL WHERE forked_from_session_id = ?').run(input.sessionId);
      this.db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(input.sessionId);
      this.db.prepare('DELETE FROM sessions WHERE session_id = ?').run(input.sessionId);
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    }
    // Audit logs (audit/security-audit.jsonl), evidence (evidence/*.json), and usage_events are intentionally preserved.
    return { deleted: true, sessionId: input.sessionId };
  }

  setProjectMcpApproved(projectId: string, approved: boolean): ProjectRecord {
    const existing = this.getProjectById(projectId);
    if (!existing) {
      throw new Error(`PROJECT_NOT_FOUND: ${projectId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE projects SET mcp_approved = ?, updated_at_utc = ? WHERE project_id = ?')
      .run(approved ? 1 : 0, now, projectId);
    return this.getProjectById(projectId)!;
  }

  syncMcpApprovedFromCanonicalPaths(approvedCanonicalPaths: ReadonlySet<string>): void {
    const rows = this.db.prepare('SELECT project_id, canonical_path, mcp_approved FROM projects').all() as Array<{
      project_id: string;
      canonical_path: string;
      mcp_approved: number;
    }>;
    const now = new Date().toISOString();
    for (const row of rows) {
      const norm = normalizeCompare(row.canonical_path);
      const shouldApprove = approvedCanonicalPaths.has(norm) ? 1 : 0;
      if (Number(row.mcp_approved) !== shouldApprove) {
        this.db
          .prepare('UPDATE projects SET mcp_approved = ?, updated_at_utc = ? WHERE project_id = ?')
          .run(shouldApprove, now, row.project_id);
      }
    }
  }

  getWorkspaceTree(): WorkspaceTreeResponse {
    const projects = this.scanProjectsRoot();
    const sessionRows = this.db
      .prepare('SELECT * FROM sessions ORDER BY pinned DESC, created_at_utc ASC')
      .all() as Array<Record<string, unknown>>;
    return {
      ok: true,
      projectsRootDir: this.getProjectsRootDir(),
      projects,
      sessions: sessionRows.map((r) => this.#mapSessionRow(r)),
    };
  }

  appendEventBusRow(input: {
    eventId: string;
    timestampUtc: string;
    projectId: string | null;
    sessionId: string | null;
    parentSessionId: string | null;
    correlationId: string;
    sourceRole: EventBusSourceRole;
    eventType: string;
    payload: Record<string, unknown>;
  }): EventBusEnvelope {
    const res = this.db
      .prepare(
        `INSERT INTO event_bus (
          event_id, timestamp_utc, project_id, session_id, parent_session_id,
          correlation_id, source_role, event_type, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        input.timestampUtc,
        input.projectId,
        input.sessionId,
        input.parentSessionId,
        input.correlationId,
        input.sourceRole,
        input.eventType,
        JSON.stringify(input.payload),
      );
    return {
      eventId: input.eventId,
      seq: Number(res.lastInsertRowid),
      timestampUtc: input.timestampUtc,
      projectId: input.projectId,
      sessionId: input.sessionId,
      parentSessionId: input.parentSessionId,
      correlationId: input.correlationId,
      sourceRole: input.sourceRole,
      eventType: input.eventType,
      payload: input.payload,
    };
  }

  queryEventBus(filter: Partial<EventBusQueryRequest> = {}): EventBusEnvelope[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.sessionId) {
      clauses.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.parentSessionId) {
      clauses.push('parent_session_id = ?');
      params.push(filter.parentSessionId);
    }
    if (filter.eventType) {
      clauses.push('event_type = ?');
      params.push(filter.eventType);
    }
    if (typeof filter.sinceSeq === 'number') {
      clauses.push('seq > ?');
      params.push(filter.sinceSeq);
    }
    if (filter.query && filter.query.trim().length > 0) {
      const q = `%${filter.query.trim()}%`;
      clauses.push('(event_type LIKE ? COLLATE NOCASE OR correlation_id LIKE ? COLLATE NOCASE OR payload_json LIKE ? COLLATE NOCASE)');
      params.push(q, q, q);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(filter.limit ?? 200), 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT * FROM (
          SELECT * FROM event_bus ${whereSql} ORDER BY seq DESC LIMIT ?
        ) ORDER BY seq ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      eventId: String(r.event_id),
      seq: Number(r.seq),
      timestampUtc: String(r.timestamp_utc),
      projectId: r.project_id ? String(r.project_id) : null,
      sessionId: r.session_id ? String(r.session_id) : null,
      parentSessionId: r.parent_session_id ? String(r.parent_session_id) : null,
      correlationId: String(r.correlation_id),
      sourceRole: String(r.source_role) as EventBusSourceRole,
      eventType: String(r.event_type),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    }));
  }

  recordUsageEvent(input: {
    sessionId?: string | null;
    projectId?: string | null;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimated: boolean;
    status: 'OK' | 'ERROR';
    errorCode?: string | null;
  }): void {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const localDay = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    this.db
      .prepare(
        `INSERT INTO usage_events (
          usage_id, timestamp_utc, local_day, session_id, project_id,
          provider_id, model_id, input_tokens, output_tokens, total_tokens,
          estimated, status, error_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `usg_${crypto.randomUUID()}`,
        now.toISOString(),
        localDay,
        input.sessionId ?? null,
        input.projectId ?? null,
        input.providerId,
        input.modelId || '(chưa đặt)',
        Math.max(0, Math.round(input.inputTokens)),
        Math.max(0, Math.round(input.outputTokens)),
        Math.max(0, Math.round(input.totalTokens)),
        input.estimated ? 1 : 0,
        input.status,
        input.errorCode ?? null,
      );
  }

  getUsageSummary(): UsageSummarySnapshot {
    const rows = this.db
      .prepare(
        `SELECT u.*, s.title AS session_title
         FROM usage_events u
         LEFT JOIN sessions s ON s.session_id = u.session_id
         ORDER BY u.timestamp_utc DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    let estimatedTokens = 0;
    let hasEstimated = false;
    let totalRequests = 0;
    let errorCount = 0;

    type Acc = {
      key: string;
      label: string;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      estimatedTokens: number;
      hasEstimated: boolean;
      requestCount: number;
      errorCount: number;
    };

    const sessionMap = new Map<string, Acc>();
    const dayMap = new Map<string, Acc>();
    const providerMap = new Map<string, Acc>();

    const addTo = (
      map: Map<string, Acc>,
      key: string,
      label: string,
      inp: number,
      out: number,
      tot: number,
      est: boolean,
      isErr: boolean,
    ) => {
      const existing = map.get(key) ?? {
        key,
        label,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedTokens: 0,
        hasEstimated: false,
        requestCount: 0,
        errorCount: 0,
      };
      existing.inputTokens += inp;
      existing.outputTokens += out;
      existing.totalTokens += tot;
      if (est) {
        existing.estimatedTokens += tot;
        existing.hasEstimated = true;
      }
      existing.requestCount += 1;
      if (isErr) existing.errorCount += 1;
      map.set(key, existing);
    };

    for (const r of rows) {
      const inp = Number(r.input_tokens ?? 0);
      const out = Number(r.output_tokens ?? 0);
      const tot = Number(r.total_tokens ?? 0);
      const est = Number(r.estimated ?? 0) === 1;
      const isErr = String(r.status) === 'ERROR';

      totalInputTokens += inp;
      totalOutputTokens += out;
      totalTokens += tot;
      if (est) {
        estimatedTokens += tot;
        hasEstimated = true;
      }
      totalRequests += 1;
      if (isErr) errorCount += 1;

      const sessKey = r.session_id ? String(r.session_id) : '(không gắn phiên)';
      const sessLabel = r.session_title ? String(r.session_title) : sessKey;
      addTo(sessionMap, sessKey, sessLabel, inp, out, tot, est, isErr);

      const dayKey = String(r.local_day);
      addTo(dayMap, dayKey, dayKey, inp, out, tot, est, isErr);

      const provKey = String(r.provider_id);
      addTo(providerMap, provKey, provKey, inp, out, tot, est, isErr);
    }

    const toSorted = (m: Map<string, Acc>): UsageBreakdownRow[] => Array.from(m.values());
    return {
      ok: true,
      totalInputTokens,
      totalOutputTokens,
      totalTokens,
      estimatedTokens,
      hasEstimated,
      totalRequests,
      errorCount,
      bySession: toSorted(sessionMap),
      byDay: toSorted(dayMap),
      byProvider: toSorted(providerMap),
    };
  }

  getSessionContextStatus(sessionId: string): SessionContextStatus {
    const existing = this.#getSessionRow(sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    }
    const settings = this.getSettings();
    const providerId = settings.activeProviderId;
    const modelId =
      settings.providerConfigs[providerId]?.model?.trim() ||
      settings.activeModelId ||
      DEFAULT_MODELS_BY_PROVIDER[providerId] ||
      '';

    const messages = this.listSessionMessages(sessionId);
    const charTokens = messages.reduce((sum, m) => sum + estimateTokensFromText(m.content), 0);

    const lastUsage = this.db
      .prepare(
        `SELECT total_tokens, estimated FROM usage_events
         WHERE session_id = ?
         ORDER BY timestamp_utc DESC LIMIT 1`,
      )
      .get(sessionId) as { total_tokens: number; estimated: number } | undefined;

    const lastTurnTokens = lastUsage ? Number(lastUsage.total_tokens ?? 0) : 0;
    const lastTurnEstimated = lastUsage ? Number(lastUsage.estimated ?? 0) === 1 : false;

    const contextUsedTokens = charTokens;
    const contextEstimated = true;
    const contextLimitTokens = getKnownContextWindowTokens(modelId);
    const nearLimit =
      contextLimitTokens !== null
        ? contextUsedTokens >= Math.floor(contextLimitTokens * CONTEXT_WARNING_RATIO)
        : contextUsedTokens >= 32_000;

    return {
      ok: true,
      sessionId,
      providerId,
      modelId,
      contextUsedTokens,
      contextEstimated,
      contextLimitTokens,
      nearLimit,
      lastTurnTokens,
      lastTurnEstimated,
      messageCount: messages.length,
    };
  }

  compactSessionHistory(
    sessionId: string,
    mode: 'TRIM' | 'SUMMARIZE',
    keepRecent = 4,
  ): {
    removedCount: number;
    remainingCount: number;
    messages: ChatMessageRecord[];
    contextStatus: SessionContextStatus;
  } {
    const existing = this.#getSessionRow(sessionId);
    if (!existing) {
      throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    }
    const all = this.listSessionMessages(sessionId);
    if (all.length <= keepRecent) {
      return {
        removedCount: 0,
        remainingCount: all.length,
        messages: all,
        contextStatus: this.getSessionContextStatus(sessionId),
      };
    }

    const cutoffIndex = all.length - keepRecent;
    const toRemove = all.slice(0, cutoffIndex);
    const removeIds = toRemove.map((m) => m.messageId);

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const delStmt = this.db.prepare('DELETE FROM chat_messages WHERE message_id = ?');
      for (const id of removeIds) {
        delStmt.run(id);
      }
      if (mode === 'SUMMARIZE') {
        const snippetLines = toRemove
          .slice(-6)
          .map((m) => {
            const who = m.role === 'user' ? 'Bạn' : m.role === 'assistant' ? 'Trợ lý' : 'Hệ thống';
            const compact = m.content.replace(/\s+/g, ' ').trim().slice(0, 120);
            return `- ${who}: ${compact}`;
          })
          .join('\n');
        const summaryText = `[Tóm tắt lịch sử trước đó (${toRemove.length} tin nhắn đã rút gọn)]\n${snippetLines}`;
        const minKeptSeq = all[cutoffIndex]?.seq ?? 1;
        const summarySeq = Math.max(0, minKeptSeq - 1);
        this.db
          .prepare(
            `INSERT INTO chat_messages (
              message_id, session_id, seq, role, content, status, provider_id, created_at_utc
            ) VALUES (?, ?, ?, 'system', ?, 'COMPLETED', NULL, ?)`,
          )
          .run(`msg_${crypto.randomUUID()}`, sessionId, summarySeq, summaryText, new Date().toISOString());
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    }

    const remaining = this.listSessionMessages(sessionId);
    return {
      removedCount: toRemove.length,
      remainingCount: remaining.length,
      messages: remaining,
      contextStatus: this.getSessionContextStatus(sessionId),
    };
  }

  listInstalledSkills(): InstalledSkillRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM installed_skills ORDER BY installed_at_utc DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      skillId: String(r.skill_id),
      name: String(r.name),
      description: String(r.description),
      sourcePath: String(r.source_path),
      installPath: String(r.install_path),
      hasScripts: Number(r.has_scripts) === 1,
      scriptFiles: JSON.parse(String(r.script_files_json || '[]')) as string[],
      enabled: Number(r.enabled) === 1,
      installedAtUtc: String(r.installed_at_utc),
    }));
  }

  upsertInstalledSkill(skill: InstalledSkillRecord): InstalledSkillRecord {
    this.db
      .prepare(
        `INSERT INTO installed_skills (
          skill_id, name, description, source_path, install_path,
          has_scripts, script_files_json, enabled, installed_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(skill_id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          source_path = excluded.source_path,
          install_path = excluded.install_path,
          has_scripts = excluded.has_scripts,
          script_files_json = excluded.script_files_json,
          enabled = excluded.enabled,
          installed_at_utc = excluded.installed_at_utc`,
      )
      .run(
        skill.skillId,
        skill.name,
        skill.description,
        skill.sourcePath,
        skill.installPath,
        skill.hasScripts ? 1 : 0,
        JSON.stringify(skill.scriptFiles),
        skill.enabled ? 1 : 0,
        skill.installedAtUtc,
      );
    return skill;
  }

  setInstalledSkillEnabled(skillId: string, enabled: boolean): InstalledSkillRecord {
    this.db.prepare('UPDATE installed_skills SET enabled = ? WHERE skill_id = ?').run(enabled ? 1 : 0, skillId);
    const found = this.listInstalledSkills().find((s) => s.skillId === skillId);
    if (!found) throw new Error(`SKILL_NOT_FOUND: ${skillId}`);
    return found;
  }

  deleteInstalledSkill(skillId: string): InstalledSkillRecord | null {
    const found = this.listInstalledSkills().find((s) => s.skillId === skillId) ?? null;
    if (found) {
      this.db.prepare('DELETE FROM installed_skills WHERE skill_id = ?').run(skillId);
    }
    return found;
  }

  listExternalMcpServers(): ExternalMcpServerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM external_mcp_servers ORDER BY installed_at_utc DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      serverId: String(r.server_id),
      name: String(r.name),
      transport: String(r.transport) as 'HTTP' | 'STDIO',
      endpointUrl: r.endpoint_url ? String(r.endpoint_url) : null,
      commandPath: r.command_path ? String(r.command_path) : null,
      args: JSON.parse(String(r.args_json || '[]')) as string[],
      enabled: Number(r.enabled) === 1,
      installedAtUtc: String(r.installed_at_utc),
      updatedAtUtc: String(r.updated_at_utc),
    }));
  }

  getExternalMcpServer(serverId: string): ExternalMcpServerRecord | null {
    return this.listExternalMcpServers().find((s) => s.serverId === serverId) ?? null;
  }

  insertExternalMcpServer(server: ExternalMcpServerRecord): ExternalMcpServerRecord {
    this.db
      .prepare(
        `INSERT INTO external_mcp_servers (
          server_id, name, transport, endpoint_url, command_path,
          args_json, enabled, installed_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        server.serverId,
        server.name,
        server.transport,
        server.endpointUrl,
        server.commandPath,
        JSON.stringify(server.args),
        server.enabled ? 1 : 0,
        server.installedAtUtc,
        server.updatedAtUtc,
      );
    return server;
  }

  deleteExternalMcpServer(serverId: string): ExternalMcpServerRecord | null {
    const existing = this.getExternalMcpServer(serverId);
    if (existing) {
      this.db.prepare('DELETE FROM external_mcp_tool_approvals WHERE server_id = ?').run(serverId);
      this.db.prepare('DELETE FROM external_mcp_servers WHERE server_id = ?').run(serverId);
    }
    return existing;
  }

  getExternalMcpToolApproval(
    projectId: string,
    serverId: string,
    toolName: string,
  ): { definitionHash: string; decision: 'ASK' | 'ALLOW' } | null {
    const row = this.db
      .prepare(
        `SELECT definition_hash, decision FROM external_mcp_tool_approvals
         WHERE project_id = ? AND server_id = ? AND tool_name = ?`,
      )
      .get(projectId, serverId, toolName) as { definition_hash: string; decision: string } | undefined;
    if (!row) return null;
    return {
      definitionHash: String(row.definition_hash),
      decision: row.decision === 'ALLOW' ? 'ALLOW' : 'ASK',
    };
  }

  setExternalMcpToolApproval(input: {
    projectId: string;
    serverId: string;
    toolName: string;
    definitionHash: string;
    decision: 'ASK' | 'ALLOW';
  }): void {
    this.db
      .prepare(
        `INSERT INTO external_mcp_tool_approvals (
          project_id, server_id, tool_name, definition_hash, decision, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, server_id, tool_name) DO UPDATE SET
          definition_hash = excluded.definition_hash,
          decision = excluded.decision,
          updated_at_utc = excluded.updated_at_utc`,
      )
      .run(
        input.projectId,
        input.serverId,
        input.toolName,
        input.definitionHash,
        input.decision,
        new Date().toISOString(),
      );
  }

  close(): void {
    this.db.close();
  }
}

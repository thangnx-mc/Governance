-- Governance V2 Cloud MCP D1 Schema (Free Tier)
-- Stores ONLY OAuth state, permitted non-sensitive metadata, cloud Task Inbox,
-- local-agent request queue, and cloud audit metadata.
-- NEVER store DPAPI secrets, Owner credentials, or unrestricted Owner files.

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_auth_sessions (
  session_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  resource TEXT,
  expires_at_ms INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS oauth_auth_codes (
  code TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  sub TEXT NOT NULL,
  resource TEXT,
  expires_at_ms INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  sub TEXT NOT NULL,
  resource TEXT,
  family_id TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  rotated INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_oauth_rt_family ON oauth_refresh_tokens(family_id);

CREATE TABLE IF NOT EXISTS oauth_revoked_jtis (
  jti TEXT PRIMARY KEY,
  exp_sec INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_sessions (
  session_id TEXT PRIMARY KEY,
  protocol_version TEXT NOT NULL,
  client_id TEXT,
  sub TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects_metadata (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  active_phase TEXT,
  description TEXT,
  updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks_metadata (
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  phase TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  scope TEXT,
  dependencies_json TEXT NOT NULL DEFAULT '[]',
  deliverables_json TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id)
);

CREATE TABLE IF NOT EXISTS task_inbox (
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  title TEXT NOT NULL,
  scope TEXT NOT NULL,
  non_goals_json TEXT NOT NULL,
  dependencies_json TEXT NOT NULL,
  deliverables_json TEXT NOT NULL,
  acceptance_criteria_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'INBOX_PENDING_OWNER_APPROVAL',
  submission_source TEXT NOT NULL,
  submitted_by TEXT NOT NULL,
  submitted_at_utc TEXT NOT NULL,
  local_sync_status TEXT NOT NULL DEFAULT 'PENDING_LOCAL_PULL',
  PRIMARY KEY (project_id, task_id)
);
CREATE INDEX IF NOT EXISTS idx_task_inbox_status ON task_inbox(status);

CREATE TABLE IF NOT EXISTS inbox_rate_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submitted_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbox_rl_ts ON inbox_rate_limits(submitted_at_ms);

CREATE TABLE IF NOT EXISTS local_agent_heartbeats (
  agent_id TEXT PRIMARY KEY,
  agent_version TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  last_seen_ms INTEGER NOT NULL,
  updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS local_requests (
  request_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at_ms INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  expires_at_ms INTEGER NOT NULL,
  result_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_req_status_exp ON local_requests(status, expires_at_ms, created_at_ms);

CREATE TABLE IF NOT EXISTS cloud_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_utc TEXT NOT NULL,
  event_type TEXT NOT NULL,
  correlation_id TEXT,
  actor TEXT,
  tool_name TEXT,
  status_code INTEGER,
  outcome TEXT,
  details_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_cloud_audit_ts ON cloud_audit_events(timestamp_utc);

CREATE TABLE IF NOT EXISTS daily_quota_counters (
  day_utc TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL DEFAULT 0,
  write_count INTEGER NOT NULL DEFAULT 0,
  updated_at_utc TEXT NOT NULL
);

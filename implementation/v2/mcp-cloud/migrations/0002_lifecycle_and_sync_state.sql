-- Governance V2 Cloud MCP D1 Migration 0002 (Stage A)
-- Adds metadata sync provenance state and end-to-end local request lifecycle tracking.

CREATE TABLE IF NOT EXISTS metadata_sync_state (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  last_sync_status TEXT NOT NULL,
  last_sync_at_utc TEXT NOT NULL,
  last_success_at_utc TEXT,
  source_agent_id TEXT,
  source_projects_count INTEGER NOT NULL DEFAULT 0,
  source_tasks_count INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_error_message TEXT
);

ALTER TABLE local_requests ADD COLUMN correlation_id TEXT;
ALTER TABLE local_requests ADD COLUMN enqueued_at_utc TEXT;
ALTER TABLE local_requests ADD COLUMN claimed_at_utc TEXT;
ALTER TABLE local_requests ADD COLUMN completed_at_utc TEXT;

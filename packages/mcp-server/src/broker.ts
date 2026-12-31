import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuditAndEvidenceStore, type EvidenceRecord } from '@governance/core';
import { readBridgeDescriptor, readBridgeSecret, signBridgeRequest } from './broker-auth.ts';

export type BrokerRequestType = 'WORK_REQUEST' | 'APP_CODE_CHANGE';
export type BrokerRequestStatus = 'QUEUED' | 'CLAIMED' | 'COMPLETED' | 'FAILED' | 'EXPIRED';

export interface BrokerDispatchInputBase {
  workspaceId: string;
  canonicalRootPath?: string;
  idempotencyKey?: string;
  ttlMs?: number;
  correlationId?: string;
}

export interface SubmitWorkRequestInput extends BrokerDispatchInputBase {
  title: string;
  description: string;
  payload?: Record<string, unknown>;
}

export interface ApplyAppCodeChangeInput extends BrokerDispatchInputBase {
  summary: string;
  files: Array<{ path: string; content?: string; patch?: string }>;
}

export interface BrokerHandlerRequest {
  requestId: string;
  type: BrokerRequestType;
  workspaceId: string;
  canonicalRootPath?: string;
  payload: Record<string, unknown>;
  correlationId?: string;
  expiresAtMs?: number;
}

export interface BrokerHandlerResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
  evidenceId?: string;
}

export type AppBrokerHandler = (
  req: BrokerHandlerRequest,
) => Promise<BrokerHandlerResponse> | BrokerHandlerResponse;

export interface BrokerExecutionRecord {
  ok: boolean;
  code?: 'APP_OFFLINE' | 'EXPIRED' | 'HANDLER_FAILED' | 'NOT_FOUND' | 'IDEMPOTENCY_CONFLICT' | 'WORKSPACE_PROJECT_MISMATCH';
  requestId: string;
  requestType: BrokerRequestType;
  workspaceId: string;
  status: BrokerRequestStatus;
  deduplicated?: boolean;
  enqueuedAtUtc: string;
  claimedAtUtc: string | null;
  completedAtUtc: string | null;
  respondedAtUtc: string | null;
  result?: unknown;
  error?: string;
  evidenceId: string | null;
}

interface BrokerRow {
  request_id: string;
  request_type: BrokerRequestType;
  workspace_id: string;
  payload_json: string;
  request_hash: string | null;
  idempotency_key: string | null;
  correlation_id: string | null;
  status: BrokerRequestStatus;
  ttl_ms: number;
  expires_at_ms: number;
  enqueued_at_utc: string;
  claimed_at_utc: string | null;
  completed_at_utc: string | null;
  responded_at_utc: string | null;
  result_json: string | null;
  error_text: string | null;
  evidence_id: string | null;
}

export const DEFAULT_BROKER_TTL_MS = 5 * 60_000;
const DEFAULT_TTL_MS = DEFAULT_BROKER_TTL_MS;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeBrokerRequestHash(
  requestType: BrokerRequestType,
  workspaceId: string,
  payload: Record<string, unknown>,
): string {
  return crypto
    .createHash('sha256')
    .update(stableJson({ requestType, workspaceId, payload }), 'utf8')
    .digest('hex');
}

function rowToRecord(row: BrokerRow, deduplicated = false): BrokerExecutionRecord {
  const ok = row.status === 'COMPLETED' || row.status === 'QUEUED' || row.status === 'CLAIMED';
  let code: BrokerExecutionRecord['code'];
  if (row.status === 'EXPIRED') code = 'EXPIRED';
  else if (row.status === 'FAILED') code = 'HANDLER_FAILED';

  return {
    ok,
    ...(code ? { code } : {}),
    requestId: row.request_id,
    requestType: row.request_type,
    workspaceId: row.workspace_id,
    status: row.status,
    ...(deduplicated ? { deduplicated: true } : {}),
    enqueuedAtUtc: row.enqueued_at_utc,
    claimedAtUtc: row.claimed_at_utc,
    completedAtUtc: row.completed_at_utc,
    respondedAtUtc: row.responded_at_utc,
    ...(row.result_json !== null ? { result: JSON.parse(row.result_json) as unknown } : {}),
    ...(row.error_text !== null ? { error: row.error_text } : {}),
    evidenceId: row.evidence_id,
  };
}

export class ModeABroker {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly nowFn: () => number;
  private readonly defaultTtlMs: number;
  private handler: AppBrokerHandler | null = null;
  private bridgeDataDir: string | null = null;
  private closed = false;

  constructor(options: { dataDir: string; nowFn?: () => number; defaultTtlMs?: number }) {
    fs.mkdirSync(options.dataDir, { recursive: true });
    this.dbPath = path.join(options.dataDir, 'mcp-broker.db');
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS broker_requests (
          request_id TEXT PRIMARY KEY,
          request_type TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          request_hash TEXT,
          idempotency_key TEXT UNIQUE,
          correlation_id TEXT,
          status TEXT NOT NULL,
          ttl_ms INTEGER NOT NULL,
          expires_at_ms INTEGER NOT NULL,
          enqueued_at_utc TEXT NOT NULL,
          claimed_at_utc TEXT,
          completed_at_utc TEXT,
          responded_at_utc TEXT,
          result_json TEXT,
          error_text TEXT,
          evidence_id TEXT
        );
      `);
      const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
      const version = row?.user_version ?? 0;
      if (version < 2) {
        const cols = this.db.prepare('PRAGMA table_info(broker_requests)').all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === 'request_hash')) {
          this.db.exec('ALTER TABLE broker_requests ADD COLUMN request_hash TEXT;');
        }
        this.db.exec('PRAGMA user_version = 2;');
      }
    } catch (err) {
      this.db.close();
      this.closed = true;
      throw err;
    }
  }

  registerAppHandler(handler: AppBrokerHandler): void {
    this.handler = handler;
  }

  unregisterAppHandler(): void {
    this.handler = null;
  }

  enableAuthenticatedLocalBridge(dataDir: string): void {
    this.bridgeDataDir = path.resolve(dataDir);
  }

  disableAuthenticatedLocalBridge(): void {
    this.bridgeDataDir = null;
  }

  isAppOnline(): boolean {
    if (this.handler !== null) return true;
    if (this.bridgeDataDir !== null) {
      return readBridgeDescriptor(this.bridgeDataDir) !== null;
    }
    return false;
  }

  hasInProcessHandler(): boolean {
    return this.handler !== null;
  }

  private expireIfNeeded(row: BrokerRow): BrokerRow {
    if ((row.status === 'QUEUED' || row.status === 'CLAIMED') && this.nowFn() > row.expires_at_ms) {
      const nowIso = new Date(this.nowFn()).toISOString();
      this.db
        .prepare(
          `UPDATE broker_requests
           SET status = 'EXPIRED',
               completed_at_utc = COALESCE(completed_at_utc, ?),
               responded_at_utc = COALESCE(responded_at_utc, ?),
               error_text = COALESCE(error_text, 'REQUEST_EXPIRED')
           WHERE request_id = ?`,
        )
        .run(nowIso, nowIso, row.request_id);
      return this.db
        .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
        .get(row.request_id) as unknown as BrokerRow;
    }
    return row;
  }

  private async dispatch(
    requestType: BrokerRequestType,
    workspaceId: string,
    payload: Record<string, unknown>,
    meta: BrokerDispatchInputBase,
  ): Promise<
    | BrokerExecutionRecord
    | { ok: false; code: 'APP_OFFLINE' | 'IDEMPOTENCY_CONFLICT'; requestId?: string; error: string }
  > {
    if (this.closed) {
      throw new Error('BROKER_CLOSED');
    }

    const requestHash = computeBrokerRequestHash(requestType, workspaceId, payload);

    if (meta.idempotencyKey) {
      const existing = this.db
        .prepare('SELECT * FROM broker_requests WHERE idempotency_key = ?')
        .get(meta.idempotencyKey) as unknown as BrokerRow | undefined;
      if (existing) {
        const existingHash = existing.request_hash ?? '';
        if (
          existingHash.length !== requestHash.length ||
          !crypto.timingSafeEqual(Buffer.from(existingHash, 'utf8'), Buffer.from(requestHash, 'utf8'))
        ) {
          return {
            ok: false,
            code: 'IDEMPOTENCY_CONFLICT',
            requestId: existing.request_id,
            error: `Idempotency key ${meta.idempotencyKey} reused with different request payload`,
          };
        }
        const refreshed = this.expireIfNeeded(existing);
        return rowToRecord(refreshed, true);
      }
    }

    let bridgeDescriptor: ReturnType<typeof readBridgeDescriptor> = null;
    if (!this.handler) {
      if (this.bridgeDataDir) {
        bridgeDescriptor = readBridgeDescriptor(this.bridgeDataDir);
      }
      if (!bridgeDescriptor) {
        return {
          ok: false,
          code: 'APP_OFFLINE',
          error: 'Desktop App is offline; Mode A request rejected fail-closed.',
        };
      }
    }

    const requestId = `req-${crypto.randomUUID()}`;
    const ttlMs = meta.ttlMs ?? this.defaultTtlMs;
    const enqueuedMs = this.nowFn();
    const expiresAtMs = enqueuedMs + ttlMs;
    const enqueuedAtUtc = new Date(enqueuedMs).toISOString();

    this.db
      .prepare(
        `INSERT INTO broker_requests (
          request_id, request_type, workspace_id, payload_json, request_hash,
          idempotency_key, correlation_id, status, ttl_ms, expires_at_ms, enqueued_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`,
      )
      .run(
        requestId,
        requestType,
        workspaceId,
        JSON.stringify(payload),
        requestHash,
        meta.idempotencyKey ?? null,
        meta.correlationId ?? null,
        ttlMs,
        expiresAtMs,
        enqueuedAtUtc,
      );

    if (ttlMs <= 0 || this.nowFn() > expiresAtMs) {
      const expiredIso = new Date(this.nowFn()).toISOString();
      this.db
        .prepare(
          `UPDATE broker_requests
           SET status = 'EXPIRED', completed_at_utc = ?, responded_at_utc = ?, error_text = 'REQUEST_EXPIRED'
           WHERE request_id = ?`,
        )
        .run(expiredIso, expiredIso, requestId);
      const row = this.db
        .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
        .get(requestId) as unknown as BrokerRow;
      return rowToRecord(row);
    }

    // Remote authenticated local bridge: non-blocking dispatch returning requestId immediately (QUEUED)
    if (!this.handler && bridgeDescriptor && this.bridgeDataDir) {
      const secret = readBridgeSecret(this.bridgeDataDir);
      const reqBody: BrokerHandlerRequest = {
        requestId,
        type: requestType,
        workspaceId,
        ...(meta.canonicalRootPath ? { canonicalRootPath: meta.canonicalRootPath } : {}),
        payload,
        correlationId: meta.correlationId,
        expiresAtMs,
      };
      const bodyStr = JSON.stringify(reqBody);
      const ts = Date.now();
      const nonce = crypto.randomBytes(16).toString('hex');
      const sig = signBridgeRequest(secret, ts, nonce, bodyStr);
      let resp: Response;
      try {
        resp = await fetch(bridgeDescriptor.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Connection: 'close',
            'X-Gov-Timestamp': String(ts),
            'X-Gov-Nonce': nonce,
            'X-Gov-Signature': sig,
          },
          body: bodyStr,
        });
      } catch {
        this.db.prepare('DELETE FROM broker_requests WHERE request_id = ?').run(requestId);
        return {
          ok: false,
          code: 'APP_OFFLINE',
          error: 'Desktop App bridge is unreachable; Mode A request rejected fail-closed.',
        };
      }

      const respJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        accepted?: boolean;
        code?: string;
        error?: string;
      };
      if (!resp.ok || !respJson.ok) {
        const failedIso = new Date(this.nowFn()).toISOString();
        const errText = respJson.error || `BRIDGE_HTTP_${resp.status}`;
        this.db
          .prepare(
            `UPDATE broker_requests
             SET status = 'FAILED', completed_at_utc = ?, responded_at_utc = ?, error_text = ?
             WHERE request_id = ?`,
          )
          .run(failedIso, failedIso, errText, requestId);
        return {
          ok: false,
          code: (respJson.code === 'WORKSPACE_PROJECT_MISMATCH' ? 'WORKSPACE_PROJECT_MISMATCH' : 'HANDLER_FAILED') as 'APP_OFFLINE',
          requestId,
          error: errText,
        };
      }

      const queuedRow = this.db
        .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
        .get(requestId) as unknown as BrokerRow;
      return rowToRecord(queuedRow);
    }

    const activeHandler = this.handler!;
    const claimedIso = new Date(this.nowFn()).toISOString();
    this.db
      .prepare(`UPDATE broker_requests SET status = 'CLAIMED', claimed_at_utc = ? WHERE request_id = ?`)
      .run(claimedIso, requestId);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const handlerPromise = Promise.resolve()
        .then(() =>
          activeHandler({
            requestId,
            type: requestType,
            workspaceId,
            ...(meta.canonicalRootPath ? { canonicalRootPath: meta.canonicalRootPath } : {}),
            payload,
            correlationId: meta.correlationId,
            expiresAtMs,
          }),
        )
        .then(
          (response) => ({ timedOut: false as const, response, thrown: undefined }),
          (thrown: unknown) => ({ timedOut: false as const, response: undefined, thrown }),
        );
      const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), ttlMs);
      });

      const outcome = await Promise.race([handlerPromise, timeoutPromise]);

      if (outcome.timedOut || this.nowFn() > expiresAtMs) {
        const expiredIso = new Date(this.nowFn()).toISOString();
        this.db
          .prepare(
            `UPDATE broker_requests
             SET status = 'EXPIRED', completed_at_utc = ?, responded_at_utc = ?, error_text = 'REQUEST_EXPIRED'
             WHERE request_id = ?`,
          )
          .run(expiredIso, expiredIso, requestId);
      } else if (outcome.thrown !== undefined || outcome.response === undefined) {
        const failedIso = new Date(this.nowFn()).toISOString();
        const message =
          outcome.thrown instanceof Error
            ? outcome.thrown.message
            : outcome.thrown !== undefined
              ? String(outcome.thrown)
              : 'HANDLER_NO_RESPONSE';
        this.db
          .prepare(
            `UPDATE broker_requests
             SET status = 'FAILED',
                 completed_at_utc = ?,
                 responded_at_utc = ?,
                 error_text = ?,
                 evidence_id = ?
             WHERE request_id = ?`,
          )
          .run(failedIso, failedIso, message, `ev-${crypto.randomUUID()}`, requestId);
      } else {
        const completedIso = new Date(this.nowFn()).toISOString();
        const respondedIso = new Date(this.nowFn()).toISOString();
        const resp = outcome.response;
        const evidenceId = resp.evidenceId ?? `ev-${crypto.randomUUID()}`;
        if (resp.ok) {
          this.db
            .prepare(
              `UPDATE broker_requests
               SET status = 'COMPLETED',
                   completed_at_utc = ?,
                   responded_at_utc = ?,
                   result_json = ?,
                   evidence_id = ?
               WHERE request_id = ?`,
            )
            .run(completedIso, respondedIso, JSON.stringify(resp.result ?? null), evidenceId, requestId);
        } else {
          this.db
            .prepare(
              `UPDATE broker_requests
               SET status = 'FAILED',
                   completed_at_utc = ?,
                   responded_at_utc = ?,
                   error_text = ?,
                   evidence_id = ?
               WHERE request_id = ?`,
            )
            .run(completedIso, respondedIso, resp.error ?? 'HANDLER_FAILED', evidenceId, requestId);
        }
      }
    } catch (err) {
      const failedIso = new Date(this.nowFn()).toISOString();
      const message = err instanceof Error ? err.message : String(err);
      this.db
        .prepare(
          `UPDATE broker_requests
           SET status = 'FAILED',
               completed_at_utc = ?,
               responded_at_utc = ?,
               error_text = ?,
               evidence_id = ?
           WHERE request_id = ?`,
        )
        .run(failedIso, failedIso, message, `ev-${crypto.randomUUID()}`, requestId);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    const finalRow = this.db
      .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
      .get(requestId) as unknown as BrokerRow;
    return rowToRecord(finalRow);
  }

  async submitWorkRequest(
    input: SubmitWorkRequestInput,
  ): Promise<
    | BrokerExecutionRecord
    | { ok: false; code: 'APP_OFFLINE' | 'IDEMPOTENCY_CONFLICT'; requestId?: string; error: string }
  > {
    return this.dispatch(
      'WORK_REQUEST',
      input.workspaceId,
      {
        title: input.title,
        description: input.description,
        ...(input.payload ? { payload: input.payload } : {}),
      },
      input,
    );
  }

  async applyAppCodeChange(
    input: ApplyAppCodeChangeInput,
  ): Promise<
    | BrokerExecutionRecord
    | { ok: false; code: 'APP_OFFLINE' | 'IDEMPOTENCY_CONFLICT'; requestId?: string; error: string }
  > {
    return this.dispatch(
      'APP_CODE_CHANGE',
      input.workspaceId,
      {
        summary: input.summary,
        files: input.files,
      },
      input,
    );
  }

  getExecutionStatus(
    requestId: string,
  ): BrokerExecutionRecord | { ok: false; code: 'NOT_FOUND'; requestId: string; error: string } {
    if (this.closed) {
      throw new Error('BROKER_CLOSED');
    }
    const row = this.db
      .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
      .get(requestId) as unknown as BrokerRow | undefined;
    if (!row) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        requestId,
        error: `Execution request not found: ${requestId}`,
      };
    }
    return rowToRecord(this.expireIfNeeded(row));
  }

  async getExecutionStatusAsync(
    requestId: string,
  ): Promise<BrokerExecutionRecord | { ok: false; code: 'NOT_FOUND'; requestId: string; error: string }> {
    if (this.closed) {
      throw new Error('BROKER_CLOSED');
    }
    const row = this.db
      .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
      .get(requestId) as unknown as BrokerRow | undefined;
    if (!row) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        requestId,
        error: `Execution request not found: ${requestId}`,
      };
    }
    let current = row;
    if ((current.status === 'QUEUED' || current.status === 'CLAIMED') && this.bridgeDataDir) {
      const descriptor = readBridgeDescriptor(this.bridgeDataDir);
      if (descriptor) {
        try {
          const secret = readBridgeSecret(this.bridgeDataDir);
          const statusUrl = descriptor.url.replace(/\/bridge\/dispatch$/, '/bridge/status');
          const bodyStr = JSON.stringify({ requestId });
          const ts = Date.now();
          const nonce = crypto.randomBytes(16).toString('hex');
          const sig = signBridgeRequest(secret, ts, nonce, bodyStr);
          const resp = await fetch(statusUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Connection: 'close',
              'X-Gov-Timestamp': String(ts),
              'X-Gov-Nonce': nonce,
              'X-Gov-Signature': sig,
            },
            body: bodyStr,
          });
          if (resp.ok) {
            const remote = (await resp.json()) as {
              status?: BrokerRequestStatus;
              result?: unknown;
              error?: string;
              evidenceId?: string;
              evidenceRecord?: EvidenceRecord;
            };
            const nowIso = new Date(this.nowFn()).toISOString();
            if (remote.status === 'CLAIMED' && current.status === 'QUEUED') {
              this.db
                .prepare(`UPDATE broker_requests SET status = 'CLAIMED', claimed_at_utc = COALESCE(claimed_at_utc, ?) WHERE request_id = ?`)
                .run(nowIso, requestId);
            } else if (remote.status === 'COMPLETED') {
              if (remote.evidenceRecord && remote.evidenceRecord.evidenceId) {
                const localAudit = new AuditAndEvidenceStore(path.dirname(this.dbPath));
                if (!localAudit.getEvidence(remote.evidenceRecord.evidenceId)) {
                  localAudit.writeEvidence(remote.evidenceRecord);
                }
              }
              this.db
                .prepare(
                  `UPDATE broker_requests
                   SET status = 'COMPLETED',
                       claimed_at_utc = COALESCE(claimed_at_utc, ?),
                       completed_at_utc = COALESCE(completed_at_utc, ?),
                       responded_at_utc = COALESCE(responded_at_utc, ?),
                       result_json = ?,
                       evidence_id = ?
                   WHERE request_id = ?`,
                )
                .run(nowIso, nowIso, nowIso, JSON.stringify(remote.result ?? null), remote.evidenceId ?? null, requestId);
            } else if (remote.status === 'FAILED') {
              this.db
                .prepare(
                  `UPDATE broker_requests
                   SET status = 'FAILED',
                       claimed_at_utc = COALESCE(claimed_at_utc, ?),
                       completed_at_utc = COALESCE(completed_at_utc, ?),
                       responded_at_utc = COALESCE(responded_at_utc, ?),
                       error_text = ?,
                       evidence_id = ?
                   WHERE request_id = ?`,
                )
                .run(nowIso, nowIso, nowIso, remote.error ?? 'HANDLER_FAILED', remote.evidenceId ?? null, requestId);
            } else if (remote.status === 'EXPIRED') {
              this.db
                .prepare(
                  `UPDATE broker_requests
                   SET status = 'EXPIRED',
                       completed_at_utc = COALESCE(completed_at_utc, ?),
                       responded_at_utc = COALESCE(responded_at_utc, ?),
                       error_text = COALESCE(error_text, ?)
                   WHERE request_id = ?`,
                )
                .run(nowIso, nowIso, remote.error ?? 'REQUEST_EXPIRED', requestId);
            }
            current = this.db
              .prepare('SELECT * FROM broker_requests WHERE request_id = ?')
              .get(requestId) as unknown as BrokerRow;
          }
        } catch {
          // Bridge unreachable during poll; return current SQLite state.
        }
      }
    }
    current = this.expireIfNeeded(current);
    return rowToRecord(current);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

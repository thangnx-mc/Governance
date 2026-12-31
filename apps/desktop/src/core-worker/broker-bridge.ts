import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { AuditAndEvidenceStore, resolveConfinedPath, SecretRedactor } from '@governance/core';
import {
  ensureBridgeSecret,
  removeBridgeDescriptor,
  resolveBridgeDir,
  verifyBridgeRequest,
  writeBridgeDescriptor,
  type BrokerHandlerRequest,
  type BrokerHandlerResponse,
  type BrokerRequestStatus,
} from '@governance/mcp-server';
import type { DesktopStore } from './desktop-store.ts';
import type { ExecutionGateway } from './execution-gateway.ts';

export interface BrokerApprovalPrompt {
  readonly request: BrokerHandlerRequest;
  readonly matchedProjectId: string;
  readonly matchedProjectName: string;
  readonly diffPreview: string;
  readonly expiresAtMs: number;
}

export type BrokerOwnerApprovalCallback = (prompt: BrokerApprovalPrompt) => Promise<boolean>;

export type BrokerWorkRequestRunner = (input: {
  projectId: string;
  sessionId: string;
  request: BrokerHandlerRequest;
}) => Promise<{ ok: boolean; status: string; summary: string; evidenceId?: string; taskId: string }>;

interface TrackedBrokerRequest {
  status: BrokerRequestStatus;
  expiresAtMs: number;
  result?: unknown;
  error?: string;
  evidenceId?: string;
}

function buildUnifiedLineDiff(oldText: string, newText: string): string {
  const oldLines = oldText === '' ? [] : oldText.split(/\r?\n/);
  const newLines = newText === '' ? [] : newText.split(/\r?\n/);
  const out: string[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) continue;
    if (o !== undefined) out.push(`- ${o}`);
    if (n !== undefined) out.push(`+ ${n}`);
  }
  return out.length > 0 ? out.join('\n') : '(no changes)';
}

/**
 * Authenticated local HTTP bridge between Desktop App and ModeABroker (T45 / T45W).
 * - Binds strictly to 127.0.0.1 and shares bridgeDir with MCP Server.
 * - Verifies DPAPI-protected HMAC-SHA256 + timestamp + nonce on every request.
 * - Maps workspaceId -> Desktop projectId strictly by canonicalRootPath.
 * - Returns QUEUED + requestId immediately without holding HTTP connections for Owner approval.
 * - Shows full diff in native Owner dialog before approving; WORK_REQUEST creates & runs a real task.
 */
export class DesktopBrokerBridge {
  readonly #store: DesktopStore;
  readonly #gateway: ExecutionGateway;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor: SecretRedactor;
  readonly #bridgeDir: string;
  readonly #onOwnerApproval: BrokerOwnerApprovalCallback;
  readonly #onWorkRequestRun?: BrokerWorkRequestRunner;
  readonly #seenNonces = new Map<string, number>();
  readonly #requests = new Map<string, TrackedBrokerRequest>();
  readonly #secret: string;
  readonly #nowFn: () => number;
  #server: http.Server | null = null;
  #url: string | null = null;

  constructor(deps: {
    store: DesktopStore;
    gateway: ExecutionGateway;
    bridgeDir?: string;
    onOwnerApproval?: BrokerOwnerApprovalCallback;
    onWorkRequestRun?: BrokerWorkRequestRunner;
    audit?: AuditAndEvidenceStore;
    redactor?: SecretRedactor;
    nowFn?: () => number;
  }) {
    this.#store = deps.store;
    this.#gateway = deps.gateway;
    this.#bridgeDir = deps.bridgeDir ?? resolveBridgeDir(deps.store.dataDir);
    this.#redactor = deps.redactor ?? new SecretRedactor();
    this.#audit = deps.audit ?? new AuditAndEvidenceStore(deps.store.dataDir, this.#redactor);
    this.#onOwnerApproval = deps.onOwnerApproval ?? (async () => false);
    this.#onWorkRequestRun = deps.onWorkRequestRun;
    this.#secret = ensureBridgeSecret(this.#bridgeDir);
    this.#nowFn = deps.nowFn ?? (() => Date.now());
  }

  getBridgeDir(): string {
    return this.#bridgeDir;
  }

  getUrl(): string | null {
    return this.#url;
  }

  async start(port = 0): Promise<string> {
    if (this.#server && this.#url) {
      return this.#url;
    }

    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || (req.url !== '/bridge/dispatch' && req.url !== '/bridge/status')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND' }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 1024 * 1024) {
          chunks.push(chunk);
        }
      });
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/bridge/status') {
          this.#handleStatus(req, bodyStr, res);
          return;
        }
        void this.#handleDispatch(req, bodyStr, res);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });

    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/bridge/dispatch`;
    this.#server = server;
    this.#url = url;
    writeBridgeDescriptor(this.#bridgeDir, {
      url,
      pid: process.pid,
      startedAtUtc: new Date().toISOString(),
    });
    return url;
  }

  async stop(): Promise<void> {
    removeBridgeDescriptor(this.#bridgeDir);
    if (this.#server) {
      const srv = this.#server;
      this.#server = null;
      this.#url = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  #verifyAuth(req: http.IncomingMessage, bodyStr: string, res: http.ServerResponse): boolean {
    const authCheck = verifyBridgeRequest({
      secret: this.#secret,
      timestampHeader: typeof req.headers['x-gov-timestamp'] === 'string' ? req.headers['x-gov-timestamp'] : undefined,
      nonceHeader: typeof req.headers['x-gov-nonce'] === 'string' ? req.headers['x-gov-nonce'] : undefined,
      signatureHeader: typeof req.headers['x-gov-signature'] === 'string' ? req.headers['x-gov-signature'] : undefined,
      bodyStr,
      seenNonces: this.#seenNonces,
    });
    if (!authCheck.ok) {
      this.#audit.appendAudit({
        correlationId: `bridge_auth_${crypto.randomUUID()}`,
        actor: 'MCP_EXTERNAL',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: `BRIDGE_AUTH_FAILED:${authCheck.reason}`,
      });
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'BRIDGE_AUTH_FAILED', error: authCheck.reason }));
      return false;
    }
    return true;
  }

  #handleStatus(req: http.IncomingMessage, bodyStr: string, res: http.ServerResponse): void {
    if (!this.#verifyAuth(req, bodyStr, res)) return;
    let parsed: { requestId?: string };
    try {
      parsed = JSON.parse(bodyStr) as { requestId?: string };
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'INVALID_JSON' }));
      return;
    }
    const entry = parsed.requestId ? this.#requests.get(parsed.requestId) : undefined;
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND' }));
      return;
    }
    if (entry.status === 'QUEUED' && this.#nowFn() > entry.expiresAtMs) {
      entry.status = 'EXPIRED';
      entry.error = entry.error ?? 'REQUEST_EXPIRED';
    }
    const evidenceRecord = entry.evidenceId ? this.#audit.getEvidence(entry.evidenceId) : null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...entry, ...(evidenceRecord ? { evidenceRecord } : {}) }));
  }

  #matchProjectByCanonicalPath(canonicalRootPath: string | undefined) {
    if (!canonicalRootPath || !fs.existsSync(canonicalRootPath)) {
      return null;
    }
    let targetCanonical: string;
    try {
      targetCanonical = fs.realpathSync.native(canonicalRootPath);
    } catch {
      return null;
    }
    const normTarget = process.platform === 'win32' ? targetCanonical.toLowerCase() : targetCanonical;
    const projects = this.#store.getWorkspaceTree().projects;
    for (const p of projects) {
      try {
        const pCanonical = fs.realpathSync.native(p.canonicalPath);
        const normP = process.platform === 'win32' ? pCanonical.toLowerCase() : pCanonical;
        if (normP === normTarget) {
          return p;
        }
      } catch {
        // Ignore missing project dir
      }
    }
    return null;
  }

  #buildDiffPreview(req: BrokerHandlerRequest, projectRoot: string): string {
    if (req.type === 'APP_CODE_CHANGE') {
      const summary = typeof req.payload.summary === 'string' ? req.payload.summary : '';
      const files = Array.isArray(req.payload.files)
        ? (req.payload.files as Array<{ path: string; content?: string }>)
        : [];
      const sections: string[] = [`Summary: ${summary}`];
      const canonicalRoot = fs.realpathSync.native(projectRoot);
      for (const f of files) {
        if (typeof f.path !== 'string' || typeof f.content !== 'string') {
          sections.push(`File: ${String(f.path)} (invalid entry)`);
          continue;
        }
        try {
          const confined = resolveConfinedPath(f.path, { canonicalRootPath: canonicalRoot, mustExist: false });
          const existing = fs.existsSync(confined) ? fs.readFileSync(confined, 'utf8') : '';
          const diff = buildUnifiedLineDiff(existing, f.content);
          sections.push(`--- ${f.path}\n+++ ${f.path}\n${diff}`);
        } catch (err) {
          sections.push(`File: ${f.path} (confinement error: ${err instanceof Error ? err.message : String(err)})`);
        }
      }
      return this.#redactor.redactString(sections.join('\n\n'));
    }

    const title = typeof req.payload.title === 'string' ? req.payload.title : '';
    const desc = typeof req.payload.description === 'string' ? req.payload.description : '';
    return this.#redactor.redactString(`Title: ${title}\nDescription: ${desc}`);
  }

  async #handleDispatch(req: http.IncomingMessage, bodyStr: string, res: http.ServerResponse): Promise<void> {
    if (!this.#verifyAuth(req, bodyStr, res)) return;

    let parsedReq: BrokerHandlerRequest;
    try {
      parsedReq = JSON.parse(bodyStr) as BrokerHandlerRequest;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'INVALID_JSON', error: 'Malformed JSON body' }));
      return;
    }

    const matchedProject = this.#matchProjectByCanonicalPath(parsedReq.canonicalRootPath);
    if (!matchedProject) {
      this.#audit.appendAudit({
        correlationId: parsedReq.requestId,
        actor: 'MCP_EXTERNAL',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: 'WORKSPACE_PROJECT_MISMATCH',
        details: {
          workspaceId: parsedReq.workspaceId,
          canonicalRootPath: parsedReq.canonicalRootPath ?? null,
        },
      });
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: false,
          code: 'WORKSPACE_PROJECT_MISMATCH',
          error: 'Workspace canonical path does not match any Owner-approved Desktop project',
        }),
      );
      return;
    }

    const diffPreview = this.#buildDiffPreview(parsedReq, matchedProject.canonicalPath);
    const expiresAtMs =
      typeof parsedReq.expiresAtMs === 'number' && Number.isFinite(parsedReq.expiresAtMs)
        ? parsedReq.expiresAtMs
        : this.#nowFn() + 5 * 60_000;
    this.#requests.set(parsedReq.requestId, { status: 'QUEUED', expiresAtMs });

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        accepted: true,
        status: 'QUEUED',
        requestId: parsedReq.requestId,
      }),
    );

    void this.#processRequestAsync(parsedReq, matchedProject.projectId, matchedProject.name, diffPreview);
  }

  async #processRequestAsync(
    parsedReq: BrokerHandlerRequest,
    matchedProjectId: string,
    matchedProjectName: string,
    diffPreview: string,
  ): Promise<void> {
    const tracked = this.#requests.get(parsedReq.requestId);
    if (!tracked) return;

    if (this.#nowFn() > tracked.expiresAtMs) {
      this.#audit.appendAudit({
        correlationId: parsedReq.requestId,
        actor: 'SYSTEM',
        role: 'SYSTEM',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: 'BROKER_REQUEST_EXPIRED',
        details: { requestId: parsedReq.requestId, type: parsedReq.type, projectId: matchedProjectId },
      });
      tracked.status = 'EXPIRED';
      tracked.error = 'REQUEST_EXPIRED';
      return;
    }

    let approved = false;
    try {
      approved = await this.#onOwnerApproval({
        request: parsedReq,
        matchedProjectId,
        matchedProjectName,
        diffPreview,
        expiresAtMs: tracked.expiresAtMs,
      });
    } catch {
      approved = false;
    }

    if (this.#nowFn() > tracked.expiresAtMs) {
      this.#audit.appendAudit({
        correlationId: parsedReq.requestId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'PERMISSION_EVALUATED',
        decision: 'DENY',
        outcome: approved ? 'BROKER_REQUEST_EXPIRED_LATE_CONFIRM' : 'BROKER_REQUEST_EXPIRED',
        details: { requestId: parsedReq.requestId, type: parsedReq.type, projectId: matchedProjectId },
      });
      tracked.status = 'EXPIRED';
      tracked.error = 'REQUEST_EXPIRED';
      return;
    }

    if (!approved) {
      this.#audit.appendAudit({
        correlationId: parsedReq.requestId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: 'OWNER_APPROVAL_DENIED',
        details: { requestId: parsedReq.requestId, type: parsedReq.type, projectId: matchedProjectId },
      });
      tracked.status = 'FAILED';
      tracked.error = 'OWNER_APPROVAL_DENIED';
      return;
    }

    tracked.status = 'CLAIMED';
    this.#audit.appendAudit({
      correlationId: parsedReq.requestId,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'OWNER_APPROVAL_GRANTED',
      decision: 'ALLOW',
      outcome: 'BROKER_REQUEST_APPROVED',
      details: { requestId: parsedReq.requestId, type: parsedReq.type, projectId: matchedProjectId },
    });

    const response = await this.#executeApprovedRequest(parsedReq, matchedProjectId);
    if (response.ok) {
      tracked.status = 'COMPLETED';
      tracked.result = response.result;
      tracked.evidenceId = response.evidenceId;
    } else {
      tracked.status = 'FAILED';
      tracked.error = response.error ?? 'HANDLER_FAILED';
      tracked.evidenceId = response.evidenceId;
    }
  }

  async #executeApprovedRequest(
    req: BrokerHandlerRequest,
    matchedProjectId: string,
  ): Promise<BrokerHandlerResponse> {
    if (req.type === 'APP_CODE_CHANGE') {
      const files = Array.isArray(req.payload.files)
        ? (req.payload.files as Array<{ path: string; content?: string }>)
        : [];
      const sessions = this.#store.getWorkspaceTree().sessions.filter((s) => s.projectId === matchedProjectId);
      const sessionId =
        sessions[0]?.sessionId ??
        this.#store.createRootSession({
          projectId: matchedProjectId,
          title: `Broker ${req.requestId}`,
          role: 'EXECUTOR',
        }).sessionId;

      const written: string[] = [];
      for (const f of files) {
        if (typeof f.path !== 'string' || typeof f.content !== 'string') {
          return { ok: false, error: 'INVALID_APP_CODE_CHANGE_FILE_ENTRY' };
        }
        const gwRes = await this.#gateway.requestAction({
          kind: 'WRITE_FILE',
          projectId: matchedProjectId,
          sessionId,
          relativePath: f.path,
          content: f.content,
          actor: 'USER',
        });
        if (gwRes.code === 'APPROVAL_REQUIRED' && 'approvalId' in gwRes && gwRes.approvalId && gwRes.actionHash) {
          const decided = await this.#gateway.decideApproval({
            approvalId: gwRes.approvalId,
            actionHash: gwRes.actionHash,
            approved: true,
          });
          if (!decided.ok) {
            return { ok: false, error: decided.message };
          }
        } else if (!gwRes.ok) {
          return { ok: false, error: gwRes.message };
        }
        written.push(f.path);
      }

      const ev = this.#audit.writeEvidence({
        producedByRole: 'OWNER',
        executionPath: 'APP_BACKED',
        sessionId,
        correlationId: req.requestId,
        integrityStatus: 'VERIFIED',
        payload: { requestId: req.requestId, type: req.type, projectId: matchedProjectId, written },
      });
      return { ok: true, evidenceId: ev.evidenceId, result: { written } };
    }

    // WORK_REQUEST: MUST create a real session & execute a real task in the app (never fake VERIFIED)
    if (!this.#onWorkRequestRun) {
      return { ok: false, error: 'WORK_REQUEST_RUNNER_UNAVAILABLE' };
    }
    const title = typeof req.payload.title === 'string' ? req.payload.title : `Work Request ${req.requestId}`;
    const session = this.#store.createRootSession({
      projectId: matchedProjectId,
      title: `MCP: ${title}`,
      role: 'EXECUTOR',
    });
    const runRes = await this.#onWorkRequestRun({
      projectId: matchedProjectId,
      sessionId: session.sessionId,
      request: req,
    });
    if (!runRes.ok) {
      return {
        ok: false,
        error:
          runRes.status === 'NO_EXECUTOR_ADAPTER'
            ? 'NO_EXECUTOR_ADAPTER'
            : `WORK_REQUEST_EXECUTION_${runRes.status}: ${runRes.summary}`,
        evidenceId: runRes.evidenceId,
      };
    }
    return {
      ok: true,
      evidenceId: runRes.evidenceId,
      result: {
        projectId: matchedProjectId,
        sessionId: session.sessionId,
        taskId: runRes.taskId,
        status: runRes.status,
        summary: runRes.summary,
      },
    };
  }
}

import crypto from 'node:crypto';
import http from 'node:http';
import { AuditAndEvidenceStore, SecretRedactor } from '@governance/core';
import {
  ensureBridgeSecret,
  removeBridgeDescriptor,
  verifyBridgeRequest,
  writeBridgeDescriptor,
  type BrokerHandlerRequest,
  type BrokerHandlerResponse,
} from '@governance/mcp-server';
import type { DesktopStore } from './desktop-store.ts';
import type { ExecutionGateway } from './execution-gateway.ts';

export type BrokerOwnerApprovalCallback = (req: BrokerHandlerRequest) => Promise<boolean>;

/**
 * Authenticated local HTTP bridge between Desktop App and ModeABroker (T45).
 * - Binds strictly to 127.0.0.1.
 * - Verifies DPAPI-protected HMAC-SHA256 + timestamp + nonce on every request.
 * - NEVER auto-executes external requests; requires explicit Owner approval.
 */
export class DesktopBrokerBridge {
  readonly #store: DesktopStore;
  readonly #gateway: ExecutionGateway;
  readonly #audit: AuditAndEvidenceStore;
  readonly #redactor: SecretRedactor;
  readonly #onOwnerApproval: BrokerOwnerApprovalCallback;
  readonly #seenNonces = new Map<string, number>();
  readonly #secret: string;
  #server: http.Server | null = null;
  #url: string | null = null;

  constructor(deps: {
    store: DesktopStore;
    gateway: ExecutionGateway;
    onOwnerApproval?: BrokerOwnerApprovalCallback;
    audit?: AuditAndEvidenceStore;
    redactor?: SecretRedactor;
  }) {
    this.#store = deps.store;
    this.#gateway = deps.gateway;
    this.#redactor = deps.redactor ?? new SecretRedactor();
    this.#audit = deps.audit ?? new AuditAndEvidenceStore(deps.store.dataDir, this.#redactor);
    this.#onOwnerApproval = deps.onOwnerApproval ?? (async () => false);
    this.#secret = ensureBridgeSecret(deps.store.dataDir);
  }

  getUrl(): string | null {
    return this.#url;
  }

  async start(port = 0): Promise<string> {
    if (this.#server && this.#url) {
      return this.#url;
    }

    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/bridge/dispatch') {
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
        void this.#handleDispatch(req, Buffer.concat(chunks).toString('utf8'), res);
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
    writeBridgeDescriptor(this.#store.dataDir, {
      url,
      pid: process.pid,
      startedAtUtc: new Date().toISOString(),
    });
    return url;
  }

  async stop(): Promise<void> {
    removeBridgeDescriptor(this.#store.dataDir);
    if (this.#server) {
      const srv = this.#server;
      this.#server = null;
      this.#url = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  async #handleDispatch(req: http.IncomingMessage, bodyStr: string, res: http.ServerResponse): Promise<void> {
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
      return;
    }

    let parsedReq: BrokerHandlerRequest;
    try {
      parsedReq = JSON.parse(bodyStr) as BrokerHandlerRequest;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'INVALID_JSON', error: 'Malformed JSON body' }));
      return;
    }

    const approved = await this.#onOwnerApproval(parsedReq);
    if (!approved) {
      this.#audit.appendAudit({
        correlationId: parsedReq.requestId,
        actor: 'OWNER',
        role: 'OWNER',
        eventType: 'OWNER_APPROVAL_DENIED',
        decision: 'DENY',
        outcome: 'OWNER_APPROVAL_DENIED',
        details: { requestId: parsedReq.requestId, type: parsedReq.type, workspaceId: parsedReq.workspaceId },
      });
      const deniedResp: BrokerHandlerResponse = {
        ok: false,
        error: 'OWNER_APPROVAL_DENIED',
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(deniedResp));
      return;
    }

    this.#audit.appendAudit({
      correlationId: parsedReq.requestId,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'OWNER_APPROVAL_GRANTED',
      decision: 'ALLOW',
      outcome: 'BROKER_REQUEST_APPROVED',
      details: { requestId: parsedReq.requestId, type: parsedReq.type, workspaceId: parsedReq.workspaceId },
    });

    const response = await this.#executeApprovedRequest(parsedReq);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  }

  async #executeApprovedRequest(req: BrokerHandlerRequest): Promise<BrokerHandlerResponse> {
    if (req.type === 'APP_CODE_CHANGE') {
      const files = Array.isArray(req.payload.files)
        ? (req.payload.files as Array<{ path: string; content?: string }>)
        : [];
      const sessions = this.#store.getWorkspaceTree().sessions.filter((s) => s.projectId === req.workspaceId);
      const sessionId =
        sessions[0]?.sessionId ??
        this.#store.createRootSession({
          projectId: req.workspaceId,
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
          projectId: req.workspaceId,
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
        payload: { requestId: req.requestId, type: req.type, written },
      });
      return { ok: true, evidenceId: ev.evidenceId, result: { written } };
    }

    const ev = this.#audit.writeEvidence({
      producedByRole: 'OWNER',
      executionPath: 'APP_BACKED',
      sessionId: null,
      correlationId: req.requestId,
      integrityStatus: 'VERIFIED',
      payload: { requestId: req.requestId, type: req.type, summary: 'Owner-approved Mode A work request' },
    });
    return { ok: true, evidenceId: ev.evidenceId, result: { accepted: true } };
  }
}

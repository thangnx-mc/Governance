import crypto from 'node:crypto';
import { SecretRedactor } from '@governance/core';
import type { EventBusEnvelope, EventBusQueryRequest, EventBusSourceRole } from '../shared/ipc-schema.ts';
import type { DesktopStore } from './desktop-store.ts';

const CHUNK_EVENT_TYPES = new Set(['TERMINAL_OUTPUT', 'CHAT_CHUNK']);
const MAX_COALESCED_CHUNK_BYTES = 64 * 1024;

export interface PublishEventInput {
  readonly projectId?: string | null;
  readonly sessionId?: string | null;
  readonly parentSessionId?: string | null;
  readonly correlationId: string;
  readonly sourceRole: EventBusSourceRole;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
}

/**
 * Persistent SQLite EventBus (T50) with monotonic seq, secret redaction,
 * and 30-60 Hz chunk coalescing (default 20ms = 50 Hz) to keep UI responsive.
 */
export class EventBus {
  readonly #store: DesktopStore;
  readonly #redactor: SecretRedactor;
  readonly #coalesceIntervalMs: number;
  readonly #onBatch: (events: EventBusEnvelope[]) => void;

  #pendingChunks = new Map<string, EventBusEnvelope>();
  #pendingOrdered: EventBusEnvelope[] = [];
  #flushTimer: NodeJS.Timeout | null = null;
  #disposed = false;

  constructor(deps: {
    store: DesktopStore;
    redactor?: SecretRedactor;
    coalesceIntervalMs?: number;
    onBatch: (events: EventBusEnvelope[]) => void;
  }) {
    this.#store = deps.store;
    this.#redactor = deps.redactor ?? new SecretRedactor();
    const interval = deps.coalesceIntervalMs ?? 20;
    this.#coalesceIntervalMs = Math.min(Math.max(interval, 16), 34);
    this.#onBatch = deps.onBatch;
  }

  #redactValue(val: unknown): unknown {
    if (typeof val === 'string') {
      return this.#redactor.redactString(val);
    }
    if (Array.isArray(val)) {
      return val.map((v) => this.#redactValue(v));
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = this.#redactValue(v);
      }
      return out;
    }
    return val;
  }

  publish(input: PublishEventInput): EventBusEnvelope {
    const redactedPayload = this.#redactValue(input.payload) as Record<string, unknown>;
    const envelope = this.#store.appendEventBusRow({
      eventId: `evbus_${crypto.randomUUID()}`,
      timestampUtc: new Date().toISOString(),
      projectId: input.projectId ?? null,
      sessionId: input.sessionId ?? null,
      parentSessionId: input.parentSessionId ?? null,
      correlationId: input.correlationId,
      sourceRole: input.sourceRole,
      eventType: input.eventType,
      payload: redactedPayload,
    });

    if (this.#disposed) {
      return envelope;
    }

    if (CHUNK_EVENT_TYPES.has(envelope.eventType)) {
      const key = `${envelope.sessionId ?? ''}:${envelope.eventType}:${String(envelope.payload.terminalId ?? '')}`;
      const existing = this.#pendingChunks.get(key);
      const chunkText = typeof envelope.payload.text === 'string'
        ? envelope.payload.text
        : typeof envelope.payload.delta === 'string'
          ? envelope.payload.delta
          : '';
      if (existing) {
        const prevText = typeof existing.payload.text === 'string'
          ? existing.payload.text
          : typeof existing.payload.delta === 'string'
            ? existing.payload.delta
            : '';
        const combined = `${prevText}${chunkText}`;
        if (Buffer.byteLength(combined, 'utf8') <= MAX_COALESCED_CHUNK_BYTES) {
          const textKey = 'text' in existing.payload || 'text' in envelope.payload ? 'text' : 'delta';
          const merged: EventBusEnvelope = {
            ...envelope,
            payload: {
              ...existing.payload,
              ...envelope.payload,
              [textKey]: combined,
              coalescedCount: Number(existing.payload.coalescedCount ?? 1) + 1,
            },
          };
          this.#pendingChunks.set(key, merged);
          this.#scheduleFlush();
          return envelope;
        }
        this.#flushChunksIntoOrdered();
      }
      this.#pendingChunks.set(key, envelope);
      this.#scheduleFlush();
      return envelope;
    }

    this.#flushChunksIntoOrdered();
    this.#pendingOrdered.push(envelope);
    this.#scheduleFlush();
    return envelope;
  }

  #flushChunksIntoOrdered(): void {
    if (this.#pendingChunks.size === 0) return;
    const chunks = Array.from(this.#pendingChunks.values()).sort((a, b) => a.seq - b.seq);
    this.#pendingChunks.clear();
    this.#pendingOrdered.push(...chunks);
  }

  #scheduleFlush(): void {
    if (this.#flushTimer || this.#disposed) return;
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = null;
      this.flushNow();
    }, this.#coalesceIntervalMs);
  }

  flushNow(): void {
    if (this.#flushTimer) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
    this.#flushChunksIntoOrdered();
    if (this.#pendingOrdered.length === 0) return;
    const batch = this.#pendingOrdered;
    this.#pendingOrdered = [];
    batch.sort((a, b) => a.seq - b.seq);
    this.#onBatch(batch);
  }

  query(filter: Partial<EventBusQueryRequest> = {}): EventBusEnvelope[] {
    return this.#store.queryEventBus(filter);
  }

  dispose(): void {
    this.flushNow();
    this.#disposed = true;
  }
}

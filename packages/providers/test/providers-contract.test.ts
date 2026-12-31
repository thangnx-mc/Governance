import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProviderError,
  ProviderRegistry,
  validateCapabilityManifest,
  validateProviderEvent,
  type IProviderAdapter,
  type ProviderEvent,
} from '../src/index.ts';
import { FakeProviderAdapter } from '../src/fake-adapter.ts';

const SAMPLE_SESSION = {
  sessionId: 'sess_1',
  workspaceId: 'ws_1',
  modelId: 'fake-model',
};

const SAMPLE_POLICY = {
  permissionMode: 'AUTO' as const,
};

test('T20-1: manifest validation freezes manifest and capabilities and rejects malformed manifests', () => {
  const manifest = validateCapabilityManifest({
    adapterId: 'custom-1',
    displayName: 'Custom One',
    kind: 'CUSTOM',
    version: '0.1.0',
    health: 'READY',
    capabilities: {
      streaming: true,
      toolCalling: false,
      nativeSessions: false,
      sessionResume: false,
      fileEdit: false,
      shellExec: false,
      mcpClient: false,
      structuredOutput: true,
      cancellation: true,
      usageTelemetry: false,
    },
  });

  assert.equal(Object.isFrozen(manifest), true);
  assert.equal(Object.isFrozen(manifest.capabilities), true);
  assert.throws(() => {
    (manifest as { adapterId: string }).adapterId = 'tampered';
  }, TypeError);

  assert.throws(
    () =>
      validateCapabilityManifest({
        adapterId: '',
        displayName: 'Bad',
        kind: 'API',
        version: '1.0.0',
        health: 'READY',
        capabilities: {},
      }),
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_MANIFEST',
  );
});

test('T20-2: registry rejects duplicate adapterId and supports adding custom adapters without touching core (NFR-005)', async () => {
  const registry = new ProviderRegistry();
  const fake = new FakeProviderAdapter({ adapterId: 'fake-1' });
  registry.register(fake);

  assert.throws(
    () => registry.register(new FakeProviderAdapter({ adapterId: 'fake-1' })),
    (err: unknown) => err instanceof ProviderError && err.code === 'PROVIDER_ALREADY_REGISTERED',
  );

  // Register a brand-new inline IProviderAdapter without modifying @governance/core.
  const customAdapter: IProviderAdapter = {
    getManifest: () => ({
      adapterId: 'inline-custom',
      displayName: 'Inline Custom',
      kind: 'CUSTOM',
      version: '1.0.0',
      health: 'READY',
      capabilities: {
        streaming: true,
        toolCalling: false,
        nativeSessions: false,
        sessionResume: false,
        fileEdit: false,
        shellExec: false,
        mcpClient: false,
        structuredOutput: false,
        cancellation: true,
        usageTelemetry: false,
      },
    }),
    checkHealth: async () => 'READY',
    async *startTurn(_session, prompt) {
      yield {
        type: 'TEXT_DELTA',
        delta: `custom:${prompt}`,
        timestampUtc: new Date().toISOString(),
      };
      yield {
        type: 'TURN_COMPLETE',
        finishReason: 'STOP',
        timestampUtc: new Date().toISOString(),
      };
    },
  };

  registry.register(customAdapter);
  assert.equal(registry.listManifests().length, 2);

  const collected: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('inline-custom', SAMPLE_SESSION, 'hello', SAMPLE_POLICY)) {
    collected.push(ev);
  }
  assert.equal(collected.length, 2);
  assert.equal(collected[0]?.type, 'TEXT_DELTA');
  if (collected[0]?.type === 'TEXT_DELTA') {
    assert.equal(collected[0].delta, 'custom:hello');
  }
  assert.equal(collected[1]?.type, 'TURN_COMPLETE');
});

test('T20-3: FakeProviderAdapter streams normalized events including TOOL_INTENT and USAGE', async () => {
  const registry = new ProviderRegistry();
  const fake = new FakeProviderAdapter({
    adapterId: 'fake-tools',
    events: [
      {
        type: 'TEXT_DELTA',
        delta: 'Thinking...',
        seq: 1,
        timestampUtc: '2026-12-29T00:00:00.000Z',
      },
      {
        type: 'TOOL_INTENT',
        toolCallId: 'tc_1',
        toolName: 'read_project_file',
        arguments: { path: 'docs/PROGRESS.md' },
        seq: 2,
        timestampUtc: '2026-12-29T00:00:01.000Z',
      },
      {
        type: 'USAGE',
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        seq: 3,
        timestampUtc: '2026-12-29T00:00:02.000Z',
      },
      {
        type: 'TURN_COMPLETE',
        finishReason: 'TOOL_CALLS',
        seq: 4,
        timestampUtc: '2026-12-29T00:00:03.000Z',
      },
    ],
  });
  registry.register(fake);

  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn('fake-tools', SAMPLE_SESSION, 'read progress', SAMPLE_POLICY)) {
    events.push(ev);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['TEXT_DELTA', 'TOOL_INTENT', 'USAGE', 'TURN_COMPLETE'],
  );
});

test('T20-4: mid-stream cancellation via AbortController stops streaming and emits TURN_COMPLETE CANCELLED', async () => {
  const registry = new ProviderRegistry();
  const fake = new FakeProviderAdapter({
    adapterId: 'fake-slow',
    delayMs: 50,
    events: [
      { type: 'TEXT_DELTA', delta: 'chunk-1', timestampUtc: '2026-12-29T00:00:00.000Z' },
      { type: 'TEXT_DELTA', delta: 'chunk-2', timestampUtc: '2026-12-29T00:00:00.050Z' },
      { type: 'TEXT_DELTA', delta: 'chunk-3', timestampUtc: '2026-12-29T00:00:00.100Z' },
      { type: 'TURN_COMPLETE', finishReason: 'STOP', timestampUtc: '2026-12-29T00:00:00.150Z' },
    ],
  });
  registry.register(fake);

  const controller = new AbortController();
  const events: ProviderEvent[] = [];
  for await (const ev of registry.runTurn(
    'fake-slow',
    SAMPLE_SESSION,
    'slow',
    SAMPLE_POLICY,
    controller.signal,
  )) {
    events.push(ev);
    if (ev.type === 'TEXT_DELTA') {
      controller.abort();
    }
  }

  assert.equal(events.length, 2);
  assert.equal(events[0]?.type, 'TEXT_DELTA');
  assert.equal(events[1]?.type, 'TURN_COMPLETE');
  if (events[1]?.type === 'TURN_COMPLETE') {
    assert.equal(events[1].finishReason, 'CANCELLED');
  }
});

test('T20-5: untrusted provider output validation rejects malformed events and prototype pollution keys', async () => {
  assert.throws(
    () =>
      validateProviderEvent({
        type: 'UNKNOWN_EVENT',
        timestampUtc: '2026-12-29T00:00:00.000Z',
      }),
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_PROVIDER_OUTPUT',
  );

  assert.throws(
    () =>
      validateProviderEvent({
        type: 'USAGE',
        inputTokens: -1,
        outputTokens: 5,
        totalTokens: 4,
        timestampUtc: '2026-12-29T00:00:00.000Z',
      }),
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_PROVIDER_OUTPUT',
  );

  const pollutedPayload = JSON.parse(
    '{"type":"TOOL_INTENT","toolCallId":"tc_bad","toolName":"test","arguments":{"nested":{"__proto__":{"polluted":true}}},"timestampUtc":"2026-12-29T00:00:00.000Z"}',
  );
  assert.throws(
    () => validateProviderEvent(pollutedPayload),
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_PROVIDER_OUTPUT',
  );

  assert.throws(
    () =>
      validateProviderEvent(
        {
          type: 'TEXT_DELTA',
          delta: 'x'.repeat(64),
          timestampUtc: '2026-12-29T00:00:00.000Z',
        },
        { maxDeltaBytes: 16 },
      ),
    (err: unknown) => err instanceof ProviderError && err.code === 'PROVIDER_OUTPUT_LIMIT_EXCEEDED',
  );
});

test('T20-6: checkAllHealth isolates failing adapters as UNAVAILABLE without blocking healthy ones', async () => {
  const registry = new ProviderRegistry();
  registry.register(new FakeProviderAdapter({ adapterId: 'healthy', health: 'READY' }));
  registry.register(
    new FakeProviderAdapter({
      adapterId: 'throwing',
      healthCheck: async () => {
        throw new Error('network down');
      },
    }),
  );

  const summary = await registry.checkAllHealth();
  assert.deepEqual(summary, {
    healthy: 'READY',
    throwing: 'UNAVAILABLE',
  });
});

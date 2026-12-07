const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { startBroker } = require('../src/broker');
const { createStore, validateEvent } = require('../src/store');
const { TOOLS } = require('../src/broker-mcp');
const { createWebhookDispatcher, signWebhookPayload, isProhibitedIp, parseRetryAfterMs } = require('../src/webhook');

const ROOT = path.resolve(__dirname, '..');

function isPortOpen(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
}

function httpReq(port, method, reqPath, headers = {}, bodyObj) {
  return new Promise((resolve, reject) => {
    const raw = bodyObj === undefined ? null : (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj));
    const buf = raw === null ? null : Buffer.from(raw, 'utf8');
    const finalHeaders = {
      ...(headers.host !== undefined ? {} : { host: `127.0.0.1:${port}` }),
      ...headers,
      ...(buf ? { 'content-type': 'application/json', 'content-length': buf.length } : {}),
    };
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: finalHeaders, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end(buf || undefined);
  });
}

async function startTestBroker(options = {}) {
  const token = options.token || crypto.randomBytes(32).toString('hex');
  const ownerToken = options.ownerToken || crypto.randomBytes(32).toString('hex');
  const broker = await startBroker({ ...options, token, ownerToken });
  return {
    ...broker,
    token,
    ownerToken,
    ownerAuth: { authorization: `Bearer ${ownerToken}` },
    workerAuth: { authorization: `Bearer ${token}` },
  };
}

async function run() {
  const results = {};
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-p1-'));

  try {
    // P1-01: Loopback binding (127.0.0.1:5761) and clean shutdown
    {
      const stateDir = path.join(baseTmp, 'p101');
      assert.equal(await isPortOpen(5761), false);
      const broker = await startTestBroker({ port: 5761, stateDir });
      assert.equal(await isPortOpen(5761), true);
      const h = await httpReq(5761, 'GET', '/health', broker.workerAuth);
      assert.equal(h.statusCode, 200);
      assert.equal(h.json.ok, true);
      await broker.close();
      assert.equal(await isPortOpen(5761), false);
      results['P1-01'] = 'PASS (127.0.0.1:5761 bound, /health 200, closed cleanly)';
    }

    // P1-02: Auth, Host/Origin validation, and 64 KB body limit
    {
      const stateDir = path.join(baseTmp, 'p102');
      const broker = await startTestBroker({ port: 5761, stateDir });
      try {
        const auth = broker.ownerAuth;
        const noTok = await httpReq(5761, 'GET', '/health');
        assert.equal(noTok.statusCode, 401);
        const badTok = await httpReq(5761, 'GET', '/health', { authorization: 'Bearer wrong' });
        assert.equal(badTok.statusCode, 401);
        const badHost = await httpReq(5761, 'GET', '/health', { ...auth, host: 'evil.example:5761' });
        assert.equal(badHost.statusCode, 403);
        const badOrigin = await httpReq(5761, 'GET', '/health', { ...auth, origin: 'https://evil.example' });
        assert.equal(badOrigin.statusCode, 403);
        const bigBody = JSON.stringify({ idempotencyKey: 'k-big', summary: 'a'.repeat(65 * 1024) });
        const tooBig = await httpReq(5761, 'POST', '/tasks', auth, bigBody);
        assert.equal(tooBig.statusCode, 413);
        results['P1-02'] = 'PASS (401 no/bad token, 403 bad Host/Origin, 413 >64KB)';
      } finally {
        await broker.close();
      }
    }

    // P1-03: State transitions, approval gate, idempotency, 50-task capacity & 429, atomic STOP
    {
      const stateDir = path.join(baseTmp, 'p103');
      const broker = await startTestBroker({ port: 5761, stateDir });
      try {
        const auth = broker.ownerAuth;
        const discuss = await httpReq(5761, 'POST', '/tasks', auth, { mode: 'DISCUSS', idempotencyKey: 'k-disc' });
        assert.equal(discuss.statusCode, 400);

        const c1 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'k-1', requestId: 'req-1', summary: 'synthetic 1' });
        assert.equal(c1.statusCode, 201);
        const t1Id = c1.json.task.id;
        assert.equal(c1.json.task.state, 'AWAITING_APPROVAL');

        // Cannot pull before Owner approval
        const earlyPull = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(earlyPull.json.task, null);

        // Replay returns 409
        const replay = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'k-1' });
        assert.equal(replay.statusCode, 409);

        // Approve -> Pull -> Complete
        const app = await httpReq(5761, 'POST', `/tasks/${t1Id}/approve`, auth, {});
        assert.equal(app.json.task.state, 'QUEUED');
        const pulled = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pulled.json.task.id, t1Id);
        assert.equal(pulled.json.task.state, 'RUNNING');
        assert.equal(pulled.json.task.executionGen, 1);

        const done = await httpReq(5761, 'POST', `/tasks/${t1Id}/result`, auth, { executionGen: 1, summary: 'done 1' });
        assert.equal(done.json.task.state, 'COMPLETED');

        // Atomic STOP in Phase 1 (no internal verifier): caller-forged evidence MUST fail closed (409)
        const c2 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'k-2', requestId: 'req-2', summary: 'stop test' });
        const t2Id = c2.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${t2Id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        const stopReq = await httpReq(5761, 'POST', `/tasks/${t2Id}/cancel`, auth, {});
        assert.equal(stopReq.json.task.state, 'CANCELLING');
        const ack = await httpReq(5761, 'POST', `/tasks/${t2Id}/cancel-ack`, auth, { executionGen: 1 });
        assert.equal(ack.statusCode, 200);
        const forged = await httpReq(5761, 'POST', `/tasks/${t2Id}/cancel-confirm`, auth, {
          executionGen: 1,
          evidence: { verified: true, source: 'backend_verifier', taskId: t2Id, executionGen: 1, requestId: 'req-2' },
        });
        assert.equal(forged.statusCode, 409);
        const afterForged = await httpReq(5761, 'GET', `/tasks/${t2Id}`, auth);
        assert.equal(afterForged.json.task.state, 'CANCELLING');

        // 50 non-terminal task capacity & 429 back-pressure (already 1 CANCELLING + 1 COMPLETED -> add 49 non-terminal)
        for (let i = 0; i < 49; i++) {
          const r = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: `cap-${i}`, summary: `cap ${i}` });
          assert.equal(r.statusCode, 201);
        }
        const overCap = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'cap-51', summary: 'overflow' });
        assert.equal(overCap.statusCode, 429);
        results['P1-03'] = 'PASS (8-state transitions, 409 replay, fail-closed STOP without verifier, 50-task 429)';
      } finally {
        await broker.close();
      }
    }

    // P1-04: broker-mcp stdio initialization, tools/list, and all 6 tool schemas
    {
      const stateDir = path.join(baseTmp, 'p104');
      const token = crypto.randomBytes(32).toString('hex');
      const broker = await startTestBroker({ port: 5761, stateDir, token });
      try {
        const mcp = spawn(process.execPath, [path.join(ROOT, 'src', 'broker-mcp.js')], {
          cwd: ROOT,
          env: { ...process.env, BROKER_PORT: '5761', BROKER_API_TOKEN: token },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let buf = '';
        const pending = new Map();
        mcp.stdout.setEncoding('utf8');
        mcp.stdout.on('data', (c) => {
          buf += c;
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            const m = JSON.parse(line);
            if (Object.hasOwn(m, 'id') && pending.has(m.id)) {
              const res = pending.get(m.id);
              pending.delete(m.id);
              res(m);
            }
          }
        });
        const rpc = (id, method, params) => new Promise((resolve) => {
          pending.set(id, resolve);
          mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });

        const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p104', version: '1.0' } });
        assert.equal(init.result.serverInfo.name, 'broker-mcp');
        mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

        const list = await rpc(2, 'tools/list', {});
        const names = list.result.tools.map((t) => t.name);
        assert.deepEqual(names, [
          'broker_task_state',
          'broker_next_task',
          'broker_heartbeat',
          'broker_report_result',
          'broker_report_failure',
          'broker_cancel_ack',
          'broker_cancel_confirm',
        ]);
        assert.deepEqual(list.result.tools, TOOLS);

        const stateCall = await rpc(3, 'tools/call', { name: 'broker_task_state', arguments: {} });
        assert.equal(stateCall.result.structuredContent.count, 0);

        await new Promise((resolve) => { mcp.once('exit', resolve); mcp.stdin.end(); });
        results['P1-04'] = 'PASS (stdio initialize, 7 exact tools/list schemas, broker_task_state call)';
      } finally {
        await broker.close();
      }
    }

    // P1-05: Broker restart, INTERRUPTED recovery, stale executionGen rejection, Owner re-approval
    {
      const stateDir = path.join(baseTmp, 'p105');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      const b1 = await startBroker({ port: 5761, stateDir, token, ownerToken });
      const c = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'k-rec', summary: 'recover test' });
      const tid = c.json.task.id;
      await httpReq(5761, 'POST', `/tasks/${tid}/approve`, auth, {});
      const pull1 = await httpReq(5761, 'GET', '/tasks/next', auth);
      assert.equal(pull1.json.task.executionGen, 1);
      await b1.close();

      // Restart broker on same stateDir
      const b2 = await startBroker({ port: 5761, stateDir, token, ownerToken });
      try {
        const afterRestart = await httpReq(5761, 'GET', `/tasks/${tid}`, auth);
        assert.equal(afterRestart.json.task.state, 'INTERRUPTED');

        // Stale gen=1 rejected
        const stale = await httpReq(5761, 'POST', `/tasks/${tid}/result`, auth, { executionGen: 1, summary: 'stale' });
        assert.equal(stale.statusCode, 409);

        // No silent auto-retry
        const noAuto = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(noAuto.json.task, null);

        // Owner re-approves -> executionGen=2
        await httpReq(5761, 'POST', `/tasks/${tid}/approve`, auth, {});
        const pull2 = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pull2.json.task.executionGen, 2);
        const ok2 = await httpReq(5761, 'POST', `/tasks/${tid}/result`, auth, { executionGen: 2, summary: 'gen2 ok' });
        assert.equal(ok2.json.task.state, 'COMPLETED');
        results['P1-05'] = 'PASS (restart -> INTERRUPTED, stale gen=1 409, re-approval -> gen=2 COMPLETED)';
      } finally {
        await b2.close();
      }
    }

    // P1-06: Log rotation (max 2 files x 64 KB) and token non-persistence
    {
      const stateDir = path.join(baseTmp, 'p106');
      const token = crypto.randomBytes(32).toString('hex');
      const broker = await startTestBroker({ port: 5761, stateDir, token });
      try {
        for (let i = 0; i < 1200; i++) {
          broker.store.writeLog('synthetic_log', 'x'.repeat(100));
        }
        const logFiles = fs.readdirSync(path.join(stateDir, 'logs'));
        assert.ok(logFiles.length <= 2, `Expected <=2 log files, got ${logFiles.length}`);
        for (const f of logFiles) {
          const full = path.join(stateDir, 'logs', f);
          assert.ok(fs.statSync(full).size <= 64 * 1024 + 512);
          assert.equal(fs.readFileSync(full, 'utf8').includes(token), false);
        }
        assert.equal(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8').includes(token), false);
        results['P1-06'] = `PASS (logFiles=${logFiles.join(',')}, zero token persistence)`;
      } finally {
        await broker.close();
      }
    }

    // P1-07: STOP atomic transition & race tests with controlled async internal verifier
    {
      const stateDir = path.join(baseTmp, 'p107');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      let verifierHook = null;
      const broker = await startBroker({
        port: 5761,
        stateDir,
        token,
        ownerToken,
        leaseMs: 80,
        terminationVerifier: async (ctx) => verifierHook(ctx),
      });
      try {
        // 7a. Two concurrent cancel-confirm requests: exactly one wins, second gets 409
        const c1 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'race-1', requestId: 'r-1', summary: 'race' });
        const id1 = c1.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id1}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${id1}/cancel`, auth, {});
        verifierHook = async (ctx) => {
          await new Promise((r) => setTimeout(r, 20));
          return { verified: true, active: false, taskId: ctx.taskId, executionGen: ctx.executionGen, requestId: ctx.requestId };
        };
        const [rA, rB] = await Promise.all([
          httpReq(5761, 'POST', `/tasks/${id1}/cancel-confirm`, auth, { executionGen: 1 }),
          httpReq(5761, 'POST', `/tasks/${id1}/cancel-confirm`, auth, { executionGen: 1 }),
        ]);
        const codes = [rA.statusCode, rB.statusCode].sort();
        assert.deepEqual(codes, [200, 409]);
        const cur1 = await httpReq(5761, 'GET', `/tasks/${id1}`, auth);
        assert.equal(cur1.json.task.state, 'CANCELLED');
        assert.equal(cur1.json.task.executionGen, 1);

        // 7b. Generation change during verification: old gen=1 verification must NOT cancel gen=2
        const c2 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'race-2', requestId: 'r-2', summary: 'gen race' });
        const id2 = c2.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id2}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${id2}/cancel`, auth, {});
        let releaseGen1;
        const gen1Gate = new Promise((r) => { releaseGen1 = r; });
        verifierHook = async (ctx) => {
          await gen1Gate;
          return { verified: true, active: false, taskId: ctx.taskId, executionGen: 1, requestId: ctx.requestId };
        };
        const inflightGen1 = httpReq(5761, 'POST', `/tasks/${id2}/cancel-confirm`, auth, { executionGen: 1 });
        // Wait for 80ms lease expiry -> INTERRUPTED, re-approve -> QUEUED, pull -> RUNNING gen=2, cancel -> CANCELLING gen=2
        await new Promise((r) => setTimeout(r, 110));
        await httpReq(5761, 'POST', `/tasks/${id2}/approve`, auth, {});
        const pull2 = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pull2.json.task.executionGen, 2);
        await httpReq(5761, 'POST', `/tasks/${id2}/cancel`, auth, {});
        releaseGen1();
        const staleConfirm = await inflightGen1;
        assert.equal(staleConfirm.statusCode, 409);
        const cur2 = await httpReq(5761, 'GET', `/tasks/${id2}`, auth);
        assert.equal(cur2.json.task.state, 'CANCELLING');
        assert.equal(cur2.json.task.executionGen, 2);

        // 7c. State changes to INTERRUPTED during verification -> 409, stays INTERRUPTED
        const c3 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'race-3', requestId: 'r-3', summary: 'state race' });
        const id3 = c3.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id3}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${id3}/cancel`, auth, {});
        verifierHook = async (ctx) => {
          await new Promise((r) => setTimeout(r, 110));
          return { verified: true, active: false, taskId: ctx.taskId, executionGen: ctx.executionGen, requestId: ctx.requestId };
        };
        const expiredConfirm = await httpReq(5761, 'POST', `/tasks/${id3}/cancel-confirm`, auth, { executionGen: 1 });
        assert.equal(expiredConfirm.statusCode, 409);
        const cur3 = await httpReq(5761, 'GET', `/tasks/${id3}`, auth);
        assert.equal(cur3.json.task.state, 'INTERRUPTED');

        // 7d. Stale/mismatched requestId from verifier -> 409, stays CANCELLING
        await httpReq(5761, 'POST', `/tasks/${id3}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${id3}/cancel`, auth, {});
        verifierHook = async (ctx) => ({ verified: true, active: false, taskId: ctx.taskId, executionGen: ctx.executionGen, requestId: 'wrong-req' });
        const badReqId = await httpReq(5761, 'POST', `/tasks/${id3}/cancel-confirm`, auth, { executionGen: 2 });
        assert.equal(badReqId.statusCode, 409);
        const cur3AfterReqMismatch = await httpReq(5761, 'GET', `/tasks/${id3}`, auth);
        assert.equal(cur3AfterReqMismatch.json.task.state, 'CANCELLING');

        // 7e. Task transitions to COMPLETED while termination verification is pending -> stale confirm rejected (409), stays COMPLETED
        const c4 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'race-4', requestId: 'r-4', summary: 'complete race' });
        const id4 = c4.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id4}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${id4}/cancel`, auth, {});
        let enteredVerifier4;
        const verifierEntered4 = new Promise((r) => { enteredVerifier4 = r; });
        let releaseVerifier4;
        const verifierGate4 = new Promise((r) => { releaseVerifier4 = r; });
        verifierHook = async (ctx) => {
          enteredVerifier4();
          await verifierGate4;
          return { verified: true, active: false, taskId: ctx.taskId, executionGen: 1, requestId: ctx.requestId };
        };
        const inflightCompleteRace = httpReq(5761, 'POST', `/tasks/${id4}/cancel-confirm`, auth, { executionGen: 1 });
        await verifierEntered4;
        // Lease expires -> INTERRUPTED, re-approved -> QUEUED, pulled -> RUNNING gen=2, result -> COMPLETED gen=2
        await new Promise((r) => setTimeout(r, 110));
        await httpReq(5761, 'POST', `/tasks/${id4}/approve`, auth, {});
        const pull4 = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pull4.json.task.executionGen, 2);
        const res4 = await httpReq(5761, 'POST', `/tasks/${id4}/result`, auth, { executionGen: 2, summary: 'done-before-cancel' });
        assert.equal(res4.statusCode, 200);
        assert.equal(res4.json.task.state, 'COMPLETED');
        releaseVerifier4();
        const staleCancelAfterComplete = await inflightCompleteRace;
        assert.equal(staleCancelAfterComplete.statusCode, 409);
        const cur4 = await httpReq(5761, 'GET', `/tasks/${id4}`, auth);
        assert.equal(cur4.json.task.state, 'COMPLETED');
        assert.equal(cur4.json.task.executionGen, 2);

        results['P1-07'] = 'PASS (concurrent 200/409->CANCELLED, gen-change 409, state-change 409, mismatched requestId 409->CANCELLING, completed-during-verify 409->COMPLETED)';
      } finally {
        await broker.close();
      }
    }

    // P1-08: Storage & retention limits (8 KB task, 1 MB state dir, non-terminal preservation, <=2 x 64 KB logs)
    {
      const stateDir = path.join(baseTmp, 'p108');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      const broker = await startBroker({ port: 5761, stateDir, token, ownerToken, leaseMs: 60 });
      try {
        // 8a. >8 KB task metadata rejected with 413 (multi-byte UTF-8 summary <=4096 chars but >8 KB bytes)
        const bigUtf8 = '\u2603'.repeat(3000); // 3000 chars * 3 bytes = 9000 bytes > 8192
        const over8k = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'big-8k', summary: bigUtf8 });
        assert.equal(over8k.statusCode, 413);

        // 8b. Cleanup/pruning preserves RUNNING, CANCELLING, and INTERRUPTED tasks while pruning COMPLETED
        const completed = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'keep-done', summary: 'done' });
        await httpReq(5761, 'POST', `/tasks/${completed.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${completed.json.task.id}/result`, auth, { executionGen: 1, summary: 'ok' });

        const interr = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'keep-int', summary: 'int' });
        await httpReq(5761, 'POST', `/tasks/${interr.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await new Promise((r) => setTimeout(r, 85)); // expires to INTERRUPTED

        const canc = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'keep-canc', summary: 'canc' });
        await httpReq(5761, 'POST', `/tasks/${canc.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${canc.json.task.id}/cancel`, auth, {});

        // Fill up to 50 (46 fill + 1 RUNNING right before prune), then add 1 more -> COMPLETED is pruned, RUNNING/INTERRUPTED/CANCELLING preserved
        for (let i = 0; i < 46; i++) {
          const r = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: `fill-${i}`, summary: `f${i}` });
          assert.equal(r.statusCode, 201);
        }
        const runTask = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'keep-run', summary: 'run' });
        await httpReq(5761, 'POST', `/tasks/${runTask.json.task.id}/approve`, auth, {});
        const pulledRun = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pulledRun.json.task.id, runTask.json.task.id);

        const triggerPrune = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'trigger-prune', summary: 'p' });
        assert.equal(triggerPrune.statusCode, 201);
        const listAfter = await httpReq(5761, 'GET', '/tasks', auth);
        const idsAfter = new Set(listAfter.json.tasks.map((t) => t.id));
        const byIdAfter = new Map(listAfter.json.tasks.map((t) => [t.id, t]));
        assert.equal(idsAfter.has(completed.json.task.id), false, 'COMPLETED task should be FIFO-pruned');
        assert.equal(idsAfter.has(interr.json.task.id), true, 'INTERRUPTED task must be preserved');
        assert.equal(idsAfter.has(canc.json.task.id), true, 'CANCELLING task must be preserved');
        assert.equal(idsAfter.has(runTask.json.task.id), true, 'RUNNING task must be preserved');
        assert.equal(byIdAfter.get(runTask.json.task.id).state, 'RUNNING');

        // 8c. 1 MB state directory quota returns 429
        fs.writeFileSync(path.join(stateDir, 'quota-fill.bin'), Buffer.alloc(1024 * 1024));
        const over1mb = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'over-1mb', summary: 'x' });
        assert.equal(over1mb.statusCode, 429);
        const measuredBytes = broker.store.getStateBytes();

        results['P1-08'] = `PASS (>8KB 413, non-terminal RUNNING/INTERRUPTED/CANCELLING preserved on FIFO prune, 1MB dir 429 at ${measuredBytes} bytes)`;
      } finally {
        await broker.close();
      }
    }

    // P1-09: Persistence consistency & rollback-safe failure injection (oversized result, persist failure in reportResult & confirmCancel)
    {
      const stateDir = path.join(baseTmp, 'p109');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      let failNextPersist = false;
      const broker = await startBroker({
        port: 5761,
        stateDir,
        token,
        ownerToken,
        persistHook: () => {
          if (failNextPersist) {
            failNextPersist = false;
            throw new Error('Injected persistence failure');
          }
        },
        terminationVerifier: async (ctx) => ({
          verified: true,
          active: false,
          taskId: ctx.taskId,
          executionGen: ctx.executionGen,
          requestId: ctx.requestId,
        }),
      });
      try {
        // 9a. Oversized result (>8 KB) rejected with 413; memory & disk stay RUNNING with resultSummary=null
        const t1 = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p9-oversize', summary: 'ok' });
        const id1 = t1.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id1}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        const bigResult = '\u2603'.repeat(3000); // 9000 bytes > 8192
        const resOversize = await httpReq(5761, 'POST', `/tasks/${id1}/result`, auth, { executionGen: 1, summary: bigResult });
        assert.equal(resOversize.statusCode, 413);
        const mem1 = await httpReq(5761, 'GET', `/tasks/${id1}`, auth);
        assert.equal(mem1.json.task.state, 'RUNNING');
        assert.equal(mem1.json.task.resultSummary, null);
        const disk1 = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id1);
        assert.equal(disk1.state, 'RUNNING');
        assert.equal(disk1.resultSummary, null);

        // 9b. Simulated persist() failure during reportResult() -> 500, memory & disk stay RUNNING, temp file cleaned up
        failNextPersist = true;
        const resFailPersist = await httpReq(5761, 'POST', `/tasks/${id1}/result`, auth, { executionGen: 1, summary: 'should-not-commit' });
        assert.equal(resFailPersist.statusCode, 500);
        const mem1AfterFail = await httpReq(5761, 'GET', `/tasks/${id1}`, auth);
        assert.equal(mem1AfterFail.json.task.state, 'RUNNING');
        assert.equal(mem1AfterFail.json.task.resultSummary, null);
        const disk1AfterFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id1);
        assert.equal(disk1AfterFail.state, 'RUNNING');
        assert.equal(disk1AfterFail.resultSummary, null);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // 9c. Simulated persist() failure during confirmCancel() -> 500, memory & disk stay CANCELLING, temp file cleaned up
        await httpReq(5761, 'POST', `/tasks/${id1}/cancel`, auth, {});
        failNextPersist = true;
        const cancelFailPersist = await httpReq(5761, 'POST', `/tasks/${id1}/cancel-confirm`, auth, { executionGen: 1 });
        assert.equal(cancelFailPersist.statusCode, 500);
        const mem1CancelFail = await httpReq(5761, 'GET', `/tasks/${id1}`, auth);
        assert.equal(mem1CancelFail.json.task.state, 'CANCELLING');
        const disk1CancelFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id1);
        assert.equal(disk1CancelFail.state, 'CANCELLING');
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // Retry confirmCancel() without failure -> succeeds (200) -> CANCELLED
        const cancelOk = await httpReq(5761, 'POST', `/tasks/${id1}/cancel-confirm`, auth, { executionGen: 1 });
        assert.equal(cancelOk.statusCode, 200);
        assert.equal(cancelOk.json.task.state, 'CANCELLED');

        results['P1-09'] = 'PASS (oversized result 413 + persist-failure rollback in reportResult & confirmCancel + tmp cleanup)';
      } finally {
        await broker.close();
      }
    }

    // P1-10: 1 MB state directory quota hard-cap boundary tests (including logs & rotation)
    {
      const stateDir = path.join(baseTmp, 'p110');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      const broker = await startBroker({ port: 5761, stateDir, token, ownerToken });
      try {
        // Generate rotated logs so logs/broker.log + logs/broker.log.1 are included in quota accounting
        for (let i = 0; i < 1200; i++) {
          broker.store.writeLog('quota_log_fill', 'y'.repeat(100));
        }
        const seed = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q-seed', summary: 'seed' });
        assert.equal(seed.statusCode, 201);
        await httpReq(5761, 'POST', `/tasks/${seed.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth); // keep a RUNNING non-terminal task

        const currentUsed = broker.store.getStateBytes();
        const targetRemaining = 6500;
        const padSize = broker.store.MAX_STATE_BYTES - currentUsed - targetRemaining;
        assert.ok(padSize > 0, `Expected positive padSize, got ${padSize}`);
        fs.writeFileSync(path.join(stateDir, 'quota-pad.bin'), Buffer.alloc(padSize));

        // 10a. Task that fits within remaining ~5000 bytes is accepted (201) and total state dir stays <= 1 MB
        const fitSummary = 'a'.repeat(1500);
        const fitRes = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q-fit', summary: fitSummary });
        assert.equal(fitRes.statusCode, 201);
        const bytesAfterFit = broker.store.getStateBytes();
        assert.ok(bytesAfterFit <= broker.store.MAX_STATE_BYTES, `Expected <= ${broker.store.MAX_STATE_BYTES}, got ${bytesAfterFit}`);

        // 10b. Task that exceeds remaining quota is rejected with 429, total stays <= 1 MB, and RUNNING task is preserved
        const exceedSummary = 'b'.repeat(4000);
        const exceedRes = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q-exceed', summary: exceedSummary });
        assert.equal(exceedRes.statusCode, 429);
        const bytesAfterExceed = broker.store.getStateBytes();
        assert.ok(bytesAfterExceed <= broker.store.MAX_STATE_BYTES, `Expected <= ${broker.store.MAX_STATE_BYTES}, got ${bytesAfterExceed}`);

        const runningCheck = await httpReq(5761, 'GET', `/tasks/${seed.json.task.id}`, auth);
        assert.equal(runningCheck.statusCode, 200);
        assert.equal(runningCheck.json.task.state, 'RUNNING');

        results['P1-10'] = `PASS (1MB hard cap enforced: fit=201 at ${bytesAfterFit}B, exceed=429 at ${bytesAfterExceed}B, RUNNING preserved)`;
      } finally {
        await broker.close();
      }
    }

    // P1-11: Deterministic persistence-failure rollback for pullNextTask, heartbeat, requestCancel, setPaused
    {
      const stateDir = path.join(baseTmp, 'p111');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      let failNextPersist = false;
      const broker = await startBroker({
        port: 5761,
        stateDir,
        token,
        ownerToken,
        leaseMs: 5000,
        persistHook: () => {
          if (failNextPersist) {
            failNextPersist = false;
            throw new Error('Injected persistence failure');
          }
        },
      });
      try {
        const created = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p11-1', summary: 'rollback-mutators' });
        const id = created.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${id}/approve`, auth, {});

        // 11a. pullNextTask persistence failure -> 500, stays QUEUED gen=0 in memory and on disk, no .tmp left
        failNextPersist = true;
        const pullFail = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pullFail.statusCode, 500);
        const memAfterPullFail = await httpReq(5761, 'GET', `/tasks/${id}`, auth);
        assert.equal(memAfterPullFail.json.task.state, 'QUEUED');
        assert.equal(memAfterPullFail.json.task.executionGen, 0);
        const diskAfterPullFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id);
        assert.equal(diskAfterPullFail.state, 'QUEUED');
        assert.equal(diskAfterPullFail.executionGen, 0);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // Normal pull succeeds -> RUNNING gen=1
        const pullOk = await httpReq(5761, 'GET', '/tasks/next', auth);
        assert.equal(pullOk.statusCode, 200);
        assert.equal(pullOk.json.task.state, 'RUNNING');
        assert.equal(pullOk.json.task.executionGen, 1);
        const leaseBeforeHbFail = pullOk.json.task.leaseExpiresAt;

        // 11b. heartbeat persistence failure -> 500, leaseExpiresAt unchanged in memory and on disk
        failNextPersist = true;
        const hbFail = await httpReq(5761, 'POST', `/tasks/${id}/heartbeat`, auth, { executionGen: 1 });
        assert.equal(hbFail.statusCode, 500);
        const memAfterHbFail = await httpReq(5761, 'GET', `/tasks/${id}`, auth);
        assert.equal(memAfterHbFail.json.task.leaseExpiresAt, leaseBeforeHbFail);
        const diskAfterHbFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id);
        assert.equal(diskAfterHbFail.leaseExpiresAt, leaseBeforeHbFail);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // 11c. requestCancel persistence failure -> 500, stays RUNNING in memory and on disk
        failNextPersist = true;
        const cancelFail = await httpReq(5761, 'POST', `/tasks/${id}/cancel`, auth, {});
        assert.equal(cancelFail.statusCode, 500);
        const memAfterCancelFail = await httpReq(5761, 'GET', `/tasks/${id}`, auth);
        assert.equal(memAfterCancelFail.json.task.state, 'RUNNING');
        const diskAfterCancelFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === id);
        assert.equal(diskAfterCancelFail.state, 'RUNNING');
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // Normal requestCancel succeeds -> CANCELLING
        const cancelOk = await httpReq(5761, 'POST', `/tasks/${id}/cancel`, auth, {});
        assert.equal(cancelOk.statusCode, 200);
        assert.equal(cancelOk.json.task.state, 'CANCELLING');

        // 11d. setPaused persistence failure -> 500, paused stays false in memory and on disk
        failNextPersist = true;
        const pauseFail = await httpReq(5761, 'POST', '/pause', auth, { paused: true });
        assert.equal(pauseFail.statusCode, 500);
        const healthAfterPauseFail = await httpReq(5761, 'GET', '/health', auth);
        assert.equal(healthAfterPauseFail.json.paused, false);
        const diskAfterPauseFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8'));
        assert.equal(diskAfterPauseFail.paused, false);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // Normal setPaused succeeds -> paused=true
        const pauseOk = await httpReq(5761, 'POST', '/pause', auth, { paused: true });
        assert.equal(pauseOk.statusCode, 200);
        assert.equal(pauseOk.json.paused, true);

        results['P1-11'] = 'PASS (persist-failure rollback verified in memory & disk for pullNextTask, heartbeat, requestCancel, setPaused)';
      } finally {
        await broker.close();
      }
    }

    // P1-12: Complete 1 MB hard-cap boundary tests across tasks, log append, log rotation, failed persistence, and non-terminal preservation
    {
      const stateDir = path.join(baseTmp, 'p112');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      let failNextPersist = false;
      const broker = await startBroker({
        port: 5761,
        stateDir,
        token,
        ownerToken,
        leaseMs: 250,
        persistHook: () => {
          if (failNextPersist) {
            failNextPersist = false;
            throw new Error('Injected persistence failure near quota');
          }
        },
      });
      try {
        // Fill logs to trigger rotation so both broker.log and broker.log.1 exist near 64 KB
        for (let i = 0; i < 900; i++) {
          broker.store.writeLog('q12_rotate', 'z'.repeat(100));
        }
        const logsDir = path.join(stateDir, 'logs');
        assert.ok(fs.readdirSync(logsDir).length <= 2);

        // Create INTERRUPTED, CANCELLING, and RUNNING tasks
        const tInt = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q12-int', summary: 'int' });
        await httpReq(5761, 'POST', `/tasks/${tInt.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await new Promise((r) => setTimeout(r, 280)); // -> INTERRUPTED

        const tCanc = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q12-canc', summary: 'canc' });
        await httpReq(5761, 'POST', `/tasks/${tCanc.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${tCanc.json.task.id}/cancel`, auth, {});

        const tRun = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q12-run', summary: 'run' });
        await httpReq(5761, 'POST', `/tasks/${tRun.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);

        // Pad stateDir leaving tasks.json + 3500 bytes headroom (for atomic .tmp peak)
        const tasksJsonSize12 = fs.statSync(path.join(stateDir, 'tasks.json')).size;
        const padSize = broker.store.MAX_STATE_BYTES - broker.store.getStateBytes() - (tasksJsonSize12 + 3500);
        assert.ok(padSize > 0, `Expected positive padSize, got ${padSize}`);
        fs.writeFileSync(path.join(stateDir, 'q12-pad.bin'), Buffer.alloc(padSize));

        // 12a. Task creation near quota boundary: small fits (201), oversized exceeds (429)
        const fitTask = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q12-fit', summary: 'ok' });
        assert.equal(fitTask.statusCode, 201);
        assert.ok(broker.store.getStateBytes() <= broker.store.MAX_STATE_BYTES);

        const overTask = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'q12-over', summary: 'w'.repeat(2500) });
        assert.equal(overTask.statusCode, 429);
        assert.ok(broker.store.getStateBytes() <= broker.store.MAX_STATE_BYTES);

        // 12b. Failed persistence near quota boundary leaves memory/disk consistent and cleans up .tmp
        failNextPersist = true;
        const failRes = await httpReq(5761, 'POST', `/tasks/${tRun.json.task.id}/heartbeat`, auth, { executionGen: 1 });
        assert.equal(failRes.statusCode, 500);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);
        assert.ok(broker.store.getStateBytes() <= broker.store.MAX_STATE_BYTES);

        // 12c. Log append near quota boundary: leave 1000B headroom -> writes within quota, drops once exceeding 1 MB
        const curPadSize = fs.statSync(path.join(stateDir, 'q12-pad.bin')).size;
        const extraPad = broker.store.MAX_STATE_BYTES - broker.store.getStateBytes() - 1000;
        if (extraPad > 0) {
          fs.writeFileSync(path.join(stateDir, 'q12-pad.bin'), Buffer.alloc(curPadSize + extraPad));
        }
        const beforeDrops = broker.store.getDroppedLogCount();
        let wrote = 0;
        let dropped = 0;
        for (let i = 0; i < 60; i++) {
          if (broker.store.writeLog('q12_edge', 'L'.repeat(100))) wrote += 1;
          else dropped += 1;
        }
        assert.ok(wrote > 0, 'Expected at least one log write within remaining quota');
        assert.ok(dropped > 0, 'Expected log writes exceeding 1 MB quota to be safely dropped');
        assert.equal(broker.store.getDroppedLogCount(), beforeDrops + dropped);
        const finalBytes = broker.store.getStateBytes();
        assert.ok(finalBytes <= broker.store.MAX_STATE_BYTES, `Expected <= ${broker.store.MAX_STATE_BYTES}, got ${finalBytes}`);

        const logFiles = fs.readdirSync(logsDir);
        assert.ok(logFiles.length <= 2);
        for (const f of logFiles) {
          assert.ok(fs.statSync(path.join(logsDir, f)).size <= broker.store.MAX_LOG_BYTES);
        }

        // 12d. Verify RUNNING, CANCELLING, and INTERRUPTED tasks were never deleted
        const allTasks = await httpReq(5761, 'GET', '/tasks', auth);
        const byId = new Map(allTasks.json.tasks.map((t) => [t.id, t]));
        assert.equal(byId.get(tInt.json.task.id).state, 'INTERRUPTED');
        assert.equal(byId.get(tCanc.json.task.id).state, 'CANCELLING');
        assert.equal(byId.get(tRun.json.task.id).state, 'RUNNING');

        results['P1-12'] = `PASS (hard cap ${finalBytes}B <= ${broker.store.MAX_STATE_BYTES}B, logs<=2x64KB, dropped=${dropped}, RUNNING/CANCELLING/INTERRUPTED preserved)`;
      } finally {
        await broker.close();
      }
    }

    // P1-13: Atomic persistence peak quota (currentStateDirBytes + temporaryFileBytes <= 1 MB)
    {
      const stateDir = path.join(baseTmp, 'p113');
      const token = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const auth = { authorization: `Bearer ${ownerToken}` };
      let failNextPersist = false;
      let persistHookCalls = 0;
      let maxObservedPeakBytes = 0;
      const measureStateDir = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce(
        (sum, e) => sum + (e.isDirectory() ? measureStateDir(path.join(dir, e.name)) : e.isFile() ? fs.statSync(path.join(dir, e.name)).size : 0),
        0
      );
      const broker = await startBroker({
        port: 5761,
        stateDir,
        token,
        ownerToken,
        leaseMs: 300,
        persistHook: ({ tmp }) => {
          persistHookCalls += 1;
          assert.equal(fs.existsSync(tmp), true, 'Temporary file must exist during persistHook');
          const peakBytes = measureStateDir(stateDir);
          if (peakBytes > maxObservedPeakBytes) maxObservedPeakBytes = peakBytes;
          assert.ok(peakBytes <= 1024 * 1024, `Observed peak ${peakBytes} > 1048576`);
          if (failNextPersist) {
            failNextPersist = false;
            throw new Error('Injected persistence failure after .tmp creation');
          }
        },
      });
      try {
        // Seed INTERRUPTED, CANCELLING, and RUNNING tasks with ~4000B summary so tasks.json is ~5 KB
        const tInt = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p13-int', summary: 'x'.repeat(3500) });
        await httpReq(5761, 'POST', `/tasks/${tInt.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await new Promise((r) => setTimeout(r, 330)); // -> INTERRUPTED

        const tCanc = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p13-canc', summary: 'canc' });
        await httpReq(5761, 'POST', `/tasks/${tCanc.json.task.id}/approve`, auth, {});
        await httpReq(5761, 'GET', '/tasks/next', auth);
        await httpReq(5761, 'POST', `/tasks/${tCanc.json.task.id}/cancel`, auth, {});

        const tRun = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p13-run', summary: 'run' });
        await httpReq(5761, 'POST', `/tasks/${tRun.json.task.id}/approve`, auth, {});
        const pullRun = await httpReq(5761, 'GET', '/tasks/next', auth);
        const runLeaseBefore = pullRun.json.task.leaseExpiresAt;

        const tasksJsonBytes = fs.statSync(path.join(stateDir, 'tasks.json')).size;
        assert.ok(tasksJsonBytes > 4000, `Expected tasks.json > 4000B, got ${tasksJsonBytes}`);

        // 13a. Peak quota rejection: leave 2500B headroom (post-rename +300B task would fit, but existing + .tmp > 1 MB)
        const padPath = path.join(stateDir, 'q13-pad.bin');
        const padTight = broker.store.MAX_STATE_BYTES - broker.store.getStateBytes() - 2500;
        assert.ok(padTight > 0);
        fs.writeFileSync(padPath, Buffer.alloc(padTight));

        const hookCallsBeforeReject = persistHookCalls;
        const rejectRes = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p13-reject', summary: 'small' });
        assert.equal(rejectRes.statusCode, 429);
        assert.equal(persistHookCalls, hookCallsBeforeReject, 'persistHook must not run and .tmp must not be created on peak rejection');
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);

        // 13b. Peak quota acceptance: shrink padding to leave enough headroom for existing state + full .tmp
        const padLoose = padTight - (tasksJsonBytes + 1500);
        assert.ok(padLoose > 0);
        fs.writeFileSync(padPath, Buffer.alloc(padLoose));

        const acceptRes = await httpReq(5761, 'POST', '/tasks', auth, { idempotencyKey: 'p13-accept', summary: 'fits-peak' });
        assert.equal(acceptRes.statusCode, 201);
        assert.ok(persistHookCalls > hookCallsBeforeReject);
        assert.ok(maxObservedPeakBytes <= broker.store.MAX_STATE_BYTES);

        // 13c. Failure cleanup after .tmp creation: inject failure, verify 500, .tmp removed, RAM/disk consistent, <= 1 MB
        failNextPersist = true;
        const failHb = await httpReq(5761, 'POST', `/tasks/${tRun.json.task.id}/heartbeat`, auth, { executionGen: 1 });
        assert.equal(failHb.statusCode, 500);
        assert.deepEqual(fs.readdirSync(stateDir).filter((f) => f.endsWith('.tmp')), []);
        const memRunAfterFail = await httpReq(5761, 'GET', `/tasks/${tRun.json.task.id}`, auth);
        assert.equal(memRunAfterFail.json.task.leaseExpiresAt, runLeaseBefore);
        const diskRunAfterFail = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8')).tasks.find((t) => t.id === tRun.json.task.id);
        assert.equal(diskRunAfterFail.leaseExpiresAt, runLeaseBefore);
        assert.ok(broker.store.getStateBytes() <= broker.store.MAX_STATE_BYTES);

        // 13d. Preservation: RUNNING, CANCELLING, and INTERRUPTED tasks remain intact
        const allTasks = await httpReq(5761, 'GET', '/tasks', auth);
        const byId = new Map(allTasks.json.tasks.map((t) => [t.id, t]));
        assert.equal(byId.get(tInt.json.task.id).state, 'INTERRUPTED');
        assert.equal(byId.get(tCanc.json.task.id).state, 'CANCELLING');
        assert.equal(byId.get(tRun.json.task.id).state, 'RUNNING');

        results['P1-13'] = `PASS (peak-quota reject 429 before .tmp, accept 201 with observedPeak=${maxObservedPeakBytes}B <= ${broker.store.MAX_STATE_BYTES}B, fail-cleanup consistent, non-terminal preserved)`;
      } finally {
        await broker.close();
      }
    }

    // EF-1: Role-scoped authentication (Owner/Worker/Pet) and HTTP input hardening (400 on malformed URI / non-object JSON)
    {
      const stateDir = path.join(baseTmp, 'ef1');
      const workerToken = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const petToken = crypto.randomBytes(32).toString('hex');
      const ownerAuth = { authorization: `Bearer ${ownerToken}` };
      const workerAuth = { authorization: `Bearer ${workerToken}` };
      const petAuth = { authorization: `Bearer ${petToken}` };

      // Missing Owner or Worker token, empty Pet token, or duplicate tokens must fail closed at startup
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken }), /BROKER_OWNER_TOKEN/);
      assert.throws(() => startBroker({ port: 5761, stateDir, ownerToken }), /BROKER_API_TOKEN/);
      assert.throws(() => startBroker({ port: 5761, stateDir, token: '   ', ownerToken }), /BROKER_API_TOKEN/);
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken, ownerToken: '   ' }), /BROKER_OWNER_TOKEN/);
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken, ownerToken, petToken: '   ' }), /BROKER_PET_TOKEN/);
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken, ownerToken: workerToken }));
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken, ownerToken, petToken: ownerToken }));
      assert.throws(() => startBroker({ port: 5761, stateDir, token: workerToken, ownerToken, petToken: workerToken }));

      const broker = await startBroker({ port: 5761, stateDir, token: workerToken, ownerToken, petToken });
      try {
        // Missing/unknown token -> 401
        assert.equal((await httpReq(5761, 'GET', '/health')).statusCode, 401);
        assert.equal((await httpReq(5761, 'GET', '/health', { authorization: 'Bearer invalid-tok' })).statusCode, 401);

        // Read-only routes: Owner, Worker, and Pet all allowed (200)
        for (const a of [ownerAuth, workerAuth, petAuth]) {
          assert.equal((await httpReq(5761, 'GET', '/health', a)).statusCode, 200);
          assert.equal((await httpReq(5761, 'GET', '/tasks', a)).statusCode, 200);
        }

        // Owner-only POST /tasks: Worker and Pet rejected with 403; Owner succeeds (201)
        assert.equal((await httpReq(5761, 'POST', '/tasks', workerAuth, { idempotencyKey: 'ef1-w', summary: 'no' })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/tasks', petAuth, { idempotencyKey: 'ef1-p', summary: 'no' })).statusCode, 403);
        const c1 = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef1-1', summary: 'ef1 task' });
        assert.equal(c1.statusCode, 201);
        const t1 = c1.json.task.id;

        const cAbort = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef1-abort', summary: 'abort' });
        assert.equal(cAbort.statusCode, 201);
        const tAbort = cAbort.json.task.id;

        // Pet can read GET /tasks/:id (200)
        assert.equal((await httpReq(5761, 'GET', `/tasks/${t1}`, petAuth)).statusCode, 200);

        // Owner-only /pause, /approve, /abort: Worker & Pet rejected with 403
        assert.equal((await httpReq(5761, 'POST', '/pause', workerAuth, { paused: true })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/pause', petAuth, { paused: true })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: true })).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: false })).statusCode, 200);

        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/approve`, workerAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/approve`, petAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/approve`, ownerAuth, {})).statusCode, 200);

        assert.equal((await httpReq(5761, 'POST', `/tasks/${tAbort}/abort`, workerAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tAbort}/abort`, petAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tAbort}/abort`, ownerAuth, {})).statusCode, 200);

        // Pet strictly read-only on GET /tasks/next and Worker POST routes (403)
        assert.equal((await httpReq(5761, 'GET', '/tasks/next', petAuth)).statusCode, 403);
        const pull = await httpReq(5761, 'GET', '/tasks/next', workerAuth);
        assert.equal(pull.statusCode, 200);
        assert.equal(pull.json.task.id, t1);

        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/heartbeat`, petAuth, { executionGen: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/heartbeat`, workerAuth, { executionGen: 1 })).statusCode, 200);

        // Owner-only /cancel: Worker & Pet rejected with 403; Owner succeeds (200)
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel`, workerAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel`, petAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel`, ownerAuth, {})).statusCode, 200);

        // Worker cancel-ack & cancel-confirm (fail-closed 409); Pet gets 403
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel-ack`, petAuth, { executionGen: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel-ack`, workerAuth, { executionGen: 1 })).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel-confirm`, petAuth, { executionGen: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/cancel-confirm`, workerAuth, { executionGen: 1 })).statusCode, 409);

        // Input hardening: malformed URI encoding -> 400
        assert.equal((await httpReq(5761, 'GET', '/tasks/%ZZ', ownerAuth)).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', '/tasks/%E0%A4%A/approve', ownerAuth, {})).statusCode, 400);

        // Input hardening: non-object JSON bodies -> 400
        for (const badJson of ['null', '123', '"str"', 'true', '[]']) {
          assert.equal((await httpReq(5761, 'POST', '/tasks', ownerAuth, badJson)).statusCode, 400);
          assert.equal((await httpReq(5761, 'POST', '/pause', ownerAuth, badJson)).statusCode, 400);
        }

        // Zero token exposure on disk
        const tasksText = fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8');
        const logText = fs.readFileSync(path.join(stateDir, 'logs', 'broker.log'), 'utf8');
        for (const secret of [workerToken, ownerToken, petToken]) {
          assert.equal(tasksText.includes(secret), false);
          assert.equal(logText.includes(secret), false);
        }

        results['EF-1'] = 'PASS (Owner/Worker/Pet RBAC 403 boundaries, 401 invalid, 400 malformed URI & non-object JSON, zero token exposure)';
      } finally {
        await broker.close();
      }
    }

    // EF-2: v2 envelope migration, Event Store, Owner attention, prefix-only pruning, 512 KB sub-cap, fail-closed recovery
    {
      // 2a. Legacy v1 -> v2 migration with RUNNING task reconciliation
      const v1Dir = path.join(baseTmp, 'ef2-v1');
      fs.mkdirSync(v1Dir, { recursive: true });
      fs.writeFileSync(path.join(v1Dir, 'tasks.json'), JSON.stringify({
        paused: false,
        tasks: [
          {
            id: 'tsk-legacy1',
            idempotencyKey: 'leg-1',
            requestId: 'req-leg-1',
            state: 'RUNNING',
            executionGen: 1,
            leaseExpiresAt: Date.now() + 60000,
            cancelAckAt: null,
            summary: 'legacy running',
            resultSummary: null,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      }, null, 2));

      const workerToken = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const ownerAuth = { authorization: `Bearer ${ownerToken}` };
      const bMig = await startBroker({ port: 5761, stateDir: v1Dir, token: workerToken, ownerToken });
      try {
        const snap = bMig.store.getEventFoundationSnapshot();
        assert.equal(snap.schemaVersion, 2);
        assert.equal(snap.lastCommittedSeq, 1);
        assert.equal(snap.oldestAvailableSeq, 1);
        assert.equal(snap.events.length, 1);
        assert.equal(snap.events[0].eventType, 'task.interrupted');
        assert.equal(snap.events[0].taskId, 'tsk-legacy1');
        assert.equal(snap.events[0].executionGen, 1);
        assert.equal(snap.events[0].attentionRel.role, 'opening');
        assert.equal(snap.ownerAttention.length, 1);
        assert.equal(snap.ownerAttention[0].resolvedAt, null);
        const migratedDisk = JSON.parse(fs.readFileSync(path.join(v1Dir, 'tasks.json'), 'utf8'));
        assert.equal(migratedDisk.schemaVersion, 2);
      } finally {
        await bMig.close();
      }

      // 2b. Event schema, monotonic seq across restarts, (taskId, executionGen) attention isolation, non_task events
      const ef2Dir = path.join(baseTmp, 'ef2-main');
      const b1 = await startBroker({ port: 5761, stateDir: ef2Dir, token: workerToken, ownerToken, leaseMs: 60 });
      try {
        const c1 = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef2-1', requestId: 'r-ef2-1', summary: 'ef2' });
        const t1 = c1.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${t1}/approve`, ownerAuth, {});
        await httpReq(5761, 'GET', '/tasks/next', ownerAuth); // gen=1 RUNNING
        await new Promise((r) => setTimeout(r, 85)); // lease expires -> INTERRUPTED (gen=1)
        await httpReq(5761, 'GET', `/tasks/${t1}`, ownerAuth); // triggers expireStaleLeases -> INTERRUPTED event
        await httpReq(5761, 'POST', `/tasks/${t1}/approve`, ownerAuth, {}); // resolves gen=1 INTERRUPTED
        await httpReq(5761, 'GET', '/tasks/next', ownerAuth); // gen=2 RUNNING
        await httpReq(5761, 'POST', `/tasks/${t1}/result`, ownerAuth, { executionGen: 2, summary: 'done' }); // COMPLETED
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: true }); // non_task broker.paused

        const snap1 = b1.store.getEventFoundationSnapshot();
        assert.equal(snap1.lastCommittedSeq, 8);
        assert.equal(snap1.events.length, 8);
        for (let i = 0; i < snap1.events.length; i++) {
          const e = snap1.events[i];
          assert.equal(e.seq, i + 1);
          assert.match(e.eventId, new RegExp(`^evt-${e.seq}-[0-9a-f]{8}$`));
          assert.equal(e.schemaVersion, 1);
          assert.ok(Buffer.byteLength(JSON.stringify(e.payload), 'utf8') <= 512);
        }
        const pauseEvt = snap1.events[7];
        assert.equal(pauseEvt.eventKind, 'non_task');
        assert.equal(pauseEvt.taskId, null);
        assert.equal(pauseEvt.executionGen, null);
        assert.equal(pauseEvt.objectId, 'broker');
        assert.equal(pauseEvt.attentionRel.role, 'none');
      } finally {
        await b1.close();
      }

      // Restart preserves monotonic lastCommittedSeq (never resets or reuses seq)
      const b2 = await startBroker({ port: 5761, stateDir: ef2Dir, token: workerToken, ownerToken });
      try {
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: false });
        const snap2 = b2.store.getEventFoundationSnapshot();
        assert.equal(snap2.lastCommittedSeq, 9);
        assert.equal(snap2.events[8].seq, 9);
      } finally {
        await b2.close();
      }

      // 2c. Prefix-only pruning, Owner-attention pinning, and 512 KB Event Foundation sub-cap (429 fail-closed)
      const pruneDir = path.join(baseTmp, 'ef2-prune');
      const store = createStore(pruneDir);
      store.registerConsumer('orch', 0);
      // Create 502 non_task ordinary events (via setPaused) and ACK them -> prefix-pruned to MAX_EVENTS=500, contiguous seq 3..502
      for (let i = 0; i < 502; i++) {
        const prev = i;
        store.setPaused(i % 2 === 0);
        store.ackConsumer('orch', prev + 1, prev);
      }
      store.setPaused(true); // seq 503 triggers prune -> 4..503
      let pSnap = store.getEventFoundationSnapshot();
      assert.equal(pSnap.lastCommittedSeq, 503);
      assert.equal(pSnap.oldestAvailableSeq, 4);
      assert.equal(pSnap.events.length, 500);
      assert.equal(pSnap.events[0].seq, 4);
      assert.equal(pSnap.events[499].seq, 503);

      // Now open an unresolved Owner-attention event (AWAITING_APPROVAL) and push >500 ordinary events behind it:
      // Prefix-only pruning MUST stop when that unresolved opening event reaches events[0], then fail closed (429) on 512 KB cap!
      const pinnedDir = path.join(baseTmp, 'ef2-pin');
      const pinStore = createStore(pinnedDir);
      const pinnedTask = pinStore.createTask({ idempotencyKey: 'pin-1', summary: 'pinned-owner-attention' });
      assert.equal(pinnedTask.state, 'AWAITING_APPROVAL');
      let hit429 = false;
      for (let i = 0; i < 1200; i++) {
        try {
          pinStore.setPaused(i % 2 === 0);
        } catch (err) {
          assert.equal(err.statusCode, 429);
          hit429 = true;
          break;
        }
      }
      assert.equal(hit429, true, 'Expected 429 fail-closed when unresolved Owner-attention blocks prefix pruning under 512 KB cap');
      const pinSnap = pinStore.getEventFoundationSnapshot();
      assert.equal(pinSnap.oldestAvailableSeq, 1);
      assert.equal(pinSnap.events[0].taskId, pinnedTask.id);
      assert.equal(pinSnap.events[0].attentionRel.role, 'opening');
      assert.ok(pinSnap.eventFoundationBytes <= pinStore.MAX_EVENT_FOUNDATION_BYTES);
      assert.ok(pinStore.getStateBytes() <= pinStore.MAX_STATE_BYTES);
      assert.deepEqual(fs.readdirSync(pinnedDir).filter((f) => f.endsWith('.tmp')), []);

      // 2d. Corrupt or missing authoritative storage fails closed on startup
      const corruptDir = path.join(baseTmp, 'ef2-corrupt');
      fs.mkdirSync(corruptDir, { recursive: true });
      fs.writeFileSync(path.join(corruptDir, 'tasks.json'), '{bad json');
      assert.throws(() => createStore(corruptDir));

      const gapDir = path.join(baseTmp, 'ef2-gap');
      fs.mkdirSync(gapDir, { recursive: true });
      fs.writeFileSync(path.join(gapDir, 'tasks.json'), JSON.stringify({
        schemaVersion: 2,
        paused: false,
        lastCommittedSeq: 3,
        oldestAvailableSeq: 1,
        tasks: [],
        events: [
          { schemaVersion: 1, seq: 1, eventId: 'evt-1-aaaaaaaa', eventKind: 'non_task', eventType: 'broker.paused', taskId: null, executionGen: null, objectId: 'broker', timestamp: '2026-12-04T00:00:00.000Z', attentionRel: { role: 'none', attentionId: null }, payload: { paused: true } },
          { schemaVersion: 1, seq: 3, eventId: 'evt-3-bbbbbbbb', eventKind: 'non_task', eventType: 'broker.resumed', taskId: null, executionGen: null, objectId: 'broker', timestamp: '2026-12-04T00:00:01.000Z', attentionRel: { role: 'none', attentionId: null }, payload: { paused: false } },
        ],
        ownerAttention: [],
      }));
      assert.throws(() => createStore(gapDir), /internal sequence gap/);

      const orphanTmpDir = path.join(baseTmp, 'ef2-orphantmp');
      fs.mkdirSync(orphanTmpDir, { recursive: true });
      fs.writeFileSync(path.join(orphanTmpDir, '.tasks.1234.abcd1234.tmp'), '{}');
      assert.throws(() => createStore(orphanTmpDir), /Missing authoritative tasks\.json/);

      results['EF-2'] = `PASS (v1->v2 migration, schema/seq, (taskId,gen) attention, prefix-prune seq=${pSnap.oldestAvailableSeq}..${pSnap.lastCommittedSeq}, 512KB cap 429 fail-closed, corrupt/missing fail-closed)`;
    }

    // EF-2.1: Event schema conformance & negative validation tests + atomic resolved-attention pruning
    {
      const baseValidTaskEvent = {
        schemaVersion: 1,
        seq: 1,
        eventId: 'evt-1-abcd1234',
        eventKind: 'task',
        eventType: 'task.created',
        taskId: 'tsk-1',
        executionGen: 0,
        objectId: null,
        timestamp: '2026-12-04T00:00:00.000Z',
        attentionRel: { role: 'opening', attentionId: 'att-1-abcd1234' },
        payload: { state: 'AWAITING_APPROVAL' },
      };
      validateEvent(baseValidTaskEvent);

      // Missing required fields
      for (const field of ['schemaVersion', 'seq', 'eventId', 'eventKind', 'eventType', 'timestamp', 'attentionRel', 'payload']) {
        const clone = { ...baseValidTaskEvent };
        delete clone[field];
        assert.throws(() => validateEvent(clone), `Expected missing ${field} to throw`);
      }

      // Malformed attentionRel
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, attentionRel: [] }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, attentionRel: { role: 'bogus', attentionId: 'att-1' } }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, attentionRel: { role: 'opening', attentionId: null } }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, attentionRel: { role: 'none', attentionId: 'att-1' } }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, attentionRel: { role: 'none', attentionId: null, extra: 1 } }));

      // Invalid eventKind & mixed conditional fields
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, eventKind: 'unknown' }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, taskId: null }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, executionGen: -1 }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, objectId: 'broker' }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, eventKind: 'non_task', taskId: 'tsk-1', executionGen: null, objectId: 'broker' }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, eventKind: 'non_task', taskId: null, executionGen: 0, objectId: 'broker' }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, eventKind: 'non_task', taskId: null, executionGen: null, objectId: '' }));
      assert.throws(() => validateEvent({ ...baseValidTaskEvent, payload: { big: 'x'.repeat(600) } }));

      // Invalid ownerAttention cross-references fail closed on startup
      const badAttDir = path.join(baseTmp, 'ef21-bad-att');
      fs.mkdirSync(badAttDir, { recursive: true });
      fs.writeFileSync(path.join(badAttDir, 'tasks.json'), JSON.stringify({
        schemaVersion: 2,
        paused: false,
        lastCommittedSeq: 1,
        oldestAvailableSeq: 1,
        tasks: [],
        events: [baseValidTaskEvent],
        ownerAttention: [], // missing matching ownerAttention for opening event
      }));
      assert.throws(() => createStore(badAttDir), /missing matching ownerAttention/);

      // Resolved attention + its opening event are pruned atomically together
      const atomicPruneDir = path.join(baseTmp, 'ef21-atomic-prune');
      const apStore = createStore(atomicPruneDir);
      apStore.registerConsumer('orch', 0);
      const t = apStore.createTask({ idempotencyKey: 'ap-1', summary: 'atomic prune' }); // seq 1: opening att
      apStore.approveTask(t.id); // seq 2: resolves att from seq 1
      apStore.ackConsumer('orch', 1, 0);
      apStore.ackConsumer('orch', 2, 1);
      assert.equal(apStore.getEventFoundationSnapshot().ownerAttention.length, 1);
      for (let i = 0; i < 499; i++) {
        apStore.setPaused(i % 2 === 0); // pushes total events to 501
        apStore.ackConsumer('orch', i + 3, i + 2);
      }
      apStore.setPaused(true); // seq 502 triggers prune -> seq 1 + its resolved attention pruned atomically
      const apSnap = apStore.getEventFoundationSnapshot();
      assert.equal(apSnap.oldestAvailableSeq, 3);
      assert.equal(apSnap.events[0].seq, 3);
      assert.equal(apSnap.ownerAttention.length, 0, 'Resolved ownerAttention must be pruned atomically with its opening event');

      results['EF-2.1'] = 'PASS (canonical schema, negative attentionRel/mixed-variant validation, ownerAttention ref integrity, atomic resolved-attention pruning)';
    }

    // EF-3: Independent consumers, contiguous ACK, snapshot resync, consumer-aware pruning, Owner-only ack-failure
    {
      const ef3Dir = path.join(baseTmp, 'ef3-main');
      const workerToken = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const petToken = crypto.randomBytes(32).toString('hex');
      const ownerAuth = { authorization: `Bearer ${ownerToken}` };
      const workerAuth = { authorization: `Bearer ${workerToken}` };
      const petAuth = { authorization: `Bearer ${petToken}` };

      const broker = await startBroker({ port: 5761, stateDir: ef3Dir, token: workerToken, ownerToken, petToken });
      try {
        // Generate 5 events via pause/unpause & task lifecycle
        const c1 = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef3-1', summary: 'ef3' });
        const t1 = c1.json.task.id; // seq 1: task.created
        await httpReq(5761, 'POST', `/tasks/${t1}/approve`, ownerAuth, {}); // seq 2: task.approved
        await httpReq(5761, 'GET', '/tasks/next', workerAuth); // seq 3: task.started (gen=1)
        await httpReq(5761, 'POST', `/tasks/${t1}/result`, workerAuth, { executionGen: 1, summary: 'ok' }); // seq 4: task.completed
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: true }); // seq 5: broker.paused

        // Invalid GET /events params -> 400
        assert.equal((await httpReq(5761, 'GET', '/events?sinceSeq=abc', petAuth)).statusCode, 400);
        assert.equal((await httpReq(5761, 'GET', '/events?limit=0', petAuth)).statusCode, 400);

        // Pet retrieves events from sinceSeq=0 and sinceSeq=3 (at-least-once replay)
        const evAll = await httpReq(5761, 'GET', '/events?sinceSeq=0', petAuth);
        assert.equal(evAll.statusCode, 200);
        assert.equal(evAll.json.resyncRequired, false);
        assert.equal(evAll.json.events.length, 5);
        const evTail = await httpReq(5761, 'GET', '/events?sinceSeq=3', petAuth);
        assert.equal(evTail.json.events.length, 2);
        assert.equal(evTail.json.events[0].seq, 4);

        // Cross-role consumer cursor isolation: pet->pet, worker->orch, owner->owner only
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/ack', petAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/worker/ack', petAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/owner/ack', petAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/resync', petAuth, { snapshotSeq: 5 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', workerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/resync', workerAuth, { snapshotSeq: 5 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/owner/ack', workerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/worker/ack', workerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', ownerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/resync', ownerAuth, { snapshotSeq: 5 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/ack', ownerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/worker/ack', ownerAuth, { ackSeq: 1 })).statusCode, 403);
        assert.deepEqual(broker.store.getConsumers(), {});

        // Contiguous ACK progression, duplicate ACK, and invalid/future/skipped ACK rejection
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: -1 })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 99 })).statusCode, 409); // future
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 3 })).statusCode, 409); // skipped without expectedPrevSeq

        const ack1 = await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 1 });
        assert.equal(ack1.statusCode, 200);
        assert.equal(ack1.json.duplicate, false);
        assert.equal(ack1.json.consumer.lastAckedSeq, 1);

        // Duplicate ACK -> idempotent 200
        const ack1Dup = await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 1 });
        assert.equal(ack1Dup.statusCode, 200);
        assert.equal(ack1Dup.json.duplicate, true);

        // Skipped expectedPrevSeq -> 409, and skipping sequence even with valid expectedPrevSeq -> 409
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 4, expectedPrevSeq: 0 })).statusCode, 409);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 3, expectedPrevSeq: 1 })).statusCode, 409);
        // Strict sequential ACK 1 -> 2 -> 3 succeeds
        const ack2 = await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 2, expectedPrevSeq: 1 });
        assert.equal(ack2.statusCode, 200);
        assert.equal(ack2.json.consumer.lastAckedSeq, 2);
        const ack3 = await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 3, expectedPrevSeq: 2 });
        assert.equal(ack3.statusCode, 200);
        assert.equal(ack3.json.consumer.lastAckedSeq, 3);

        // ACK never deletes events directly
        assert.equal(broker.store.getEventFoundationSnapshot().events.length, 5);

        // Independent orchestration consumer ('orch' via workerAuth) and 'owner' consumer advance sequentially without affecting 'pet' (still at 3)
        for (let s = 1; s <= 5; s++) {
          const r = await httpReq(5761, 'POST', '/consumers/orch/ack', workerAuth, { ackSeq: s, expectedPrevSeq: s - 1 });
          assert.equal(r.statusCode, 200);
        }
        assert.equal((await httpReq(5761, 'POST', '/consumers/owner/ack', ownerAuth, { ackSeq: 1, expectedPrevSeq: 0 })).statusCode, 200);
        // Verify cross-role attempts after cursors exist still return 403 and leave all cursors unchanged (orch remains orch, not worker)
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', workerAuth, { ackSeq: 4, expectedPrevSeq: 3 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', ownerAuth, { ackSeq: 4, expectedPrevSeq: 3 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/ack', ownerAuth, { ackSeq: 6, expectedPrevSeq: 5 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/worker/ack', workerAuth, { ackSeq: 1, expectedPrevSeq: 0 })).statusCode, 403);
        assert.equal(broker.store.getConsumers().pet.lastAckedSeq, 3);
        assert.equal(broker.store.getConsumers().orch.lastAckedSeq, 5);
        assert.equal(broker.store.getConsumers().owner.lastAckedSeq, 1);
        assert.equal(broker.store.getConsumers().worker, undefined);

        // Owner-only POST /tasks/:id/ack-failure
        const cFail = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef3-fail', summary: 'will fail' });
        const tFail = cFail.json.task.id;
        await httpReq(5761, 'POST', `/tasks/${tFail}/abort`, ownerAuth, { targetState: 'FAILED' }); // FAILED at gen=0

        // Worker, Pet, non-FAILED task, unknown task, and stale executionGen all rejected
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tFail}/ack-failure`, workerAuth, { executionGen: 0 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tFail}/ack-failure`, petAuth, { executionGen: 0 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1}/ack-failure`, ownerAuth, { executionGen: 1 })).statusCode, 409); // COMPLETED
        assert.equal((await httpReq(5761, 'POST', '/tasks/tsk-missing/ack-failure', ownerAuth, { executionGen: 0 })).statusCode, 404);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tFail}/ack-failure`, ownerAuth, { executionGen: 1 })).statusCode, 409); // stale/wrong gen

        // Owner ack-failure with exact (taskId, executionGen=0) succeeds and is idempotent
        const ackFailOk = await httpReq(5761, 'POST', `/tasks/${tFail}/ack-failure`, ownerAuth, { executionGen: 0, reason: 'reviewed' });
        assert.equal(ackFailOk.statusCode, 200);
        assert.equal(ackFailOk.json.duplicate, false);
        assert.equal(ackFailOk.json.audit.ownerActorId, 'owner');
        assert.equal(ackFailOk.json.audit.executionGen, 0);
        const ackFailDup = await httpReq(5761, 'POST', `/tasks/${tFail}/ack-failure`, ownerAuth, { executionGen: 0 });
        assert.equal(ackFailDup.statusCode, 200);
        assert.equal(ackFailDup.json.duplicate, true);
      } finally {
        await broker.close();
      }

      // Restart preserves consumers.json cursors (pet=3, orch=5, owner=1)
      const bRestart = await startBroker({ port: 5761, stateDir: ef3Dir, token: workerToken, ownerToken, petToken });
      try {
        assert.equal(bRestart.store.getConsumers().pet.lastAckedSeq, 3);
        assert.equal(bRestart.store.getConsumers().orch.lastAckedSeq, 5);
        assert.equal(bRestart.store.getConsumers().owner.lastAckedSeq, 1);
      } finally {
        await bRestart.close();
      }

      // Consumer-aware pruning + CURSOR_EXPIRED + Snapshot Resync
      const pruneConsDir = path.join(baseTmp, 'ef3-prune');
      const pcStore = createStore(pruneConsDir);
      pcStore.registerConsumer('pet', 0);
      pcStore.registerConsumer('orch', 0);
      for (let i = 0; i < 510; i++) pcStore.setPaused(i % 2 === 0);
      // Both consumers at 0 -> all 510 events pinned until they ACK (oldestAvailableSeq stays 1)
      let pcSnap = pcStore.getEventFoundationSnapshot();
      assert.equal(pcSnap.oldestAvailableSeq, 1);
      assert.equal(pcSnap.events.length, 510);

      // Advance 'orch' sequentially to 510 while 'pet' advances sequentially to 2 -> events 1..2 pruned, 3..510 still pinned by 'pet'!
      for (let s = 1; s <= 510; s++) pcStore.ackConsumer('orch', s, s - 1);
      pcStore.ackConsumer('pet', 1, 0);
      pcStore.ackConsumer('pet', 2, 1);
      pcStore.setPaused(false); // seq 511 triggers prune of 1..2 only
      pcSnap = pcStore.getEventFoundationSnapshot();
      assert.equal(pcSnap.oldestAvailableSeq, 3);

      // Resync without an issued snapshot (or with arbitrary retained seq 250) must fail
      assert.throws(() => pcStore.resyncConsumer('pet', 511), /INVALID_RESYNC_SEQ/);
      assert.throws(() => pcStore.resyncConsumer('pet', 250), /INVALID_RESYNC_SEQ/);

      // Lagging reader with sinceSeq=0 gets CURSOR_EXPIRED + current task-state snapshot (never historical events)
      const expiredRes = pcStore.getEvents(0, 100);
      assert.equal(expiredRes.resyncRequired, true);
      assert.equal(expiredRes.reason, 'CURSOR_EXPIRED');
      assert.equal(expiredRes.snapshot.snapshotSeq, 511);
      assert.equal(Array.isArray(expiredRes.snapshot.tasks), true);
      assert.equal(expiredRes.events, undefined);

      // Resync validation: reject forward jump / stale / arbitrary retained seq / rewind; accept exact issued snapshotSeq
      assert.throws(() => pcStore.resyncConsumer('pet', 999), /INVALID_RESYNC_SEQ/);
      assert.throws(() => pcStore.resyncConsumer('pet', 1), /RESYNC_REWIND_FORBIDDEN/);
      assert.throws(() => pcStore.resyncConsumer('pet', 250), /INVALID_RESYNC_SEQ/);
      assert.throws(() => pcStore.resyncConsumer('pet', 510), /INVALID_RESYNC_SEQ/);
      const resyncOk = pcStore.resyncConsumer('pet', expiredRes.snapshot.snapshotSeq);
      assert.equal(resyncOk.consumer.lastAckedSeq, 511);
      assert.throws(() => pcStore.resyncConsumer('pet', 100), /RESYNC_REWIND_FORBIDDEN/);

      // Corrupt consumers.json fails closed on startup
      const badConsDir = path.join(baseTmp, 'ef3-bad-cons');
      createStore(badConsDir);
      fs.writeFileSync(path.join(badConsDir, 'consumers.json'), '{bad json');
      assert.throws(() => createStore(badConsDir));

      results['EF-3'] = 'PASS (independent consumers, Pet 403 isolation, contiguous ACK, CURSOR_EXPIRED + snapshot resync, consumer-aware pruning, Owner-only ack-failure, restart/corrupt fail-closed)';
    }

    // EF-3.4: Positive & negative HTTP route coverage for role-bound consumer snapshot resync
    {
      const ef34Dir = path.join(baseTmp, 'ef34-resync');
      const workerToken = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const petToken = crypto.randomBytes(32).toString('hex');
      const ownerAuth = { authorization: `Bearer ${ownerToken}` };
      const workerAuth = { authorization: `Bearer ${workerToken}` };
      const petAuth = { authorization: `Bearer ${petToken}` };

      const broker = await startBroker({ port: 5761, stateDir: ef34Dir, token: workerToken, ownerToken, petToken });
      try {
        // Generate 502 events with orch ACKing sequentially so prefix pruning advances oldestAvailableSeq to 3
        for (let i = 0; i < 502; i++) {
          const r = await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: i % 2 === 0 });
          assert.equal(r.statusCode, 200);
          assert.equal((await httpReq(5761, 'POST', '/consumers/orch/ack', workerAuth, { ackSeq: i + 1, expectedPrevSeq: i })).statusCode, 200);
        }
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: true }); // seq 503 triggers prune of 1..3

        // Obtain actually issued snapshot via GET /events?sinceSeq=0
        const evExpired = await httpReq(5761, 'GET', '/events?sinceSeq=0', petAuth);
        assert.equal(evExpired.statusCode, 200);
        assert.equal(evExpired.json.resyncRequired, true);
        assert.equal(evExpired.json.reason, 'CURSOR_EXPIRED');
        const snapSeq = evExpired.json.snapshot.snapshotSeq;
        assert.equal(snapSeq, 503);

        // Cross-role resync attempts must return 403 and leave pet/owner absent
        for (const [badPath, badAuth] of [
          ['/consumers/pet/resync', workerAuth],
          ['/consumers/owner/resync', workerAuth],
          ['/consumers/worker/resync', workerAuth],
          ['/consumers/orch/resync', petAuth],
          ['/consumers/owner/resync', petAuth],
          ['/consumers/worker/resync', petAuth],
          ['/consumers/pet/resync', ownerAuth],
          ['/consumers/orch/resync', ownerAuth],
          ['/consumers/worker/resync', ownerAuth],
        ]) {
          assert.equal((await httpReq(5761, 'POST', badPath, badAuth, { snapshotSeq: snapSeq })).statusCode, 403);
        }
        assert.equal(broker.store.getConsumers().pet, undefined);
        assert.equal(broker.store.getConsumers().owner, undefined);

        // Authorized HTTP resync for all 3 roles using exact issued snapshotSeq
        const orchResync = await httpReq(5761, 'POST', '/consumers/orch/resync', workerAuth, { snapshotSeq: snapSeq });
        assert.equal(orchResync.statusCode, 200);
        assert.equal(orchResync.json.duplicate, false);
        assert.equal(orchResync.json.consumer.consumerId, 'orch');
        assert.equal(orchResync.json.consumer.lastAckedSeq, snapSeq);

        const petResync = await httpReq(5761, 'POST', '/consumers/pet/resync', petAuth, { snapshotSeq: snapSeq });
        assert.equal(petResync.statusCode, 200);
        assert.equal(petResync.json.duplicate, false);
        assert.equal(petResync.json.consumer.consumerId, 'pet');
        assert.equal(petResync.json.consumer.lastAckedSeq, snapSeq);

        const ownerResync = await httpReq(5761, 'POST', '/consumers/owner/resync', ownerAuth, { snapshotSeq: snapSeq });
        assert.equal(ownerResync.statusCode, 200);
        assert.equal(ownerResync.json.duplicate, false);
        assert.equal(ownerResync.json.consumer.consumerId, 'owner');
        assert.equal(ownerResync.json.consumer.lastAckedSeq, snapSeq);

        // Duplicate resync remains idempotent (200, duplicate: true)
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/resync', workerAuth, { snapshotSeq: snapSeq })).json.duplicate, true);
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/resync', petAuth, { snapshotSeq: snapSeq })).json.duplicate, true);
        assert.equal((await httpReq(5761, 'POST', '/consumers/owner/resync', ownerAuth, { snapshotSeq: snapSeq })).json.duplicate, true);

        // Cross-role resync after cursors exist still returns 403 and leaves cursors unchanged; no 'worker' cursor created
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/resync', workerAuth, { snapshotSeq: snapSeq })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/resync', ownerAuth, { snapshotSeq: snapSeq })).statusCode, 403);
        const finalConsumers = broker.store.getConsumers();
        assert.equal(finalConsumers.orch.lastAckedSeq, snapSeq);
        assert.equal(finalConsumers.pet.lastAckedSeq, snapSeq);
        assert.equal(finalConsumers.owner.lastAckedSeq, snapSeq);
        assert.equal(finalConsumers.worker, undefined);

        results['EF-3.4'] = `PASS (HTTP role-bound resync 200 for orch/pet/owner at snapshotSeq=${snapSeq}, duplicate idempotent, cross-role 403, no worker cursor)`;
      } finally {
        await broker.close();
      }
    }

    // EF-4.1: Subscription lifecycle, immutable sub-<regSeq>-<16hex>, W1 retention watermark, secret redaction, recovery guard
    {
      const ef41Dir = path.join(baseTmp, 'ef41-subs');
      const workerToken = crypto.randomBytes(32).toString('hex');
      const ownerToken = crypto.randomBytes(32).toString('hex');
      const petToken = crypto.randomBytes(32).toString('hex');
      const ownerAuth = { authorization: `Bearer ${ownerToken}` };
      const workerAuth = { authorization: `Bearer ${workerToken}` };
      const petAuth = { authorization: `Bearer ${petToken}` };
      const subSecret1 = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
      const subSecret2 = `whsec_${crypto.randomBytes(24).toString('base64url')}`;

      const broker = await startBroker({ port: 5761, stateDir: ef41Dir, token: workerToken, ownerToken, petToken });
      try {
        // Role authorization: Worker & Pet rejected with 403 on all subscription routes
        assert.equal((await httpReq(5761, 'GET', '/subscriptions', workerAuth)).statusCode, 403);
        assert.equal((await httpReq(5761, 'GET', '/subscriptions', petAuth)).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/subscriptions', workerAuth, { consumerId: 'chatgpt-1', callbackUrl: 'https://example.com/cb', secret: subSecret1 })).statusCode, 403);
        assert.equal((await httpReq(5761, 'POST', '/subscriptions', petAuth, { consumerId: 'chatgpt-1', callbackUrl: 'https://example.com/cb', secret: subSecret1 })).statusCode, 403);

        // Input validation: http:// rejected, bad secret rejected
        assert.equal((await httpReq(5761, 'POST', '/subscriptions', ownerAuth, { consumerId: 'chatgpt-1', callbackUrl: 'http://example.com/cb', secret: subSecret1 })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', '/subscriptions', ownerAuth, { consumerId: 'chatgpt-1', callbackUrl: 'https://example.com/cb', secret: 'not-whsec' })).statusCode, 400);

        // Concurrent registrations: distinct consumers get monotonic regSeq 1 & 2; duplicate same-consumer rejected (409)
        const [regA, regB, regDup] = await Promise.all([
          httpReq(5761, 'POST', '/subscriptions', ownerAuth, { consumerId: 'chatgpt-1', callbackUrl: 'https://example.com/cb1', secret: subSecret1 }),
          httpReq(5761, 'POST', '/subscriptions', ownerAuth, { consumerId: 'chatgpt-2', callbackUrl: 'https://example.com/cb2', secret: subSecret2 }),
          httpReq(5761, 'POST', '/subscriptions', ownerAuth, { consumerId: 'chatgpt-1', callbackUrl: 'https://example.com/cb1b', secret: subSecret1 }),
        ]);
        assert.equal(regA.statusCode, 201);
        assert.equal(regB.statusCode, 201);
        assert.equal(regDup.statusCode, 409);

        const sub1 = regA.json.subscription;
        const sub2 = regB.json.subscription;
        assert.match(sub1.subscriptionId, /^sub-1-[0-9a-f]{16}$/);
        assert.match(sub2.subscriptionId, /^sub-2-[0-9a-f]{16}$/);
        assert.notEqual(sub1.subscriptionId, sub2.subscriptionId);
        assert.equal(sub1.state, 'ACTIVE');
        assert.equal(sub1.entitled, true);
        assert.equal(sub1.secret, undefined);
        assert.equal(sub1.hasSecret, true);

        // List & Get redact secrets
        const listRes = await httpReq(5761, 'GET', '/subscriptions', ownerAuth);
        assert.equal(listRes.statusCode, 200);
        assert.equal(listRes.json.subscriptions.length, 2);
        for (const s of listRes.json.subscriptions) assert.equal(s.secret, undefined);
        const getRes = await httpReq(5761, 'GET', `/subscriptions/${sub1.subscriptionId}`, ownerAuth);
        assert.equal(getRes.statusCode, 200);
        assert.equal(getRes.json.subscription.secret, undefined);

        // Lifecycle transitions: ACTIVE -> OFFLINE -> ACTIVE -> EXPIRATION_PENDING; invalid transitions -> 409
        assert.equal((await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, workerAuth, { targetState: 'OFFLINE' })).statusCode, 403);
        const toOff = await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, ownerAuth, { targetState: 'OFFLINE', reason: 'net_err' });
        assert.equal(toOff.statusCode, 200);
        assert.equal(toOff.json.subscription.state, 'OFFLINE');
        assert.equal(toOff.json.subscription.entitled, true);

        const toAct = await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, ownerAuth, { targetState: 'ACTIVE', reason: 'recovered' });
        assert.equal(toAct.statusCode, 200);
        assert.equal(toAct.json.subscription.state, 'ACTIVE');

        const toExpPend = await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, ownerAuth, { targetState: 'EXPIRATION_PENDING', reason: 'http_410' });
        assert.equal(toExpPend.statusCode, 200);
        assert.equal(toExpPend.json.subscription.state, 'EXPIRATION_PENDING');
        assert.equal(toExpPend.json.subscription.entitled, true);

        // EXPIRATION_PENDING cannot transition without EF-4.2 unpin workflow -> 409
        assert.equal((await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, ownerAuth, { targetState: 'EXPIRED' })).statusCode, 409);
        assert.equal((await httpReq(5761, 'POST', `/subscriptions/${sub1.subscriptionId}/transition`, ownerAuth, { targetState: 'ACTIVE' })).statusCode, 409);

        // W1 combined watermark & HTTP 2xx separation from consumer ACK and Owner Attention
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: true }); // seq 1
        const tRes = await httpReq(5761, 'POST', '/tasks', ownerAuth, { idempotencyKey: 'ef41-w1', summary: 'w1' }); // seq 2 (opens OwnerAttention)
        await httpReq(5761, 'POST', '/pause', ownerAuth, { paused: false }); // seq 3

        // Register Pet at baseline 0 and advance Pet to 2; sub2 is at 0 -> minWatermark = 0
        await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 1 });
        await httpReq(5761, 'POST', '/consumers/pet/ack', petAuth, { ackSeq: 2, expectedPrevSeq: 1 });
        assert.equal(broker.store.getMinEntitledWatermark(), 0);

        // Record HTTP 2xx delivery acceptance on sub2 up to seq 3:
        // Must advance ONLY sub2.lastDeliveredSeq (3), NEVER Pet's lastAckedSeq (still 2) or OwnerAttention (still unresolved)!
        broker.store.recordSubscriptionDelivery(sub2.subscriptionId, 1);
        broker.store.recordSubscriptionDelivery(sub2.subscriptionId, 2);
        broker.store.recordSubscriptionDelivery(sub2.subscriptionId, 3);
        assert.equal(broker.store.getConsumers().pet.lastAckedSeq, 2);
        assert.equal(broker.store.getSubscription(sub2.subscriptionId).lastDeliveredSeq, 3);
        assert.equal(broker.store.getEventFoundationSnapshot().ownerAttention[0].resolvedAt, null);
        // Now sub1 (EXPIRATION_PENDING at 0) still pins at 0!
        assert.equal(broker.store.getMinEntitledWatermark(), 0);

        // Zero secret leakage in tasks.json or broker.log
        const tasksText = fs.readFileSync(path.join(ef41Dir, 'tasks.json'), 'utf8');
        const logText = fs.readFileSync(path.join(ef41Dir, 'logs', 'broker.log'), 'utf8');
        assert.equal(tasksText.includes(subSecret1), false);
        assert.equal(logText.includes(subSecret1), false);
        assert.equal(tasksText.includes(subSecret2), false);
        assert.equal(logText.includes(subSecret2), false);
      } finally {
        await broker.close();
      }

      // .subscriptions.*.tmp cleanup on restart + registration guard (409 UNPIN_RECOVERY_IN_PROGRESS)
      fs.writeFileSync(path.join(ef41Dir, '.subscriptions.9999.abcd1234.tmp'), '{}');
      let failSub1Commit2 = true;
      const bRec = await startBroker({
        port: 5761,
        stateDir: ef41Dir,
        token: workerToken,
        ownerToken,
        petToken,
        persistHook: ({ tasksPath }) => {
          if (failSub1Commit2 && tasksPath) {
            failSub1Commit2 = false;
            throw new Error('simulated_commit2_failure_for_409_guard');
          }
        },
      });
      try {
        assert.deepEqual(fs.readdirSync(ef41Dir).filter((f) => f.endsWith('.tmp')), []);
        const sub1Rec = bRec.store.listSubscriptions().find((s) => s.consumerId === 'chatgpt-1');
        const failUnpin = await httpReq(5761, 'POST', `/subscriptions/${sub1Rec.subscriptionId}/unpin`, ownerAuth, { reason: 'guard_test' });
        assert.equal(failUnpin.statusCode, 500);
        const blockedReg = await httpReq(5761, 'POST', '/subscriptions', ownerAuth, {
          consumerId: 'chatgpt-1',
          callbackUrl: 'https://example.com/cb3',
          secret: subSecret1,
        });
        assert.equal(blockedReg.statusCode, 409);
        assert.match(blockedReg.json.error, /UNPIN_RECOVERY_IN_PROGRESS/);
      } finally {
        await bRec.close();
      }

      // W1 watermark excludes INACTIVE & EXPIRED subscriptions, and fails closed on corrupt/orphan subscriptions.json
      const w1Dir = path.join(baseTmp, 'ef41-w1-excl');
      const w1Store = createStore(w1Dir);
      const sActive = w1Store.registerSubscription({ consumerId: 'c-act', callbackUrl: 'https://example.com/a', secret: subSecret1 });
      w1Store.setPaused(true); // seq 1
      w1Store.recordSubscriptionDelivery(sActive.subscriptionId, 1);
      // Manually inject an EXPIRED subscription at lastDeliveredSeq=0 -> must NOT pin watermark below 1!
      const rawSub = JSON.parse(fs.readFileSync(path.join(w1Dir, 'subscriptions.json'), 'utf8'));
      rawSub.lastSubscriptionSeq += 1;
      const expId = `sub-${rawSub.lastSubscriptionSeq}-aaaaaaaaaaaaaaaa`;
      rawSub.subscriptions[expId] = {
        subscriptionId: expId,
        regSeq: rawSub.lastSubscriptionSeq,
        consumerId: 'c-exp',
        callbackUrl: 'https://example.com/e',
        secret: subSecret2,
        state: 'EXPIRED',
        entitled: false,
        baselineSeq: 0,
        lastDeliveredSeq: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(w1Dir, 'subscriptions.json'), JSON.stringify(rawSub, null, 2));
      const w1Reload = createStore(w1Dir);
      assert.equal(w1Reload.getMinEntitledWatermark(), 1);

      // Corrupt subscriptions.json fails closed
      fs.writeFileSync(path.join(w1Dir, 'subscriptions.json'), '{bad json');
      assert.throws(() => createStore(w1Dir));

      // Missing subscriptions.json while .subscriptions.*.tmp exists fails closed
      const orphanSubDir = path.join(baseTmp, 'ef41-orphan-sub');
      createStore(orphanSubDir);
      fs.writeFileSync(path.join(orphanSubDir, '.subscriptions.1234.abcd1234.tmp'), '{}');
      assert.throws(() => createStore(orphanSubDir), /Missing authoritative subscriptions\.json/);

      results['EF-4.1'] = 'PASS (subscriptions.json v1, immutable sub-<regSeq>-<16hex>, lifecycle transitions, W1 watermark, secret redaction, 409 UNPIN_RECOVERY_IN_PROGRESS, fail-closed recovery)';
    }

    // EF-4.1.1: Fail-closed empty-entitled-set retention & strict persisted subscription validation
    {
      const subSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;

      // 1. Zero entitled participants: >500 events cannot be pruned
      const emptyDir = path.join(baseTmp, 'ef411-empty');
      const emptyStore = createStore(emptyDir);
      for (let i = 0; i < 505; i++) emptyStore.setPaused(i % 2 === 0);
      let eSnap = emptyStore.getEventFoundationSnapshot();
      assert.equal(eSnap.oldestAvailableSeq, 1);
      assert.equal(eSnap.events.length, 505);

      // 2. Zero entitled participants: expired (>7d) events cannot be pruned
      const expDir = path.join(baseTmp, 'ef411-expired');
      fs.mkdirSync(expDir, { recursive: true });
      fs.writeFileSync(path.join(expDir, 'tasks.json'), JSON.stringify({
        schemaVersion: 2,
        paused: false,
        lastCommittedSeq: 1,
        oldestAvailableSeq: 1,
        tasks: [],
        events: [{
          schemaVersion: 1,
          seq: 1,
          eventId: 'evt-1-aaaaaaaa',
          eventKind: 'non_task',
          eventType: 'broker.paused',
          taskId: null,
          executionGen: null,
          objectId: 'broker',
          timestamp: '2020-01-01T00:00:00.000Z',
          attentionRel: { role: 'none', attentionId: null },
          payload: { paused: true },
        }],
        ownerAttention: [],
      }));
      const expStore = createStore(expDir);
      expStore.setPaused(false);
      assert.equal(expStore.getEventFoundationSnapshot().oldestAvailableSeq, 1);
      assert.equal(expStore.getEventFoundationSnapshot().events.length, 2);

      // 3. Zero entitled participants: quota pressure fails closed (429) without losing any event
      let hit429Empty = false;
      for (let i = 0; i < 1200; i++) {
        try {
          emptyStore.setPaused(i % 2 === 0);
        } catch (err) {
          assert.equal(err.statusCode, 429);
          hit429Empty = true;
          break;
        }
      }
      assert.equal(hit429Empty, true);
      assert.equal(emptyStore.getEventFoundationSnapshot().oldestAvailableSeq, 1);
      assert.ok(emptyStore.getEventFoundationSnapshot().events.length > 505);

      // 4. Valid entitled subscription pins events according to lastDeliveredSeq
      const pinSubDir = path.join(baseTmp, 'ef411-subpin');
      const psStore = createStore(pinSubDir);
      psStore.registerConsumer('orch', 0);
      const subRec = psStore.registerSubscription({ consumerId: 'chatgpt-pin', callbackUrl: 'https://example.com/p', secret: subSecret });
      for (let i = 0; i < 505; i++) {
        psStore.setPaused(i % 2 === 0);
        psStore.ackConsumer('orch', i + 1, i);
      }
      psStore.recordSubscriptionDelivery(subRec.subscriptionId, 1);
      psStore.recordSubscriptionDelivery(subRec.subscriptionId, 2);
      psStore.setPaused(true); // seq 506 -> prunes 1..2 only; 3..506 stay pinned by subRec at lastDeliveredSeq=2
      assert.equal(psStore.getEventFoundationSnapshot().oldestAvailableSeq, 3);

      // 5-8. Persisted subscription watermark & state/entitled/regSeq validation failures
      const makeSubState = (overrides = {}, lastSubscriptionSeq = 1) => ({
        schemaVersion: 1,
        lastSubscriptionSeq,
        subscriptions: {
          'sub-1-aaaaaaaaaaaaaaaa': {
            subscriptionId: 'sub-1-aaaaaaaaaaaaaaaa',
            regSeq: 1,
            consumerId: 'c-val',
            callbackUrl: 'https://example.com/v',
            secret: subSecret,
            state: 'ACTIVE',
            entitled: true,
            baselineSeq: 0,
            lastDeliveredSeq: 0,
            createdAt: '2026-12-04T00:00:00.000Z',
            updatedAt: '2026-12-04T00:00:00.000Z',
            ...overrides,
          },
        },
        tombstones: [],
        unpinTransactions: [],
      });

      const valDir = path.join(baseTmp, 'ef411-val');
      const vStore = createStore(valDir);
      vStore.setPaused(true); // lastCommittedSeq = 1

      // 5. lastDeliveredSeq > lastCommittedSeq -> fail closed
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ lastDeliveredSeq: 2 })));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);

      // 6. baselineSeq > lastCommittedSeq -> fail closed
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ baselineSeq: 2, lastDeliveredSeq: 2 })));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);

      // 7. Inconsistent state / entitled -> fail closed
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ state: 'ACTIVE', entitled: false })));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ state: 'EXPIRED', entitled: true })));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);

      // 8. Invalid regSeq or mismatch with subscriptionId -> fail closed
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ regSeq: 0 })));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ regSeq: 2 }, 2)));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);
      fs.writeFileSync(path.join(valDir, 'subscriptions.json'), JSON.stringify(makeSubState({ regSeq: 2 }, 1)));
      assert.throws(() => createStore(valDir), /Corrupt subscriptions\.json/);

      results['EF-4.1.1'] = 'PASS (empty-entitled fail-closed >500/expired/429, sub lastDeliveredSeq pin, strict loadSubscriptions validation)';
    }

    // EF-4.2: Unpin Transaction & Crash Recovery (all 11 scenarios + RBAC + collision + re-registration)
    {
      const ef42Dir = path.join(baseTmp, 'ef42');
      const s42Secret = 'whsec_ef42SecretKey_1234567890';
      const s42Secret2 = 'whsec_ef42SecretKey_abcdefghij';

      // Helper to set up a fresh store with an EXPIRATION_PENDING subscription + unrelated open task attention + pet/orch cursors
      function setupEf42Scenario(dirName, consumerId = 'chatgpt-42') {
        const dir = path.join(baseTmp, dirName);
        let hook = null;
        let txGen = null;
        const st = createStore(dir, {
          persistHook: (ctx) => { if (hook) hook(ctx); },
          txIdGenerator: () => (txGen ? txGen() : `utx-${crypto.randomBytes(8).toString('hex')}`),
        });
        st.registerConsumer('pet', 0);
        st.registerConsumer('orch', 0);
        const sub = st.registerSubscription({ consumerId, callbackUrl: 'https://example.com/ef42', secret: s42Secret });
        const task = st.createTask({ idempotencyKey: `t-${dirName}`, summary: 'unrelated open attention' });
        st.transitionSubscription(sub.subscriptionId, 'EXPIRATION_PENDING', 'http_410');
        return {
          dir,
          store: st,
          sub,
          task,
          setHook: (fn) => { hook = fn; },
          setTxGen: (fn) => { txGen = fn; },
        };
      }

      function assertEf42Finalized(dir, subId, consumerId, txId, expectedFinalState = 'EXPIRED') {
        const subJson = JSON.parse(fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8'));
        const tasksJson = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
        const consJson = JSON.parse(fs.readFileSync(path.join(dir, 'consumers.json'), 'utf8'));
        assert.equal(subJson.unpinTransactions.length, 0);
        assert.equal(subJson.subscriptions[subId].state, expectedFinalState);
        assert.equal(subJson.subscriptions[subId].entitled, false);
        assert.equal(subJson.subscriptions[subId].unpinTxId, txId);
        const tomb = subJson.tombstones.find((t) => t.subscriptionId === subId);
        assert.ok(tomb);
        assert.equal(tomb.transactionId, txId);
        assert.equal(tomb.finalState, expectedFinalState);
        assert.equal('secret' in tomb, false);

        const att = tasksJson.ownerAttention.find((a) => a.kind === 'event' && a.objectId === subId);
        assert.ok(att);
        assert.ok(att.resolvedAt !== null);
        assert.equal(att.resolutionTxId, txId);

        // Unrelated task attention must remain unresolved
        const taskAtt = tasksJson.ownerAttention.find((a) => a.kind === 'task');
        assert.ok(taskAtt);
        assert.equal(taskAtt.resolvedAt, null);
        assert.equal(taskAtt.resolutionTxId, null);

        // Exactly one subscription.unpinned event with correlationId === txId
        const unpinnedEvts = tasksJson.events.filter((e) => e.eventType === 'subscription.unpinned' && e.correlationId === txId);
        assert.equal(unpinnedEvts.length, 1);
        assert.equal(unpinnedEvts[0].objectId, subId);

        assert.equal(consJson[consumerId].lastUnpinTxId, txId);
        assert.equal(consJson[consumerId].entitled, false);
        assert.equal(consJson.pet.entitled, true);
        assert.equal(consJson.orch.entitled, true);
        assert.equal(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8').includes(s42Secret), false);
        assert.equal(fs.readFileSync(path.join(dir, 'consumers.json'), 'utf8').includes(s42Secret), false);
        assert.equal(JSON.stringify(subJson.tombstones).includes(s42Secret), false);
      }

      // Scenario 1: Crash before Commit 1 -> EXPIRATION_PENDING intact, safe retry
      {
        const sc = setupEf42Scenario('ef42-sc1');
        sc.setHook(() => { throw new Error('crash_before_commit1'); });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_before_commit1/);
        sc.setHook(null);
        const rec = createStore(sc.dir);
        assert.equal(rec.getSubscription(sc.sub.subscriptionId).state, 'EXPIRATION_PENDING');
        const res = rec.unpinSubscription(sc.sub.subscriptionId);
        assert.equal(res.ok, true);
        assert.equal(res.duplicate, false);
        assert.match(res.transactionId, /^utx-[0-9a-f]{16}$/);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', res.transactionId);
      }

      // Scenario 2: Crash during Commit 1 .tmp -> orphan .subscriptions.*.tmp unlinked, safe retry
      {
        const sc = setupEf42Scenario('ef42-sc2');
        let orphanTmpPath = null;
        sc.setHook(({ subscriptionsPath, tmp }) => {
          if (subscriptionsPath) {
            orphanTmpPath = tmp.replace(/\.tmp$/, '.orphan.tmp');
            fs.copyFileSync(tmp, path.join(sc.dir, '.subscriptions.8888.deadbeef.tmp'));
            throw new Error('crash_commit1_tmp');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_commit1_tmp/);
        sc.setHook(null);
        const rec = createStore(sc.dir);
        assert.deepEqual(fs.readdirSync(sc.dir).filter((f) => f.endsWith('.tmp')), []);
        assert.equal(rec.getSubscription(sc.sub.subscriptionId).state, 'EXPIRATION_PENDING');
        const res = rec.unpinSubscription(sc.sub.subscriptionId);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', res.transactionId);
      }

      // Scenario 3: Crash after Commit 1 (TOMBSTONE_COMMITTED) -> startup recovers Commit 2, Commit 3, finalize
      {
        const sc = setupEf42Scenario('ef42-sc3');
        let subsCommits = 0;
        sc.setHook(({ subscriptionsPath, tasksPath }) => {
          if (subscriptionsPath) subsCommits++;
          if (tasksPath && subsCommits === 1) throw new Error('crash_after_commit1');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_after_commit1/);
        const mid = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        assert.equal(mid.unpinTransactions.length, 1);
        assert.equal(mid.unpinTransactions[0].txState, 'TOMBSTONE_COMMITTED');
        const txId = mid.unpinTransactions[0].transactionId;
        // Registration blocked while active tx
        assert.throws(() => sc.store.registerSubscription({ consumerId: 'chatgpt-42', callbackUrl: 'https://example.com/n', secret: s42Secret2 }), /UNPIN_RECOVERY_IN_PROGRESS/);

        sc.setHook(null);
        const rec = createStore(sc.dir);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
        // Repeated restart idempotency: seq & events unchanged
        const seqAfter1 = rec.getEventFoundationSnapshot().lastCommittedSeq;
        const rec2 = createStore(sc.dir);
        assert.equal(rec2.getEventFoundationSnapshot().lastCommittedSeq, seqAfter1);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 4: Crash during Commit 2 .tmp -> .tasks.*.tmp unlinked, startup recovers Commit 2, Commit 3, finalize
      {
        const sc = setupEf42Scenario('ef42-sc4');
        sc.setHook(({ tasksPath }) => {
          if (tasksPath) {
            fs.writeFileSync(path.join(sc.dir, '.tasks.7777.cafe1234.tmp'), '{}');
            throw new Error('crash_commit2_tmp');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_commit2_tmp/);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        sc.setHook(null);
        createStore(sc.dir);
        assert.deepEqual(fs.readdirSync(sc.dir).filter((f) => f.endsWith('.tmp')), []);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 5: Crash after Commit 2 (tasks.json committed) before journal advance -> idempotent Commit 2 skips seq/event
      {
        const sc = setupEf42Scenario('ef42-sc5');
        let sawTasks = false;
        sc.setHook(({ tasksPath, subscriptionsPath }) => {
          if (tasksPath) sawTasks = true;
          if (subscriptionsPath && sawTasks) throw new Error('crash_before_journal_attention_resolved');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_before_journal_attention_resolved/);
        const midSub = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        assert.equal(midSub.unpinTransactions[0].txState, 'TOMBSTONE_COMMITTED');
        const txId = midSub.unpinTransactions[0].transactionId;
        const seqAfterCommit2 = JSON.parse(fs.readFileSync(path.join(sc.dir, 'tasks.json'), 'utf8')).lastCommittedSeq;

        sc.setHook(null);
        const rec = createStore(sc.dir);
        assert.equal(rec.getEventFoundationSnapshot().lastCommittedSeq, seqAfterCommit2, 'Idempotent Commit 2 must not increment seq on replay');
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 6: Crash after ATTENTION_RESOLVED -> startup runs Commit 3 and finalizes
      {
        const sc = setupEf42Scenario('ef42-sc6');
        sc.setHook(({ consumersPath }) => {
          if (consumersPath) throw new Error('crash_after_attention_resolved');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_after_attention_resolved/);
        const mid = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        assert.equal(mid.unpinTransactions[0].txState, 'ATTENTION_RESOLVED');
        const txId = mid.unpinTransactions[0].transactionId;
        sc.setHook(null);
        createStore(sc.dir);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 7: Crash during Commit 3 .tmp -> .consumers.*.tmp unlinked, startup runs Commit 3 and finalizes
      {
        const sc = setupEf42Scenario('ef42-sc7');
        sc.setHook(({ consumersPath }) => {
          if (consumersPath) {
            fs.writeFileSync(path.join(sc.dir, '.consumers.6666.beef1234.tmp'), '{}');
            throw new Error('crash_commit3_tmp');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_commit3_tmp/);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        sc.setHook(null);
        createStore(sc.dir);
        assert.deepEqual(fs.readdirSync(sc.dir).filter((f) => f.endsWith('.tmp')), []);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 8: Crash after Commit 3 (CONSUMERS_COMMITTED) before finalization -> 4-point check & clear tx
      {
        const sc = setupEf42Scenario('ef42-sc8');
        let seenConsumers = false;
        let seenConsumersJournal = false;
        sc.setHook(({ consumersPath, subscriptionsPath }) => {
          if (consumersPath) seenConsumers = true;
          if (subscriptionsPath && seenConsumers) {
            if (!seenConsumersJournal) {
              seenConsumersJournal = true;
              return; // allow CONSUMERS_COMMITTED journal write
            }
            throw new Error('crash_before_finalization');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_before_finalization/);
        const mid = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        assert.equal(mid.unpinTransactions[0].txState, 'CONSUMERS_COMMITTED');
        const txId = mid.unpinTransactions[0].transactionId;
        sc.setHook(null);
        createStore(sc.dir);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 9: Crash during finalization .tmp -> .subscriptions.*.tmp unlinked, re-verify 4-point check & clear tx
      {
        const sc = setupEf42Scenario('ef42-sc9');
        let seenConsumers = false;
        let seenConsumersJournal = false;
        sc.setHook(({ consumersPath, subscriptionsPath }) => {
          if (consumersPath) seenConsumers = true;
          if (subscriptionsPath && seenConsumers) {
            if (!seenConsumersJournal) {
              seenConsumersJournal = true;
              return;
            }
            fs.writeFileSync(path.join(sc.dir, '.subscriptions.5555.aaaa1111.tmp'), '{}');
            throw new Error('crash_finalization_tmp');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /crash_finalization_tmp/);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        sc.setHook(null);
        createStore(sc.dir);
        assert.deepEqual(fs.readdirSync(sc.dir).filter((f) => f.endsWith('.tmp')), []);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 10: Duplicate Owner request during active recovery drives tx forward & returns duplicate: true
      {
        const sc = setupEf42Scenario('ef42-sc10');
        sc.setHook(({ tasksPath }) => {
          if (tasksPath) throw new Error('transient_commit2_fail');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /transient_commit2_fail/);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        sc.setHook(null);
        const dupRes = sc.store.unpinSubscription(sc.sub.subscriptionId);
        assert.equal(dupRes.ok, true);
        assert.equal(dupRes.duplicate, true);
        assert.equal(dupRes.transactionId, txId);
        assertEf42Finalized(sc.dir, sc.sub.subscriptionId, 'chatgpt-42', txId);
      }

      // Scenario 11: Corrupt / contradictory state fails closed on startup
      {
        const sc = setupEf42Scenario('ef42-sc11');
        sc.setHook(({ tasksPath }) => {
          if (tasksPath) throw new Error('stop_at_tombstone_committed');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.sub.subscriptionId), /stop_at_tombstone_committed/);
        sc.setHook(null);
        // Corrupt: remove tombstone while tx is TOMBSTONE_COMMITTED
        const subRaw = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        subRaw.tombstones = [];
        fs.writeFileSync(path.join(sc.dir, 'subscriptions.json'), JSON.stringify(subRaw, null, 2));
        assert.throws(() => createStore(sc.dir), /Corrupt subscriptions\.json|failing closed/);
      }

      // HTTP routes, RBAC (403 Pet/Worker), duplicate after finalization, stale incarnation (410), collision check, re-registration
      {
        const wTok42 = `tok_w42_${crypto.randomBytes(8).toString('hex')}`;
        const oTok42 = `tok_o42_${crypto.randomBytes(8).toString('hex')}`;
        const pTok42 = `tok_p42_${crypto.randomBytes(8).toString('hex')}`;
        const ownerAuth = { authorization: `Bearer ${oTok42}` };
        const workerAuth = { authorization: `Bearer ${wTok42}` };
        const petAuth = { authorization: `Bearer ${pTok42}` };
        let collided = false;
        const collisionId = 'utx-deadbeef00001111';
        const freshId = 'utx-abcdef1234567890';
        const b42 = await startBroker({
          port: 5761,
          stateDir: ef42Dir,
          token: wTok42,
          ownerToken: oTok42,
          petToken: pTok42,
          txIdGenerator: () => {
            if (!collided) {
              collided = true;
              return collisionId;
            }
            return freshId;
          },
        });
        try {
          // Seed an event with correlationId === collisionId so generateUniqueTxId must skip it
          b42.store.createTask({ idempotencyKey: 'seed-collision', summary: 'seed', requestId: collisionId });
          const s1 = (await httpReq(5761, 'POST', '/subscriptions', ownerAuth, {
            consumerId: 'chatgpt-http',
            callbackUrl: 'https://example.com/hook1',
            secret: s42Secret,
          })).json.subscription;
          await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/transition`, ownerAuth, { targetState: 'EXPIRATION_PENDING', reason: 'http_410' });

          // Pet and Worker cannot unpin -> 403
          assert.equal((await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/unpin`, petAuth, {})).statusCode, 403);
          assert.equal((await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/unpin`, workerAuth, {})).statusCode, 403);
          // Wrong subscriptionId -> 404
          assert.equal((await httpReq(5761, 'POST', '/subscriptions/sub-999-0000000000000000/unpin', ownerAuth, {})).statusCode, 404);

          // Owner unpins -> collisionId skipped, freshId used
          const unpin1 = await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/unpin`, ownerAuth, { finalState: 'INACTIVE', reason: 'owner_retired' });
          assert.equal(unpin1.statusCode, 200);
          assert.equal(unpin1.json.ok, true);
          assert.equal(unpin1.json.duplicate, false);
          assert.equal(unpin1.json.transactionId, freshId);
          assert.equal(unpin1.json.subscription.state, 'INACTIVE');
          assert.equal(unpin1.json.subscription.secret, undefined);

          // Stale incarnation operations rejected with 410
          assert.equal((await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/transition`, ownerAuth, { targetState: 'ACTIVE' })).statusCode, 410);
          assert.throws(() => b42.store.recordSubscriptionDelivery(s1.subscriptionId, 1), (e) => e.statusCode === 410);

          // Re-register same consumerId -> new immutable subscriptionId + snapshot baseline
          const s2 = (await httpReq(5761, 'POST', '/subscriptions', ownerAuth, {
            consumerId: 'chatgpt-http',
            callbackUrl: 'https://example.com/hook2',
            secret: s42Secret2,
          })).json.subscription;
          assert.notEqual(s2.subscriptionId, s1.subscriptionId);
          assert.equal(s2.state, 'ACTIVE');
          assert.equal(s2.baselineSeq, b42.store.getEventFoundationSnapshot().lastCommittedSeq);

          // Duplicate Owner unpin request on s1 returns 200 duplicate: true without affecting s2
          const dupHttp = await httpReq(5761, 'POST', `/subscriptions/${s1.subscriptionId}/unpin`, ownerAuth, {});
          assert.equal(dupHttp.statusCode, 200);
          assert.equal(dupHttp.json.duplicate, true);
          assert.equal(dupHttp.json.transactionId, freshId);
          assert.equal(b42.store.getSubscription(s2.subscriptionId).state, 'ACTIVE');
        } finally {
          await b42.close();
        }
      }

      results['EF-4.2'] = 'PASS (all 11 crash-recovery cases, idempotent Commit 2, 4-pt check, txId collision, RBAC 403, stale 410, re-reg isolation)';
    }

    // EF-4.2.1: Unpin Identity-Binding & Recovery Integrity Tests (all 9 corruption scenarios)
    {
      const s421Secret = 'whsec_ef421SecretKey_1234567890';
      function setupCorruptCase(dirName, stopAtPhase = 'TOMBSTONE_COMMITTED') {
        const dir = path.join(baseTmp, dirName);
        let hook = null;
        const st = createStore(dir, { persistHook: (ctx) => { if (hook) hook(ctx); } });
        st.registerConsumer('pet', 0);
        st.registerConsumer('orch', 0);
        const sub1 = st.registerSubscription({ consumerId: 'chatgpt-a', callbackUrl: 'https://example.com/a', secret: s421Secret });
        const sub2 = st.registerSubscription({ consumerId: 'chatgpt-b', callbackUrl: 'https://example.com/b', secret: s421Secret });
        const task = st.createTask({ idempotencyKey: `t-${dirName}`, summary: 'unrelated open task' });
        st.transitionSubscription(sub1.subscriptionId, 'EXPIRATION_PENDING', 'http_410');
        st.transitionSubscription(sub2.subscriptionId, 'EXPIRATION_PENDING', 'http_410');

        if (stopAtPhase === 'TOMBSTONE_COMMITTED') {
          hook = ({ tasksPath }) => { if (tasksPath) throw new Error('stop_commit1'); };
        } else if (stopAtPhase === 'AFTER_COMMIT2_BEFORE_JOURNAL') {
          let sawTasks = false;
          hook = ({ tasksPath, subscriptionsPath }) => {
            if (tasksPath) sawTasks = true;
            if (subscriptionsPath && sawTasks) throw new Error('stop_after_commit2');
          };
        } else if (stopAtPhase === 'ATTENTION_RESOLVED') {
          hook = ({ consumersPath }) => { if (consumersPath) throw new Error('stop_commit3'); };
        }
        assert.throws(() => st.unpinSubscription(sub1.subscriptionId));
        hook = null;

        const tasksBefore = fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8');
        const consBefore = fs.readFileSync(path.join(dir, 'consumers.json'), 'utf8');
        return { dir, sub1, sub2, task, tasksBefore, consBefore };
      }

      function assertFailClosedUnmutated(c) {
        assert.throws(() => createStore(c.dir));
        assert.equal(fs.readFileSync(path.join(c.dir, 'tasks.json'), 'utf8'), c.tasksBefore, 'tasks.json must not mutate on fail-closed');
        assert.equal(fs.readFileSync(path.join(c.dir, 'consumers.json'), 'utf8'), c.consBefore, 'consumers.json must not mutate on fail-closed');
        const tasksObj = JSON.parse(c.tasksBefore);
        const taskAtt = tasksObj.ownerAttention.find((a) => a.kind === 'task');
        assert.equal(taskAtt.resolvedAt, null);
        const sub2Att = tasksObj.ownerAttention.find((a) => a.kind === 'event' && a.objectId === c.sub2.subscriptionId);
        assert.equal(sub2Att.resolvedAt, null);
      }

      // 1. Transaction attentionId changed to an unrelated open task attention
      {
        const c = setupCorruptCase('ef421-c1', 'TOMBSTONE_COMMITTED');
        const tasksObj = JSON.parse(c.tasksBefore);
        const taskAtt = tasksObj.ownerAttention.find((a) => a.kind === 'task');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.unpinTransactions[0].attentionId = taskAtt.attentionId;
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 2. Transaction attentionId changed to another subscription's attention
      {
        const c = setupCorruptCase('ef421-c2', 'TOMBSTONE_COMMITTED');
        const tasksObj = JSON.parse(c.tasksBefore);
        const sub2Att = tasksObj.ownerAttention.find((a) => a.kind === 'event' && a.objectId === c.sub2.subscriptionId);
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.unpinTransactions[0].attentionId = sub2Att.attentionId;
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 3. Transaction consumerId changed to another consumer (e.g. 'pet')
      {
        const c = setupCorruptCase('ef421-c3', 'ATTENTION_RESOLVED');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.unpinTransactions[0].consumerId = 'pet';
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 4. Tombstone consumerId or regSeq mismatches the subscription
      {
        const c = setupCorruptCase('ef421-c4a', 'TOMBSTONE_COMMITTED');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.tombstones[0].consumerId = 'chatgpt-other';
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }
      {
        const c = setupCorruptCase('ef421-c4b', 'TOMBSTONE_COMMITTED');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.tombstones[0].regSeq = c.sub2.regSeq;
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 5. Tombstone finalState mismatches the transaction
      {
        const c = setupCorruptCase('ef421-c5', 'TOMBSTONE_COMMITTED');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.tombstones[0].finalState = 'INACTIVE';
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 6. Subscription state mismatches transaction finalState
      {
        const c = setupCorruptCase('ef421-c6', 'TOMBSTONE_COMMITTED');
        const subObj = JSON.parse(fs.readFileSync(path.join(c.dir, 'subscriptions.json'), 'utf8'));
        subObj.subscriptions[c.sub1.subscriptionId].state = 'INACTIVE';
        fs.writeFileSync(path.join(c.dir, 'subscriptions.json'), JSON.stringify(subObj, null, 2));
        assertFailClosedUnmutated(c);
      }

      // 7. Existing resolution event has the wrong attentionRel.attentionId
      {
        const c = setupCorruptCase('ef421-c7', 'AFTER_COMMIT2_BEFORE_JOURNAL');
        const tasksObj = JSON.parse(c.tasksBefore);
        const sub2Att = tasksObj.ownerAttention.find((a) => a.kind === 'event' && a.objectId === c.sub2.subscriptionId);
        const resEvt = tasksObj.events.find((e) => e.eventType === 'subscription.unpinned');
        resEvt.attentionRel.attentionId = sub2Att.attentionId;
        fs.writeFileSync(path.join(c.dir, 'tasks.json'), JSON.stringify(tasksObj, null, 2));
        c.tasksBefore = fs.readFileSync(path.join(c.dir, 'tasks.json'), 'utf8');
        assertFailClosedUnmutated(c);
      }

      // 8. Existing resolution event has the wrong objectId or consumer payload
      {
        const c = setupCorruptCase('ef421-c8a', 'AFTER_COMMIT2_BEFORE_JOURNAL');
        const tasksObj = JSON.parse(c.tasksBefore);
        const resEvt = tasksObj.events.find((e) => e.eventType === 'subscription.unpinned');
        resEvt.objectId = c.sub2.subscriptionId;
        fs.writeFileSync(path.join(c.dir, 'tasks.json'), JSON.stringify(tasksObj, null, 2));
        c.tasksBefore = fs.readFileSync(path.join(c.dir, 'tasks.json'), 'utf8');
        assertFailClosedUnmutated(c);
      }
      {
        const c = setupCorruptCase('ef421-c8b', 'AFTER_COMMIT2_BEFORE_JOURNAL');
        const tasksObj = JSON.parse(c.tasksBefore);
        const resEvt = tasksObj.events.find((e) => e.eventType === 'subscription.unpinned');
        resEvt.payload.consumerId = 'pet';
        fs.writeFileSync(path.join(c.dir, 'tasks.json'), JSON.stringify(tasksObj, null, 2));
        c.tasksBefore = fs.readFileSync(path.join(c.dir, 'tasks.json'), 'utf8');
        assertFailClosedUnmutated(c);
      }

      // 9. Already-resolved attention references a different resolutionTxId
      {
        const c = setupCorruptCase('ef421-c9', 'TOMBSTONE_COMMITTED');
        const tasksObj = JSON.parse(c.tasksBefore);
        const sub1Att = tasksObj.ownerAttention.find((a) => a.kind === 'event' && a.objectId === c.sub1.subscriptionId);
        sub1Att.resolvedAt = new Date().toISOString();
        sub1Att.resolutionTxId = 'utx-9999888877776666';
        fs.writeFileSync(path.join(c.dir, 'tasks.json'), JSON.stringify(tasksObj, null, 2));
        c.tasksBefore = fs.readFileSync(path.join(c.dir, 'tasks.json'), 'utf8');
        assertFailClosedUnmutated(c);
      }

      results['EF-4.2.1'] = 'PASS (all 9 identity-binding corruption scenarios fail closed without partial mutation)';
    }

    // EF-4.2.2: Unpin Recovery vs Event Retention Compatibility
    {
      const s422Secret = 'whsec_ef422SecretKey_1234567890';

      // Helper: create case with openingSeq at seq 1 (no earlier open attention) + unrelated open attention AFTER openingSeq
      function setupPrefixPrunableCase(dirName, withRunningTask = false) {
        const dir = path.join(baseTmp, dirName);
        let hook = null;
        const st = createStore(dir, { persistHook: (ctx) => { if (hook) hook(ctx); } });
        st.registerConsumer('pet', 0);
        st.registerConsumer('orch', 0);
        const subTarget = st.registerSubscription({ consumerId: 'chatgpt-target', callbackUrl: 'https://example.com/t', secret: s422Secret });
        st.transitionSubscription(subTarget.subscriptionId, 'EXPIRATION_PENDING', 'http_410'); // seq 1!
        const openingSeq = st.getEventFoundationSnapshot().lastCommittedSeq;
        assert.equal(openingSeq, 1);

        for (let i = 0; i < 505; i++) {
          st.setPaused(i % 2 === 0);
        }
        // Unrelated open task attention AFTER openingSeq (at seq 507)
        const unrelatedTask = st.createTask({ idempotencyKey: `u-${dirName}`, summary: 'unrelated open task' });
        const subActive = st.registerSubscription({ consumerId: 'chatgpt-active', callbackUrl: 'https://example.com/a', secret: s422Secret });
        st.setPaused(false);
        const curSeq1 = st.getEventFoundationSnapshot().lastCommittedSeq;
        for (let s = 1; s <= curSeq1; s++) {
          st.ackConsumer('pet', s);
          st.ackConsumer('orch', s);
        }
        st.recordSubscriptionDelivery(subActive.subscriptionId, curSeq1);

        if (withRunningTask) {
          const rt = st.createTask({ idempotencyKey: `run-${dirName}`, summary: 'running task' });
          st.approveTask(rt.id);
          st.pullNextTask();
          const curSeq2 = st.getEventFoundationSnapshot().lastCommittedSeq;
          for (let s = curSeq1 + 1; s <= curSeq2; s++) {
            st.ackConsumer('pet', s);
            st.ackConsumer('orch', s);
            st.recordSubscriptionDelivery(subActive.subscriptionId, s);
          }
        }

        return { dir, store: st, subTarget, subActive, unrelatedTask, openingSeq, setHook: (fn) => { hook = fn; } };
      }

      function verifyFinalizedAndPrunable(dir, subTargetId, unrelatedTaskId, openingSeq, txId) {
        const snapBeforePrune = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
        const unpinnedEvts = snapBeforePrune.events.filter((e) => e.eventType === 'subscription.unpinned' && e.correlationId === txId);
        assert.equal(unpinnedEvts.length, 1);
        const unrelatedAtt = snapBeforePrune.ownerAttention.find((a) => a.kind === 'task' && a.taskId === unrelatedTaskId);
        assert.ok(unrelatedAtt);
        assert.equal(unrelatedAtt.resolvedAt, null);

        // Now after finalization, a normal mutation triggers prefix pruning past openingSeq!
        const st2 = createStore(dir);
        st2.setPaused(true);
        const snapAfterPrune = st2.getEventFoundationSnapshot();
        assert.ok(snapAfterPrune.oldestAvailableSeq > openingSeq, `Expected oldestAvailableSeq (${snapAfterPrune.oldestAvailableSeq}) > openingSeq (${openingSeq}) after finalization`);
        assert.equal(snapAfterPrune.ownerAttention.some((a) => a.objectId === subTargetId), false, 'Resolved attention must prune atomically after finalization');
        assert.equal(snapAfterPrune.ownerAttention.some((a) => a.kind === 'task' && a.taskId === unrelatedTaskId && a.resolvedAt === null), true);
      }

      // Case A: Normal unpin with > 500 events and all watermarks advanced past openingSeq
      {
        const sc = setupPrefixPrunableCase('ef422-normal');
        const res = sc.store.unpinSubscription(sc.subTarget.subscriptionId);
        assert.equal(res.ok, true);
        verifyFinalizedAndPrunable(sc.dir, sc.subTarget.subscriptionId, sc.unrelatedTask.id, sc.openingSeq, res.transactionId);
      }

      // Case B: Crash after Commit 2 event persistence (before ATTENTION_RESOLVED journal), WITH a RUNNING task on restart
      {
        const sc = setupPrefixPrunableCase('ef422-c2-running', true);
        let sawTasks = false;
        sc.setHook(({ tasksPath, subscriptionsPath }) => {
          if (tasksPath) sawTasks = true;
          if (subscriptionsPath && sawTasks) throw new Error('crash_after_commit2');
        });
        assert.throws(() => sc.store.unpinSubscription(sc.subTarget.subscriptionId), /crash_after_commit2/);
        sc.setHook(null);
        const midSub = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8'));
        const txId = midSub.unpinTransactions[0].transactionId;
        const midTasks = JSON.parse(fs.readFileSync(path.join(sc.dir, 'tasks.json'), 'utf8'));
        assert.equal(midTasks.oldestAvailableSeq, 1, 'Opening event must remain pinned before finalization');
        const seqAfterCommit2 = midTasks.lastCommittedSeq;

        // Restart reconciles RUNNING -> INTERRUPTED (calls commitEnvelope!) AND recovers unpin tx
        const rec = createStore(sc.dir);
        // RUNNING -> INTERRUPTED added 1 event (+1 seq), no duplicate subscription.unpinned event
        assert.equal(rec.getEventFoundationSnapshot().lastCommittedSeq, seqAfterCommit2 + 1);
        verifyFinalizedAndPrunable(sc.dir, sc.subTarget.subscriptionId, sc.unrelatedTask.id, sc.openingSeq, txId);
      }

      // Case C: Crash after ATTENTION_RESOLVED journal persistence
      {
        const sc = setupPrefixPrunableCase('ef422-att-res');
        sc.setHook(({ consumersPath }) => { if (consumersPath) throw new Error('crash_after_att_res'); });
        assert.throws(() => sc.store.unpinSubscription(sc.subTarget.subscriptionId), /crash_after_att_res/);
        sc.setHook(null);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        const seqMid = JSON.parse(fs.readFileSync(path.join(sc.dir, 'tasks.json'), 'utf8')).lastCommittedSeq;
        const rec = createStore(sc.dir);
        assert.equal(rec.getEventFoundationSnapshot().lastCommittedSeq, seqMid);
        verifyFinalizedAndPrunable(sc.dir, sc.subTarget.subscriptionId, sc.unrelatedTask.id, sc.openingSeq, txId);
      }

      // Case D: Crash after Commit 3 / before final journal removal (CONSUMERS_COMMITTED)
      {
        const sc = setupPrefixPrunableCase('ef422-cons-comm');
        let seenCons = false;
        let seenConsJournal = false;
        sc.setHook(({ consumersPath, subscriptionsPath }) => {
          if (consumersPath) seenCons = true;
          if (subscriptionsPath && seenCons) {
            if (!seenConsJournal) { seenConsJournal = true; return; }
            throw new Error('crash_before_final_removal');
          }
        });
        assert.throws(() => sc.store.unpinSubscription(sc.subTarget.subscriptionId), /crash_before_final_removal/);
        sc.setHook(null);
        const txId = JSON.parse(fs.readFileSync(path.join(sc.dir, 'subscriptions.json'), 'utf8')).unpinTransactions[0].transactionId;
        const seqMid = JSON.parse(fs.readFileSync(path.join(sc.dir, 'tasks.json'), 'utf8')).lastCommittedSeq;
        const rec = createStore(sc.dir);
        assert.equal(rec.getEventFoundationSnapshot().lastCommittedSeq, seqMid);
        verifyFinalizedAndPrunable(sc.dir, sc.subTarget.subscriptionId, sc.unrelatedTask.id, sc.openingSeq, txId);
      }

      results['EF-4.2.2'] = 'PASS (opening event & attention preserved across Commit 2/3/restart until finalization, then normal pruning resumes)';
    }

    // EF-4.3: Webhook Delivery (Local Mock)
    {
      const EventEmitter = require('node:events');
      const ef43Secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;
      const ef43Secret2 = `whsec_${crypto.randomBytes(24).toString('base64')}`;

      // 1. SSRF IP classification unit checks
      for (const badIp of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '240.0.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:169.254.169.254']) {
        assert.equal(isProhibitedIp(badIp), true, `Expected ${badIp} to be prohibited`);
      }
      assert.equal(isProhibitedIp('93.184.216.34'), false);

      // Helper: ephemeral local mock HTTP receiver
      function startMockReceiver(handler) {
        return new Promise((resolve) => {
          const srv = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
              const rawBody = Buffer.concat(chunks).toString('utf8');
              handler(req, rawBody, res);
            });
          });
          srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolve({
              port: addr.port,
              url: `http://127.0.0.1:${addr.port}/webhook`,
              close: () => new Promise((r) => srv.close(() => r())),
            });
          });
        });
      }

      // 2. Sequential 1-event-per-POST delivery, Standard Webhooks HMAC-SHA256, W1 watermark isolation
      {
        const received = [];
        let mode = '200';
        const mock = await startMockReceiver((req, rawBody, res) => {
          received.push({ headers: req.headers, body: JSON.parse(rawBody), rawBody });
          if (mode === '200') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"ok":true}');
          } else if (mode === '503') {
            res.writeHead(503);
            res.end('unavailable');
          } else if (mode === '429') {
            res.writeHead(429, { 'retry-after': '0' });
            res.end('rate limited');
          } else if (mode === '413') {
            res.writeHead(413);
            res.end('too large');
          } else if (mode === '403') {
            res.writeHead(403);
            res.end('forbidden');
          } else if (mode === '410') {
            res.writeHead(410);
            res.end('gone');
          } else if (mode === '302') {
            res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
            res.end();
          } else if (mode === 'timeout') {
            // Delay longer than requestTimeoutMs
            setTimeout(() => { try { res.writeHead(200); res.end('late'); } catch {} }, 400);
          }
        });

        const dir43 = path.join(baseTmp, 'ef43-main');
        const wTok = `tok_w43_${crypto.randomBytes(6).toString('hex')}`;
        const oTok = `tok_o43_${crypto.randomBytes(6).toString('hex')}`;
        const pTok = `tok_p43_${crypto.randomBytes(6).toString('hex')}`;
        let nowMs = Date.now();
        const b43 = await startBroker({
          port: 5761,
          stateDir: dir43,
          token: wTok,
          ownerToken: oTok,
          petToken: pTok,
          allowLoopbackMockCallbacksForTest: true,
          baseBackoffMs: 0,
          maxBackoffMs: 0,
          requestTimeoutMs: 120,
          nowFn: () => nowMs,
        });
        try {
          b43.store.registerConsumer('pet', 0);
          b43.store.registerConsumer('orch', 0);
          const sub = b43.store.registerSubscription({ consumerId: 'chatgpt-43', callbackUrl: mock.url, secret: ef43Secret });

          // Emit 3 events
          b43.store.setPaused(true);  // seq 1
          b43.store.createTask({ idempotencyKey: 'ef43-t1', summary: 'ef43 task' }); // seq 2 (opens ownerAttention)
          b43.store.setPaused(false); // seq 3

          // Dispatch one event per tick in strict ascending sequence
          for (let expectedSeq = 1; expectedSeq <= 3; expectedSeq++) {
            const out = await b43.dispatcher.dispatchOnce();
            assert.equal(out[sub.subscriptionId].outcome, 'DELIVERED');
            assert.equal(out[sub.subscriptionId].seq, expectedSeq);
            assert.equal(b43.store.getSubscription(sub.subscriptionId).lastDeliveredSeq, expectedSeq);
          }
          assert.equal(received.length, 3);
          assert.deepEqual(received.map((r) => r.body.seq), [1, 2, 3]);
          // Verify Standard Webhooks HMAC signature on every delivered event
          for (const item of received) {
            const expectedSig = signWebhookPayload(ef43Secret, item.headers['webhook-id'], item.headers['webhook-timestamp'], item.rawBody);
            assert.equal(item.headers['webhook-signature'], expectedSig);
            assert.equal(item.headers['webhook-id'], item.body.eventId);
          }
          // W1 invariant: Pet/orch cursors and OwnerAttention remain untouched
          assert.equal(b43.store.getConsumers().pet.lastAckedSeq, 0);
          assert.equal(b43.store.getConsumers().orch.lastAckedSeq, 0);
          assert.equal(b43.store.getEventFoundationSnapshot().ownerAttention[0].resolvedAt, null);

          // 5xx retry -> same webhook-id across attempts, no watermark advancement, OFFLINE after 8 retries
          mode = '503';
          b43.store.setPaused(true); // seq 4
          const before503 = received.length;
          for (let attempt = 1; attempt <= 7; attempt++) {
            const out = await b43.dispatcher.dispatchOnce();
            assert.equal(out[sub.subscriptionId].outcome, 'RETRY_SCHEDULED');
            assert.equal(b43.store.getSubscription(sub.subscriptionId).lastDeliveredSeq, 3);
            assert.equal(b43.store.getSubscription(sub.subscriptionId).state, 'ACTIVE');
          }
          const out8 = await b43.dispatcher.dispatchOnce();
          assert.equal(out8[sub.subscriptionId].outcome, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).lastDeliveredSeq, 3);
          const attempts503 = received.slice(before503);
          assert.equal(attempts503.length, 8);
          assert.ok(attempts503.every((r) => r.headers['webhook-id'] === attempts503[0].headers['webhook-id']));

          // Recovery when mock returns 200 again after offline probe interval -> delivers seq 4 and transitions OFFLINE -> ACTIVE
          mode = '200';
          nowMs += 60 * 1000;
          const recOut = await b43.dispatcher.dispatchOnce();
          assert.equal(recOut[sub.subscriptionId].outcome, 'DELIVERED');
          assert.equal(recOut[sub.subscriptionId].seq, 4);
          assert.equal(b43.store.getSubscription(sub.subscriptionId).state, 'ACTIVE');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).lastDeliveredSeq, 4);

          // 429 retry -> bounded retry -> OFFLINE, then recover on 200
          mode = '429';
          b43.store.setPaused(false); // seq 5
          for (let i = 0; i < 8; i++) await b43.dispatcher.dispatchOnce();
          assert.equal(b43.store.getSubscription(sub.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).lastDeliveredSeq, 4);

          // 72h offline expiration -> EXPIRATION_PENDING + ownerAttention
          nowMs += 72 * 60 * 60 * 1000 + 1000;
          const exp72 = await b43.dispatcher.dispatchOnce();
          assert.equal(exp72[sub.subscriptionId].outcome, 'EXPIRATION_PENDING');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).state, 'EXPIRATION_PENDING');
          assert.equal(b43.store.getSubscription(sub.subscriptionId).entitled, true);

          // Unpin sub via Owner route and register a new incarnation sub2 for further tests
          const unpinRes = await httpReq(5761, 'POST', `/subscriptions/${sub.subscriptionId}/unpin`, { authorization: `Bearer ${oTok}` }, { reason: 'ef43_72h' });
          assert.equal(unpinRes.statusCode, 200);
          nowMs = Date.now();

          // Test 413, permanent 403, timeout, redirect 302, and 410 on fresh subscriptions
          const sub413 = b43.store.registerSubscription({ consumerId: 'c413', callbackUrl: mock.url, secret: ef43Secret2 });
          const sub403 = b43.store.registerSubscription({ consumerId: 'c403', callbackUrl: mock.url, secret: ef43Secret2 });
          const subTo = b43.store.registerSubscription({ consumerId: 'cto', callbackUrl: mock.url, secret: ef43Secret2 });
          const sub302 = b43.store.registerSubscription({ consumerId: 'c302', callbackUrl: mock.url, secret: ef43Secret2 });
          const sub410 = b43.store.registerSubscription({ consumerId: 'c410', callbackUrl: mock.url, secret: ef43Secret2 });
          const baseSeq = b43.store.getEventFoundationSnapshot().lastCommittedSeq;
          b43.store.setPaused(true); // baseSeq + 1

          mode = '413';
          const r413 = await b43.dispatcher.dispatchSubscription(b43.store.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub413.subscriptionId));
          assert.equal(r413.outcome, 'OFFLINE_413');
          assert.equal(b43.store.getSubscription(sub413.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub413.subscriptionId).lastDeliveredSeq, baseSeq);

          mode = '403';
          const r403 = await b43.dispatcher.dispatchSubscription(b43.store.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub403.subscriptionId));
          assert.equal(r403.outcome, 'FAILED_CLOSED_4XX');
          assert.equal(b43.store.getSubscription(sub403.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub403.subscriptionId).lastDeliveredSeq, baseSeq);

          mode = '302';
          const r302 = await b43.dispatcher.dispatchSubscription(b43.store.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub302.subscriptionId));
          assert.equal(r302.outcome, 'SSRF_BLOCKED');
          assert.equal(b43.store.getSubscription(sub302.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(sub302.subscriptionId).lastDeliveredSeq, baseSeq);

          mode = 'timeout';
          for (let i = 0; i < 8; i++) {
            await b43.dispatcher.dispatchSubscription(b43.store.getDeliverableSubscriptions().find((s) => s.subscriptionId === subTo.subscriptionId));
          }
          assert.equal(b43.store.getSubscription(subTo.subscriptionId).state, 'OFFLINE');
          assert.equal(b43.store.getSubscription(subTo.subscriptionId).lastDeliveredSeq, baseSeq);

          mode = '410';
          const r410 = await b43.dispatcher.dispatchSubscription(b43.store.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub410.subscriptionId));
          assert.equal(r410.outcome, 'EXPIRATION_PENDING');
          assert.equal(b43.store.getSubscription(sub410.subscriptionId).state, 'EXPIRATION_PENDING');
          assert.equal(b43.store.getSubscription(sub410.subscriptionId).lastDeliveredSeq, baseSeq);
          assert.equal(b43.store.getEventFoundationSnapshot().ownerAttention.some((a) => a.objectId === sub410.subscriptionId && a.resolvedAt === null), true);

          // Zero secret leakage in tasks.json, consumers.json, and broker.log
          assert.equal(fs.readFileSync(path.join(dir43, 'tasks.json'), 'utf8').includes(ef43Secret), false);
          assert.equal(fs.readFileSync(path.join(dir43, 'consumers.json'), 'utf8').includes(ef43Secret), false);
          assert.equal(fs.readFileSync(path.join(dir43, 'logs', 'broker.log'), 'utf8').includes(ef43Secret), false);
        } finally {
          await b43.close();
          await mock.close();
        }
      }

      // 3. DNS rebinding & actual connected socket.remoteAddress validation (zero bytes sent when connected IP is prohibited)
      {
        const ssrfDir = path.join(baseTmp, 'ef43-ssrf');
        const st = createStore(ssrfDir);
        const subRebind = st.registerSubscription({ consumerId: 'rebind-test', callbackUrl: 'https://callback.example.test/hook', secret: ef43Secret });
        st.setPaused(true); // seq 1

        // 3a. DNS returns a private IP -> blocked before socket connect
        const dispDnsBad = createWebhookDispatcher(st, {
          allowLoopbackMockCallbacksForTest: false,
          dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
        });
        const dnsOut = await dispDnsBad.dispatchOnce();
        assert.equal(dnsOut[subRebind.subscriptionId].outcome, 'SSRF_BLOCKED');
        assert.equal(st.getSubscription(subRebind.subscriptionId).state, 'OFFLINE');

        // Re-register active sub for 3b: DNS returns public IP, but connected socket.remoteAddress is 10.0.0.5!
        const subSockBad = st.registerSubscription({ consumerId: 'sock-test', callbackUrl: 'https://callback.example.test/hook', secret: ef43Secret });
        st.setPaused(false); // seq 2
        let bodyWritten = false;
        let socketDestroyed = false;
        const dispSockBad = createWebhookDispatcher(st, {
          allowLoopbackMockCallbacksForTest: false,
          dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
          httpRequestFn: (_opts, _cb) => {
            const req = new EventEmitter();
            req.setTimeout = () => {};
            req.end = () => { bodyWritten = true; };
            req.destroy = (err) => { req.emit('error', err); };
            process.nextTick(() => {
              const fakeSocket = new EventEmitter();
              fakeSocket.connecting = false;
              fakeSocket.remoteAddress = '10.0.0.5';
              fakeSocket.destroy = (err) => {
                socketDestroyed = true;
                req.emit('error', err);
              };
              req.emit('socket', fakeSocket);
            });
            return req;
          },
        });
        const sockOut = await dispSockBad.dispatchOnce();
        assert.equal(sockOut[subSockBad.subscriptionId].outcome, 'SSRF_BLOCKED');
        assert.equal(socketDestroyed, true, 'Socket connected to prohibited IP must be destroyed');
        assert.equal(bodyWritten, false, 'Zero bytes may be sent before connected IP verification');
        assert.equal(st.getSubscription(subSockBad.subscriptionId).lastDeliveredSeq, 1);
      }

      // 4. Restart recovery during retries resumes from lastDeliveredSeq + 1 without duplicate advancement
      {
        const recDir = path.join(baseTmp, 'ef43-restart');
        let return500 = true;
        const mockRec = await startMockReceiver((_req, _raw, res) => {
          if (return500) { res.writeHead(500); res.end('err'); }
          else { res.writeHead(200); res.end('ok'); }
        });
        try {
          const st1 = createStore(recDir, { allowLoopbackMockCallbacksForTest: true });
          const sub = st1.registerSubscription({ consumerId: 'rec-sub', callbackUrl: mockRec.url, secret: ef43Secret });
          st1.setPaused(true);  // seq 1
          st1.setPaused(false); // seq 2
          const d1 = createWebhookDispatcher(st1, { allowLoopbackMockCallbacksForTest: true, baseBackoffMs: 0, maxBackoffMs: 0 });
          assert.equal((await d1.dispatchOnce())[sub.subscriptionId].outcome, 'RETRY_SCHEDULED');
          assert.equal(st1.getSubscription(sub.subscriptionId).lastDeliveredSeq, 0);

          // Simulate restart -> new store & dispatcher resume at seq 1, then seq 2
          return500 = false;
          const st2 = createStore(recDir, { allowLoopbackMockCallbacksForTest: true });
          const d2 = createWebhookDispatcher(st2, { allowLoopbackMockCallbacksForTest: true, baseBackoffMs: 0, maxBackoffMs: 0 });
          assert.equal((await d2.dispatchOnce())[sub.subscriptionId].seq, 1);
          assert.equal((await d2.dispatchOnce())[sub.subscriptionId].seq, 2);
          assert.equal(st2.getSubscription(sub.subscriptionId).lastDeliveredSeq, 2);
          assert.equal((await d2.dispatchOnce())[sub.subscriptionId].outcome, 'IDLE');
        } finally {
          await mockRec.close();
        }
      }

      results['EF-4.3'] = 'PASS (local mock 1-evt/POST, HMAC-SHA256, W1 isolation, 5xx/429/413/4xx/410/timeout/72h, SSRF/redirect/socket-IP check, restart recovery)';
    }

    // EF-4.3.1: Webhook Retry State & SSRF IPv6 Hardening
    {
      const EventEmitter = require('node:events');
      const s431Secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;

      // 1. Comprehensive IPv6 SSRF positive & negative tests
      const prohibitedV6 = [
        '::',
        '::1',
        '::93.184.216.34',         // IPv4-compatible deprecated (::/96)
        '::ffff:127.0.0.1',        // IPv4-mapped loopback
        '::ffff:169.254.169.254',  // IPv4-mapped metadata
        '::ffff:10.0.0.1',         // IPv4-mapped RFC1918
        '64:ff9b::10.0.0.1',       // NAT64 well-known
        '64:ff9b:1::1',            // NAT64 local-use
        '100::1',                  // Discard-only
        '2001::1',                 // Teredo
        '2001:2::1',               // Benchmarking
        '2001:10::1',              // ORCHID deprecated
        '2001:20::1',              // ORCHIDv2
        '2001:db8::1',             // Documentation
        '2002:7f00:0001::1',       // 6to4
        'fc00::1',                 // ULA
        'fd12:3456:789a::1',       // ULA
        'fe80::1',                 // Link-local
        'fe80::1%eth0',            // Zone ID (fail closed)
        'fec0::1',                 // Deprecated site-local
        'ff02::1',                 // Multicast
        '4000::1',                 // Non-global unicast
        'not-an-ip',               // Malformed
      ];
      for (const bad of prohibitedV6) {
        assert.equal(isProhibitedIp(bad), true, `Expected IPv6 ${bad} to be prohibited`);
      }
      assert.equal(isProhibitedIp('2606:4700:4700::1111'), false, 'Public IPv6 global unicast must be allowed');
      assert.equal(isProhibitedIp('::ffff:93.184.216.34'), false, 'IPv4-mapped public IPv4 must be allowed');

      // 2. Retry-After parsing: delta-seconds, HTTP-date, invalid, past, zero, excessively large clamping
      const baseNow = Date.UTC(2026, 0, 1, 0, 0, 0);
      assert.equal(parseRetryAfterMs('0', baseNow, 60000), 0);
      assert.equal(parseRetryAfterMs('15', baseNow, 60000), 15000);
      assert.equal(parseRetryAfterMs('999999', baseNow, 60000), 60000);
      assert.equal(parseRetryAfterMs(new Date(baseNow + 25000).toUTCString(), baseNow, 60000), 25000);
      assert.equal(parseRetryAfterMs(new Date(baseNow - 10000).toUTCString(), baseNow, 60000), 0);
      assert.equal(parseRetryAfterMs(new Date(baseNow + 3600000).toUTCString(), baseNow, 60000), 60000);
      assert.equal(parseRetryAfterMs('invalid-date', baseNow, 60000), null);
      assert.equal(parseRetryAfterMs('-5', baseNow, 60000), null);
      assert.equal(parseRetryAfterMs('', baseNow, 60000), null);

      // 3. OFFLINE rapid-tick suppression, 413/4xx persistent halt, and restart persistence of retryCount
      let postCount = 0;
      let mockStatus = 503;
      const srv = http.createServer((_req, res) => {
        postCount++;
        res.writeHead(mockStatus);
        res.end('resp');
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const mockUrl = `http://127.0.0.1:${srv.address().port}/hook`;
      try {
        const d431 = path.join(baseTmp, 'ef431');
        let nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
        const st1 = createStore(d431, { allowLoopbackMockCallbacksForTest: true });
        const subRetry = st1.registerSubscription({ consumerId: 'c-retry', callbackUrl: mockUrl, secret: s431Secret });
        const sub413 = st1.registerSubscription({ consumerId: 'c-413', callbackUrl: mockUrl, secret: s431Secret });
        const sub403 = st1.registerSubscription({ consumerId: 'c-403', callbackUrl: mockUrl, secret: s431Secret });
        st1.setPaused(true); // seq 1

        const disp1 = createWebhookDispatcher(st1, {
          allowLoopbackMockCallbacksForTest: true,
          baseBackoffMs: 0,
          maxBackoffMs: 0,
          offlineProbeIntervalMs: 60000,
          nowFn: () => nowMs,
        });

        // Perform 5 retries on subRetry, then simulate restart -> retryCount=5 must persist!
        for (let i = 0; i < 5; i++) {
          const r = await disp1.dispatchSubscription(st1.getDeliverableSubscriptions().find((s) => s.subscriptionId === subRetry.subscriptionId));
          assert.equal(r.outcome, 'RETRY_SCHEDULED');
          assert.equal(r.attempts, i + 1);
        }
        assert.equal(st1.getSubscription(subRetry.subscriptionId).retryCount, 5);

        // Restart store & dispatcher -> 3 more failures reach MAX_RETRIES=8 and transition to OFFLINE!
        const st2 = createStore(d431, { allowLoopbackMockCallbacksForTest: true });
        const disp2 = createWebhookDispatcher(st2, {
          allowLoopbackMockCallbacksForTest: true,
          baseBackoffMs: 0,
          maxBackoffMs: 0,
          offlineProbeIntervalMs: 60000,
          nowFn: () => nowMs,
        });
        assert.equal(st2.getSubscription(subRetry.subscriptionId).retryCount, 5, 'retryCount must persist across restart');
        for (let i = 0; i < 2; i++) {
          const r = await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === subRetry.subscriptionId));
          assert.equal(r.outcome, 'RETRY_SCHEDULED');
        }
        const r8 = await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === subRetry.subscriptionId));
        assert.equal(r8.outcome, 'OFFLINE');
        assert.equal(st2.getSubscription(subRetry.subscriptionId).state, 'OFFLINE');

        // Repeated ticks before offlineProbeIntervalMs must NOT fire POSTs!
        const postsBeforeWait = postCount;
        for (let t = 0; t < 5; t++) {
          nowMs += 5000; // total +25s < 60s
          const waitOut = await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === subRetry.subscriptionId));
          assert.equal(waitOut.outcome, 'OFFLINE_PROBE_WAIT');
        }
        assert.equal(postCount, postsBeforeWait, 'OFFLINE must not trigger rapid repeated POSTs');

        // 413 and 403 halt permanently across ticks AND across restart until Owner recovers
        mockStatus = 413;
        assert.equal((await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub413.subscriptionId))).outcome, 'OFFLINE_413');
        mockStatus = 403;
        assert.equal((await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub403.subscriptionId))).outcome, 'FAILED_CLOSED_4XX');

        const postsAtHalt = postCount;
        nowMs += 120000; // even after probe interval, halted subscriptions stay halted!
        assert.equal((await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub413.subscriptionId))).outcome, 'HALTED_OFFLINE');
        assert.equal((await disp2.dispatchSubscription(st2.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub403.subscriptionId))).outcome, 'HALTED_OFFLINE');
        assert.equal(postCount, postsAtHalt);

        // Restart -> still HALTED_OFFLINE
        const st3 = createStore(d431, { allowLoopbackMockCallbacksForTest: true });
        const disp3 = createWebhookDispatcher(st3, { allowLoopbackMockCallbacksForTest: true, offlineProbeIntervalMs: 60000, nowFn: () => nowMs });
        assert.equal((await disp3.dispatchSubscription(st3.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub413.subscriptionId))).outcome, 'HALTED_OFFLINE');
        assert.equal(postCount, postsAtHalt);

        // Explicit Owner recovery (OFFLINE -> ACTIVE) + 200 resumes delivery cleanly
        mockStatus = 200;
        st3.transitionSubscription(sub413.subscriptionId, 'ACTIVE', 'owner_fixed_payload');
        const rec413 = await disp3.dispatchSubscription(st3.getDeliverableSubscriptions().find((s) => s.subscriptionId === sub413.subscriptionId));
        assert.equal(rec413.outcome, 'DELIVERED');
        assert.equal(st3.getSubscription(sub413.subscriptionId).lastDeliveredSeq, 1);

        // Actual IPv6 connected socket mismatch blocks before sending request bytes
        const subV6 = st3.registerSubscription({ consumerId: 'c-v6', callbackUrl: 'https://v6.example.test/hook', secret: s431Secret });
        st3.setPaused(false); // seq 2
        let v6BodySent = false;
        const dispV6 = createWebhookDispatcher(st3, {
          allowLoopbackMockCallbacksForTest: false,
          dnsLookup: async () => [{ address: '2606:4700:4700::1111', family: 6 }],
          httpRequestFn: () => {
            const req = new EventEmitter();
            req.setTimeout = () => {};
            req.end = () => { v6BodySent = true; };
            req.destroy = (e) => req.emit('error', e);
            process.nextTick(() => {
              const sock = new EventEmitter();
              sock.connecting = false;
              sock.remoteAddress = 'fe80::1'; // link-local connected IP mismatch!
              sock.destroy = (e) => req.emit('error', e);
              req.emit('socket', sock);
            });
            return req;
          },
        });
        const v6Out = await dispV6.dispatchSubscription(st3.getDeliverableSubscriptions().find((s) => s.subscriptionId === subV6.subscriptionId));
        assert.equal(v6Out.outcome, 'SSRF_BLOCKED');
        assert.equal(v6BodySent, false);
      } finally {
        await new Promise((r) => srv.close(() => r()));
      }

      results['EF-4.3.1'] = 'PASS (persisted retry/OFFLINE probe state, 413/4xx halt across restart, IPv6 CIDR/transition SSRF, Retry-After delta/HTTP-date/clamp)';
    }

    // EF-4.3.2: IPv6 Special-Purpose Destination Coverage (3fff::/20, 5f00::/16, globally reachable vs non-reachable)
    {
      const EventEmitter = require('node:events');
      const s432Secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;

      // 3fff::/20 Documentation prefix (RFC 9637) boundaries
      for (const docV6 of ['3fff::', '3fff::1', '3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff']) {
        assert.equal(isProhibitedIp(docV6), true, `Expected ${docV6} (3fff::/20) to be prohibited`);
      }
      // Adjacent public IPv6 addresses outside 3fff::/20 remain allowed
      assert.equal(isProhibitedIp('3fff:1000::1'), false, '3fff:1000::1 is outside 3fff::/20 and within 2000::/3');
      assert.equal(isProhibitedIp('3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff'), false, 'Adjacent address below 3fff::/20');

      // 5f00::/16 Segment Routing SIDs (RFC 9602) boundaries
      for (const srv6 of ['5f00::', '5f00::1', '5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff']) {
        assert.equal(isProhibitedIp(srv6), true, `Expected ${srv6} (5f00::/16) to be prohibited`);
      }

      // Globally reachable IANA IPv6 special-purpose addresses remain allowed
      for (const reachable of ['2001:1::1', '2001:3::1', '2001:4:112::1', '2001:5::1', '2620:4f:8000::1']) {
        assert.equal(isProhibitedIp(reachable), false, `Globally reachable ${reachable} should not be blindly blocked`);
      }

      // Socket-level connected IP verification blocks 3fff::1 / 5f00::1 before sending request bytes; loopback restricted to mock flag
      const d432 = path.join(baseTmp, 'ef432');
      const st = createStore(d432);
      const subDoc = st.registerSubscription({ consumerId: 'c-doc', callbackUrl: 'https://doc.example.test/hook', secret: s432Secret });
      const subSr = st.registerSubscription({ consumerId: 'c-sr', callbackUrl: 'https://sr.example.test/hook', secret: s432Secret });
      st.setPaused(true); // seq 1

      for (const [subObj, badRemote] of [[subDoc, '3fff::1'], [subSr, '5f00::1']]) {
        let sent = false;
        const disp = createWebhookDispatcher(st, {
          allowLoopbackMockCallbacksForTest: false,
          dnsLookup: async () => [{ address: '2606:4700:4700::1111', family: 6 }],
          httpRequestFn: () => {
            const req = new EventEmitter();
            req.setTimeout = () => {};
            req.end = () => { sent = true; };
            req.destroy = (e) => req.emit('error', e);
            process.nextTick(() => {
              const sock = new EventEmitter();
              sock.connecting = false;
              sock.remoteAddress = badRemote;
              sock.destroy = (e) => req.emit('error', e);
              req.emit('socket', sock);
            });
            return req;
          },
        });
        const out = await disp.dispatchSubscription(st.getDeliverableSubscriptions().find((s) => s.subscriptionId === subObj.subscriptionId));
        assert.equal(out.outcome, 'SSRF_BLOCKED');
        assert.equal(sent, false);
      }

      // Loopback ::1 rejected without allowLoopbackMockCallbacksForTest
      const subLoop = st.registerSubscription({ consumerId: 'c-loop', callbackUrl: 'https://loop.example.test/hook', secret: s432Secret });
      st.setPaused(false); // seq 2
      const dispNoMock = createWebhookDispatcher(st, {
        allowLoopbackMockCallbacksForTest: false,
        dnsLookup: async () => [{ address: '::1', family: 6 }],
      });
      assert.equal((await dispNoMock.dispatchSubscription(st.getDeliverableSubscriptions().find((s) => s.subscriptionId === subLoop.subscriptionId))).outcome, 'SSRF_BLOCKED');

      results['EF-4.3.2'] = 'PASS (3fff::/20 & 5f00::/16 blocked, adjacent & globally-reachable IPv6 allowed, socket-IP & loopback guard enforced)';
    }

    // EF-4.3.3: IANA IPv6 Reachability vs Broker Policy Regression Tests
    {
      // Intentional conservative blocks despite IANA Globally Reachable=True:
      // 1. 64:ff9b::/96 (NAT64 well-known) blocked even when embedding a public IPv4 address
      assert.equal(isProhibitedIp('64:ff9b::93.184.216.34'), true, '64:ff9b::/96 must remain blocked by Broker policy');
      assert.equal(isProhibitedIp('64:ff9b::10.0.0.1'), true);
      // 2. 2001:20::/28 (ORCHIDv2) blocked by Broker conservative policy
      assert.equal(isProhibitedIp('2001:20::1'), true, '2001:20::/28 must remain blocked by Broker policy');
      assert.equal(isProhibitedIp('2001:2f:ffff:ffff:ffff:ffff:ffff:ffff'), true);

      // Globally reachable IANA special-purpose ranges that remain allowed:
      // 2001:30::/28 (DETs, RFC 9374) + previously verified 2001:1::1, 2001:3::1, 2001:4:112::1, 2001:5::1, 2620:4f:8000::1
      assert.equal(isProhibitedIp('2001:30::1'), false, '2001:30::/28 (DETs) is globally reachable and remains allowed');
      assert.equal(isProhibitedIp('2001:3f:ffff:ffff:ffff:ffff:ffff:ffff'), false);

      results['EF-4.3.3'] = 'PASS (64:ff9b::/96 & 2001:20::/28 conservative blocks locked, 2001:30::/28 DETs allowed)';
    }

    // EF-4.4.1: Reserved Pull Consumer ID Isolation
    {
      const d441 = path.join(baseTmp, 'ef441');
      const wTok = `tok_w441_${crypto.randomBytes(6).toString('hex')}`;
      const oTok = `tok_o441_${crypto.randomBytes(6).toString('hex')}`;
      const pTok = `tok_p441_${crypto.randomBytes(6).toString('hex')}`;
      const oAuth = { authorization: `Bearer ${oTok}` };
      const pAuth = { authorization: `Bearer ${pTok}` };
      const wAuth = { authorization: `Bearer ${wTok}` };
      const s441Secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;

      const b441 = await startBroker({ port: 5761, stateDir: d441, token: wTok, ownerToken: oTok, petToken: pTok });
      try {
        // Register & advance Pull Consumers (pet, orch, owner)
        b441.store.registerConsumer('pet', 0);
        b441.store.registerConsumer('orch', 0);
        b441.store.registerConsumer('owner', 0);
        b441.store.setPaused(true); // seq 1
        assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', pAuth, { ackSeq: 1 })).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', '/consumers/orch/ack', wAuth, { ackSeq: 1 })).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', '/consumers/owner/ack', oAuth, { ackSeq: 1 })).statusCode, 200);

        const consBefore = fs.readFileSync(path.join(d441, 'consumers.json'), 'utf8');
        const subsExistBefore = fs.existsSync(path.join(d441, 'subscriptions.json'));

        // Negative cases: reserved pull consumer IDs rejected before any persistence mutation
        for (const reservedId of ['pet', 'orch', 'owner', 'PET']) {
          const rej = await httpReq(5761, 'POST', '/subscriptions', oAuth, {
            consumerId: reservedId,
            callbackUrl: 'https://example.com/reserved',
            secret: s441Secret,
          });
          assert.equal(rej.statusCode, 400, `Expected 400 for reserved consumerId ${reservedId}`);
          assert.equal(rej.json.error, 'RESERVED_CONSUMER_ID');
          assert.equal(b441.store.listSubscriptions().length, 0);
          assert.equal(fs.existsSync(path.join(d441, 'subscriptions.json')), subsExistBefore);
          assert.equal(fs.readFileSync(path.join(d441, 'consumers.json'), 'utf8'), consBefore);
          assert.equal(b441.store.getConsumers().pet.entitled, true);
          assert.equal(b441.store.getConsumers().pet.lastAckedSeq, 1);
          assert.equal(b441.store.getConsumers().orch.entitled, true);
          assert.equal(b441.store.getConsumers().orch.lastAckedSeq, 1);
          assert.equal(b441.store.getConsumers().owner.entitled, true);
          assert.equal(b441.store.getConsumers().owner.lastAckedSeq, 1);
        }

        // Positive cases: non-reserved consumerId registers, transitions, and unpins without affecting pet/orch/owner
        const okReg = await httpReq(5761, 'POST', '/subscriptions', oAuth, {
          consumerId: 'chatgpt-441',
          callbackUrl: 'https://example.com/ok441',
          secret: s441Secret,
        });
        assert.equal(okReg.statusCode, 201);
        const subId = okReg.json.subscription.subscriptionId;

        await httpReq(5761, 'POST', `/subscriptions/${subId}/transition`, oAuth, { targetState: 'EXPIRATION_PENDING', reason: 'test_441' });
        const unpinRes = await httpReq(5761, 'POST', `/subscriptions/${subId}/unpin`, oAuth, { reason: 'done_441' });
        assert.equal(unpinRes.statusCode, 200);
        assert.equal(unpinRes.json.ok, true);

        // Pull consumers remain entitled and unaffected; ACK continues working
        b441.store.setPaused(false);
        const nextSeq = b441.store.getEventFoundationSnapshot().lastCommittedSeq;
        for (let s = 2; s <= nextSeq; s++) {
          assert.equal((await httpReq(5761, 'POST', '/consumers/pet/ack', pAuth, { ackSeq: s })).statusCode, 200);
        }
        assert.equal(b441.store.getConsumers().pet.entitled, true);
        assert.equal(b441.store.getConsumers().pet.lastAckedSeq, nextSeq);
        assert.equal(b441.store.getConsumers().orch.entitled, true);
        assert.equal(b441.store.getConsumers().owner.entitled, true);
      } finally {
        await b441.close();
      }

      results['EF-4.4.1'] = 'PASS (pet/orch/owner rejected 400 RESERVED_CONSUMER_ID without mutation; valid sub & pull consumers unaffected)';
    }

    // P1-14: Worker Failure Reporting (POST /tasks/:id/fail) & broker_report_failure MCP
    {
      const d14 = path.join(baseTmp, 'p114');
      const wTok = `tok_w114_${crypto.randomBytes(6).toString('hex')}`;
      const oTok = `tok_o114_${crypto.randomBytes(6).toString('hex')}`;
      const pTok = `tok_p114_${crypto.randomBytes(6).toString('hex')}`;
      const wAuth = { authorization: `Bearer ${wTok}` };
      const oAuth = { authorization: `Bearer ${oTok}` };
      const pAuth = { authorization: `Bearer ${pTok}` };

      let b14 = await startBroker({ port: 5761, stateDir: d14, token: wTok, ownerToken: oTok, petToken: pTok });
      let failedTaskId;
      let failedTaskGen;
      try {
        // 1. Unknown task -> 404
        const unk = await httpReq(5761, 'POST', '/tasks/tsk-doesnotexist/fail', wAuth, {
          executionGen: 1,
          reason: 'missing task',
        });
        assert.equal(unk.statusCode, 404);

        // Create task -> AWAITING_APPROVAL (non-RUNNING rejected 409)
        const c1 = await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p114-1', summary: 'fail test 1' });
        assert.equal(c1.statusCode, 201);
        const t1Id = c1.json.task.id;
        failedTaskId = t1Id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'too early' })).statusCode, 409);

        // Approve -> QUEUED (non-RUNNING rejected 409)
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/approve`, oAuth, {})).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'still queued' })).statusCode, 409);

        // Pull -> RUNNING (gen 1)
        const pulled1 = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(pulled1.statusCode, 200);
        assert.equal(pulled1.json.task.state, 'RUNNING');
        assert.equal(pulled1.json.task.executionGen, 1);
        failedTaskGen = pulled1.json.task.executionGen;

        // 3. Pet cannot report failure -> 403
        const petFail = await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, pAuth, { executionGen: 1, reason: 'pet blocked' });
        assert.equal(petFail.statusCode, 403);

        // 4. Wrong generation -> 409
        const wrongGen = await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 99, reason: 'wrong gen' });
        assert.equal(wrongGen.statusCode, 409);

        // 6. Missing / invalid reason or generation -> 400
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 0, reason: 'bad gen' })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: '1', reason: 'bad gen type' })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: '' })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: '   ' })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1 })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'bad code', errorCode: 'bad code with spaces' })).statusCode, 400);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'bad exit', exitCode: '3' })).statusCode, 400);

        // 7. Excessive input -> 413
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'x'.repeat(257) })).statusCode, 413);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'too long code', errorCode: 'E'.repeat(65) })).statusCode, 413);

        // 1. Worker reports failure for active generation -> RUNNING -> FAILED
        const wFail = await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, {
          executionGen: 1,
          reason: 'CLI exited with print timeout',
          errorCode: 'PRINT_TIMEOUT',
          exitCode: 3,
        });
        assert.equal(wFail.statusCode, 200);
        assert.equal(wFail.json.task.state, 'FAILED');
        assert.equal(wFail.json.task.executionGen, 1);
        assert.equal(wFail.json.task.leaseExpiresAt, null);
        assert.equal(wFail.json.task.failureDetails.reportedBy, 'worker');
        assert.equal(wFail.json.task.failureDetails.reason, 'CLI exited with print timeout');
        assert.equal(wFail.json.task.failureDetails.errorCode, 'PRINT_TIMEOUT');
        assert.equal(wFail.json.task.failureDetails.exitCode, 3);
        assert.equal(wFail.json.task.failureDetails.processTerminationVerified, false);

        // Re-reporting on FAILED task -> 409; no automatic requeue
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/fail`, wAuth, { executionGen: 1, reason: 'duplicate' })).statusCode, 409);
        assert.equal((await httpReq(5761, 'GET', '/tasks/next', wAuth)).json.task, null);

        // 9. Event & ownerAttention consistency
        const snap1 = b14.store.getEventFoundationSnapshot();
        const failEvts = snap1.events.filter((e) => e.taskId === t1Id && e.eventType === 'task.failed');
        assert.equal(failEvts.length, 1);
        assert.equal(failEvts[0].executionGen, 1);
        assert.equal(failEvts[0].requiresOwnerAction, true);
        assert.equal(failEvts[0].payload.reason, 'CLI exited with print timeout');
        assert.equal(failEvts[0].payload.reportedBy, 'worker');
        const openAtt = snap1.ownerAttention.filter((a) => a.taskId === t1Id && a.resolvedAt === null);
        assert.equal(openAtt.length, 1);
        assert.equal(openAtt[0].stateAtEmit, 'FAILED');

        // 2. Owner can report failure for an active generation
        const c2 = await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p114-2', summary: 'owner fail test' });
        assert.equal(c2.statusCode, 201);
        const t2Id = c2.json.task.id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t2Id}/approve`, oAuth, {})).statusCode, 200);
        const pulled2 = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(pulled2.json.task.executionGen, 1);
        const oFail = await httpReq(5761, 'POST', `/tasks/${t2Id}/fail`, oAuth, {
          executionGen: 1,
          reason: 'Owner reported execution failure',
        });
        assert.equal(oFail.statusCode, 200);
        assert.equal(oFail.json.task.state, 'FAILED');
        assert.equal(oFail.json.task.failureDetails.reportedBy, 'owner');

        // 11. Stale execution cannot overwrite a later generation (use dedicated short-lease broker for deterministic expiry)
        const d14gen = path.join(baseTmp, 'p114gen');
        const b14gen = await startBroker({ port: 5762, stateDir: d14gen, token: wTok, ownerToken: oTok, leaseMs: 80 });
        try {
          const c3 = await httpReq(5762, 'POST', '/tasks', oAuth, { idempotencyKey: 'p114-3', summary: 'stale gen test' });
          const t3Id = c3.json.task.id;
          assert.equal((await httpReq(5762, 'POST', `/tasks/${t3Id}/approve`, oAuth, {})).statusCode, 200);
          const pulled3a = await httpReq(5762, 'GET', '/tasks/next', wAuth);
          assert.equal(pulled3a.json.task.executionGen, 1);
          await new Promise((r) => setTimeout(r, 150));
          assert.equal((await httpReq(5762, 'GET', `/tasks/${t3Id}`, oAuth)).json.task.state, 'INTERRUPTED');
          assert.equal((await httpReq(5762, 'POST', `/tasks/${t3Id}/approve`, oAuth, {})).statusCode, 200);
          const pulled3b = await httpReq(5762, 'GET', '/tasks/next', wAuth);
          assert.equal(pulled3b.json.task.executionGen, 2);
          // Stale gen 1 fail rejected 409; gen 2 remains RUNNING
          const staleFail = await httpReq(5762, 'POST', `/tasks/${t3Id}/fail`, wAuth, { executionGen: 1, reason: 'stale worker' });
          assert.equal(staleFail.statusCode, 409);
          assert.equal((await httpReq(5762, 'GET', `/tasks/${t3Id}`, wAuth)).json.task.state, 'RUNNING');
          assert.equal((await httpReq(5762, 'GET', `/tasks/${t3Id}`, wAuth)).json.task.executionGen, 2);
        } finally {
          await b14gen.close();
        }

        // 12. MCP broker_report_failure maps to POST /tasks/:id/fail and propagates errors
        const c4 = await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p114-4', summary: 'mcp fail test' });
        const t4Id = c4.json.task.id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t4Id}/approve`, oAuth, {})).statusCode, 200);
        const pulled4 = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(pulled4.json.task.executionGen, 1);

        const mcp = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'broker-mcp.js')], {
          env: { ...process.env, BROKER_PORT: '5761', BROKER_API_TOKEN: wTok },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const mcpLines = [];
        mcp.stdout.setEncoding('utf8');
        let mcpBuf = '';
        mcp.stdout.on('data', (chunk) => {
          mcpBuf += chunk;
          let nl;
          while ((nl = mcpBuf.indexOf('\n')) !== -1) {
            const line = mcpBuf.slice(0, nl).trim();
            mcpBuf = mcpBuf.slice(nl + 1);
            if (line) mcpLines.push(JSON.parse(line));
          }
        });
        const mcpRpc = async (id, method, params) => {
          const before = mcpLines.length;
          mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          for (let i = 0; i < 60; i++) {
            if (mcpLines.length > before) return mcpLines[mcpLines.length - 1];
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error(`MCP timeout for ${method}`);
        };
        try {
          await mcpRpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p114', version: '1' } });
          mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          const staleMcp = await mcpRpc(2, 'tools/call', {
            name: 'broker_report_failure',
            arguments: { taskId: t4Id, executionGen: 99, reason: 'stale via mcp' },
          });
          assert.equal(staleMcp.result.isError, true);
          const okMcp = await mcpRpc(3, 'tools/call', {
            name: 'broker_report_failure',
            arguments: { taskId: t4Id, executionGen: 1, reason: 'mcp failure report', errorCode: 'MCP_FAIL', exitCode: 1 },
          });
          assert.equal(okMcp.result.isError, undefined);
          assert.equal(okMcp.result.structuredContent.task.state, 'FAILED');
          assert.equal(okMcp.result.structuredContent.task.failureDetails.errorCode, 'MCP_FAIL');
        } finally {
          await new Promise((resolve) => { mcp.once('exit', resolve); mcp.stdin.end(); });
        }
      } finally {
        await b14.close();
      }

      // 8 & 10. FAILED state & failureDetails persist after restart; Owner can ack-failure
      b14 = await startBroker({ port: 5761, stateDir: d14, token: wTok, ownerToken: oTok, petToken: pTok });
      try {
        const afterRestart = await httpReq(5761, 'GET', `/tasks/${failedTaskId}`, oAuth);
        assert.equal(afterRestart.statusCode, 200);
        assert.equal(afterRestart.json.task.state, 'FAILED');
        assert.equal(afterRestart.json.task.failureDetails.reason, 'CLI exited with print timeout');
        assert.equal(afterRestart.json.task.failureDetails.processTerminationVerified, false);

        const ackRes = await httpReq(5761, 'POST', `/tasks/${failedTaskId}/ack-failure`, oAuth, {
          executionGen: failedTaskGen,
          reason: 'owner reviewed worker failure',
        });
        assert.equal(ackRes.statusCode, 200);
        assert.equal(ackRes.json.task.failureAudit.executionGen, failedTaskGen);
        const snapAfterAck = b14.store.getEventFoundationSnapshot();
        assert.equal(snapAfterAck.ownerAttention.filter((a) => a.taskId === failedTaskId && a.resolvedAt === null).length, 0);
      } finally {
        await b14.close();
      }

      results['P1-14'] = 'PASS (POST /tasks/:id/fail worker/owner auth, gen fencing, bounds, restart persistence, ack-failure, MCP parity)';
    }

    // P1-15: Idempotent Cancellation Acknowledgment (POST /tasks/:id/cancel-ack)
    {
      const d15 = path.join(baseTmp, 'p115');
      const wTok = `tok_w115_${crypto.randomBytes(6).toString('hex')}`;
      const oTok = `tok_o115_${crypto.randomBytes(6).toString('hex')}`;
      const wAuth = { authorization: `Bearer ${wTok}` };
      const oAuth = { authorization: `Bearer ${oTok}` };

      const b15 = await startBroker({ port: 5761, stateDir: d15, token: wTok, ownerToken: oTok });
      try {
        const c = await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p115-1', summary: 'cancel ack idempotency' });
        const tid = c.json.task.id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/approve`, oAuth, {})).statusCode, 200);
        // Wrong state (QUEUED) -> 409
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/cancel-ack`, wAuth, { executionGen: 1 })).statusCode, 409);

        const pulled = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(pulled.json.task.executionGen, 1);
        // Wrong state (RUNNING) -> 409
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/cancel-ack`, wAuth, { executionGen: 1 })).statusCode, 409);

        // Request cancel -> CANCELLING
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/cancel`, oAuth, {})).statusCode, 200);

        // 5. Stale generation -> 409
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/cancel-ack`, wAuth, { executionGen: 99 })).statusCode, 409);

        // 1. First acknowledgment succeeds
        const ack1 = await httpReq(5761, 'POST', `/tasks/${tid}/cancel-ack`, wAuth, { executionGen: 1 });
        assert.equal(ack1.statusCode, 200);
        assert.equal(ack1.json.task.state, 'CANCELLING');
        assert.ok(ack1.json.task.cancelAckAt);
        const firstAckAt = ack1.json.task.cancelAckAt;
        const seqAfterFirst = b15.store.getEventFoundationSnapshot().lastCommittedSeq;

        await new Promise((r) => setTimeout(r, 20));

        // 2, 3, 4. Repeated acknowledgment is idempotent, appends no event, preserves original cancelAckAt
        const ack2 = await httpReq(5761, 'POST', `/tasks/${tid}/cancel-ack`, wAuth, { executionGen: 1 });
        assert.equal(ack2.statusCode, 200);
        assert.equal(ack2.json.task.state, 'CANCELLING');
        assert.equal(ack2.json.task.cancelAckAt, firstAckAt);
        const snap2 = b15.store.getEventFoundationSnapshot();
        assert.equal(snap2.lastCommittedSeq, seqAfterFirst);
        assert.equal(snap2.events.filter((e) => e.taskId === tid && e.eventType === 'task.cancel_acked').length, 1);

        // 7. Acknowledgment alone does not transition to CANCELLED; cancel-confirm without verifier still 409
        assert.equal((await httpReq(5761, 'GET', `/tasks/${tid}`, wAuth)).json.task.state, 'CANCELLING');
        assert.equal((await httpReq(5761, 'POST', `/tasks/${tid}/cancel-confirm`, wAuth, { executionGen: 1, evidence: { verified: true, source: 'fake', taskId: tid, executionGen: 1 } })).statusCode, 409);

        // Older generation cannot affect a newer generation (short-lease broker for deterministic expiry)
        const d15gen = path.join(baseTmp, 'p115gen');
        const b15gen = await startBroker({ port: 5762, stateDir: d15gen, token: wTok, ownerToken: oTok, leaseMs: 80 });
        try {
          const c2 = await httpReq(5762, 'POST', '/tasks', oAuth, { idempotencyKey: 'p115-2', summary: 'cancel ack gen fencing' });
          const tid2 = c2.json.task.id;
          assert.equal((await httpReq(5762, 'POST', `/tasks/${tid2}/approve`, oAuth, {})).statusCode, 200);
          assert.equal((await httpReq(5762, 'GET', '/tasks/next', wAuth)).json.task.executionGen, 1);
          await new Promise((r) => setTimeout(r, 150));
          assert.equal((await httpReq(5762, 'GET', `/tasks/${tid2}`, oAuth)).json.task.state, 'INTERRUPTED');
          assert.equal((await httpReq(5762, 'POST', `/tasks/${tid2}/approve`, oAuth, {})).statusCode, 200);
          const pulled2 = await httpReq(5762, 'GET', '/tasks/next', wAuth);
          assert.equal(pulled2.json.task.executionGen, 2);
          assert.equal(pulled2.json.task.cancelAckAt, null);
          assert.equal((await httpReq(5762, 'POST', `/tasks/${tid2}/cancel`, oAuth, {})).statusCode, 200);
          assert.equal((await httpReq(5762, 'POST', `/tasks/${tid2}/cancel-ack`, wAuth, { executionGen: 1 })).statusCode, 409);
          assert.equal((await httpReq(5762, 'GET', `/tasks/${tid2}`, wAuth)).json.task.cancelAckAt, null);
        } finally {
          await b15gen.close();
        }
      } finally {
        await b15.close();
      }

      results['P1-15'] = 'PASS (cancel-ack idempotent, single event, immutable cancelAckAt, stale gen/state rejected 409)';
    }

    // P1-16: P1-F03 (broker_cancel_confirm schema + POST /tasks/next) & P1-F04 (paused metadata)
    {
      const confirmTool = TOOLS.find((t) => t.name === 'broker_cancel_confirm');
      assert.ok(confirmTool);
      assert.equal(confirmTool.annotations.readOnlyHint, false);
      assert.deepEqual(Object.keys(confirmTool.inputSchema.properties), ['taskId', 'executionGen']);
      assert.deepEqual(confirmTool.inputSchema.required, ['taskId', 'executionGen']);
      assert.equal(Object.hasOwn(confirmTool.inputSchema.properties, 'evidence'), false);

      // Verify MCP wire requests for broker_next_task (POST /tasks/next) & broker_cancel_confirm (no evidence field)
      const recordedReqs = [];
      const spyServer = http.createServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          recordedReqs.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ task: null, paused: false }));
        });
      });
      await new Promise((resolve) => spyServer.listen(0, '127.0.0.1', resolve));
      const spyPort = spyServer.address().port;
      try {
        const mcpSpy = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'broker-mcp.js')], {
          env: { ...process.env, BROKER_PORT: String(spyPort), BROKER_API_TOKEN: 'tok-spy' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const spyLines = [];
        mcpSpy.stdout.setEncoding('utf8');
        let spyBuf = '';
        mcpSpy.stdout.on('data', (chunk) => {
          spyBuf += chunk;
          let nl;
          while ((nl = spyBuf.indexOf('\n')) !== -1) {
            const line = spyBuf.slice(0, nl).trim();
            spyBuf = spyBuf.slice(nl + 1);
            if (line) spyLines.push(JSON.parse(line));
          }
        });
        const spyRpc = async (id, method, params) => {
          const before = spyLines.length;
          mcpSpy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          for (let i = 0; i < 60; i++) {
            if (spyLines.length > before) return spyLines[spyLines.length - 1];
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error(`MCP spy timeout for ${method}`);
        };
        try {
          await spyRpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p116-spy', version: '1' } });
          mcpSpy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          const nextRes = await spyRpc(2, 'tools/call', { name: 'broker_next_task', arguments: {} });
          assert.equal(nextRes.result.isError, undefined);
          assert.equal(nextRes.result.structuredContent.paused, false);

          const ccRes = await spyRpc(3, 'tools/call', {
            name: 'broker_cancel_confirm',
            arguments: { taskId: 'tsk-spy', executionGen: 1 },
          });
          assert.equal(ccRes.result.isError, undefined);
        } finally {
          await new Promise((resolve) => { mcpSpy.once('exit', resolve); mcpSpy.stdin.end(); });
        }
        assert.equal(recordedReqs.length, 2);
        assert.equal(recordedReqs[0].method, 'POST');
        assert.equal(recordedReqs[0].url, '/tasks/next');
        assert.equal(recordedReqs[1].method, 'POST');
        assert.equal(recordedReqs[1].url, '/tasks/tsk-spy/cancel-confirm');
        assert.deepEqual(recordedReqs[1].body, { executionGen: 1 });
        assert.equal(Object.hasOwn(recordedReqs[1].body, 'evidence'), false);
      } finally {
        await new Promise((resolve) => spyServer.close(resolve));
      }

      // Real Broker tests: POST /tasks/next, deprecated GET /tasks/next, paused metadata, and cancel-confirm
      const d16 = path.join(baseTmp, 'p116');
      const wTok = `tok_w116_${crypto.randomBytes(6).toString('hex')}`;
      const oTok = `tok_o116_${crypto.randomBytes(6).toString('hex')}`;
      const pTok = `tok_p116_${crypto.randomBytes(6).toString('hex')}`;
      const wAuth = { authorization: `Bearer ${wTok}` };
      const oAuth = { authorization: `Bearer ${oTok}` };
      const pAuth = { authorization: `Bearer ${pTok}` };

      const b16 = await startBroker({ port: 5761, stateDir: d16, token: wTok, ownerToken: oTok, petToken: pTok });
      try {
        // Pet rejected 403 on both POST and GET /tasks/next
        assert.equal((await httpReq(5761, 'POST', '/tasks/next', pAuth, {})).statusCode, 403);
        assert.equal((await httpReq(5761, 'GET', '/tasks/next', pAuth)).statusCode, 403);

        // Unpaused + empty queue (POST and GET)
        const emptyPost = await httpReq(5761, 'POST', '/tasks/next', wAuth, {});
        assert.equal(emptyPost.statusCode, 200);
        assert.deepEqual(emptyPost.json, { task: null, paused: false });

        const emptyGet = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(emptyGet.statusCode, 200);
        assert.equal(emptyGet.headers.deprecation, 'true');
        assert.deepEqual(emptyGet.json, { task: null, paused: false });

        // Create & approve task 1 and task 2
        const t1Id = (await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p116-1', summary: 'post next' })).json.task.id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/approve`, oAuth, {})).statusCode, 200);
        const t2Id = (await httpReq(5761, 'POST', '/tasks', oAuth, { idempotencyKey: 'p116-2', summary: 'get next' })).json.task.id;
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t2Id}/approve`, oAuth, {})).statusCode, 200);

        // Paused + queued tasks: neither POST nor GET claims a task; paused === true
        assert.equal((await httpReq(5761, 'POST', '/pause', oAuth, { paused: true })).statusCode, 200);
        const pausedPost = await httpReq(5761, 'POST', '/tasks/next', wAuth, {});
        assert.equal(pausedPost.statusCode, 200);
        assert.deepEqual(pausedPost.json, { task: null, paused: true });
        const pausedGet = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(pausedGet.statusCode, 200);
        assert.equal(pausedGet.headers.deprecation, 'true');
        assert.deepEqual(pausedGet.json, { task: null, paused: true });
        assert.equal((await httpReq(5761, 'GET', `/tasks/${t1Id}`, oAuth)).json.task.state, 'QUEUED');
        assert.equal((await httpReq(5761, 'GET', `/tasks/${t1Id}`, oAuth)).json.task.executionGen, 0);

        // Unpause -> POST /tasks/next claims t1 once (executionGen === 1, paused === false)
        assert.equal((await httpReq(5761, 'POST', '/pause', oAuth, { paused: false })).statusCode, 200);
        const claim1 = await httpReq(5761, 'POST', '/tasks/next', wAuth, {});
        assert.equal(claim1.statusCode, 200);
        assert.equal(claim1.json.paused, false);
        assert.equal(claim1.json.task.id, t1Id);
        assert.equal(claim1.json.task.state, 'RUNNING');
        assert.equal(claim1.json.task.executionGen, 1);

        // Legacy GET /tasks/next claims t2 once (executionGen === 1, paused === false) and cannot claim t1 again
        const claim2 = await httpReq(5761, 'GET', '/tasks/next', wAuth);
        assert.equal(claim2.statusCode, 200);
        assert.equal(claim2.headers.deprecation, 'true');
        assert.equal(claim2.json.paused, false);
        assert.equal(claim2.json.task.id, t2Id);
        assert.equal(claim2.json.task.state, 'RUNNING');
        assert.equal(claim2.json.task.executionGen, 1);

        // Subsequent claim sees empty unpaused queue (neither task claimed twice)
        const afterAll = await httpReq(5761, 'POST', '/tasks/next', wAuth, {});
        assert.deepEqual(afterAll.json, { task: null, paused: false });

        // cancel-confirm without verifier still fails closed 409
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/cancel`, oAuth, {})).statusCode, 200);
        assert.equal((await httpReq(5761, 'POST', `/tasks/${t1Id}/cancel-confirm`, wAuth, { executionGen: 1 })).statusCode, 409);
      } finally {
        await b16.close();
      }

      // Configured trusted verifier behavior remains unchanged when called without evidence
      const d16v = path.join(baseTmp, 'p116v');
      const b16v = await startBroker({
        port: 5762,
        stateDir: d16v,
        token: wTok,
        ownerToken: oTok,
        terminationVerifier: async ({ taskId, executionGen, requestId }) => ({
          verified: true,
          active: false,
          taskId,
          executionGen,
          requestId,
        }),
      });
      try {
        const tvId = (await httpReq(5762, 'POST', '/tasks', oAuth, { idempotencyKey: 'p116-v', requestId: 'req-p116v', summary: 'verifier check' })).json.task.id;
        assert.equal((await httpReq(5762, 'POST', `/tasks/${tvId}/approve`, oAuth, {})).statusCode, 200);
        assert.equal((await httpReq(5762, 'POST', '/tasks/next', wAuth, {})).json.task.executionGen, 1);
        assert.equal((await httpReq(5762, 'POST', `/tasks/${tvId}/cancel`, oAuth, {})).statusCode, 200);
        const confirmed = await httpReq(5762, 'POST', `/tasks/${tvId}/cancel-confirm`, wAuth, { executionGen: 1 });
        assert.equal(confirmed.statusCode, 200);
        assert.equal(confirmed.json.task.state, 'CANCELLED');
      } finally {
        await b16v.close();
      }

      results['P1-16'] = 'PASS (P1-F03 broker_cancel_confirm schema + POST /tasks/next + deprecated GET + P1-F04 paused metadata)';
    }
  } finally {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }

  assert.equal(await isPortOpen(5761), false);
  console.log(JSON.stringify({ ok: true, results }, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const MAX_IPC_BYTES = 64 * 1024;
const MAX_DOC_READ_BYTES = 32 * 1024;
const MAX_DOC_LIST_ENTRIES = 200;

const AUDIT_MODES = Object.freeze({
  PERSISTENT: 'PERSISTENT',
  MEMORY_ONLY_TEST: 'MEMORY_ONLY_TEST',
});

const AUDIT_SCOPE = 'MOCK_CORE_BRIDGE_NON_PRODUCTION';

const TOOL_TO_ACTION = Object.freeze({
  gov_project_list: 'project.list',
  gov_project_summary: 'project.summary',
  gov_doc_list: 'doc.list',
  gov_doc_read: 'doc.read',
  gov_task_list: 'task.list',
  gov_task_status: 'task.status',
  gov_evidence_status: 'evidence.status',
  gov_system_health: 'system.health',
  gov_task_submit_inbox: 'task.submit_inbox',
});

const APPROVED_TOOLS = Object.freeze(Object.keys(TOOL_TO_ACTION));

const FORBIDDEN_ACTIONS = Object.freeze([
  'task.approve',
  'task.reject',
  'terminal',
  'execute_code',
  'delegate_task',
  'write_file',
  'patch',
  'browser_navigate',
  'browser_click',
  'cron',
  'yolo',
]);

const PROTECTED_SEGMENTS = Object.freeze([
  '.git',
  'credentials',
  'state',
]);

function isProtectedName(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower) return false;
  if (PROTECTED_SEGMENTS.includes(lower)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower.endsWith('.dpapi.json')) return true;
  return false;
}

function hasProtectedPathSegment(relOrAbsPath) {
  const parts = String(relOrAbsPath || '').split(/[\\/]+/).filter(Boolean);
  return parts.some((part) => isProtectedName(part));
}

function isInsideCanonicalRoot(candidateRealPath, canonicalRoot) {
  const rel = path.relative(canonicalRoot, candidateRealPath);
  if (rel === '') return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function redactArgsSummary(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { kind: typeof args };
  }
  const summary = {};
  for (const [k, v] of Object.entries(args)) {
    const lk = k.toLowerCase();
    if (lk.includes('token') || lk.includes('secret') || lk.includes('password') || lk.includes('key') && lk !== 'idempotencykey') {
      summary[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      summary[k] = v.length > 120 ? `${v.slice(0, 120)}...(truncated)` : v;
    } else {
      summary[k] = v;
    }
  }
  return summary;
}

function appendDurableJsonl(auditLogPath, record) {
  const dir = path.dirname(auditLogPath);
  fs.mkdirSync(dir, { recursive: true });
  const line = `${JSON.stringify(record)}\n`;
  const fd = fs.openSync(auditLogPath, 'a');
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function createMockCoreBridge({
  projectRoot = process.cwd(),
  allowedReadRoots = null,
  auditMode = AUDIT_MODES.PERSISTENT,
  auditLogPath = null,
  appendDurableFn = appendDurableJsonl,
  seedProjects = null,
  seedTasks = null,
  seedEvidence = null,
  systemHealth = null,
} = {}) {
  if (auditMode !== AUDIT_MODES.PERSISTENT && auditMode !== AUDIT_MODES.MEMORY_ONLY_TEST) {
    throw new Error(`INVALID_AUDIT_MODE: ${auditMode}`);
  }
  const normalizedAuditPath = typeof auditLogPath === 'string' && auditLogPath.trim()
    ? auditLogPath.trim()
    : null;
  if (auditMode === AUDIT_MODES.PERSISTENT) {
    if (!normalizedAuditPath) {
      throw new Error('AUDIT_LOG_PATH_REQUIRED: persistent audit mode requires auditLogPath');
    }
    if (fs.existsSync(normalizedAuditPath) && fs.statSync(normalizedAuditPath).isDirectory()) {
      throw new Error('AUDIT_LOG_PATH_INVALID: auditLogPath cannot be a directory');
    }
  }
  const canonicalProjectRoot = fs.realpathSync(projectRoot);
  const rawRoots = Array.isArray(allowedReadRoots) && allowedReadRoots.length > 0
    ? allowedReadRoots
    : [canonicalProjectRoot];
  const canonicalRoots = rawRoots.map((r) => fs.realpathSync(r));

  const projects = Array.isArray(seedProjects)
    ? seedProjects.map((p) => ({ ...p }))
    : [
        {
          projectId: 'governance',
          name: 'Governance V2 Prototype',
          status: 'ACTIVE',
          rootPath: canonicalProjectRoot,
        },
      ];

  const tasks = Array.isArray(seedTasks) ? seedTasks.map((t) => ({ ...t })) : [];
  const idempotencyMap = new Map();
  for (const t of tasks) {
    if (t.idempotencyKey) {
      idempotencyMap.set(t.idempotencyKey, t);
    }
  }

  const evidenceRecords = Array.isArray(seedEvidence)
    ? seedEvidence.map((e) => ({ ...e }))
    : [
        {
          evidenceId: 'ev-core-store',
          subject: 'core-store',
          state: 'PRESENT',
          collectedAtUtc: new Date().toISOString(),
        },
      ];

  const healthSnapshot = systemHealth
    ? { ...systemHealth }
    : {
        coreStatus: 'HEALTHY',
        gatewayStatus: 'ISOLATED_MOCK_BRIDGE',
        approvalAuthority: 'OWNER_DESKTOP_REQUIRED',
      };

  const memoryAuditLog = [];

  function writeAudit(entry) {
    const record = {
      timestampUtc: new Date().toISOString(),
      auditMode,
      auditScope: AUDIT_SCOPE,
      ...entry,
    };
    if (auditMode === AUDIT_MODES.PERSISTENT) {
      try {
        appendDurableFn(normalizedAuditPath, record);
      } catch (err) {
        return {
          ok: false,
          errorCode: (err && err.code) ? String(err.code) : 'AUDIT_WRITE_FAILED',
          message: err ? err.message : 'Durable audit write failed',
        };
      }
    }
    memoryAuditLog.push(record);
    return { ok: true, record };
  }

  function auditFailureResponse(requestId, auditRes) {
    return {
      jsonrpc: '2.0',
      id: requestId,
      error: {
        code: -32099,
        message: 'AUDIT_PERSISTENCE_FAILED',
        data: {
          reasonCode: 'AUDIT_PERSISTENCE_FAILED',
          auditMode,
          auditScope: AUDIT_SCOPE,
          errorCode: auditRes.errorCode,
        },
      },
    };
  }

  function validateReadableFile(requestedPath) {
    if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
      return { ok: false, code: 'INVALID_PARAMS', message: 'path must be a non-empty string' };
    }
    const raw = requestedPath.trim();
    if (raw.includes('\0')) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Null byte in path' };
    }
    const segments = raw.split(/[\\/]+/).filter(Boolean);
    if (segments.includes('..')) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Parent traversal (..) is not permitted' };
    }
    if (hasProtectedPathSegment(raw)) {
      return { ok: false, code: 'PROTECTED_PATH_DENIED', message: 'Access to protected path segment is denied' };
    }

    const candidate = path.isAbsolute(raw) ? raw : path.resolve(canonicalRoots[0], raw);
    let realTarget;
    try {
      realTarget = fs.realpathSync(candidate);
    } catch (err) {
      return {
        ok: false,
        code: err && err.code === 'ENOENT' ? 'NOT_FOUND' : 'PATH_INSPECTION_FAILED',
        message: err ? err.message : 'Unable to resolve path',
      };
    }

    if (hasProtectedPathSegment(realTarget)) {
      return { ok: false, code: 'PROTECTED_PATH_DENIED', message: 'Resolved path enters protected segment' };
    }

    const matchedRoot = canonicalRoots.find((root) => isInsideCanonicalRoot(realTarget, root));
    if (!matchedRoot) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Resolved path is outside allowedReadRoots' };
    }

    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) {
      return { ok: false, code: 'NOT_A_FILE', message: 'Target path is not a regular file' };
    }

    return { ok: true, realTarget, matchedRoot, sizeBytes: stat.size };
  }

  function validateReadableDir(requestedPath) {
    const raw = typeof requestedPath === 'string' && requestedPath.trim() ? requestedPath.trim() : '.';
    if (raw.includes('\0')) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Null byte in path' };
    }
    const segments = raw.split(/[\\/]+/).filter(Boolean);
    if (segments.includes('..')) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Parent traversal (..) is not permitted' };
    }
    if (hasProtectedPathSegment(raw)) {
      return { ok: false, code: 'PROTECTED_PATH_DENIED', message: 'Access to protected path segment is denied' };
    }
    const candidate = path.isAbsolute(raw) ? raw : path.resolve(canonicalRoots[0], raw);
    let realDir;
    try {
      realDir = fs.realpathSync(candidate);
    } catch (err) {
      return { ok: false, code: 'NOT_FOUND', message: err ? err.message : 'Directory not found' };
    }
    if (hasProtectedPathSegment(realDir)) {
      return { ok: false, code: 'PROTECTED_PATH_DENIED', message: 'Resolved directory enters protected segment' };
    }
    const matchedRoot = canonicalRoots.find((root) => isInsideCanonicalRoot(realDir, root));
    if (!matchedRoot) {
      return { ok: false, code: 'PATH_ESCAPE_DENIED', message: 'Resolved directory is outside allowedReadRoots' };
    }
    const stat = fs.statSync(realDir);
    if (!stat.isDirectory()) {
      return { ok: false, code: 'NOT_A_DIRECTORY', message: 'Target path is not a directory' };
    }
    return { ok: true, realDir, matchedRoot };
  }

  function executeTool(toolName, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, code: 'INVALID_PARAMS', message: 'Tool arguments must be a JSON object' };
    }

    switch (toolName) {
      case 'gov_project_list':
        return {
          ok: true,
          data: {
            projects: projects.map((p) => ({
              projectId: p.projectId,
              name: p.name,
              status: p.status,
            })),
          },
        };

      case 'gov_project_summary': {
        if (typeof args.projectId !== 'string' || !args.projectId.trim()) {
          return { ok: false, code: 'INVALID_PARAMS', message: 'projectId is required' };
        }
        const project = projects.find((p) => p.projectId === args.projectId.trim());
        if (!project) {
          return { ok: false, code: 'PROJECT_NOT_FOUND', message: `Unknown projectId: ${args.projectId}` };
        }
        return {
          ok: true,
          data: {
            projectId: project.projectId,
            name: project.name,
            status: project.status,
            taskCount: tasks.filter((t) => t.projectId === project.projectId).length,
          },
        };
      }

      case 'gov_doc_list': {
        const check = validateReadableDir(args.subpath || '.');
        if (!check.ok) return check;
        const limit = Number.isInteger(args.limit) && args.limit > 0
          ? Math.min(args.limit, MAX_DOC_LIST_ENTRIES)
          : 50;
        const files = [];
        let truncated = false;
        const queue = [check.realDir];

        while (queue.length > 0 && files.length < limit) {
          const current = queue.shift();
          const entries = fs.readdirSync(current, { withFileTypes: true });
          for (const entry of entries) {
            if (isProtectedName(entry.name) || entry.name === 'node_modules') {
              continue;
            }
            const full = path.join(current, entry.name);
            let real;
            try {
              real = fs.realpathSync(full);
            } catch {
              continue;
            }
            if (!isInsideCanonicalRoot(real, check.matchedRoot) || hasProtectedPathSegment(real)) {
              continue;
            }
            if (entry.isDirectory()) {
              queue.push(real);
            } else if (entry.isFile()) {
              files.push(path.relative(check.matchedRoot, real).replace(/\\/g, '/'));
              if (files.length >= limit) {
                truncated = true;
                break;
              }
            }
          }
        }
        return { ok: true, data: { files, truncated } };
      }

      case 'gov_doc_read': {
        const check = validateReadableFile(args.path);
        if (!check.ok) return check;
        const maxBytes = Number.isInteger(args.maxBytes) && args.maxBytes > 0
          ? Math.min(args.maxBytes, MAX_DOC_READ_BYTES)
          : 4096;
        const buf = fs.readFileSync(check.realTarget);
        const sliced = buf.subarray(0, maxBytes);
        return {
          ok: true,
          data: {
            path: path.relative(check.matchedRoot, check.realTarget).replace(/\\/g, '/'),
            content: sliced.toString('utf8'),
            truncated: buf.length > maxBytes,
            totalBytes: buf.length,
          },
        };
      }

      case 'gov_task_list':
        return { ok: true, data: { tasks: tasks.map((t) => ({ ...t })) } };

      case 'gov_task_status': {
        if (typeof args.taskId !== 'string' || !args.taskId.trim()) {
          return { ok: false, code: 'INVALID_PARAMS', message: 'taskId is required' };
        }
        const task = tasks.find((t) => t.taskId === args.taskId.trim());
        if (!task) {
          return { ok: false, code: 'TASK_NOT_FOUND', message: `Unknown taskId: ${args.taskId}` };
        }
        return { ok: true, data: { task: { ...task } } };
      }

      case 'gov_evidence_status': {
        if (args.evidenceId) {
          const item = evidenceRecords.find((e) => e.evidenceId === args.evidenceId);
          if (!item) {
            return {
              ok: true,
              data: {
                evidenceId: String(args.evidenceId),
                state: 'ABSENT',
              },
            };
          }
          return { ok: true, data: { ...item } };
        }
        return { ok: true, data: { records: evidenceRecords.map((e) => ({ ...e })) } };
      }

      case 'gov_system_health':
        return { ok: true, data: { ...healthSnapshot } };

      case 'gov_task_submit_inbox': {
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const description = typeof args.description === 'string' ? args.description.trim() : '';
        const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
        const idempotencyKey = typeof args.idempotencyKey === 'string' ? args.idempotencyKey.trim() : '';

        if (!title || !description || !projectId || !idempotencyKey) {
          return {
            ok: false,
            code: 'INVALID_PARAMS',
            message: 'title, description, projectId, and idempotencyKey are all required',
          };
        }
        if (args.status !== undefined && args.status !== 'PENDING_APPROVAL') {
          return {
            ok: false,
            code: 'FORBIDDEN_ACTION',
            message: 'Sidecar cannot set task status other than PENDING_APPROVAL',
          };
        }
        if (args.approvedBy !== undefined || args.autoApprove !== undefined) {
          return {
            ok: false,
            code: 'FORBIDDEN_ACTION',
            message: 'Approval fields are strictly forbidden from sidecar',
          };
        }
        if (!projects.some((p) => p.projectId === projectId)) {
          return { ok: false, code: 'PROJECT_NOT_FOUND', message: `Unknown projectId: ${projectId}` };
        }

        if (idempotencyMap.has(idempotencyKey)) {
          const existing = idempotencyMap.get(idempotencyKey);
          return {
            ok: true,
            data: {
              deduplicated: true,
              task: { ...existing },
            },
          };
        }

        const created = {
          taskId: `inbox-${tasks.length + 1}`,
          projectId,
          title: title.slice(0, 200),
          description: description.slice(0, 2000),
          idempotencyKey,
          status: 'PENDING_APPROVAL',
          submissionSource: 'hermes-prototype-sidecar',
          createdAtUtc: new Date().toISOString(),
        };
        tasks.push(created);
        idempotencyMap.set(idempotencyKey, created);
        return {
          ok: true,
          rollback: () => {
            const idx = tasks.indexOf(created);
            if (idx !== -1) tasks.splice(idx, 1);
            idempotencyMap.delete(idempotencyKey);
          },
          data: {
            deduplicated: false,
            task: { ...created },
          },
        };
      }

      default:
        return { ok: false, code: 'UNKNOWN_TOOL', message: `Tool not in allowlist: ${toolName}` };
    }
  }

  function handleRpcLine(rawLine) {
    if (typeof rawLine !== 'string') {
      const auditRes = writeAudit({
        requestId: null,
        tool: null,
        action: null,
        decision: 'ERROR',
        reasonCode: 'INVALID_REQUEST',
        argsSummary: null,
      });
      if (!auditRes.ok) return auditFailureResponse(null, auditRes);
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'INVALID_REQUEST', data: { reasonCode: 'INVALID_REQUEST', auditTimestamp: auditRes.record.timestampUtc } },
      };
    }

    if (Buffer.byteLength(rawLine, 'utf8') > MAX_IPC_BYTES) {
      const auditRes = writeAudit({
        requestId: null,
        tool: null,
        action: null,
        decision: 'ERROR',
        reasonCode: 'PAYLOAD_TOO_LARGE',
        argsSummary: { bytes: Buffer.byteLength(rawLine, 'utf8') },
      });
      if (!auditRes.ok) return auditFailureResponse(null, auditRes);
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'PAYLOAD_TOO_LARGE', data: { reasonCode: 'PAYLOAD_TOO_LARGE', auditTimestamp: auditRes.record.timestampUtc } },
      };
    }

    let req;
    try {
      req = JSON.parse(rawLine);
    } catch {
      const auditRes = writeAudit({
        requestId: null,
        tool: null,
        action: null,
        decision: 'ERROR',
        reasonCode: 'INVALID_JSON',
        argsSummary: null,
      });
      if (!auditRes.ok) return auditFailureResponse(null, auditRes);
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'INVALID_JSON', data: { reasonCode: 'INVALID_JSON', auditTimestamp: auditRes.record.timestampUtc } },
      };
    }

    if (!req || typeof req !== 'object' || Array.isArray(req) || req.id === undefined || typeof req.method !== 'string') {
      const auditRes = writeAudit({
        requestId: req && req.id !== undefined ? req.id : null,
        tool: null,
        action: null,
        decision: 'ERROR',
        reasonCode: 'INVALID_REQUEST',
        argsSummary: null,
      });
      if (!auditRes.ok) return auditFailureResponse(req && req.id !== undefined ? req.id : null, auditRes);
      return {
        jsonrpc: '2.0',
        id: req && req.id !== undefined ? req.id : null,
        error: { code: -32600, message: 'INVALID_REQUEST', data: { reasonCode: 'INVALID_REQUEST', auditTimestamp: auditRes.record.timestampUtc } },
      };
    }

    const requestId = req.id;
    const method = req.method.trim();
    const params = req.params === undefined ? {} : req.params;

    const toolName = method === 'tool.call' && params && typeof params === 'object'
      ? String(params.tool || '').trim()
      : method;
    const toolArgs = method === 'tool.call' && params && typeof params === 'object'
      ? (params.args === undefined ? {} : params.args)
      : params;

    if (FORBIDDEN_ACTIONS.includes(toolName) || FORBIDDEN_ACTIONS.includes(method)) {
      const auditRes = writeAudit({
        requestId,
        tool: toolName,
        action: toolName,
        decision: 'DENIED',
        reasonCode: 'FORBIDDEN_ACTION',
        argsSummary: redactArgsSummary(toolArgs),
      });
      if (!auditRes.ok) return auditFailureResponse(requestId, auditRes);
      return {
        jsonrpc: '2.0',
        id: requestId,
        error: {
          code: -32001,
          message: `FORBIDDEN_ACTION: ${toolName}`,
          data: { reasonCode: 'FORBIDDEN_ACTION', auditTimestamp: auditRes.record.timestampUtc },
        },
      };
    }

    if (!Object.prototype.hasOwnProperty.call(TOOL_TO_ACTION, toolName)) {
      const auditRes = writeAudit({
        requestId,
        tool: toolName,
        action: null,
        decision: 'DENIED',
        reasonCode: 'UNKNOWN_TOOL',
        argsSummary: redactArgsSummary(toolArgs),
      });
      if (!auditRes.ok) return auditFailureResponse(requestId, auditRes);
      return {
        jsonrpc: '2.0',
        id: requestId,
        error: {
          code: -32601,
          message: `UNKNOWN_TOOL: ${toolName}`,
          data: { reasonCode: 'UNKNOWN_TOOL', auditTimestamp: auditRes.record.timestampUtc },
        },
      };
    }

    const action = TOOL_TO_ACTION[toolName];
    const result = executeTool(toolName, toolArgs);
    if (!result.ok) {
      const auditRes = writeAudit({
        requestId,
        tool: toolName,
        action,
        decision: 'DENIED',
        reasonCode: result.code,
        argsSummary: redactArgsSummary(toolArgs),
      });
      if (!auditRes.ok) return auditFailureResponse(requestId, auditRes);
      return {
        jsonrpc: '2.0',
        id: requestId,
        error: {
          code: -32002,
          message: `${result.code}: ${result.message}`,
          data: { reasonCode: result.code, auditTimestamp: auditRes.record.timestampUtc },
        },
      };
    }

    const auditRes = writeAudit({
      requestId,
      tool: toolName,
      action,
      decision: 'ALLOWED',
      reasonCode: 'OK',
      argsSummary: redactArgsSummary(toolArgs),
    });
    if (!auditRes.ok) {
      if (typeof result.rollback === 'function') {
        result.rollback();
      }
      return auditFailureResponse(requestId, auditRes);
    }

    return {
      jsonrpc: '2.0',
      id: requestId,
      result: {
        ok: true,
        tool: toolName,
        action,
        auditMode,
        auditScope: AUDIT_SCOPE,
        auditRef: auditRes.record.timestampUtc,
        data: result.data,
      },
    };
  }

  return {
    handleRpcLine,
    getAuditLog: () => memoryAuditLog.map((e) => ({ ...e })),
    getTasks: () => tasks.map((t) => ({ ...t })),
  };
}

function runStdioBridgeCli() {
  const projectRoot = process.env.GOV_BRIDGE_PROJECT_ROOT || process.cwd();
  const auditMode = process.env.GOV_BRIDGE_AUDIT_MODE || AUDIT_MODES.PERSISTENT;
  const auditLogPath = process.env.GOV_BRIDGE_AUDIT_LOG || null;
  const rootsRaw = process.env.GOV_BRIDGE_ALLOWED_ROOTS || '';
  const allowedReadRoots = rootsRaw
    ? rootsRaw.split(';').map((s) => s.trim()).filter(Boolean)
    : [projectRoot];

  const bridge = createMockCoreBridge({
    projectRoot,
    allowedReadRoots,
    auditMode,
    auditLogPath,
  });

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    if (!line || !line.trim()) return;
    const response = bridge.handleRpcLine(line);
    process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

if (require.main === module) {
  runStdioBridgeCli();
}

module.exports = {
  MAX_IPC_BYTES,
  MAX_DOC_READ_BYTES,
  AUDIT_MODES,
  AUDIT_SCOPE,
  TOOL_TO_ACTION,
  APPROVED_TOOLS,
  FORBIDDEN_ACTIONS,
  createMockCoreBridge,
};

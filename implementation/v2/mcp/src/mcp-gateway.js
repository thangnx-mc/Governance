// Governance v2 Minimal MCP Gateway (GOV-P1-3)
// Reuses GOV-P1-1 Core Foundation and GOV-P1-2 Local Evidence Collector without duplicating business logic.

const fs = require('node:fs');
const path = require('node:path');

const { sanitizeEvidenceValue, inspectPathExistence, EVIDENCE_CATEGORIES } = require('../../core/src/evidence-collector');

const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2024-11-05', '2025-03-26', PROTOCOL_VERSION]);
const SERVER_NAME = 'governance-mcp-gateway';
const SERVER_VERSION = '1.0.0';

const DEFAULT_TOOL_TIMEOUT_MS = 25000;
const MAX_TOOL_TIMEOUT_MS = 30000;
const MAX_READ_FILE_BYTES = 128 * 1024; // 128 KB
const MAX_LIST_ITEMS = 200;
const MAX_RPC_LINE_BYTES = 256 * 1024;
const DEFAULT_MAX_TRAVERSAL_DIRS = 100;
const DEFAULT_MAX_TRAVERSAL_ENTRIES = 2000;
const MAX_SCAN_ERRORS = 20;

const INTENTIONALLY_EXCLUDED_PATH_CODES = Object.freeze(new Set([
  'PROHIBITED_PATH',
  'PATH_OUTSIDE_ALLOWED_ROOTS',
  'SYMLINK_ESCAPE_BLOCKED',
  'DANGLING_SYMLINK_BLOCKED',
  'PATH_TRAVERSAL_BLOCKED',
]));

const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'list_projects',
    description: 'List registered Governance projects and non-sensitive metadata (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_project_context',
    description: 'Return registered project summary, docs/README.md, active phase plan, and task/inbox counts (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_project_docs',
    description: 'List readable documentation and report files under a registered project (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_project_file',
    description: 'Read a bounded (<= 128 KB) UTF-8 text file inside a registered project allowedReadRoots (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        relativePath: { type: 'string', minLength: 1, maxLength: 500 },
      },
      required: ['projectId', 'relativePath'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_tasks',
    description: 'List Governance tasks and Task Inbox submissions with optional filters (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        status: { type: 'string', minLength: 1, maxLength: 64 },
        includeInbox: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_task_detail',
    description: 'Return full task contract or Task Inbox submission detail for (projectId, taskId) (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        taskId: { type: 'string', minLength: 3, maxLength: 64 },
      },
      required: ['projectId', 'taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_reports',
    description: 'List report files under reportsRoot for a registered project (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_local_evidence',
    description: 'Return collected Local Evidence records and optional live runtime_state with freshness and integrity metadata (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        evidenceType: { type: 'string', enum: [...EVIDENCE_CATEGORIES] },
        scope: { type: 'string', minLength: 1, maxLength: 100 },
        target: { type: 'string', minLength: 1, maxLength: 100 },
        includeRuntimeState: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_ITEMS },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'submit_task_inbox',
    description: 'Validate and enqueue a structured task into the Task Inbox (INBOX_PENDING_OWNER_APPROVAL). Never approves or dispatches execution.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 3, maxLength: 64 },
        projectId: { type: 'string', minLength: 3, maxLength: 64 },
        phase: { type: 'string', minLength: 1, maxLength: 40 },
        title: { type: 'string', minLength: 5, maxLength: 140 },
        scope: { type: 'string', minLength: 1, maxLength: 4000 },
        nonGoals: { type: 'array', items: { type: 'string' }, minItems: 1 },
        dependencies: { type: 'array', items: { type: 'string' } },
        deliverables: { type: 'array', items: { type: 'string' }, minItems: 1 },
        acceptanceCriteria: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['taskId', 'projectId', 'phase', 'title', 'scope', 'nonGoals', 'dependencies', 'deliverables', 'acceptanceCriteria'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
]);

function clampLimit(rawLimit) {
  if (rawLimit === undefined) return MAX_LIST_ITEMS;
  if (!Number.isInteger(rawLimit) || rawLimit < 1) return null;
  return Math.min(rawLimit, MAX_LIST_ITEMS);
}

function validateAllowedArgs(args, allowedKeys, requiredKeys = []) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Tool arguments must be a JSON object.' };
  }
  const allowedSet = new Set(allowedKeys);
  for (const key of Object.keys(args)) {
    if (!allowedSet.has(key)) {
      return { ok: false, code: 'UNKNOWN_FIELD', message: `Unknown argument '${key}' is not allowed.` };
    }
  }
  for (const req of requiredKeys) {
    if (args[req] === undefined || args[req] === null || (typeof args[req] === 'string' && !args[req].trim())) {
      return { ok: false, code: 'INVALID_INPUT', message: `Missing required argument '${req}'.` };
    }
  }
  return { ok: true };
}

function readBoundedProjectText(registry, projectId, relativePath, maxBytes = MAX_READ_FILE_BYTES) {
  const validated = registry.validateReadablePath(projectId, relativePath);
  if (!validated.exists) {
    return { ok: false, code: 'FILE_NOT_FOUND', message: `File not found: ${validated.relativePath}` };
  }
  const stat = fs.statSync(validated.resolvedPath);
  if (!stat.isFile()) {
    return { ok: false, code: 'INVALID_PATH', message: `Target is not a regular file: ${validated.relativePath}` };
  }
  const totalFileBytes = stat.size;
  const readLen = Math.min(totalFileBytes, maxBytes);
  const buf = Buffer.alloc(readLen);
  let fd = null;
  try {
    if (readLen > 0) {
      fd = fs.openSync(validated.resolvedPath, 'r');
      fs.readSync(fd, buf, 0, readLen, 0);
      fs.closeSync(fd);
      fd = null;
    }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return {
    ok: true,
    projectId: validated.projectId,
    relativePath: validated.relativePath.replace(/\\/g, '/'),
    byteLength: readLen,
    totalFileBytes,
    truncated: totalFileBytes > maxBytes,
    content: sanitizeEvidenceValue(buf.toString('utf8')),
  };
}

function listFilesUnderProjectSubroots(registry, project, subRoots, limit, { maxDirs = DEFAULT_MAX_TRAVERSAL_DIRS, maxEntries = DEFAULT_MAX_TRAVERSAL_ENTRIES, fsOps = fs } = {}) {
  const results = [];
  const queue = [];
  const scanErrors = [];
  let scanErrorsTruncated = false;
  let dirsVisited = 0;
  let entriesScanned = 0;
  let truncated = false;
  let truncationReason = null;

  const statSync = typeof fsOps.statSync === 'function' ? fsOps.statSync.bind(fsOps) : fs.statSync;
  const opendirSync = typeof fsOps.opendirSync === 'function' ? fsOps.opendirSync.bind(fsOps) : fs.opendirSync;

  function recordScanError(relPath, code) {
    truncated = true;
    truncationReason = truncationReason || 'SCAN_INCOMPLETE';
    const safeRel = String(relPath || '').replace(/\\/g, '/');
    if (scanErrors.length < MAX_SCAN_ERRORS) {
      scanErrors.push({
        relativePath: path.isAbsolute(safeRel) ? path.basename(safeRel) : safeRel,
        code: String(code || 'SCAN_ERROR'),
      });
    } else {
      scanErrorsTruncated = true;
    }
  }

  for (const sub of subRoots) {
    if (!sub || typeof sub !== 'string' || !sub.trim()) continue;
    queue.push({ relPath: sub, isTopLevelRoot: true });
  }

  while (queue.length > 0) {
    if (results.length >= limit) {
      truncated = true;
      truncationReason = truncationReason || 'MAX_ITEMS_REACHED';
      break;
    }
    if (dirsVisited >= maxDirs) {
      truncated = true;
      truncationReason = truncationReason || 'MAX_DIRS_REACHED';
      break;
    }
    if (entriesScanned >= maxEntries) {
      truncated = true;
      truncationReason = truncationReason || 'MAX_ENTRIES_SCANNED';
      break;
    }

    const { relPath: relDir, isTopLevelRoot } = queue.shift();
    let validatedDir;
    try {
      validatedDir = registry.validateReadablePath(project.projectId, relDir);
    } catch (err) {
      if (!INTENTIONALLY_EXCLUDED_PATH_CODES.has(err && err.code)) {
        recordScanError(relDir, (err && err.code) || 'PATH_INSPECTION_FAILED');
      }
      continue;
    }
    const dirExistence = inspectPathExistence(validatedDir.resolvedPath, fsOps);
    if (dirExistence.status === 'ABSENT') {
      if (!isTopLevelRoot) {
        recordScanError(relDir, 'DISAPPEARED_DURING_SCAN');
      }
      continue;
    }
    if (dirExistence.status === 'ERROR') {
      if (!INTENTIONALLY_EXCLUDED_PATH_CODES.has(dirExistence.code)) {
        recordScanError(relDir, dirExistence.code);
      }
      continue;
    }
    let stat;
    try {
      stat = statSync(validatedDir.resolvedPath);
    } catch (err) {
      recordScanError(relDir, (err && err.code) || 'STAT_FAILED');
      continue;
    }
    if (stat.isFile()) {
      results.push({
        relativePath: validatedDir.relativePath.replace(/\\/g, '/'),
        byteLength: stat.size,
      });
      continue;
    }
    if (!stat.isDirectory()) continue;

    dirsVisited += 1;
    const remainingBudget = maxEntries - entriesScanned;
    const collected = [];
    let dirHandle = null;
    let reachedEof = false;
    try {
      dirHandle = opendirSync(validatedDir.resolvedPath);
      while (collected.length < remainingBudget) {
        const dirent = dirHandle.readSync();
        if (!dirent) {
          reachedEof = true;
          break;
        }
        collected.push(dirent);
        entriesScanned += 1;
      }
    } catch (err) {
      recordScanError(relDir, (err && err.code) || 'READDIR_FAILED');
      continue;
    } finally {
      if (dirHandle !== null) {
        try { dirHandle.closeSync(); } catch {}
      }
    }

    if (!reachedEof && collected.length === remainingBudget) {
      // Budget exhausted without observing EOF: conservatively mark truncated without an uncounted lookahead.
      truncated = true;
      truncationReason = truncationReason || 'MAX_ENTRIES_SCANNED';
    }

    // Sort only the bounded collected slice for deterministic output.
    collected.sort((a, b) => a.name.localeCompare(b.name));

    for (let i = 0; i < collected.length; i++) {
      if (results.length >= limit) {
        truncated = true;
        truncationReason = truncationReason || 'MAX_ITEMS_REACHED';
        break;
      }
      const entry = collected[i];
      const childRel = path.join(relDir, entry.name);
      let validatedChild;
      try {
        validatedChild = registry.validateReadablePath(project.projectId, childRel);
      } catch (err) {
        if (!INTENTIONALLY_EXCLUDED_PATH_CODES.has(err && err.code)) {
          recordScanError(childRel, (err && err.code) || 'PATH_INSPECTION_FAILED');
        }
        continue;
      }
      if (!validatedChild.exists) {
        recordScanError(childRel, 'DISAPPEARED_DURING_SCAN');
        continue;
      }
      if (entry.isDirectory()) {
        queue.push({ relPath: childRel, isTopLevelRoot: false });
      } else if (entry.isFile()) {
        try {
          const fstat = statSync(validatedChild.resolvedPath);
          results.push({
            relativePath: validatedChild.relativePath.replace(/\\/g, '/'),
            byteLength: fstat.size,
          });
        } catch (err) {
          recordScanError(childRel, (err && err.code) || 'STAT_FAILED');
        }
      }
    }
  }

  return {
    files: results,
    truncated,
    truncationReason,
    scanErrors,
    scanErrorsTruncated,
    traversalStats: {
      dirsVisited,
      entriesScanned,
      maxDirs,
      maxEntries,
    },
  };
}

function sanitizeEvidenceRecordForMcp(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const sanitizedSource = typeof rec.source === 'string' && path.isAbsolute(rec.source)
    ? path.basename(rec.source)
    : rec.source;
  return {
    ...rec,
    source: sanitizedSource,
  };
}

function createMcpGateway(core, options = {}) {
  const tunnelId = typeof options.tunnelId === 'string' && options.tunnelId.trim()
    ? options.tunnelId.trim()
    : (typeof process.env.GOVERNANCE_TUNNEL_ID === 'string' && process.env.GOVERNANCE_TUNNEL_ID.trim()
      ? process.env.GOVERNANCE_TUNNEL_ID.trim()
      : null);
  const submissionSource = tunnelId ? `chatgpt-web-tunnel:${tunnelId}` : 'mcp-stdio-local';

  const rawTimeout = Number(options.toolTimeoutMs);
  const effectiveTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.min(Math.max(10, Math.floor(rawTimeout)), MAX_TOOL_TIMEOUT_MS)
    : DEFAULT_TOOL_TIMEOUT_MS;

  const maxTraversalDirs = Number.isInteger(options.maxTraversalDirs) && options.maxTraversalDirs > 0
    ? Math.min(options.maxTraversalDirs, DEFAULT_MAX_TRAVERSAL_DIRS)
    : DEFAULT_MAX_TRAVERSAL_DIRS;
  const maxTraversalEntries = Number.isInteger(options.maxTraversalEntries) && options.maxTraversalEntries > 0
    ? Math.min(options.maxTraversalEntries, DEFAULT_MAX_TRAVERSAL_ENTRIES)
    : DEFAULT_MAX_TRAVERSAL_ENTRIES;
  const fsOps = options.fsOps || fs;

  const toolOverrides = options._testToolOverrides && typeof options._testToolOverrides === 'object'
    ? options._testToolOverrides
    : {};

  function executeToolSyncOrAsync(toolName, rawArgs, signal, callContext = {}) {
    if (typeof toolOverrides[toolName] === 'function') {
      return toolOverrides[toolName](rawArgs, signal);
    }

    const args = rawArgs === undefined ? {} : rawArgs;

    if (toolName === 'list_projects') {
      const check = validateAllowedArgs(args, ['status', 'limit']);
      if (!check.ok) return check;
      if (args.status !== undefined && args.status !== 'ACTIVE' && args.status !== 'ARCHIVED') {
        return { ok: false, code: 'INVALID_INPUT', message: "status must be 'ACTIVE' or 'ARCHIVED'." };
      }
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const projects = core.registry.listProjects({ status: args.status }).slice(0, limit).map((p) => ({
        projectId: p.projectId,
        name: p.name,
        docsRoot: p.docsRoot,
        reportsRoot: p.reportsRoot,
        allowedReadRoots: p.allowedReadRoots,
        status: p.status,
        registeredAtUtc: p.registeredAtUtc,
        updatedAtUtc: p.updatedAtUtc,
      }));
      return { ok: true, count: projects.length, projects };
    }

    if (toolName === 'get_project_context') {
      const check = validateAllowedArgs(args, ['projectId'], ['projectId']);
      if (!check.ok) return check;
      const project = core.registry.getProject(args.projectId.trim());
      if (!project) {
        return { ok: false, code: 'PROJECT_NOT_FOUND', message: `Unknown project: ${args.projectId}` };
      }
      const docsReadmePath = path.join(project.docsRoot || 'docs', 'README.md');
      const phasePlanPath = path.join(project.docsRoot || 'docs', 'planning', 'PHASE-PLAN.md');

      let docsReadme = null;
      try {
        const res = readBoundedProjectText(core.registry, project.projectId, docsReadmePath);
        if (res.ok) docsReadme = res;
      } catch {}

      let phasePlan = null;
      try {
        const res = readBoundedProjectText(core.registry, project.projectId, phasePlanPath);
        if (res.ok) phasePlan = res;
      } catch {}

      const tasksCol = core.store.readCollection('tasks');
      const projectTasks = tasksCol.tasks.filter((t) => t.projectId === project.projectId);
      const inboxItems = core.inbox.listSubmissions({ projectId: project.projectId });

      return {
        ok: true,
        project: {
          projectId: project.projectId,
          name: project.name,
          docsRoot: project.docsRoot,
          reportsRoot: project.reportsRoot,
          allowedReadRoots: project.allowedReadRoots,
          status: project.status,
          registeredAtUtc: project.registeredAtUtc,
        },
        docsReadme,
        phasePlan,
        counts: {
          tasks: projectTasks.length,
          inboxTotal: inboxItems.length,
          inboxPendingOwnerApproval: inboxItems.filter((i) => i.status === 'INBOX_PENDING_OWNER_APPROVAL').length,
        },
      };
    }

    if (toolName === 'list_project_docs') {
      const check = validateAllowedArgs(args, ['projectId', 'limit'], ['projectId']);
      if (!check.ok) return check;
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const project = core.registry.getProject(args.projectId.trim());
      if (!project) {
        return { ok: false, code: 'PROJECT_NOT_FOUND', message: `Unknown project: ${args.projectId}` };
      }
      const subRoots = [project.docsRoot || 'docs', project.reportsRoot || 'reports'];
      const scan = listFilesUnderProjectSubroots(core.registry, project, subRoots, limit, {
        maxDirs: maxTraversalDirs,
        maxEntries: maxTraversalEntries,
        fsOps,
      });
      return {
        ok: true,
        projectId: project.projectId,
        count: scan.files.length,
        files: scan.files,
        truncated: scan.truncated,
        truncationReason: scan.truncationReason,
        scanErrors: scan.scanErrors,
        scanErrorsTruncated: scan.scanErrorsTruncated,
        traversalStats: scan.traversalStats,
      };
    }

    if (toolName === 'read_project_file') {
      const check = validateAllowedArgs(args, ['projectId', 'relativePath'], ['projectId', 'relativePath']);
      if (!check.ok) return check;
      try {
        return readBoundedProjectText(core.registry, args.projectId.trim(), args.relativePath);
      } catch (err) {
        return {
          ok: false,
          code: (err && err.code) || 'READ_FAILED',
          message: sanitizeEvidenceValue((err && err.message) || 'Failed to read project file.'),
        };
      }
    }

    if (toolName === 'list_tasks') {
      const check = validateAllowedArgs(args, ['projectId', 'status', 'includeInbox', 'limit']);
      if (!check.ok) return check;
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const projectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : undefined;
      const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : undefined;
      const includeInbox = args.includeInbox !== false;

      const tasksCol = core.store.readCollection('tasks');
      const allTasks = tasksCol.tasks.filter((t) => (!projectId || t.projectId === projectId) && (!status || t.status === status));
      const allInbox = includeInbox ? core.inbox.listSubmissions({ projectId, status }) : [];

      const tasks = allTasks.slice(0, limit);
      const remaining = Math.max(0, limit - tasks.length);
      const inbox = allInbox.slice(0, remaining);
      const totalAvailable = allTasks.length + allInbox.length;
      const totalReturned = tasks.length + inbox.length;

      return {
        ok: true,
        limit,
        tasks,
        inbox,
        truncated: totalReturned < totalAvailable,
        counts: {
          tasks: tasks.length,
          inbox: inbox.length,
          totalReturned,
          totalAvailable,
          tasksAvailable: allTasks.length,
          inboxAvailable: allInbox.length,
        },
      };
    }

    if (toolName === 'get_task_detail') {
      const check = validateAllowedArgs(args, ['projectId', 'taskId'], ['projectId', 'taskId']);
      if (!check.ok) return check;
      const projectId = args.projectId.trim();
      const taskId = args.taskId.trim();

      const tasksCol = core.store.readCollection('tasks');
      const task = tasksCol.tasks.find((t) => t.projectId === projectId && t.taskId === taskId) || null;
      const inboxItem = core.inbox.listSubmissions({ projectId }).find((s) => s.taskId === taskId) || null;

      if (!task && !inboxItem) {
        return { ok: false, code: 'TASK_NOT_FOUND', message: `Task '${taskId}' not found for project '${projectId}'.` };
      }
      return { ok: true, projectId, taskId, task, inboxSubmission: inboxItem };
    }

    if (toolName === 'list_reports') {
      const check = validateAllowedArgs(args, ['projectId', 'limit'], ['projectId']);
      if (!check.ok) return check;
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };
      const project = core.registry.getProject(args.projectId.trim());
      if (!project) {
        return { ok: false, code: 'PROJECT_NOT_FOUND', message: `Unknown project: ${args.projectId}` };
      }
      const scan = listFilesUnderProjectSubroots(core.registry, project, [project.reportsRoot || 'reports'], limit, {
        maxDirs: maxTraversalDirs,
        maxEntries: maxTraversalEntries,
        fsOps,
      });
      return {
        ok: true,
        projectId: project.projectId,
        count: scan.files.length,
        reports: scan.files,
        truncated: scan.truncated,
        truncationReason: scan.truncationReason,
        scanErrors: scan.scanErrors,
        scanErrorsTruncated: scan.scanErrorsTruncated,
        traversalStats: scan.traversalStats,
      };
    }

    if (toolName === 'get_local_evidence') {
      const check = validateAllowedArgs(args, ['evidenceType', 'scope', 'target', 'includeRuntimeState', 'limit']);
      if (!check.ok) return check;
      if (args.evidenceType !== undefined && !EVIDENCE_CATEGORIES.includes(args.evidenceType)) {
        return { ok: false, code: 'INVALID_INPUT', message: `Unsupported evidenceType: ${String(args.evidenceType)}` };
      }
      const limit = clampLimit(args.limit);
      if (limit === null) return { ok: false, code: 'INVALID_INPUT', message: 'limit must be a positive integer.' };

      const stored = core.evidence
        .listEvidence({
          evidenceType: args.evidenceType,
          scope: args.scope,
          target: args.target,
        })
        .slice(-limit)
        .map(sanitizeEvidenceRecordForMcp);

      const runtimeState = args.includeRuntimeState === true
        ? sanitizeEvidenceRecordForMcp(core.evidence.collectRuntimeState({ persist: false }))
        : null;

      return {
        ok: true,
        count: stored.length,
        records: stored,
        runtimeState,
      };
    }

    if (toolName === 'submit_task_inbox') {
      // Strictly delegates to GOV-P1-1 Task Inbox validator.
      // Never trusts caller-supplied actor/timestamp/status/approval fields and never auto-approves.
      const effectiveSource = (callContext && typeof callContext.submissionSource === 'string' && callContext.submissionSource) || submissionSource;
      const effectiveActor = (callContext && typeof callContext.verifiedActor === 'string' && callContext.verifiedActor) || 'UNKNOWN_ACTOR';
      return core.inbox.submitTask(args, {
        submissionSource: effectiveSource,
        verifiedActor: effectiveActor,
      });
    }

    return { ok: false, code: 'TOOL_NOT_FOUND', message: `Unknown or unauthorized tool: ${String(toolName)}` };
  }

  async function callToolWithTimeout(toolName, rawArgs, callContext = {}) {
    const knownTool = TOOL_DEFINITIONS.some((t) => t.name === toolName);
    if (!knownTool) {
      return { ok: false, code: 'TOOL_NOT_FOUND', message: `Unknown or unauthorized tool: ${String(toolName)}` };
    }

    const controller = new AbortController();
    let timer = null;
    try {
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({
            ok: false,
            code: 'TOOL_TIMEOUT',
            message: `Tool '${toolName}' exceeded bounded timeout (${effectiveTimeoutMs}ms).`,
          });
        }, effectiveTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      });

      const workPromise = Promise.resolve().then(() => executeToolSyncOrAsync(toolName, rawArgs, controller.signal, callContext));
      const result = await Promise.race([workPromise, timeoutPromise]);

      try {
        const effectiveSource = (callContext && typeof callContext.submissionSource === 'string' && callContext.submissionSource) || submissionSource;
        core.store.appendAudit('mcp_tool_invoked', {
          toolName,
          ok: Boolean(result && result.ok),
          code: result && result.code ? result.code : null,
          submissionSource: effectiveSource,
        });
      } catch {
        // Audit failure must not crash protocol response
      }

      return result;
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'INTERNAL_ERROR',
        message: sanitizeEvidenceValue((err && err.message) || 'Internal MCP gateway error.'),
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && !Array.isArray(msg) && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const requestedVersion = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION;
      const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion) ? requestedVersion : PROTOCOL_VERSION;
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        },
      };
    }

    if (method === 'ping') {
      if (isNotification) return null;
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOL_DEFINITIONS,
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = params && typeof params.name === 'string' ? params.name : '';
      const toolArgs = params ? params.arguments : undefined;
      const payload = await callToolWithTimeout(toolName, toolArgs);
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload),
            },
          ],
          isError: payload && payload.ok === false,
        },
      };
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  async function handleRawLine(line) {
    if (typeof line !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (Buffer.byteLength(line, 'utf8') > MAX_RPC_LINE_BYTES) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: `Request exceeds ${MAX_RPC_LINE_BYTES} byte limit.` } };
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    }
    return handleJsonRpcMessage(parsed);
  }

  return {
    effectiveTimeoutMs,
    submissionSource,
    callToolWithTimeout,
    handleJsonRpcMessage,
    handleRawLine,
  };
}

module.exports = {
  PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  SERVER_NAME,
  SERVER_VERSION,
  DEFAULT_TOOL_TIMEOUT_MS,
  MAX_TOOL_TIMEOUT_MS,
  MAX_READ_FILE_BYTES,
  MAX_LIST_ITEMS,
  MAX_RPC_LINE_BYTES,
  DEFAULT_MAX_TRAVERSAL_DIRS,
  DEFAULT_MAX_TRAVERSAL_ENTRIES,
  MAX_SCAN_ERRORS,
  TOOL_DEFINITIONS,
  createMcpGateway,
};

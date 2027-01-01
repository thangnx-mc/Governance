import crypto from 'node:crypto';
import path from 'node:path';

export interface ParsedSkillMetadata {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export function parseSkillMarkdown(rawText: string, fallbackName: string): ParsedSkillMetadata {
  const trimmed = rawText.trim();
  let name = fallbackName;
  let description = '';
  let body = trimmed;

  if (trimmed.startsWith('---')) {
    const endIdx = trimmed.indexOf('\n---', 3);
    if (endIdx !== -1) {
      const frontmatter = trimmed.slice(3, endIdx).trim();
      body = trimmed.slice(endIdx + 4).trim();
      for (const line of frontmatter.split(/\r?\n/)) {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const val = line
          .slice(colonIdx + 1)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (key === 'name' && val) name = val;
        if (key === 'description' && val) description = val;
      }
    }
  }

  return {
    name: name.slice(0, 128),
    description: description.slice(0, 512),
    body,
  };
}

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
  return JSON.stringify(value ?? null);
}

export function computeToolDefinitionHash(def: {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
}): string {
  const canonical = stableJson({
    name: def.name,
    description: def.description ?? '',
    inputSchema: def.inputSchema ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

const FORBIDDEN_PACKAGE_RUNNERS = new Set([
  'npx',
  'npx.cmd',
  'npx.exe',
  'pnpx',
  'pnpx.cmd',
  'bunx',
  'bunx.exe',
  'uvx',
  'uvx.exe',
  'dlx',
]);

export type StdioCommandValidationResult =
  | { readonly ok: true; readonly normalizedCommand: string }
  | { readonly ok: false; readonly code: 'INVALID_STDIO_COMMAND'; readonly message: string };

export function validateStdioCommand(
  commandPath: string,
  args: readonly string[],
): StdioCommandValidationResult {
  const trimmed = commandPath.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'INVALID_STDIO_COMMAND',
      message: 'Đường dẫn lệnh stdio không được để trống.',
    };
  }
  if (!path.isAbsolute(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_STDIO_COMMAND',
      message: `Lệnh stdio bắt buộc phải là đường dẫn tuyệt đối (không dùng tên lệnh trần "${trimmed}").`,
    };
  }
  const base = path.basename(trimmed).toLowerCase();
  if (FORBIDDEN_PACKAGE_RUNNERS.has(base)) {
    return {
      ok: false,
      code: 'INVALID_STDIO_COMMAND',
      message: `Cấm dùng "${base}" để tải gói động lúc chạy cho MCP stdio.`,
    };
  }
  for (const arg of args) {
    const lower = arg.toLowerCase();
    if (lower.includes('@latest') || lower === 'dlx') {
      return {
        ok: false,
        code: 'INVALID_STDIO_COMMAND',
        message: `Cấm tham số tải gói "latest" lúc chạy ("${arg}"). Hãy cài đặt gói cố định trước.`,
      };
    }
  }
  return {
    ok: true,
    normalizedCommand: path.normalize(trimmed),
  };
}

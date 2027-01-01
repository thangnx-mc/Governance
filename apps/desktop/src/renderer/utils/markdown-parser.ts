export type InlineToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'fileRef'; readonly path: string; readonly line?: number; readonly label: string }
  | { readonly type: 'bold'; readonly children: readonly InlineToken[] }
  | { readonly type: 'italic'; readonly children: readonly InlineToken[] }
  | { readonly type: 'strike'; readonly children: readonly InlineToken[] }
  | { readonly type: 'link'; readonly label: string; readonly href: string };

const FILE_REF_RE = /^([a-zA-Z0-9_.\-/\\]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|txt|css|html|yml|yaml|sql|py|rs|go|sh|ps1))(?::(\d+))?$/;

export function parseProjectFileRef(raw: string): { path: string; line?: number } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('://')) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) return null;
  const match = FILE_REF_RE.exec(trimmed);
  if (!match) return null;
  const normalizedPath = match[1]!.replace(/\\/g, '/');
  const line = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return Number.isFinite(line) ? { path: normalizedPath, line } : { path: normalizedPath };
}

export type MarkdownBlock =
  | { readonly type: 'heading'; readonly level: 1 | 2 | 3; readonly children: readonly InlineToken[] }
  | { readonly type: 'paragraph'; readonly children: readonly InlineToken[] }
  | { readonly type: 'code'; readonly language: string; readonly code: string }
  | { readonly type: 'ul'; readonly items: readonly (readonly InlineToken[])[] }
  | { readonly type: 'ol'; readonly items: readonly (readonly InlineToken[])[] }
  | { readonly type: 'blockquote'; readonly children: readonly InlineToken[] }
  | { readonly type: 'hr' };

export function sanitizeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function parseInlineMarkdown(input: string, depth = 0): InlineToken[] {
  if (!input) return [];
  if (depth > 4) {
    return [{ type: 'text', text: input }];
  }
  const tokens: InlineToken[] = [];
  let i = 0;

  const pushText = (t: string) => {
    if (!t) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text') {
      tokens[tokens.length - 1] = { type: 'text', text: prev.text + t };
    } else {
      tokens.push({ type: 'text', text: t });
    }
  };

  while (i < input.length) {
    // Inline code `...` (check safe relative file reference for T71)
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1) {
        const codeText = input.slice(i + 1, end);
        const fileRef = parseProjectFileRef(codeText);
        if (fileRef) {
          tokens.push({
            type: 'fileRef',
            path: fileRef.path,
            line: fileRef.line,
            label: codeText,
          });
        } else {
          tokens.push({ type: 'code', text: codeText });
        }
        i = end + 1;
        continue;
      }
    }

    // Link [label](url)
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const rawHref = input.slice(closeBracket + 2, closeParen);
          const safeHref = sanitizeExternalUrl(rawHref);
          if (safeHref) {
            tokens.push({ type: 'link', label: label || safeHref, href: safeHref });
          } else {
            // Reject unsafe schemes (javascript:, data:, file:, etc.) as plain text
            pushText(input.slice(i, closeParen + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...**
    if (input[i] === '*' && input[i + 1] === '*') {
      const end = input.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        tokens.push({
          type: 'bold',
          children: parseInlineMarkdown(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (input[i] === '~' && input[i + 1] === '~') {
      const end = input.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        tokens.push({
          type: 'strike',
          children: parseInlineMarkdown(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (input[i] === '*' && input[i + 1] !== '*') {
      const end = input.indexOf('*', i + 1);
      if (end !== -1 && end > i + 1) {
        tokens.push({
          type: 'italic',
          children: parseInlineMarkdown(input.slice(i + 1, end), depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    pushText(input[i]!);
    i += 1;
  }

  return tokens;
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx]!;
    const trimmed = line.trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx]!.trim().startsWith('```')) {
        codeLines.push(lines[idx]!);
        idx += 1;
      }
      if (idx < lines.length && lines[idx]!.trim().startsWith('```')) {
        idx += 1;
      }
      blocks.push({
        type: 'code',
        language: language || 'text',
        code: codeLines.join('\n'),
      });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      idx += 1;
      continue;
    }

    // Headings # / ## / ###
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3;
      blocks.push({
        type: 'heading',
        level,
        children: parseInlineMarkdown(headingMatch[2]!),
      });
      idx += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (idx < lines.length && lines[idx]!.trim().startsWith('> ')) {
        quoteLines.push(lines[idx]!.trim().slice(2));
        idx += 1;
      }
      blocks.push({
        type: 'blockquote',
        children: parseInlineMarkdown(quoteLines.join(' ')),
      });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (idx < lines.length && /^[-*+]\s+/.test(lines[idx]!.trim())) {
        items.push(parseInlineMarkdown(lines[idx]!.trim().replace(/^[-*+]\s+/, '')));
        idx += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (idx < lines.length && /^\d+\.\s+/.test(lines[idx]!.trim())) {
        items.push(parseInlineMarkdown(lines[idx]!.trim().replace(/^\d+\.\s+/, '')));
        idx += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (collect until blank line or structural block)
    const paraLines: string[] = [];
    while (idx < lines.length) {
      const cur = lines[idx]!;
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim.startsWith('```') ||
        /^(#{1,3})\s+/.test(curTrim) ||
        /^[-*+]\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        curTrim.startsWith('> ') ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(cur);
      idx += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        type: 'paragraph',
        children: parseInlineMarkdown(paraLines.join('\n')),
      });
    }
  }

  return blocks;
}

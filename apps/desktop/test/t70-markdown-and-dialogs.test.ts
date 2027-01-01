import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  sanitizeExternalUrl,
} from '../src/renderer/utils/markdown-parser.ts';
import {
  buildOpenExternalUrlDialogOptions,
  DENY_BUTTON_LABEL,
} from '../src/shared/approval-dialogs.ts';

test('T70: sanitizeExternalUrl allows only http/https and rejects dangerous schemes', () => {
  assert.equal(sanitizeExternalUrl('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(sanitizeExternalUrl('http://127.0.0.1:3871/status'), 'http://127.0.0.1:3871/status');
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalUrl('file:///C:/Windows/System32/cmd.exe'), null);
  assert.equal(sanitizeExternalUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeExternalUrl('not a url'), null);
});

test('T70: markdown parser treats raw HTML as plain text and extracts fenced code blocks', () => {
  const md = [
    '# Tiêu đề chính',
    '',
    'Đoạn văn có <script>alert(1)</script> và <img src=x onerror=alert(1)>.',
    '',
    'Liên kết an toàn: [Tài liệu](https://example.com/guide) và [Bẫy](javascript:alert(1)).',
    '',
    '```ts',
    'export const ok = true;',
    '```',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0]?.type, 'heading');
  assert.equal(blocks[1]?.type, 'paragraph');
  assert.equal(blocks[2]?.type, 'paragraph');
  assert.equal(blocks[3]?.type, 'code');

  if (blocks[3]?.type === 'code') {
    assert.equal(blocks[3].language, 'ts');
    assert.equal(blocks[3].code, 'export const ok = true;');
  }

  const linkTokens = parseInlineMarkdown('Xem [Docs](https://example.com/a) và [Bad](javascript:void(0))');
  assert.equal(linkTokens.some((t) => t.type === 'link' && t.href === 'https://example.com/a'), true);
  assert.equal(linkTokens.some((t) => t.type === 'link' && t.href.startsWith('javascript:')), false);
});

test('T70: buildOpenExternalUrlDialogOptions defaults to Từ chối and shows exact URL', () => {
  const opts = buildOpenExternalUrlDialogOptions({ url: 'https://example.com/security' });
  assert.equal(opts.type, 'warning');
  assert.equal(opts.buttons[0], 'Mở liên kết ngoài');
  assert.equal(opts.buttons[1], DENY_BUTTON_LABEL);
  assert.equal(opts.defaultId, 1);
  assert.equal(opts.cancelId, 1);
  assert.equal(opts.noLink, true);
  assert.ok(opts.detail.includes('https://example.com/security'));
});

import { useState, type ReactNode } from 'react';
import {
  parseMarkdownBlocks,
  type InlineToken,
  type MarkdownBlock,
} from '../utils/markdown-parser.ts';
import { IconCheck, IconCopy } from './Icons.tsx';

interface SafeMarkdownProps {
  readonly content: string;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenFile?: (relativePath: string, line?: number) => void;
}

function renderInline(
  tokens: readonly InlineToken[],
  onOpenExternalUrl?: (url: string) => void,
  onOpenFile?: (relativePath: string, line?: number) => void,
): ReactNode[] {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case 'text':
        return <span key={idx}>{token.text}</span>;
      case 'code':
        return (
          <code key={idx} className="md-inline-code">
            {token.text}
          </code>
        );
      case 'fileRef':
        return onOpenFile ? (
          <button
            key={idx}
            type="button"
            className="md-file-link"
            data-testid="md-file-link"
            data-file-path={token.path}
            title={`Mở tệp ${token.path}${token.line ? ` (dòng ${token.line})` : ''}`}
            onClick={() => onOpenFile(token.path, token.line)}
          >
            {token.label}
          </button>
        ) : (
          <code key={idx} className="md-inline-code">
            {token.label}
          </code>
        );
      case 'bold':
        return <strong key={idx}>{renderInline(token.children, onOpenExternalUrl, onOpenFile)}</strong>;
      case 'italic':
        return <em key={idx}>{renderInline(token.children, onOpenExternalUrl, onOpenFile)}</em>;
      case 'strike':
        return <del key={idx}>{renderInline(token.children, onOpenExternalUrl, onOpenFile)}</del>;
      case 'link':
        return (
          <a
            key={idx}
            href={token.href}
            className="md-link"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              if (onOpenExternalUrl) {
                onOpenExternalUrl(token.href);
              } else if (window.governance?.openExternalUrl) {
                void window.governance.openExternalUrl({ url: token.href });
              }
            }}
          >
            {token.label}
          </a>
        );
    }
  });
}

function CodeBlock({ language, code }: { readonly language: string; readonly code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in headless environments; ignore silently.
    }
  };

  return (
    <div className="md-code-block" data-testid="md-code-block">
      <div className="md-code-header">
        <span>{language}</span>
        <button
          type="button"
          className="md-copy-btn"
          data-testid="code-copy-btn"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          onClick={() => void handleCopy()}
        >
          {copied ? <IconCheck /> : <IconCopy />}
          <span>{copied ? 'Đã sao chép' : 'Sao chép'}</span>
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderBlock(
  block: MarkdownBlock,
  idx: number,
  onOpenExternalUrl?: (url: string) => void,
  onOpenFile?: (relativePath: string, line?: number) => void,
): ReactNode {
  switch (block.type) {
    case 'heading': {
      const children = renderInline(block.children, onOpenExternalUrl, onOpenFile);
      if (block.level === 1) return <h1 key={idx}>{children}</h1>;
      if (block.level === 2) return <h2 key={idx}>{children}</h2>;
      return <h3 key={idx}>{children}</h3>;
    }
    case 'paragraph':
      return (
        <p key={idx} style={{ whiteSpace: 'pre-wrap' }}>
          {renderInline(block.children, onOpenExternalUrl, onOpenFile)}
        </p>
      );
    case 'code':
      return <CodeBlock key={idx} language={block.language} code={block.code} />;
    case 'ul':
      return (
        <ul key={idx}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInline(item, onOpenExternalUrl, onOpenFile)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={idx}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInline(item, onOpenExternalUrl, onOpenFile)}</li>
          ))}
        </ol>
      );
    case 'blockquote':
      return <blockquote key={idx}>{renderInline(block.children, onOpenExternalUrl, onOpenFile)}</blockquote>;
    case 'hr':
      return <hr key={idx} />;
  }
}

export function SafeMarkdown({ content, onOpenExternalUrl, onOpenFile }: SafeMarkdownProps) {
  const blocks = parseMarkdownBlocks(content);
  if (blocks.length === 0) {
    return <div className="md-content">{content}</div>;
  }
  return (
    <div className="md-content" data-testid="safe-markdown">
      {blocks.map((block, idx) => renderBlock(block, idx, onOpenExternalUrl, onOpenFile))}
    </div>
  );
}

import { useEffect, useState } from 'react';

export interface CommandPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly onExecute: () => void;
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly items: readonly CommandPaletteItem[];
  readonly onClose: () => void;
}

export function CommandPalette({ open, items, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q),
      )
    : items;

  const clampedIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Tìm nhanh"
      onClick={onClose}
    >
      <div
        data-testid="command-palette"
        className="cmd-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex((prev) =>
              filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
            );
          } else if (e.key === 'Enter' && filtered[clampedIndex]) {
            e.preventDefault();
            filtered[clampedIndex]!.onExecute();
            onClose();
          }
        }}
      >
        <input
          autoFocus
          data-testid="command-palette-input"
          className="cmd-input"
          placeholder="Tìm nhanh dự án, phiên chat hoặc thao tác..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
          }}
        />
        <div className="cmd-list">
          {filtered.length === 0 ? (
            <div style={{ padding: '14px', fontSize: '13px', color: 'var(--text-muted)' }}>
              Không tìm thấy kết quả phù hợp.
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                data-testid={`command-palette-item-${idx}`}
                className={`cmd-item${idx === clampedIndex ? ' selected' : ''}`}
                onClick={() => {
                  item.onExecute();
                  onClose();
                }}
              >
                <span>{item.label}</span>
                <span className="cmd-item-sub">{item.subtitle}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

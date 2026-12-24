import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';

/**
 * Controlled isolated test workspace helper (Testing Strategy §2).
 * Fails closed if LOCALAPPDATA is missing, empty, or relative.
 * Never mutates live %LOCALAPPDATA%\Governance\ data.
 */
export function createIsolatedTestDir(t: TestContext, label: string): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData || !localAppData.trim() || !path.isAbsolute(localAppData)) {
    throw new Error('TEST_ENV_INVALID: LOCALAPPDATA must be an absolute path');
  }
  const base = path.join(path.resolve(localAppData), 'Governance', 'test-workspace', 'phase-0');
  fs.mkdirSync(base, { recursive: true });
  const canonicalBase = fs.realpathSync(base);
  const dir = path.join(canonicalBase, `${label}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true });

  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return dir;
}

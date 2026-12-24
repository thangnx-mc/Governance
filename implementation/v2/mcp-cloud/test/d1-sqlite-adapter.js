// Real SQLite-backed Cloudflare D1 adapter for Node 24 (`node:sqlite`) tests.
// Supports both `:memory:` and file-backed persistence inside the controlled workspace.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createD1SqliteAdapter(dbPath = ':memory:', schemaSql = null) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 3000;');
  if (schemaSql) {
    db.exec(schemaSql);
  }

  const metrics = {
    readStatements: 0,
    writeStatements: 0,
    // NOTE: In local node:sqlite tests, `rowsRead` / `rowsReturned` counts rows returned by SQLite,
    // NOT Cloudflare D1 billable rows scanned (which also includes index/table rows examined).
    rowsRead: 0,
    rowsReturned: 0,
    rowsWritten: 0,
    batchCalls: 0,
    batchRollbacks: 0,
  };

  function prepare(sql) {
    const stmt = db.prepare(sql);
    let boundParams = [];

    const prepared = {
      bind(...params) {
        boundParams = params;
        return prepared;
      },
      _execSync() {
        if (/^\s*SELECT\b/i.test(sql)) {
          metrics.readStatements += 1;
          const results = stmt.all(...boundParams);
          metrics.rowsRead += results.length;
          metrics.rowsReturned += results.length;
          return { results, success: true };
        }
        metrics.writeStatements += 1;
        const info = stmt.run(...boundParams);
        const changes = Number(info.changes || 0);
        metrics.rowsWritten += changes;
        return {
          results: [],
          success: true,
          meta: {
            changes,
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        };
      },
      async first(colName = null) {
        metrics.readStatements += 1;
        const row = stmt.get(...boundParams);
        const returned = row ? 1 : 0;
        metrics.rowsRead += returned;
        metrics.rowsReturned += returned;
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        metrics.readStatements += 1;
        const results = stmt.all(...boundParams);
        metrics.rowsRead += results.length;
        metrics.rowsReturned += results.length;
        return { results, success: true };
      },
      async run() {
        metrics.writeStatements += 1;
        const info = stmt.run(...boundParams);
        const changes = Number(info.changes || 0);
        metrics.rowsWritten += changes;
        return {
          success: true,
          meta: {
            changes,
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        };
      },
    };
    return prepared;
  }

  async function batch(statements) {
    if (!Array.isArray(statements) || statements.length === 0) {
      return [];
    }
    metrics.batchCalls += 1;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const results = [];
      for (const s of statements) {
        if (!s || typeof s._execSync !== 'function') {
          throw new Error('INVALID_BATCH_STATEMENT: Expected prepared statement from this adapter.');
        }
        results.push(s._execSync());
      }
      db.exec('COMMIT;');
      return results;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {}
      metrics.batchRollbacks += 1;
      throw err;
    }
  }

  return {
    prepare,
    batch,
    exec(sql) {
      db.exec(sql);
    },
    getMetrics() {
      return { ...metrics };
    },
    resetMetrics() {
      metrics.readStatements = 0;
      metrics.writeStatements = 0;
      metrics.rowsRead = 0;
      metrics.rowsReturned = 0;
      metrics.rowsWritten = 0;
      metrics.batchCalls = 0;
      metrics.batchRollbacks = 0;
    },
    close() {
      db.close();
    },
  };
}

export function loadMigrationSql(migrationFilePath) {
  return fs.readFileSync(migrationFilePath, 'utf8');
}

export function loadAllMigrationsSql(migrationsDir) {
  const files = fs.readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  return files.map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n');
}

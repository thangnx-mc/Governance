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
    rowsRead: 0,
    rowsWritten: 0,
  };

  function prepare(sql) {
    const stmt = db.prepare(sql);
    let boundParams = [];

    const prepared = {
      bind(...params) {
        boundParams = params;
        return prepared;
      },
      async first(colName = null) {
        metrics.readStatements += 1;
        const row = stmt.get(...boundParams);
        metrics.rowsRead += row ? 1 : 0;
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        metrics.readStatements += 1;
        const results = stmt.all(...boundParams);
        metrics.rowsRead += results.length;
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

  return {
    prepare,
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
      metrics.rowsWritten = 0;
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

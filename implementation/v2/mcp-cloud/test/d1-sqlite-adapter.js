// Real SQLite-backed Cloudflare D1 adapter for Node 24 (`node:sqlite`) tests.
// Supports both `:memory:` and file-backed persistence inside the controlled workspace.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function createD1SqliteAdapter(dbPath = ':memory:', schemaSql = null) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 3000;');
  if (schemaSql) {
    db.exec(schemaSql);
  }

  function prepare(sql) {
    const stmt = db.prepare(sql);
    let boundParams = [];

    const prepared = {
      bind(...params) {
        boundParams = params;
        return prepared;
      },
      async first(colName = null) {
        const row = stmt.get(...boundParams);
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        const results = stmt.all(...boundParams);
        return { results, success: true };
      },
      async run() {
        const info = stmt.run(...boundParams);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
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
    close() {
      db.close();
    },
  };
}

export function loadMigrationSql(migrationFilePath) {
  return fs.readFileSync(migrationFilePath, 'utf8');
}

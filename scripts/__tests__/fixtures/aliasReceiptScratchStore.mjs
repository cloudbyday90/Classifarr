/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { DatabaseSync } from 'node:sqlite';

export function openAliasReceiptScratchStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA synchronous = EXTRA;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS receipt (
      operation_id TEXT NOT NULL, phase TEXT NOT NULL,
      envelope BLOB NOT NULL CHECK (length(envelope) BETWEEN 1 AND 8192),
      PRIMARY KEY (operation_id, phase)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS effect (kind TEXT NOT NULL) STRICT;
  `);
  const insert = db.prepare('INSERT INTO receipt VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const select = db.prepare('SELECT envelope FROM receipt WHERE operation_id = ? AND phase = ?');
  return {
    create: (operationId, phase, bytes) => insert.run(operationId, phase, bytes).changes === 1,
    read: (operationId, phase) => {
      const row = select.get(operationId, phase);
      return row ? Buffer.from(row.envelope) : null;
    },
    recordEffect(kind) { db.prepare('INSERT INTO effect VALUES (?)').run(kind); },
    effects: () => db.prepare('SELECT kind FROM effect ORDER BY rowid').all().map(row => row.kind),
    close: () => db.close(),
  };
}

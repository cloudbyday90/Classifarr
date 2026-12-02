/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ghcr, hub, old } from './aliasPromotionSyntheticRegistry.mjs';

export function openReconciliationRegistry(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA synchronous = EXTRA;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS alias (repository TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS fence (ownerId TEXT NOT NULL, repository TEXT NOT NULL,
      PRIMARY KEY (ownerId, repository)) STRICT;
    CREATE TABLE IF NOT EXISTS request (id INTEGER PRIMARY KEY, ownerId TEXT NOT NULL,
      repository TEXT NOT NULL, digest TEXT NOT NULL, pending INTEGER NOT NULL) STRICT;
  `);
  const seed = db.prepare('INSERT OR IGNORE INTO alias VALUES (?, ?)');
  for (const repository of [hub, ghcr]) seed.run(repository, old);
  const accept = db.prepare(`INSERT INTO request (ownerId, repository, digest, pending)
    SELECT @ownerId, @repository, @digest, 1
    WHERE NOT EXISTS (SELECT 1 FROM fence WHERE ownerId = @ownerId AND repository = @repository)`);
  const publicState = {
    read(repository) { return db.prepare('SELECT digest FROM alias WHERE repository = ?').get(repository)?.digest; },
    observeExternalAlias(repository, digest) { db.prepare('UPDATE alias SET digest = ? WHERE repository = ?').run(digest, repository); },
    accept(ownerId, repository, digest) {
      const accepted = accept.run({ ownerId, repository, digest });
      assert.equal(accepted.changes, 1, 'Writer dispatch is fenced');
      return accepted.lastInsertRowid;
    },
    finish(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const request = db.prepare('SELECT * FROM request WHERE id = ? AND pending = 1').get(id);
        assert.ok(request);
        publicState.observeExternalAlias(request.repository, request.digest);
        db.prepare('UPDATE request SET pending = 0 WHERE id = ?').run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    fence(ownerId, repository) { db.prepare('INSERT INTO fence VALUES (?, ?)').run(ownerId, repository); },
    pending(ownerId, repository) {
      return db.prepare('SELECT id FROM request WHERE ownerId = ? AND repository = ? AND pending = 1 ORDER BY id')
        .all(ownerId, repository).map(row => row.id);
    },
    drain(claim, verifiedAt) {
      return { claim, registries: [hub, ghcr].map(repository => {
        const fenced = db.prepare('SELECT 1 FROM fence WHERE ownerId = ? AND repository = ?').get(claim.ownerId, repository);
        const requests = db.prepare('SELECT id, pending FROM request WHERE ownerId = ? AND repository = ? ORDER BY id')
          .all(claim.ownerId, repository);
        const dispatch = fenced ? 'closed' : 'open';
        const pending = requests.filter(entry => entry.pending !== 0).length;
        const proofHash = `sha256:${createHash('sha256').update(JSON.stringify({ claim, repository, dispatch, requests })).digest('hex')}`;
        return { repository, dispatch, pending, verifiedAt, proofHash };
      }) };
    },
    close: () => db.close(),
  };
  return publicState;
}

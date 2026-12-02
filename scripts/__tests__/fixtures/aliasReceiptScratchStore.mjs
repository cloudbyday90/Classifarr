/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { releaseAliasClaim } from '../../lib/releaseAliasAdmission.mjs';
import { initialReleaseAliasDispatchRecord, isReleaseAliasDispatchDrained } from '../../lib/releaseAliasDispatchJournal.mjs';

export function openAliasReceiptScratchStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA synchronous = EXTRA;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS receipt (
      operation_id TEXT NOT NULL, phase TEXT NOT NULL,
      envelope BLOB NOT NULL CHECK (length(envelope) BETWEEN 1 AND 8192),
      PRIMARY KEY (operation_id, phase)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS effect (kind TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS alias_admission (
      ownerId TEXT PRIMARY KEY, target TEXT NOT NULL, operationId TEXT NOT NULL UNIQUE,
      sourceRevision TEXT NOT NULL, digest TEXT NOT NULL, resultHash TEXT, reconciliation TEXT,
      CHECK (resultHash IS NULL OR reconciliation IS NULL)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS alias_admission_active_target
      ON alias_admission (target) WHERE resultHash IS NULL AND reconciliation IS NULL;
    CREATE TABLE IF NOT EXISTS alias_dispatch_journal (
      ownerId TEXT PRIMARY KEY REFERENCES alias_admission(ownerId), record TEXT NOT NULL
    ) STRICT;
  `);
  const insert = db.prepare('INSERT INTO receipt VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const select = db.prepare('SELECT envelope FROM receipt WHERE operation_id = ? AND phase = ?');
  const claimInsert = db.prepare(`INSERT INTO alias_admission (ownerId, target, operationId, sourceRevision, digest)
    VALUES (@ownerId, @target, @operationId, @sourceRevision, @digest) ON CONFLICT DO NOTHING`);
  const claimSelect = db.prepare('SELECT * FROM alias_admission WHERE ownerId = ?');
  const activeClaim = `WHERE ownerId = @ownerId
    AND target = @target AND operationId = @operationId AND sourceRevision = @sourceRevision AND digest = @digest
    AND resultHash IS NULL AND reconciliation IS NULL`;
  const settle = db.prepare(`UPDATE alias_admission SET resultHash = @resultHash ${activeClaim}`);
  const reconcile = db.prepare(`UPDATE alias_admission SET reconciliation = @audit ${activeClaim}`);
  const journalInsert = db.prepare('INSERT INTO alias_dispatch_journal VALUES (?, ?)');
  const journalRead = db.prepare('SELECT record FROM alias_dispatch_journal WHERE ownerId = ?');
  const journalUpdate = db.prepare('UPDATE alias_dispatch_journal SET record = ? WHERE ownerId = ? AND record = ?');
  const asClaim = row => row ? { ...row } : null;
  function transaction(write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = write();
      db.exec('COMMIT');
      return changed;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function releaseTarget(claim, update) {
    return transaction(() => {
      const record = journalRead.get(claim.ownerId);
      if (record && !isReleaseAliasDispatchDrained(record.record, claim)) return false;
      return update();
    });
  }

  return {
    create: (operationId, phase, bytes) => insert.run(operationId, phase, bytes).changes === 1,
    read: (operationId, phase) => {
      const row = select.get(operationId, phase);
      return row ? Buffer.from(row.envelope) : null;
    },
    recordEffect(kind) { db.prepare('INSERT INTO effect VALUES (?)').run(kind); },
    effects: () => db.prepare('SELECT kind FROM effect ORDER BY rowid').all().map(row => row.kind),
    admission: {
      acquire: claim => claimInsert.run(claim).changes === 1,
      readClaim: ownerId => asClaim(claimSelect.get(ownerId)),
      settle: (claim, resultHash) => releaseTarget(claim, () => settle.run({ ...claim, resultHash }).changes === 1),
      reconcile: (claim, audit) => releaseTarget(claim, () => reconcile.run({ ...claim, audit }).changes === 1),
    },
    acquireWithJournal(claim, binding) {
      if (!isDeepStrictEqual(claim, releaseAliasClaim(binding, claim.ownerId))) throw new Error('Dispatch enrollment claim mismatch.');
      const record = initialReleaseAliasDispatchRecord(binding, claim.ownerId);
      return transaction(() => {
        const acquired = claimInsert.run(claim).changes === 1;
        if (acquired) journalInsert.run(claim.ownerId, record);
        return acquired;
      });
    },
    dispatchJournal: {
      read: ownerId => journalRead.get(ownerId)?.record ?? null,
      compareAndSet: (ownerId, before, after) => journalUpdate.run(after, ownerId, before).changes === 1,
    },
    claims: () => db.prepare('SELECT * FROM alias_admission ORDER BY rowid').all().map(asClaim),
    close: () => db.close(),
  };
}

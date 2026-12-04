/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { receiptPhases, releaseReceiptOperationId, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { isReleaseAliasDispatchDrained } from '../../lib/releaseAliasDispatchJournal.mjs';
import { hasConfirmedCustodyResult, qualifyCustodyScope } from './releaseReceiptCustodyIdentity.mjs';

const legacyLimit = 1000;
const legacyReceiptLimit = legacyLimit * receiptPhases.length;
const sameIntent = (row, candidate) => row.version === candidate.version && row.operationId === candidate.operationId &&
  row.attemptId === candidate.attemptId && row.intentHash === candidate.intentHash;

function indexLegacyTrust(trustRecords) {
  const indexed = new Map();
  for (const trust of trustRecords) {
    const id = releaseReceiptOperationId(trust.expectedBinding);
    indexed.set(id, indexed.has(id) ? null : trust);
  }
  return indexed;
}

function readLegacyCandidate(row, stored, v1, scope) {
  const records = stored.sort((a, b) => receiptPhases.indexOf(a.phase) - receiptPhases.indexOf(b.phase));
  if (!v1 || row.reconciliation !== null || !records.every((record, index) => record.phase === receiptPhases[index])) {
    return null;
  }
  const envelopes = records.map(record => Buffer.from(record.envelope));
  let chain;
  try {
    chain = scope.verify(envelopes, { v1 });
  } catch {
    return null;
  }
  if (chain.version !== 'v1' || chain.operationId !== row.operationId || chain.attemptId !== row.ownerId ||
      chain.sourceRevision !== row.sourceRevision || chain.digest !== row.digest) return null;
  if (row.resultHash !== null && (!hasConfirmedCustodyResult(chain) || row.resultHash !== chain.hashes[2] ||
      (row.journal !== null && !isReleaseAliasDispatchDrained(row.journal, {
        ownerId: row.ownerId, target: row.target, operationId: row.operationId,
        sourceRevision: row.sourceRevision, digest: row.digest,
      })))) return null;
  const state = row.resultHash !== null ? 'settled' : envelopes.length === 1 ? 'held' : 'started';
  return { chain, envelopes, ownerId: row.ownerId, state };
}

/** Only supports the disposable v1 scratch database and a synthetic effect supplied by a test. */
export function openReleaseReceiptCustodyScratchStore(path, enrollment) {
  const scope = qualifyCustodyScope(enrollment);
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA synchronous = EXTRA;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS custody_scope (
        target TEXT PRIMARY KEY, pins TEXT NOT NULL, blocked INTEGER NOT NULL CHECK (blocked IN (0, 1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS custody_operation (
        id TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES custody_scope(target),
        version TEXT NOT NULL CHECK (version IN ('v1', 'v2')), operationId TEXT NOT NULL,
        attemptId TEXT NOT NULL, intentHash TEXT NOT NULL, ownerId TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('held', 'started', 'settled'))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS custody_open_target
        ON custody_operation (target) WHERE state IN ('held', 'started');
      CREATE TABLE IF NOT EXISTS custody_receipt (
        id TEXT NOT NULL REFERENCES custody_operation(id), phase TEXT NOT NULL, hash TEXT NOT NULL,
        envelope BLOB NOT NULL CHECK (length(envelope) BETWEEN 1 AND 8192), PRIMARY KEY (id, phase)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS custody_fence_legacy_alias
      BEFORE INSERT ON alias_admission
      WHEN EXISTS (SELECT 1 FROM custody_scope WHERE target = NEW.target)
      BEGIN SELECT RAISE(IGNORE); END;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  const readScope = db.prepare('SELECT * FROM custody_scope WHERE target = ?');
  const readOperation = db.prepare('SELECT * FROM custody_operation WHERE id = ?');
  const readReceipt = db.prepare('SELECT hash, envelope FROM custody_receipt WHERE id = ? AND phase = ?');
  const insertReceipt = db.prepare('INSERT INTO custody_receipt VALUES (?, ?, ?, ?)');
  const insertOperation = db.prepare('INSERT INTO custody_operation VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const advance = db.prepare('UPDATE custody_operation SET state = ? WHERE id = ? AND ownerId = ? AND state = ?');
  const legacyRows = db.prepare(`SELECT a.*, j.record AS journal FROM alias_admission a
    LEFT JOIN alias_dispatch_journal j USING (ownerId) WHERE a.target = ? LIMIT ?`);
  const legacyReceipts = db.prepare('SELECT phase, envelope FROM receipt WHERE operation_id = ? LIMIT 4');
  const legacyCoverage = db.prepare(`SELECT count(*) AS retained,
    count(CASE WHEN a.target = ? THEN 1 END) AS scoped
    FROM (SELECT operation_id FROM receipt LIMIT ?) r
    LEFT JOIN alias_admission a ON a.operationId = r.operation_id`);

  function transaction(write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function activeScope() {
    const row = readScope.get(scope.legacyTarget);
    requireReceipt(!row || row.pins === scope.pins, 'Custody enrollment differs from the saved scope.');
    return row;
  }

  function save(chain, index, envelope) {
    insertReceipt.run(chain.custodyId, receiptPhases[index], chain.hashes[index], envelope);
  }

  function reserve(chain, ownerId, state) {
    insertOperation.run(chain.custodyId, scope.legacyTarget, chain.version, chain.operationId, chain.attemptId,
      chain.intentHash, ownerId, state);
  }

  function requireReadback(chain, ownerId, state, records) {
    const row = readOperation.get(chain.custodyId);
    requireReceipt(row?.ownerId === ownerId && row.target === scope.legacyTarget && row.state === state &&
      sameIntent(row, chain) && records.every((record, index) => {
        const stored = readReceipt.get(chain.custodyId, receiptPhases[index]);
        return stored?.hash === chain.hashes[index] && record.equals(stored.envelope);
      }), 'Custody transition did not have exact readback.');
  }

  function activate(legacyTrust = []) {
    const trusted = indexLegacyTrust(legacyTrust);
    return transaction(() => {
      const existing = activeScope();
      if (existing) return existing.blocked ? 'scope_held' : 'active';

      const { retained, scoped } = legacyCoverage.get(scope.legacyTarget, legacyReceiptLimit + 1);
      const rows = legacyRows.all(scope.legacyTarget, legacyLimit + 1);
      const covered = retained <= legacyReceiptLimit && retained === scoped && rows.length <= legacyLimit;
      const imports = covered ? rows.map(row =>
        readLegacyCandidate(row, legacyReceipts.all(row.operationId), trusted.get(row.operationId), scope)) : [];
      const blocked = !covered || imports.some(candidate => candidate === null);
      db.prepare('INSERT INTO custody_scope VALUES (?, ?, ?)').run(scope.legacyTarget, scope.pins, Number(blocked));
      if (blocked) return 'scope_held';
      for (const { chain, envelopes, ownerId, state } of imports) {
        reserve(chain, ownerId, state);
        envelopes.forEach((envelope, index) => save(chain, index, envelope));
        requireReadback(chain, ownerId, state, envelopes);
      }
      return 'active';
    });
  }

  function rehearse({ intent, started, trust, effect, afterTransition = () => {} }) {
    const prefix = [intent, started].map(record => Buffer.from(record));
    const chain = scope.verify(prefix, trust);
    const ownerId = randomUUID();
    const status = transaction(() => {
      if (activeScope()?.blocked !== 0) return 'scope_held';
      const existing = readOperation.get(chain.custodyId);
      if (existing) {
        const storedIntent = readReceipt.get(chain.custodyId, 'intent');
        const storedStart = readReceipt.get(chain.custodyId, 'write_started');
        const exactStart = storedStart
          ? storedStart.hash === chain.hashes[1] && prefix[1].equals(storedStart.envelope) : existing.state === 'held';
        const exactIntent = storedIntent?.hash === chain.hashes[0] && prefix[0].equals(storedIntent.envelope);
        return sameIntent(existing, chain) && exactIntent && exactStart ? existing.state : 'conflict';
      }
      const open = db.prepare("SELECT 1 FROM custody_operation WHERE target = ? AND state IN ('held', 'started')");
      if (open.get(scope.legacyTarget)) return 'target_held';
      reserve(chain, ownerId, 'held');
      save(chain, 0, prefix[0]);
      return 'admitted';
    });
    if (status !== 'admitted') return status;
    requireReadback(chain, ownerId, 'held', prefix.slice(0, 1));
    afterTransition('held');
    transaction(() => {
      requireReceipt(advance.run('started', chain.custodyId, ownerId, 'held').changes === 1,
        'Custody start did not own the hold.');
      save(chain, 1, prefix[1]);
    });
    requireReadback(chain, ownerId, 'started', prefix);
    afterTransition('started');

    const full = [...prefix, effect()];
    const completion = scope.verify(full, trust);
    const finalState = hasConfirmedCustodyResult(completion) ? 'settled' : 'started';
    transaction(() => {
      requireReceipt(advance.run(finalState, chain.custodyId, ownerId, 'started').changes === 1,
        'Custody settlement did not own the start.');
      save(completion, 2, full[2]);
    });
    requireReadback(completion, ownerId, finalState, full);
    if (finalState === 'settled') afterTransition('settled');
    return finalState;
  }

  return { activate, rehearse, close: () => db.close() };
}

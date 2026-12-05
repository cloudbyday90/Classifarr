/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';

const custodySchema = `
  CREATE TABLE control (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL,
    head TEXT NOT NULL, config TEXT NOT NULL, paused INTEGER NOT NULL CHECK (paused IN (0, 1))) STRICT;
  CREATE TABLE witness.control (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL,
    head TEXT NOT NULL, config TEXT NOT NULL) STRICT;
`;

function connect(queuePath, witnessPath, initialize, readOnly) {
  requireReceipt([queuePath, witnessPath].every(isAbsolute) && queuePath !== witnessPath,
    'Distinct absolute publisher database paths are required.');
  if (initialize) {
    // An interrupted initialization is unavailable until replaced with a fresh fixture.
    closeSync(openSync(witnessPath, 'wx', 0o600));
    closeSync(openSync(queuePath, 'wx', 0o600));
  }
  const paths = [queuePath, witnessPath].map(path => realpathSync(path));
  const [queueFile, witnessFile] = paths.map(path => statSync(path, { bigint: true }));
  requireReceipt(queueFile.isFile() && witnessFile.isFile() && paths[0] !== paths[1] &&
    (queueFile.dev !== witnessFile.dev || queueFile.ino !== witnessFile.ino),
  'Publisher database and witness must be distinct files.');
  const db = new DatabaseSync(paths[0], { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    const witnessUri = pathToFileURL(paths[1]);
    witnessUri.searchParams.set('mode', 'ro');
    db.prepare('ATTACH DATABASE ? AS witness').run(readOnly ? witnessUri.href : paths[1]);
    for (const name of ['main', 'witness']) {
      requireReceipt(db.prepare(`PRAGMA ${name}.journal_mode`).get().journal_mode === 'delete',
        'Publisher databases require DELETE journal mode.');
      if (!readOnly) db.exec(`PRAGMA ${name}.synchronous = EXTRA`);
    }
    if (readOnly) db.exec('PRAGMA query_only = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Both databases live on disk and participate in every custody transition. */
export function openPublisherSqliteCustody({ queuePath, witnessPath, initialize, fingerprint, schema, readOnly = false }) {
  requireReceipt(!initialize || !readOnly, 'Read-only custody cannot be initialized.');
  const db = connect(queuePath, witnessPath, initialize, readOnly);
  function checkWitness() {
    const local = db.prepare('SELECT lineage, head, config, paused FROM control WHERE id = 1').get();
    const witness = db.prepare('SELECT lineage, head, config FROM witness.control WHERE id = 1').get();
    requireReceipt(local && witness && local.lineage === witness.lineage && local.head === witness.head &&
      local.config === witness.config && local.config === fingerprint, 'Publisher witness or enrollment differs.');
    return local;
  }
  function transaction(action, { check = true, write = true } = {}) {
    requireReceipt(!write || !readOnly, 'Read-only custody cannot write.');
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = action(check ? checkWitness() : undefined);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function record({ head }, mutation) {
    const next = publisherHash(canonicalV2({ head, mutation, nonce: randomUUID() }));
    db.prepare('UPDATE control SET head = ? WHERE id = 1').run(next);
    db.prepare('UPDATE witness.control SET head = ? WHERE id = 1').run(next);
  }
  try {
    if (initialize) transaction(() => {
      db.exec(custodySchema);
      db.exec(schema);
      const lineage = randomUUID();
      const initial = publisherHash(lineage);
      db.prepare('INSERT INTO control VALUES (1, ?, ?, ?, 1)').run(lineage, initial, fingerprint);
      db.prepare('INSERT INTO witness.control VALUES (1, ?, ?, ?)').run(lineage, initial, fingerprint);
    }, { check: false });
    transaction(checkWitness, { check: false, write: false });
  } catch (error) {
    db.close();
    throw error;
  }

  function setPaused(paused) {
    requireReceipt(typeof paused === 'boolean', 'Expected an explicit publisher pause state.');
    return transaction(current => {
      if (Boolean(current.paused) !== paused) {
        db.prepare('UPDATE control SET paused = ? WHERE id = 1').run(Number(paused));
        record(current, { paused });
      }
      return { paused };
    });
  }

  return { db, transaction, record, setPaused, close: () => db.close() };
}

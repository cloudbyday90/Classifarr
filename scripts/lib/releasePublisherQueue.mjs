/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { createPublisherRequestVerifier, publisherHash } from './releasePublisherRequest.mjs';

const schema = `
  CREATE TABLE control (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL,
    head TEXT NOT NULL, config TEXT NOT NULL, paused INTEGER NOT NULL CHECK (paused IN (0, 1))) STRICT;
  CREATE TABLE witness.control (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL,
    head TEXT NOT NULL, config TEXT NOT NULL) STRICT;
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY, target TEXT NOT NULL, subject TEXT NOT NULL, operation TEXT NOT NULL,
    wire BLOB NOT NULL, owner TEXT, state TEXT NOT NULL CHECK (state IN ('queued', 'started', 'held', 'settled')),
    hub TEXT NOT NULL DEFAULT 'pending' CHECK (hub IN ('pending', 'started', 'verified', 'uncertain')),
    ghcr TEXT NOT NULL DEFAULT 'pending' CHECK (ghcr IN ('pending', 'started', 'verified', 'uncertain'))
  ) STRICT;
  CREATE UNIQUE INDEX exclusive_target ON jobs(target) WHERE state IN ('started', 'held');
  CREATE INDEX publisher_prerequisites ON jobs(subject, operation, state);
`;
const status = ({ id, operation, state, hub, ghcr }) => ({ id, operation, state, hub, ghcr });
const slots = ['hub', 'ghcr'];

function connect(queuePath, witnessPath, initialize) {
  requireReceipt([queuePath, witnessPath].every(isAbsolute) && queuePath !== witnessPath,
    'Distinct absolute publisher database paths are required.');
  if (initialize) {
    // Claim the paths exclusively. An interrupted initialization is unavailable until replaced with a fresh fixture.
    closeSync(openSync(witnessPath, 'wx', 0o600));
    closeSync(openSync(queuePath, 'wx', 0o600));
  }
  const paths = [queuePath, witnessPath].map(path => realpathSync(path));
  const [queueFile, witnessFile] = paths.map(path => statSync(path, { bigint: true }));
  requireReceipt(queueFile.isFile() && witnessFile.isFile() && paths[0] !== paths[1] &&
    (queueFile.dev !== witnessFile.dev || queueFile.ino !== witnessFile.ino),
  'Publisher database and witness must be distinct files.');
  const db = new DatabaseSync(paths[0]);
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    db.prepare('ATTACH DATABASE ? AS witness').run(paths[1]);
    for (const name of ['main', 'witness']) {
      requireReceipt(db.prepare(`PRAGMA ${name}.journal_mode`).get().journal_mode === 'delete',
        'Publisher databases require DELETE journal mode.');
      db.exec(`PRAGMA ${name}.synchronous = EXTRA`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openPublisherQueue({ queuePath, witnessPath, enrollments, initialize = false }) {
  const verifier = createPublisherRequestVerifier(enrollments);
  const db = connect(queuePath, witnessPath, initialize);
  const job = id => db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  const control = () => db.prepare('SELECT lineage, head, config, paused FROM control WHERE id = 1').get();
  function checkWitness() {
    const local = control();
    const witness = db.prepare('SELECT lineage, head, config FROM witness.control WHERE id = 1').get();
    requireReceipt(local && witness && local.lineage === witness.lineage && local.head === witness.head &&
      local.config === witness.config && local.config === verifier.fingerprint, 'Publisher witness or enrollment differs.');
    return local;
  }
  function transaction(action, { check = true, write = true } = {}) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const current = check ? checkWitness() : undefined;
      const result = action(current);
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
      db.exec(schema);
      const lineage = randomUUID();
      const initial = publisherHash(lineage);
      db.prepare('INSERT INTO control VALUES (1, ?, ?, ?, 1)').run(lineage, initial, verifier.fingerprint);
      db.prepare('INSERT INTO witness.control VALUES (1, ?, ?, ?)').run(lineage, initial, verifier.fingerprint);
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

  function admit(raw) {
    const request = verifier.verify(raw);
    return transaction(current => {
      const saved = job(request.id);
      if (saved) {
        requireReceipt(raw.equals(Buffer.from(saved.wire)), 'Publisher request conflicts with the saved request.');
        return { replayed: true, ...status(saved) };
      }
      db.prepare("INSERT INTO jobs (id, target, subject, operation, wire, state) VALUES (?, ?, ?, ?, ?, 'queued')")
        .run(request.id, request.target, request.subject, request.operation, raw);
      record(current, { admitted: request.id, wire: publisherHash(raw) });
      return { replayed: false, ...status(job(request.id)) };
    });
  }

  function inspect(id) {
    return transaction(() => {
      const saved = job(id);
      requireReceipt(saved, 'Missing publisher request.');
      return status(saved);
    }, { write: false });
  }

  function readQueued(id) {
    return transaction(() => {
      const saved = job(id);
      requireReceipt(saved, 'Missing publisher request.');
      if (saved.state !== 'queued') return null;
      const request = verifier.verify(Buffer.from(saved.wire));
      requireReceipt(request.id === id && request.target === saved.target && request.subject === saved.subject &&
        request.operation === saved.operation, 'Publisher request storage differs.');
      return request.payload;
    }, { write: false });
  }

  function start(id) {
    return transaction(current => {
      const saved = job(id);
      requireReceipt(saved, 'Missing publisher request.');
      if (saved.state !== 'queued') return { reason: saved.state };
      if (current.paused) return { reason: 'paused' };
      const blocking = db.prepare("SELECT 1 FROM jobs WHERE target = ? AND state IN ('started', 'held')").get(saved.target);
      if (blocking) return { reason: 'target_held' };
      const required = { publish_version_tag: [], publish_attestation: ['publish_version_tag'],
        promote_alias: ['publish_version_tag', 'publish_attestation'] }[saved.operation];
      const prerequisite = db.prepare("SELECT 1 FROM jobs WHERE subject = ? AND operation = ? AND state = 'settled'");
      if (!required.every(operation => prerequisite.get(saved.subject, operation))) return { reason: 'prerequisites' };
      const owner = randomUUID();
      db.prepare("UPDATE jobs SET state = 'started', owner = ? WHERE id = ?").run(owner, id);
      record(current, { started: id, owner });
      return { owner };
    });
  }

  function providerTransition(id, owner, slot, phase) {
    requireReceipt(slots.includes(slot), 'Invalid publisher provider slot.');
    return transaction(current => {
      const saved = job(id);
      requireReceipt(saved?.state === 'started' && saved.owner === owner, 'Publisher permit is unavailable.');
      if (phase === 'started' && current.paused) return false;
      requireReceipt(phase === 'started'
        ? saved[slot] === 'pending' && (slot === 'hub' || saved.hub === 'verified')
        : saved[slot] === 'started' && phase === 'verified', 'Invalid publisher provider transition.');
      const nextState = slot === 'ghcr' && phase === 'verified' ? 'settled' : 'started';
      db.prepare(`UPDATE jobs SET ${slot} = ?, state = ? WHERE id = ?`).run(phase, nextState, id);
      record(current, { id, slot, phase, state: nextState });
      return true;
    });
  }

  function stop(id, owner, paused) {
    return transaction(current => {
      const saved = job(id);
      requireReceipt(saved?.state === 'started' && saved.owner === owner, 'Publisher permit is unavailable.');
      if (paused && saved.hub === 'pending' && saved.ghcr === 'pending') {
        db.prepare("UPDATE jobs SET state = 'queued', owner = NULL WHERE id = ?").run(id);
        record(current, { parked: id });
        return { ...status(job(id)), reason: 'paused' };
      }
      db.prepare(`UPDATE jobs SET state = 'held',
        hub = CASE WHEN hub = 'started' THEN 'uncertain' ELSE hub END,
        ghcr = CASE WHEN ghcr = 'started' THEN 'uncertain' ELSE ghcr END WHERE id = ?`).run(id);
      record(current, { held: id });
      return status(job(id));
    });
  }

  return { setPaused, admit, inspect, readQueued, start, stop,
    beginProvider: (id, owner, slot) => providerTransition(id, owner, slot, 'started'),
    verifyProvider: (id, owner, slot) => providerTransition(id, owner, slot, 'verified'),
    close: () => db.close() };
}

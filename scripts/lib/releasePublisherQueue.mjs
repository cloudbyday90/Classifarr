/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { openPublisherSqliteCustody } from './publisherSqliteCustody.mjs';
import { createPublisherRequestVerifier, publisherHash } from './releasePublisherRequest.mjs';

const schema = `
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

export function openPublisherQueue({ queuePath, witnessPath, enrollments, initialize = false }) {
  const verifier = createPublisherRequestVerifier(enrollments);
  const { db, transaction, record, setPaused, close } = openPublisherSqliteCustody({
    queuePath, witnessPath, initialize, fingerprint: verifier.fingerprint, schema,
  });
  const job = id => db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);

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
    close };
}

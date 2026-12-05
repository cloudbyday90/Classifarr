/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { readAliasAdmission } from './singleTargetAdmissionAuthority.mjs';

const schema = `
CREATE TABLE projection_binding (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL) STRICT;
CREATE TABLE projected_alias (
  sequence INTEGER PRIMARY KEY CHECK (sequence = 1),
  head TEXT NOT NULL, transition_id TEXT NOT NULL,
  job_id TEXT NOT NULL, effect_id TEXT NOT NULL, wire BLOB NOT NULL,
  state TEXT NOT NULL CHECK (state = 'queued')
) STRICT`;

export function openAliasAdmissionProjection({ path, pin, initialize = false }) {
  const db = new DatabaseSync(path);
  const fingerprint = publisherHash(gatewayCustodyJson({ ...pin.scope, transition_id: pin.transition_id }));
  const checkBinding = () => assert.ok(db.prepare('SELECT fingerprint FROM projection_binding WHERE id = 1').get()?.fingerprint === fingerprint,
    'The local projection belongs to another admission.');
  try {
    db.exec('PRAGMA busy_timeout = 1000; PRAGMA synchronous = EXTRA');
    if (initialize) {
      db.exec('BEGIN IMMEDIATE');
      db.exec(schema);
      db.prepare('INSERT INTO projection_binding VALUES (1, ?)').run(fingerprint);
      db.exec('COMMIT');
    }
    checkBinding();
  } catch (error) {
    db.close();
    throw error;
  }

  function inspect() {
    const saved = db.prepare('SELECT * FROM projected_alias WHERE sequence = 1').get();
    return saved ? { ...saved, wire: Buffer.from(saved.wire) } : null;
  }

  return { inspect, close: () => db.close(), async sync(reader) {
    const event = await readAliasAdmission(reader, pin);
    db.exec('BEGIN IMMEDIATE');
    try {
      checkBinding();
      const saved = inspect();
      let outcome = 'pending';
      if (saved) {
        assert.ok(event && saved.state === 'queued' && Object.entries(event).every(([field, value]) =>
          field === 'wire' ? saved.wire.equals(value) : saved[field] === value), 'The local projection conflicts with the authority.');
        outcome = 'current';
      } else if (event) {
        db.prepare("INSERT INTO projected_alias VALUES (?, ?, ?, ?, ?, ?, 'queued')")
          .run(event.sequence, event.head, event.transition_id, event.job_id, event.effect_id, event.wire);
        outcome = 'projected';
      }
      db.exec('COMMIT');
      return outcome;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } };
}

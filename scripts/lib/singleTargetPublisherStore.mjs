/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { openPublisherSqliteCustody } from './publisherSqliteCustody.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';
import { createSingleTargetRequestVerifier, referrerIndexOperation } from './singleTargetPublisherRequest.mjs';

const schema = `
  CREATE TABLE single_target_jobs (
    id TEXT PRIMARY KEY, effect TEXT NOT NULL UNIQUE, registry TEXT NOT NULL, build_key TEXT NOT NULL,
    operation TEXT NOT NULL, wire BLOB NOT NULL, owner TEXT,
    state TEXT NOT NULL CHECK (state IN ('queued', 'checking', 'write_started', 'held', 'settled')),
    attempted INTEGER NOT NULL DEFAULT 0 CHECK (attempted IN (0, 1)),
    receipt TEXT CHECK ((state = 'settled') = (receipt IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX single_target_exclusive_registry ON single_target_jobs(registry)
    WHERE state IN ('checking', 'write_started', 'held');
  CREATE INDEX single_target_prerequisites ON single_target_jobs(registry, build_key, operation) WHERE state = 'settled';
`;
const requiredOperations = {
  'publish-version': [],
  'publish-attestation': ['publish-version'],
  [referrerIndexOperation]: ['publish-version', 'publish-attestation'],
  'promote-alias': ['publish-version', 'publish-attestation'],
};
const status = ({ id, state, attempted, receipt }) =>
  ({ id, state, attempted: Boolean(attempted), receipt: receipt === null ? null : JSON.parse(receipt) });

export function openSingleTargetPublisherStore({ queuePath, witnessPath, enrollments, initialize = false, manifestOnlyRehearsal = false }) {
  const verifier = createSingleTargetRequestVerifier(enrollments, { manifestOnlyRehearsal });
  const { db, transaction, record, setPaused, close } = openPublisherSqliteCustody({
    queuePath, witnessPath, initialize, fingerprint: verifier.fingerprint, schema,
  });
  const job = id => db.prepare('SELECT * FROM single_target_jobs WHERE id = ?').get(id);
  function authorized(saved) {
    const approval = verifier.verify(Buffer.from(saved.wire));
    requireReceipt(saved.id === approval.id && saved.registry === approval.registry && saved.effect === approval.effect &&
      saved.operation === approval.request.operation && saved.build_key === approval.buildKey, 'Single-target storage is inexact.');
    return approval;
  }
  function owned(id, owner) {
    const saved = job(id);
    requireReceipt(typeof owner === 'string' && saved?.owner === owner &&
      ['checking', 'write_started'].includes(saved.state), 'Single-target owner is unavailable.');
    return saved;
  }

  function admit(raw) {
    const { id, effect, registry, buildKey, request } = verifier.verify(raw);
    return transaction(current => {
      const saved = db.prepare('SELECT * FROM single_target_jobs WHERE effect = ?').get(effect);
      if (saved) {
        requireReceipt(saved.id === id && raw.equals(Buffer.from(saved.wire)), 'Single-target request conflicts with the saved effect.');
        return status(saved);
      }
      db.prepare(`INSERT INTO single_target_jobs (id, effect, registry, build_key, operation, wire, state)
        VALUES (?, ?, ?, ?, ?, ?, 'queued')`).run(id, effect, registry, buildKey, request.operation, raw);
      record(current, { admitted: id, request: publisherHash(raw) });
      return status(job(id));
    });
  }

  function claim(id) {
    return transaction(current => {
      const saved = job(id);
      requireReceipt(saved, 'Unknown single-target effect.');
      if (saved.state !== 'queued') return status(saved);
      if (current.paused) return { ...status(saved), reason: 'paused' };
      const blocking = db.prepare(`SELECT 1 FROM single_target_jobs WHERE registry = ?
        AND state IN ('checking', 'write_started', 'held')`).get(saved.registry);
      if (blocking) return { ...status(saved), reason: 'target_held' };
      const approval = authorized(saved);
      const predecessor = db.prepare(`SELECT 1 FROM single_target_jobs WHERE registry = ? AND build_key = ?
        AND operation = ? AND state = 'settled'`);
      const required = requiredOperations[saved.operation];
      const prerequisites = saved.operation === 'promote-alias' && approval.referrers === 'tag'
        ? [...required, referrerIndexOperation] : required;
      if (!prerequisites.every(operation => predecessor.get(saved.registry, saved.build_key, operation))) {
        return { ...status(saved), reason: 'prerequisites' };
      }
      const owner = randomUUID();
      db.prepare("UPDATE single_target_jobs SET owner = ?, state = 'checking' WHERE id = ?").run(owner, id);
      record(current, { checking: id, owner });
      return { owner, approval };
    });
  }

  function readApproval(id) {
    return transaction(() => {
      const saved = job(id);
      requireReceipt(saved, 'Unknown single-target effect.');
      return authorized(saved);
    }, { write: false });
  }

  function beginWrite(id, owner) {
    return transaction(current => {
      requireReceipt(owned(id, owner).state === 'checking', 'Single-target write was already started.');
      if (current.paused) return false;
      db.prepare("UPDATE single_target_jobs SET state = 'write_started', attempted = 1 WHERE id = ?").run(id);
      record(current, { writeStarted: id });
      return true;
    });
  }

  function park(id, owner, reason) {
    return transaction(current => {
      requireReceipt(owned(id, owner).state === 'checking', 'An attempted write cannot be queued again.');
      db.prepare("UPDATE single_target_jobs SET owner = NULL, state = 'queued' WHERE id = ?").run(id);
      record(current, { parked: id });
      return { ...status(job(id)), reason };
    });
  }

  function hold(id, owner) {
    return transaction(current => {
      owned(id, owner);
      db.prepare("UPDATE single_target_jobs SET state = 'held' WHERE id = ?").run(id);
      record(current, { held: id });
      return status(job(id));
    });
  }

  function settle(id, owner, observedDigest) {
    return transaction(current => {
      const saved = owned(id, owner);
      const { request, referrers } = authorized(saved);
      requireReceipt(request.artifact.digest === observedDigest, 'Single-target readback is inexact.');
      const { source, subject, target, operation, artifact, ociSubjectDigest } = request;
      const receipt = canonicalV2({ schema: 'classifarr.local-single-target-effect.v1', id, effect: saved.effect, source, subject,
        target, operation, artifact, ociSubjectDigest: ociSubjectDigest ?? null, observedDigest, requestHash: publisherHash(saved.wire),
        outcome: saved.attempted ? 'verified_write' : 'already_present', ...(referrers ? { referrers } : {}) });
      db.prepare("UPDATE single_target_jobs SET state = 'settled', receipt = ? WHERE id = ?").run(receipt, id);
      record(current, { settled: id, receipt: publisherHash(receipt) });
      return status(job(id));
    });
  }

  return { admit, readApproval, claim, beginWrite, park, hold, settle, setPaused, close };
}

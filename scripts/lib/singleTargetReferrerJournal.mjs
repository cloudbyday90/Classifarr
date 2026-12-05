/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';
import { requireObservedReferrerDrain } from './singleTargetReferrerDrain.mjs';

const schema = `CREATE TABLE IF NOT EXISTS single_target_referrer_dispatches (
  job_id TEXT PRIMARY KEY REFERENCES single_target_jobs(id), binding TEXT NOT NULL,
  drained INTEGER NOT NULL DEFAULT 0 CHECK (drained IN (0, 1))
) STRICT;`;

/** The dispatch and witness use the publisher's existing SQLite transaction. */
export function createSingleTargetReferrerJournal({ db, transaction, record, claimFor }) {
  function reserve(claim) {
    return transaction(current => {
      const exact = claimFor(current, claim.id, ['write_started']);
      requireReceipt(canonicalV2(exact) === canonicalV2(claim), 'The referrer dispatch differs from its permit.');
      db.exec(schema);
      const dispatch = Object.freeze({ ...exact, dispatchId: randomUUID() });
      const binding = canonicalV2(dispatch);
      const result = db.prepare(`INSERT INTO single_target_referrer_dispatches (job_id, binding) VALUES (?, ?)
        ON CONFLICT(job_id) DO NOTHING`)
        .run(claim.id, binding);
      requireReceipt(result.changes === 1, 'The referrer dispatch is already reserved.');
      record(current, { referrerDispatched: claim.id, binding: publisherHash(binding) });
      return dispatch;
    });
  }

  function confirm(proof) {
    const dispatch = requireObservedReferrerDrain(proof);
    return transaction(current => {
      const claim = claimFor(current, dispatch.id, ['held']);
      const binding = canonicalV2({ ...claim, dispatchId: dispatch.dispatchId });
      requireReceipt(binding === canonicalV2(dispatch), 'The referrer acknowledgement differs from its original claim.');
      const result = db.prepare(`UPDATE single_target_referrer_dispatches SET drained = 1
        WHERE job_id = ? AND binding = ? AND drained = 0`).run(claim.id, binding);
      requireReceipt(result.changes === 1, 'The referrer acknowledgement has no open dispatch.');
      record(current, { referrerDrained: claim.id, binding: publisherHash(binding) });
    });
  }

  function readDispatch(id) {
    requireReceipt(typeof id === 'string', 'A referrer job identity is required.');
    const hasJournal = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'single_target_referrer_dispatches'").get();
    return hasJournal && db.prepare('SELECT binding, drained FROM single_target_referrer_dispatches WHERE job_id = ?').get(id);
  }

  function exactDispatch(current, id, saved, states) {
    const claim = claimFor(current, id, states);
    const { dispatchId } = JSON.parse(saved.binding);
    const dispatch = { ...claim, dispatchId };
    requireReceipt(typeof dispatchId === 'string' && canonicalV2(dispatch) === saved.binding,
      'The durable acknowledgement differs from the referrer claim.');
    return Object.freeze(dispatch);
  }

  function readDrained(current, id) {
    const saved = readDispatch(id);
    requireReceipt(saved?.drained === 1, 'The referrer dispatch has no durable drain acknowledgement.');
    return exactDispatch(current, id, saved, ['held', 'settled']);
  }

  function readPending(current, id) {
    const saved = readDispatch(id);
    return saved?.drained === 0 ? exactDispatch(current, id, saved, ['write_started']) : null;
  }

  return { reserve, confirm, readDrained, readPending };
}

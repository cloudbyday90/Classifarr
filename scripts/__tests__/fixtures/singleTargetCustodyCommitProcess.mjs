/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { openPublisherSqliteCustody } from '../../lib/publisherSqliteCustody.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { createSingleTargetRequestVerifier } from '../../lib/singleTargetPublisherRequest.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { assertIdentity, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

function inspectAdmission({ paths, enrollments, wire, heldWire }) {
  const verifier = createSingleTargetRequestVerifier(enrollments);
  const expected = verifier.verify(wire);
  const index = verifier.verify(heldWire);
  assert.equal(expected.request.operation, 'promote-alias');
  assert.equal(expected.registry, index.registry);
  const custody = openPublisherSqliteCustody({ ...paths, fingerprint: verifier.fingerprint, readOnly: true });
  try {
    return custody.transaction(current => {
      const { db } = custody;
      const witness = db.prepare('SELECT head FROM witness.control WHERE id = 1').get();
      const rows = db.prepare('SELECT * FROM single_target_jobs WHERE effect = ?').all(expected.effect);
      assert.ok(rows.length <= 1, 'The alias effect has more than one job.');
      const saved = rows[0];
      if (saved) {
        assert.ok(saved.id === expected.id && saved.registry === expected.registry && saved.operation === expected.request.operation &&
          saved.build_key === expected.buildKey && wire.equals(saved.wire), 'The saved job differs from the enrolled alias request.');
        assert.equal(saved.owner, null);
      }
      const held = db.prepare('SELECT id, owner, state, attempted, receipt FROM single_target_jobs WHERE id = ?').get(index.id);
      const dispatch = db.prepare('SELECT binding, drained FROM single_target_referrer_dispatches WHERE job_id = ?').get(index.id);
      assert.ok(held && dispatch, 'The original held dispatch is unavailable.');
      return { heads: [current.head, witness.head], job: saved ? {
        id: saved.id, state: saved.state, attempted: Boolean(saved.attempted), receipt: saved.receipt,
      } : null, held, dispatch: { binding: publisherHash(dispatch.binding), drained: dispatch.drained } };
    }, { write: false });
  } finally { custody.close(); }
}

async function admit({ paths, enrollments, wire }, action) {
  const store = openSingleTargetPublisherStore({ ...paths, enrollments });
  try {
    const result = store.admit(wire);
    if (action === 'replay') {
      process.send(result);
    } else {
      const disconnected = once(process, 'disconnect');
      // The ordinary admission has returned after COMMIT. Only the crash barrier is sent.
      process.send({ atCommitBarrier: true });
      await disconnected;
    }
  } finally { store.close(); }
}

try {
  const [{ action, handoff, promotionWire }] = await once(process, 'message');
  assertIdentity(coordinatorUid);
  const input = JSON.parse(readFileSync(handoff, 'utf8'));
  const options = { paths: input.paths, enrollments: input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) })),
    wire: Buffer.from(promotionWire, 'base64'), heldWire: Buffer.from(input.wire, 'base64') };
  if (action === 'inspect') process.send(inspectAdmission(options));
  else {
    assert.ok(action === 'commit' || action === 'replay', 'Unexpected custody commit fixture action.');
    await admit(options, action);
  }
} finally {
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { openPublisherSqliteCustody } from '../../lib/publisherSqliteCustody.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { createSingleTargetRequestVerifier } from '../../lib/singleTargetPublisherRequest.mjs';

export function readCustodyCommitInput(handoff, promotionWire) {
  return decodeCustodyCommitInput(JSON.parse(readFileSync(handoff, 'utf8')), promotionWire);
}

export function decodeCustodyCommitInput(input, promotionWire) {
  return { paths: input.paths, enrollments: input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) })),
    wire: Buffer.from(promotionWire, 'base64'), heldWire: Buffer.from(input.wire, 'base64') };
}

export function inspectCustodyAdmission({ paths, enrollments, wire, heldWire }) {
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
      return { scope: { registry: expected.registry, lineage: current.lineage, config: current.config },
        heads: [current.head, witness.head], job: saved ? {
        id: saved.id, state: saved.state, attempted: Boolean(saved.attempted), receipt: saved.receipt,
      } : null, held, dispatch: { binding: publisherHash(dispatch.binding), drained: dispatch.drained } };
    }, { write: false });
  } finally { custody.close(); }
}

export function custodyAdmissionIntent(wire, { held, dispatch }) {
  return publisherHash(gatewayCustodyJson({ schema: 'classifarr.local-custody-admission-intent.v1',
    request: publisherHash(wire), held, dispatch }));
}

export function custodyAdmissionCompletion(freshness, pending, wire, evidence) {
  const { heads: [head, witness], job } = evidence;
  if (pending.phase !== 'pending' || head !== witness || head === pending.head ||
    gatewayCustodyJson(freshness.scope) !== gatewayCustodyJson(evidence.scope) ||
    custodyAdmissionIntent(wire, evidence) !== pending.intent || job?.state !== 'queued' || job.attempted || job.receipt !== null) return null;
  return { head, statement: Buffer.from(gatewayCustodyJson({ schema: 'classifarr.local-custody-admission-completion.v1',
    checkpoint: publisherHash(gatewayCustodyJson(freshness)), sequence: pending.sequence,
    previousHead: pending.head, intent: pending.intent, committedHead: head, job: job.id })) };
}

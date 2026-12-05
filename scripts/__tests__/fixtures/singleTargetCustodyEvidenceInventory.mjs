/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { accessSync, constants, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { custodyAdmissionCompletion, custodyAdmissionIntent } from './singleTargetCustodyCommitEvidence.mjs';
import { completionObserverUid, coordinatorUid, freshnessUid } from './singleTargetSupervisorIdentity.mjs';

function assertOwnedStore(path, owner) {
  const file = lstatSync(path);
  const parent = dirname(path);
  const directory = lstatSync(parent);
  assert.ok(file.isFile() && file.uid === owner && (file.mode & 0o622) === 0o600,
    'Expected an evidence file writable by its owning role.');
  assert.ok(directory.isDirectory() && directory.uid === owner && (directory.mode & 0o722) === 0o700,
    'Expected an evidence directory controlled by its owning role.');
  assert.throws(() => accessSync(path, constants.W_OK), { code: 'EACCES' });
  assert.throws(() => accessSync(parent, constants.W_OK), { code: 'EACCES' });
  return file;
}

const fingerprint = value => publisherHash(gatewayCustodyJson(value));

/** Compare admitted evidence without providing state or authority to recovery. */
export function inventoryCustodyEvidence({ freshness, options, journalPath, keyPath }, evidence) {
  assertOwnedStore(options.paths.queuePath, coordinatorUid);
  assertOwnedStore(options.paths.witnessPath, coordinatorUid);
  assertOwnedStore(freshness.path, freshnessUid);
  const journal = assertOwnedStore(journalPath, completionObserverUid);
  assert.ok(journal.size <= 65_536, 'The completion journal exceeds the inventory bound.');
  assert.throws(() => accessSync(keyPath, constants.R_OK), { code: 'EACCES' });

  const checkpoint = openCustodyFreshness(freshness);
  try {
    const pending = checkpoint.read();
    assert.equal(pending.phase, 'pending');
    assert.deepEqual(evidence.scope, freshness.scope);
    assert.ok(custodyAdmissionIntent(options.wire, evidence) === pending.intent, 'The pending intent differs from custody.');
    assert.ok(evidence.held.state === 'held' && evidence.held.attempted === 1 && evidence.held.receipt === null &&
      evidence.dispatch.drained === 0, 'The original index dispatch differs from its held state.');
    const aliasQueued = evidence.job !== null;
    if (aliasQueued) assert.ok(custodyAdmissionCompletion(freshness, pending, options.wire, evidence),
      'The queued alias does not match the enrolled admission.');

    const db = new DatabaseSync(journalPath, { readOnly: true });
    try {
      return { checkpoint: fingerprint(pending), custody: fingerprint(evidence),
        previousHead: evidence.heads[0] === pending.head, aliasQueued,
        receiptEmpty: db.prepare('SELECT NOT EXISTS (SELECT 1 FROM completion) AS empty').get().empty === 1 };
    } finally { db.close(); }
  } finally { checkpoint.close(); }
}

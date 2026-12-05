/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { once } from 'node:events';
import { openSingleTargetCoordinatorAuthority } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { recoverSupervisorExit } from '../../lib/singleTargetSupervisorExitJournal.mjs';
import { assertIdentity, assertJournalProtected, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

const [input] = await once(process, 'message');
const { paths, scope, checkpoint, journal, initialize, grant } = input;
assertIdentity(coordinatorUid);
assertJournalProtected(journal);
const authority = openSingleTargetCoordinatorAuthority({ ...paths, scope, initialize });
const publicKey = scope.exitObserverKey;

function decide() {
  if (initialize) {
    const issued = authority.reserve(checkpoint, publicKey);
    return { grant: issued, observation: authority.exitObservationBytes(issued, publicKey).toString('base64') };
  }
  if (authority.status().outstanding) {
    try {
      if (!recoverSupervisorExit(authority, { journalPath: input.evidence, grant, publicKey })) return authority.status();
    } catch { return authority.status(); }
  }
  const next = authority.reserve(checkpoint);
  return next ? { generation: next.configuration.generation, reserved: true } : authority.status();
}

try { process.send(decide()); }
finally {
  authority.close();
  process.disconnect();
}

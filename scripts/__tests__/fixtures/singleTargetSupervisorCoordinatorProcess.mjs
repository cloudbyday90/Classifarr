/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { once } from 'node:events';
import { chmodSync } from 'node:fs';
import { openSingleTargetCoordinatorAuthority } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { recoverSupervisorExit } from '../../lib/singleTargetSupervisorExitJournal.mjs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';
import { assertIdentity, assertJournalProtected, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

const [input] = await once(process, 'message');
const { paths, scope, checkpoint, journal, initialize, grant } = input;
assertIdentity(coordinatorUid);
assertJournalProtected(journal);
const authority = openSingleTargetCoordinatorAuthority({ ...paths, scope, initialize });
const publicKey = scope.exitObserverKey;
const { readOnlyGateway } = input;

function observeGrant(issued) {
  const observation = authority.exitObservationBytes(issued, publicKey).toString('base64');
  return { grant: issued, observation,
    ...(readOnlyGateway ? { authorityContext: { paths, scope, files: gatewayCustodyFiles(paths) } } : {}) };
}

function decide() {
  if (initialize) {
    if (readOnlyGateway) for (const path of [paths.queuePath, paths.witnessPath]) chmodSync(path, 0o640);
    const issued = authority.reserve(checkpoint, publicKey);
    return observeGrant(issued);
  }
  if (authority.status().outstanding) {
    try {
      if (!recoverSupervisorExit(authority, { journalPath: input.evidence, grant, publicKey })) return authority.status();
    } catch { return authority.status(); }
  }
  const next = authority.reserve(checkpoint, readOnlyGateway ? publicKey : undefined);
  if (!next) return authority.status();
  return { generation: next.configuration.generation, reserved: true, ...(readOnlyGateway ? observeGrant(next) : {}) };
}

try { process.send(decide()); }
finally {
  authority.close();
  process.disconnect();
}

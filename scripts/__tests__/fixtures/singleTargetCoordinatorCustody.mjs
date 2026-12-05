/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { openSingleTargetCoordinatorAuthority } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';

export function openCurrentCoordinatorAuthority({ paths, files, scope }) {
  const expected = gatewayCustodyJson(files);
  function inspectFiles() {
    requireReceipt(gatewayCustodyJson(gatewayCustodyFiles(paths)) === expected, 'The coordinator authority files differ from enrollment.');
  }
  inspectFiles();
  const authority = openSingleTargetCoordinatorAuthority({ queuePath: paths.queuePath, witnessPath: paths.witnessPath, scope });
  return {
    ...authority,
    reserve(checkpoint, observerPublicKey) { inspectFiles(); return authority.reserve(checkpoint, observerPublicKey); },
    retire(grant) { inspectFiles(); authority.retire(grant); },
    exitObservationBytes(grant, observerPublicKey) { inspectFiles(); return authority.exitObservationBytes(grant, observerPublicKey); },
    recordGatewayExit(grant, signature) { inspectFiles(); authority.recordGatewayExit(grant, signature); },
    retireObserved(grant) { inspectFiles(); return authority.retireObserved(grant); },
    authorizes(grant) { inspectFiles(); return authority.authorizes(grant); },
  };
}

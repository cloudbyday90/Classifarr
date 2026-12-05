/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalV2 } from '../../lib/classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { openSingleTargetCoordinatorAuthority } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';

export function openCurrentCoordinatorAuthority({ paths, files, scope }) {
  const expected = canonicalV2(files);
  function inspectFiles() {
    requireReceipt(canonicalV2(gatewayCustodyFiles(paths)) === expected, 'The coordinator authority files differ from enrollment.');
  }
  inspectFiles();
  const authority = openSingleTargetCoordinatorAuthority({ queuePath: paths.queuePath, witnessPath: paths.witnessPath, scope });
  return {
    ...authority,
    reserve(checkpoint, observerPublicKey) { inspectFiles(); return authority.reserve(checkpoint, observerPublicKey); },
    retire(grant) { inspectFiles(); authority.retire(grant); },
    exitObservationBytes(grant, observerPublicKey) { inspectFiles(); return authority.exitObservationBytes(grant, observerPublicKey); },
    recordGatewayExit(grant, signature) { inspectFiles(); authority.recordGatewayExit(grant, signature); },
    retireObserved() { inspectFiles(); return authority.retireObserved(); },
    authorizes(grant) { inspectFiles(); return authority.authorizes(grant); },
  };
}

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
    reserve(checkpoint) { inspectFiles(); return authority.reserve(checkpoint); },
    retire(grant) { inspectFiles(); authority.retire(grant); },
    authorizes(grant) { inspectFiles(); return authority.authorizes(grant); },
  };
}

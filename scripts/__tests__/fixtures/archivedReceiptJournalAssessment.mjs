/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { loadArchivedReceiptFixture } from '../../lib/archivedReceiptFixture.mjs';
import { releaseReceiptOperationId, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { exportArchivedGitHubReceiptNamespace } from '../../lib/githubReceiptNamespaceInventory.mjs';
import { assessLegacyEvidence } from './releaseReceiptCutoverAssessment.mjs';
import { exportStoppedArchiveDispatch } from './releaseReceiptCutoverExport.mjs';
import { qualifyCustodyScope } from './releaseReceiptCustodyIdentity.mjs';
import { custodyEnrollment } from './releaseReceiptCustodySynthetic.mjs';

const schema = 'classifarr.archived-receipt-journal-assessment.v1';

/** Read-only, fixed public fixture and disposable journal. Only counts leave the assessment. */
export async function assessArchivedReceiptJournal({ pool, checkpoint, readArchive = exportArchivedGitHubReceiptNamespace }) {
  const archive = loadArchivedReceiptFixture();
  const { publicKey, expectedBinding } = archive.trust[0];
  const enrollment = custodyEnrollment({ repository: expectedBinding.target.repository });
  const scope = qualifyCustodyScope({ ...enrollment, legacy: { ...enrollment.legacy, publicKey } });
  const target = scope.legacyTarget;
  let claims, records, summary;
  try {
    // Prove stop before contacting the provider. Keep network reads outside SQL transactions.
    await exportStoppedArchiveDispatch(pool, checkpoint, archive.expectedDigest);
    ({ records, summary } = await readArchive(archive));
    claims = await exportStoppedArchiveDispatch(pool, checkpoint, archive.expectedDigest);
  } catch {
    return { schema, status: 'snapshot_unavailable', alias: { target, status: 'held' } };
  }
  const operations = new Set(archive.trust.map(({ expectedBinding }) => releaseReceiptOperationId(expectedBinding)));
  const observed = new Set(claims.map(claim => claim.operationId));
  requireReceipt(operations.size === 2, 'The archived rehearsal requires two exact operations.');
  if (claims.length !== operations.size || observed.size !== operations.size ||
    [...observed].some(id => !operations.has(id)) || summary.receiptCount !== 5 ||
    summary.operationCount !== 2 || summary.unresolvedCount !== 1) {
    return { schema, status: 'evidence_mismatch', alias: { target, status: 'held' } };
  }
  const { aliases: [alias] } = assessLegacyEvidence(new Map([[target, scope]]), { claims, receipts: records }, archive.trust);
  const paired = alias.status === 'held' && alias.verifiedClaimCount === 2 && alias.verifiedOpenCount === 1;
  return { schema, status: paired ? 'paired' : 'evidence_mismatch', receiptCount: summary.receiptCount,
    alias: { ...alias, status: 'held' } };
}

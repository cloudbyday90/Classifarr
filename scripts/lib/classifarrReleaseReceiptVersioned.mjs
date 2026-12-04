/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { receiptSchema, requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptPhaseChain, verifyReleaseReceiptSequence } from './classifarrReleaseReceiptSequence.mjs';
import { decodeReceiptEnvelope, verifyReleaseReceiptV2 } from './classifarrReleaseReceiptV2.mjs';
import { receiptSchemaV2 } from './classifarrReleaseReceiptV2Contract.mjs';

/** Offline read only. A selected verifier must verify every phase with its own pinned trust. */
export function verifyVersionedReleaseReceiptSequence(envelopes, { v1, v2 }) {
  requireReceipt(Array.isArray(envelopes) && envelopes.length > 0 && envelopes.length <= 3,
    'Expected an ordered receipt prefix.');
  const schema = decodeReceiptEnvelope(envelopes[0])?.payload?.schema;
  if (schema === receiptSchema) {
    requireReceipt(v1, 'Expected independent v1 receipt trust.');
    return verifyReleaseReceiptSequence(envelopes, v1);
  }
  if (schema === receiptSchemaV2) {
    requireReceipt(v2, 'Expected independent v2 receipt trust.');
    return verifyReleaseReceiptPhaseChain(envelopes, raw => verifyReleaseReceiptV2(raw, v2));
  }
  throw new Error('Unsupported receipt schema.');
}

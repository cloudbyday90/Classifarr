/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export function loadArchivedReceiptFixture() {
  const path = new URL('../fixtures/classifarr-archived-receipt-fixture.json', import.meta.url);
  const recorded = JSON.parse(readFileSync(path, 'utf8'));
  const trust = recorded.trust.map(({ publicKeySpki, ...binding }) => {
    const key = Buffer.from(publicKeySpki, 'base64url');
    requireReceipt(key.length === 44 && key.toString('base64url') === publicKeySpki,
      'Invalid stored fixture Ed25519 public key.');
    return { ...binding, publicKey: createPublicKey({ key, format: 'der', type: 'spki' }) };
  });
  return { manifest: Buffer.from(JSON.stringify(recorded.manifest)), expectedDigest: recorded.expectedDigest, trust };
}

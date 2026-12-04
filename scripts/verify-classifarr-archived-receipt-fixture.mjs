/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { requireReceipt } from './lib/classifarrReleaseReceiptWire.mjs';
import { exportArchivedGitHubReceiptNamespace } from './lib/githubReceiptNamespaceInventory.mjs';

const path = new URL('./fixtures/classifarr-archived-receipt-fixture.json', import.meta.url);

try {
  const recorded = JSON.parse(readFileSync(path, 'utf8'));
  const trust = recorded.trust.map(({ publicKeySpki, ...binding }) => {
    const key = Buffer.from(publicKeySpki, 'base64url');
    requireReceipt(key.length === 44 && key.toString('base64url') === publicKeySpki,
      'Invalid stored fixture Ed25519 public key.');
    return { ...binding, publicKey: createPublicKey({ key, format: 'der', type: 'spki' }) };
  });
  const { summary } = await exportArchivedGitHubReceiptNamespace({
    manifest: Buffer.from(JSON.stringify(recorded.manifest)), expectedDigest: recorded.expectedDigest, trust,
  });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`Archived receipt fixture unavailable. ${error.message}\n`);
  process.exitCode = 1;
}

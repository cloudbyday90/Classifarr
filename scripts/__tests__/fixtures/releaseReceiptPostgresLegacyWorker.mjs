/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createRequire } from 'node:module';
import { createReleaseAliasDispatchJournal } from '../../lib/releaseAliasDispatchJournal.mjs';
import { createReleaseAliasPostgresStore } from '../../lib/releaseAliasPostgresStore.mjs';
import { binding, ghcr, hub, time } from './aliasPromotionSyntheticRegistry.mjs';
import { captureWriterCheckpoint } from './releaseReceiptCutoverWriterCapture.mjs';
import { signedCustodyFixture } from './releaseReceiptCustodySynthetic.mjs';

const { Pool } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');

process.once('message', async ({ primary, standby, capture }) => {
  const options = { max: 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 1800, query_timeout: 6500 };
  const writer = new Pool({ ...primary, ...options });
  const observer = standby ? new Pool({ ...standby, ...options }) : undefined;
  let disconnected = false;
  try {
    const store = createReleaseAliasPostgresStore(writer, { standby: observer });
    const claim = await store.enroll(binding);
    const journal = createReleaseAliasDispatchJournal({ binding, ownerId: claim.ownerId, store: store.journal, clock: () => time });
    const receipt = signedCustodyFixture('v1', { overrides: binding, ownerId: claim.ownerId,
      outcome: capture?.open ? 'unconfirmed' : 'verified' });
    if (capture?.open) {
      await journal.dispatch(hub, async () => { throw new Error('Synthetic lost acknowledgement.'); }).then(
        () => { throw new Error('Expected a held synthetic dispatch.'); },
        error => { if (!/outcome is unresolved/u.test(error.message)) throw error; },
      );
    } else {
      for (const registry of [hub, ghcr]) await journal.dispatch(registry, async () => ({ status: 201, digest: binding.requested.index }));
      await journal.fence();
      await store.settle(claim, receipt.resultHash);
    }
    if (capture) {
      const checkpoint = await captureWriterCheckpoint(writer, capture, receipt);
      // Remain alive after disconnecting so the observer must prove process exit independently.
      await writer.end();
      disconnected = true;
      process.send(checkpoint);
    } else {
      process.send({ claim, envelopes: [receipt.intent, receipt.started, receipt.result].map(bytes => bytes.toString('base64')) });
    }
    await new Promise(resolve => process.once('message', resolve));
  } finally {
    await Promise.all([disconnected ? undefined : writer.end(), observer?.end()]);
    process.disconnect();
  }
});

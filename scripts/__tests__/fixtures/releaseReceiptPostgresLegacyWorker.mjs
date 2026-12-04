/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createRequire } from 'node:module';
import { createReleaseAliasDispatchJournal } from '../../lib/releaseAliasDispatchJournal.mjs';
import { createReleaseAliasPostgresStore } from '../../lib/releaseAliasPostgresStore.mjs';
import { binding, ghcr, hub, time } from './aliasPromotionSyntheticRegistry.mjs';
import { signedCustodyFixture } from './releaseReceiptCustodySynthetic.mjs';

const { Pool } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');

process.once('message', async ({ primary, standby }) => {
  const options = { max: 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 1800, query_timeout: 6500 };
  const writer = new Pool({ ...primary, ...options });
  const observer = new Pool({ ...standby, ...options });
  try {
    const store = createReleaseAliasPostgresStore(writer, { standby: observer });
    const claim = await store.enroll(binding);
    const journal = createReleaseAliasDispatchJournal({ binding, ownerId: claim.ownerId, store: store.journal, clock: () => time });
    for (const registry of [hub, ghcr]) await journal.dispatch(registry, async () => ({ status: 201, digest: binding.requested.index }));
    await journal.fence();
    const receipt = signedCustodyFixture('v1', { overrides: binding, ownerId: claim.ownerId });
    await store.settle(claim, receipt.resultHash);
    process.send({ claim, envelopes: [receipt.intent, receipt.started, receipt.result].map(bytes => bytes.toString('base64')) });
    await new Promise(resolve => process.once('message', resolve));
  } finally {
    await Promise.all([writer.end(), observer.end()]);
    process.disconnect();
  }
});

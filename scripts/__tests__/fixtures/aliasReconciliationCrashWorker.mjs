/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promoteReleaseImages } from '../../lib/releaseImagePromotion.mjs';
import { openAliasReceiptScratchStore } from './aliasReceiptScratchStore.mjs';
import { openReconciliationRegistry } from './aliasReconciliationRegistryStore.mjs';
import { binding, createSyntheticAliasRegistry, ghcr, subject, time } from './aliasPromotionSyntheticRegistry.mjs';

const { path, registryPath, privateDer, withPending } = JSON.parse(readFileSync(0, 'utf8'));
const signingKey = createPrivateKey({ key: Buffer.from(privateDer, 'base64'), format: 'der', type: 'pkcs8' });
const store = openAliasReceiptScratchStore(path);
const registry = openReconciliationRegistry(registryPath);
let ownerId;
const admissionStore = { ...store.admission, acquire(claim) {
  const acquired = store.admission.acquire(claim);
  if (acquired) ownerId = claim.ownerId;
  return acquired;
} };
const { command } = createSyntheticAliasRegistry({ aliasState: {
  get: registry.read,
  set(repository, digest) { registry.finish(registry.accept(ownerId, repository, digest)); },
}, fail(call) {
  if (call === `docker pull ${ghcr}:latest`) {
    if (withPending) registry.accept(ownerId, ghcr, subject.digest);
    process.exit(73);
  }
  return false;
} });
try {
  promoteReleaseImages({ command, subject, write: true, dockerHubEvidence: { enabled: true, store,
    admissionStore, publisherRepositoryId: binding.publisherRepositoryId, signingKey,
    publicKey: createPublicKey(signingKey), notBefore: time, notAfter: time, clock: () => time,
  } });
} finally {
  registry.close();
  store.close();
}

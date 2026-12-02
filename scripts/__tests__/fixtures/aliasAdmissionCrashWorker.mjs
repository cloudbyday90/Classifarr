/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promoteReleaseImages } from '../../lib/releaseImagePromotion.mjs';
import { openAliasReceiptScratchStore } from './aliasReceiptScratchStore.mjs';
import { binding, createSyntheticAliasRegistry, hub, subject, time } from './aliasPromotionSyntheticRegistry.mjs';

const { path, stopAt, privateDer } = JSON.parse(readFileSync(0, 'utf8'));
const signingKey = createPrivateKey({ key: Buffer.from(privateDer, 'base64'), format: 'der', type: 'pkcs8' });
const store = openAliasReceiptScratchStore(path);
function stop(step) {
  if (step === stopAt) process.exit(73);
}
const { command } = createSyntheticAliasRegistry({
  fail(call) {
    if (call === `docker pull ${hub}:latest`) stop('hub_result');
    return false;
  },
  onWrite(repository) {
    store.recordEffect(repository);
    stop(repository);
  },
});
const admissionStore = {
  ...store.admission,
  acquire(claim) {
    const acquired = store.admission.acquire(claim);
    stop('claim');
    return acquired;
  },
  settle(claim, resultHash) {
    const settled = store.admission.settle(claim, resultHash);
    stop('settlement');
    return settled;
  },
};
try {
  promoteReleaseImages({ command, subject, write: true, dockerHubEvidence: { enabled: true, store,
    admissionStore, publisherRepositoryId: binding.publisherRepositoryId, signingKey, publicKey: createPublicKey(signingKey),
    notBefore: time, notAfter: time, clock: () => time, readPullCount: () => '9007199254740993',
  } });
} finally {
  store.close();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publishDockerHubAlias } from '../../lib/dockerHubAliasReceiptPublisher.mjs';
import { openAliasReceiptScratchStore } from './aliasReceiptScratchStore.mjs';

const { binding, beforeDigest, path, stopAt, time, privateDer } = JSON.parse(readFileSync(0, 'utf8'));
const signingKey = createPrivateKey({ key: Buffer.from(privateDer, 'base64'), format: 'der', type: 'pkcs8' });
const journal = openAliasReceiptScratchStore(path);
const stop = step => { if (step === stopAt) process.exit(73); };
try {
  publishDockerHubAlias({ binding, beforeDigest, signingKey, publicKey: createPublicKey(signingKey),
    notBefore: time, notAfter: time, clock: () => time,
    store: { ...journal, create(operationId, phase, bytes) {
      const created = journal.create(operationId, phase, bytes);
      stop(phase);
      return created;
    } },
    readPullCount: () => { journal.recordEffect('count'); return '9007199254740993'; },
    writeAlias: () => { journal.recordEffect('write'); stop('registry'); },
    verifyAlias: () => journal.recordEffect('verify'),
  });
} finally {
  journal.close();
}

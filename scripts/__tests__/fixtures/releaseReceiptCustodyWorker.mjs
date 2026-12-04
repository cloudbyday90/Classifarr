/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { openAliasReceiptScratchStore } from './aliasReceiptScratchStore.mjs';
import { openReleaseReceiptCustodyScratchStore } from './releaseReceiptCustodyStore.mjs';
import { custodyEnrollment, signedCustodyFixture } from './releaseReceiptCustodySynthetic.mjs';

const [path, version, releaseId, crashStage, outcome] = process.argv.slice(2);
const legacy = openAliasReceiptScratchStore(path);
const custody = openReleaseReceiptCustodyScratchStore(path, custodyEnrollment());
const fixture = signedCustodyFixture(version, { releaseId, outcome });
const crashAt = stage => { if (stage === crashStage) process.exit(73); };

process.once('message', () => {
  try {
    const status = custody.rehearse({ ...fixture, afterTransition: crashAt, effect() {
      legacy.recordEffect(`${version}:${releaseId}`);
      crashAt('effect');
      return fixture.result;
    } });
    process.send(status);
  } finally {
    custody.close();
    legacy.close();
    process.disconnect();
  }
});
process.send('ready');

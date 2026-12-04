/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { receiptPhases } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { openAliasReceiptScratchStore } from './aliasReceiptScratchStore.mjs';
import { journalFingerprint, readLegacyDispatchRows, readLegacyReceiptRows, receiptFingerprint } from './releaseReceiptCutoverExport.mjs';
import { signedCustodyFixture } from './releaseReceiptCustodySynthetic.mjs';

export async function captureWriterCheckpoint(writer, { path, sourceId, orphan, misfile }, original) {
  const store = openAliasReceiptScratchStore(path);
  try {
    // The sibling chain intentionally has no dispatch claim in this fixture.
    const sibling = orphan && signedCustodyFixture('v1', { overrides: orphan });
    const receipts = sibling ? [original, sibling] : [original];
    for (const receipt of receipts) {
      [receipt.intent, receipt.started, receipt.result].forEach((bytes, index) => {
        const envelope = misfile && receipt === original && index === 0 ? sibling.intent : bytes;
        assert.equal(store.create(receipt.operationId, receiptPhases[index], envelope), true);
      });
    }
  } finally { store.close(); }
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE receipt_export_source (id TEXT PRIMARY KEY) STRICT');
    db.prepare('INSERT INTO receipt_export_source VALUES (?)').run(sourceId);
  } finally { db.close(); }

  const rows = readLegacyReceiptRows(path, sourceId);
  const claims = await readLegacyDispatchRows(writer);
  return { sourceId, dispatch: journalFingerprint(sourceId, claims), receipt: receiptFingerprint(sourceId, rows) };
}

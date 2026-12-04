/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { exportArchivedGitHubReceiptNamespace } from '../lib/githubReceiptNamespaceInventory.mjs';
import { assessArchivedReceiptJournal } from './fixtures/archivedReceiptJournalAssessment.mjs';
import { loadArchivedJournalScenario } from './fixtures/archivedReceiptJournalScenario.mjs';
import { exportStoppedArchiveDispatch } from './fixtures/releaseReceiptCutoverExport.mjs';
import { setupReceiptCutover } from './fixtures/releaseReceiptCutoverHarness.mjs';
import { legacyClaims } from './fixtures/releaseReceiptPostgresCustodySchema.mjs';

const worker = new URL('./fixtures/archivedReceiptJournalWriter.mjs', import.meta.url);
const schema = 'classifarr.archived-receipt-journal-assessment.v1';

// Fetch one real, independently sealed export. Reuse its private bytes for the fault cases.
let verifiedArchive;
const readArchive = archive => verifiedArchive ??= exportArchivedGitHubReceiptNamespace(archive);
const assess = inputs => assessArchivedReceiptJournal({ readArchive, ...inputs });

test('the archived GitHub receipts bind to the stopped PostgreSQL journal and keep the alias held', async t => {
  const scenario = loadArchivedJournalScenario();
  const { admin, pool, unconfirmed, pause, stop } = await setupReceiptCutover(t, { scenario }, worker);
  const unavailable = { schema, status: 'snapshot_unavailable', alias: { target: scenario.target, status: 'held' } };
  assert.deepEqual(await assess({ pool, checkpoint: unconfirmed }), unavailable);
  assert.equal(verifiedArchive, undefined);
  await pause();
  const checkpoint = await stop();
  assert.deepEqual(await assess({ pool, checkpoint }), unavailable);
  assert.equal(verifiedArchive, undefined);
  await pause({ revoke: true });
  const before = await exportStoppedArchiveDispatch(pool, checkpoint, scenario.archive);
  const modes = [];
  const observer = {
    async connect() {
      const client = await pool.connect();
      return {
        release: (...args) => client.release(...args),
        async query(sql, args) {
          const result = await client.query(sql, args);
          if (sql.startsWith('BEGIN')) {
            modes.push((await client.query(`SELECT current_setting('transaction_read_only') AS read_only,
              current_setting('transaction_isolation') AS isolation`)).rows[0]);
          }
          return result;
        },
      };
    },
  };
  assert.deepEqual(await assess({ pool: observer, checkpoint }), {
    schema, status: 'paired', receiptCount: 5,
    alias: { target: scenario.target, status: 'held', claimCount: 2, verifiedClaimCount: 2, verifiedOpenCount: 1 },
  });
  assert.deepEqual(modes, Array.from({ length: 2 }, () => ({ read_only: 'on', isolation: 'repeatable read' })));
  await assert.rejects(pool.query(`UPDATE ${legacyClaims} SET result_hash = NULL`), { code: '42501' });
  assert.deepEqual(await exportStoppedArchiveDispatch(pool, checkpoint, scenario.archive), before);
  await assert.rejects(exportStoppedArchiveDispatch(pool, checkpoint, `sha256:${'9'.repeat(64)}`),
    /different provider archive/u);

  let reads = 0;
  const changedAfterCollection = { async connect() {
    if (++reads === 2) await admin.query(`DELETE FROM ${legacyClaims} WHERE result_hash IS NULL`);
    return pool.connect();
  } };
  assert.deepEqual(await assess({ pool, checkpoint, readArchive: async () => { throw new Error('fixture provider unavailable'); } }),
    unavailable);
  assert.deepEqual(await assess({ pool: changedAfterCollection, checkpoint }), unavailable);
  assert.equal(reads, 2);
});

test('an independently checkpointed journal with the right counts and wrong owner stays held', async t => {
  const scenario = loadArchivedJournalScenario();
  // Keep the same two operations and image digest. Change only the open claim's owner.
  scenario.operations[1].ownerId = '22a76b5b-d0a3-4322-b04a-000000000003';
  const { pool, pause, stop } = await setupReceiptCutover(t, { scenario }, worker);
  await pause({ revoke: true });
  const checkpoint = await stop();
  assert.equal((await exportStoppedArchiveDispatch(pool, checkpoint, scenario.archive)).length, 2);
  assert.deepEqual(await assess({ pool, checkpoint }), {
    schema, status: 'evidence_mismatch', receiptCount: 5,
    alias: { target: scenario.target, status: 'held', claimCount: 2, verifiedClaimCount: 0, verifiedOpenCount: 0 },
  });
});

test('a complete signed archive cannot fill a missing journal claim or replace its saved result hash', async t => {
  for (const scenarioChange of ['missing', 'result']) {
    await t.test(scenarioChange, async current => {
      const scenario = loadArchivedJournalScenario();
      if (scenarioChange === 'missing') scenario.operations.pop();
      else scenario.operations[0].resultHash = `sha256:${'9'.repeat(64)}`;
      const { pool, pause, stop } = await setupReceiptCutover(current, { scenario }, worker);
      await pause({ revoke: true });
      const report = await assess({ pool, checkpoint: await stop() });
      assert.equal(report.status, 'evidence_mismatch');
      assert.equal(report.alias.status, 'held');
    });
  }
});

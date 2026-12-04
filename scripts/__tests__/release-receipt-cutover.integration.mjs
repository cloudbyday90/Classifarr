/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { binding } from './fixtures/aliasPromotionSyntheticRegistry.mjs';
import { waitForAliasFixture } from './fixtures/aliasPostgresFailover.mjs';
import { assessLegacyReceiptCutover } from './fixtures/releaseReceiptCutoverAssessment.mjs';
import { exportLegacyCutoverEvidence, readLegacyReceiptRows } from './fixtures/releaseReceiptCutoverExport.mjs';
import { custodyEnrollment, custodyFixtureTrust, signedCustodyFixture } from './fixtures/releaseReceiptCustodySynthetic.mjs';
import { setupReceiptCutover as setup } from './fixtures/releaseReceiptCutoverHarness.mjs';
import { legacyClaims } from './fixtures/releaseReceiptPostgresCustodySchema.mjs';

const otherRepository = 'fixtures/independent';
const enrollments = [custodyEnrollment({ repository: binding.target.repository }), custodyEnrollment({ repository: otherRepository })];
const [primaryTarget, secondaryTarget] = enrollments.map(({ legacy }) => `docker.io/${legacy.target.repository}:latest`);
const orphanBinding = { ...binding, releaseId: '9007199254740993', target: { ...binding.target, repository: otherRepository } };
const trust = [binding, orphanBinding].map(subject => custodyFixtureTrust('v1', subject));

function updateSqlite(path, mutate) {
  const handle = new DatabaseSync(path);
  try { return mutate(handle); }
  finally { handle.close(); }
}

function observeReadModes(pool, seen) {
  return {
    async connect() {
      const client = await pool.connect();
      return {
        release: (...args) => client.release(...args),
        async query(sql, values) {
          const result = await client.query(sql, values);
          if (sql.startsWith('BEGIN')) {
            const { rows } = await client.query(`SELECT current_setting('transaction_read_only') AS read_only,
              current_setting('transaction_isolation') AS isolation`);
            seen.push(rows[0]);
          }
          return result;
        },
      };
    },
  };
}

test('a fresh read-only assessment accounts for the real legacy claim and holds only the authenticated orphan’s alias', async t => {
  const { admin, pool, path, folder, unconfirmed, pause, stop } = await setup(t, { orphan: orphanBinding });
  const seen = [];
  const inputs = { pool: observeReadModes(pool, seen), path, checkpoint: unconfirmed, enrollments, trust };
  const assess = overrides => assessLegacyReceiptCutover({ ...inputs, ...overrides });
  assert.equal((await assess()).status, 'snapshot_unavailable');
  await pause();
  await waitForAliasFixture(async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = 'alias_writer'")).rowCount === 0,
    'Legacy writer failed to close its PostgreSQL session.');
  assert.equal((await assess()).status, 'snapshot_unavailable');
  const checkpoint = await stop();
  inputs.checkpoint = checkpoint;

  const expected = { schema: 'classifarr.legacy-release-custody-assessment.v1', status: 'assessed', aliases: [
    { target: primaryTarget, status: 'accounted', claimCount: 1, verifiedClaimCount: 1, verifiedOpenCount: 0 },
    { target: secondaryTarget, status: 'held', claimCount: 0, verifiedClaimCount: 0, verifiedOpenCount: 0 },
  ] };
  const original = await exportLegacyCutoverEvidence(pool, path, checkpoint);
  assert.equal(original.receipts.length, 6);
  assert.deepEqual(await assess(), expected);
  assert.deepEqual(await assess(), expected);
  assert.ok(seen.length >= 2);
  assert.ok(seen.every(mode => mode.read_only === 'on' && mode.isolation === 'repeatable read'));
  await assert.rejects(pool.query(`UPDATE ${legacyClaims} SET result_hash = NULL`), { code: '42501' });
  assert.deepEqual(await exportLegacyCutoverEvidence(pool, path, checkpoint), original);

  const otherRun = randomUUID();
  const swapped = join(folder, 'different-run.sqlite');
  copyFileSync(path, swapped);
  updateSqlite(swapped, db => db.prepare('UPDATE receipt_export_source SET id = ?').run(otherRun));
  assert.equal((await assess({ path: swapped })).status, 'snapshot_unavailable');
  assert.equal((await assess({ checkpoint: { ...checkpoint } })).status, 'snapshot_unavailable');

  const missing = join(folder, 'missing.sqlite');
  copyFileSync(path, missing);
  updateSqlite(missing, db => db.prepare('DELETE FROM receipt WHERE operation_id = ? AND phase = ?')
    .run(original.receipts[0].operationId, original.receipts[0].phase));
  await assert.rejects(exportLegacyCutoverEvidence(pool, missing, checkpoint), /differ from the stopped writer/u);

  const substituted = join(folder, 'same-count.sqlite');
  copyFileSync(path, substituted);
  const orphan = signedCustodyFixture('v1', { overrides: orphanBinding });
  updateSqlite(substituted, db => db.prepare('UPDATE receipt SET envelope = ? WHERE operation_id = ? AND phase = ?')
    .run(orphan.intent, original.claims[0].operationId, 'intent'));
  const misfiledRows = readLegacyReceiptRows(substituted, checkpoint.sourceId);
  assert.equal(misfiledRows.length, 6);
  assert.equal((await assess({ path: substituted })).status, 'snapshot_unavailable');
  assert.deepEqual((await assess({ trust: trust.slice(0, 1) })).aliases.map(alias => alias.status), ['unattributed', 'unattributed']);

  const tooMany = join(folder, 'out-of-bounds.sqlite');
  copyFileSync(path, tooMany);
  updateSqlite(tooMany, db => db.exec(`WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 3000)
    INSERT INTO receipt SELECT 'overflow-' || n, 'intent', x'00' FROM rows;`));
  await assert.rejects(exportLegacyCutoverEvidence(pool, tooMany, checkpoint), /receipt inventory exceeded its bounds/u);

  await admin.query(`UPDATE ${legacyClaims} SET result_hash = $1`, [`sha256:${'7'.repeat(64)}`]);
  const changed = await assess();
  assert.deepEqual(changed, { schema: expected.schema, status: 'snapshot_unavailable', aliases: [
    { target: primaryTarget, status: 'held' }, { target: secondaryTarget, status: 'held' },
  ] });
  await admin.query(`UPDATE ${legacyClaims} SET result_hash = $1`, [original.claims[0].resultHash]);
  await admin.query(`INSERT INTO ${legacyClaims} (owner_id, target, operation_id, source_revision, digest, journal, result_hash)
    SELECT gen_random_uuid(), target, 'overflow-' || n, source_revision, digest, journal, result_hash
    FROM ${legacyClaims} CROSS JOIN generate_series(1, 1000) n`);
  await assert.rejects(exportLegacyCutoverEvidence(pool, path, checkpoint), /journal inventory exceeded its bounds/u);
});

test('a complete inventory keeps an unresolved dispatch held after the writer has stopped', async t => {
  const { pool, path, pause, stop } = await setup(t, { open: true });
  const checkpoint = await stop();
  await assert.rejects(exportLegacyCutoverEvidence(pool, path, checkpoint), /writer stop could not be confirmed/u);
  await pause();
  const evidence = await exportLegacyCutoverEvidence(pool, path, checkpoint);
  assert.equal(evidence.claims[0].resultHash, null);
  assert.equal(evidence.receipts.length, 3);
  const report = await assessLegacyReceiptCutover({ pool, path, checkpoint, enrollments, trust });
  assert.equal(report.status, 'assessed');
  assert.deepEqual(report.aliases, [
    { target: primaryTarget, status: 'held', claimCount: 1, verifiedClaimCount: 1, verifiedOpenCount: 1 },
    { target: secondaryTarget, status: 'accounted', claimCount: 0, verifiedClaimCount: 0, verifiedOpenCount: 0 },
  ]);
});

test('a matching stopped-writer checkpoint cannot qualify a signed receipt stored in the wrong slot', async t => {
  const { pool, path, pause, stop } = await setup(t, { orphan: orphanBinding, misfile: true });
  await pause();
  const checkpoint = await stop();
  const exported = await exportLegacyCutoverEvidence(pool, path, checkpoint);
  assert.equal(exported.receipts.length, 6);
  const report = await assessLegacyReceiptCutover({ pool, path, checkpoint, enrollments, trust });
  assert.deepEqual(report.aliases.map(alias => alias.status), ['unattributed', 'unattributed']);
});

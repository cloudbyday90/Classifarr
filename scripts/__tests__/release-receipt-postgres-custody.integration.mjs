/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createReleaseAliasPostgresStore, releaseAliasPostgresGrants, releaseAliasPostgresSchema } from '../lib/releaseAliasPostgresStore.mjs';
import { initialReleaseAliasDispatchRecord } from '../lib/releaseAliasDispatchJournal.mjs';
import { openAliasPostgresFailover, waitForAliasFixture } from './fixtures/aliasPostgresFailover.mjs';
import { binding, hub, time } from './fixtures/aliasPromotionSyntheticRegistry.mjs';
import { qualifyCustodyScope } from './fixtures/releaseReceiptCustodyIdentity.mjs';
import { custodyEnrollment, custodyFixtureTrust, signedCustodyFixture } from './fixtures/releaseReceiptCustodySynthetic.mjs';
import { planPostgresCustodyImport } from './fixtures/releaseReceiptPostgresCustodyInventory.mjs';
import { custodyOperation, custodyReceipt, custodyScope, legacyClaims, postgresCustodyFixtureSchema } from './fixtures/releaseReceiptPostgresCustodySchema.mjs';
import { createPostgresCustodyFixture, readPostgresCustody } from './fixtures/releaseReceiptPostgresCustodyStore.mjs';

const { Pool } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
const otherRepository = 'fixtures/independent';
const enrollments = [custodyEnrollment({ repository: binding.target.repository }), custodyEnrollment({ repository: otherRepository })];
const scope = qualifyCustodyScope(enrollments[0]);
const otherScope = qualifyCustodyScope(enrollments[1]);
const target = scope.legacyTarget;
const otherTarget = otherScope.legacyTarget;
const noEffect = () => assert.fail('A held or replayed operation must do no work');

function receipt(version, releaseId, alignment = 0) {
  const enrollment = enrollments[alignment];
  const { publisher, target } = enrollment.current.enrollment;
  const identity = version === 'v1' ? { ...binding, target: enrollment.legacy.target } : { publisher, target };
  return signedCustodyFixture(version, { overrides: { ...identity, releaseId } });
}

function inventory(receipt) {
  return { trust: receipt.trust.v1, records: [receipt.intent, receipt.started, receipt.result] };
}

test('inventory gaps are assigned only with exact evidence', () => {
  const scopes = new Map([[target, scope], [otherTarget, otherScope]]);
  const orphan = inventory(receipt('v1', '5', 1));
  const operationId = receipt('v1', '5', 1).operationId;
  assert.deepEqual(planPostgresCustodyImport(scopes, [], [orphan]).blocked, new Set([otherTarget]));
  assert.deepEqual(planPostgresCustodyImport(scopes, [{ operationId, target }], [orphan]).blocked,
    new Set([target, otherTarget]));
  assert.deepEqual(planPostgresCustodyImport(scopes, [{ operationId, target }], []).blocked, new Set([target]));
  const unknown = { ...orphan, records: [Buffer.from('opaque')] };
  assert.deepEqual(planPostgresCustodyImport(scopes, [], [unknown]).blocked, new Set([target, otherTarget]));
  assert.deepEqual(planPostgresCustodyImport(scopes, [], Array(1001).fill(orphan)).blocked, new Set([target, otherTarget]));
});

test('intent without a start cannot account for a reserved legacy dispatch', () => {
  const signed = signedCustodyFixture('v1', { overrides: binding });
  const chain = scope.verify([signed.intent], signed.trust);
  const journal = JSON.parse(initialReleaseAliasDispatchRecord(binding, signed.attemptId));
  const row = { ...journal.claim, resultHash: null, journal: JSON.stringify(journal) };
  const scopes = new Map([[target, scope], [otherTarget, otherScope]]);
  const proof = { records: [Buffer.from(signed.intent)], trust: signed.trust.v1 };
  const plan = planPostgresCustodyImport(scopes, [row], [proof]);
  proof.records[0].fill(0);
  assert.equal(plan.imports[0].state, 'held');
  assert.equal(plan.imports[0].chain.intentHash, chain.intentHash);
  assert.deepEqual(plan.imports[0].records[0], signed.intent);
  journal.slots[hub] = { requestId: randomUUID(), startedAt: time, acknowledgedAt: null };
  const reserved = { ...row, journal: JSON.stringify(journal) };
  assert.deepEqual(planPostgresCustodyImport(scopes, [reserved], [{ ...proof, records: [signed.intent] }]).blocked,
    new Set([target]));
});

test('the old writer is fenced and verified custody survives an actual standby promotion', async t => {
  const fixture = await openAliasPostgresFailover();
  const pools = new Set();
  let worker;
  let exit;
  const connect = (node, role, options = {}) => {
    const connection = new Pool({ ...node.connection(role), max: 3, connectionTimeoutMillis: 1800, query_timeout: 6500, ...options });
    connection.on('error', () => {});
    pools.add(connection);
    return connection;
  };
  async function disconnectPools() {
    const closing = [...pools];
    pools.clear();
    await Promise.all(closing.map(connection => connection.end()));
  }
  t.after(async () => {
    try {
      if (worker && worker.exitCode === null && worker.signalCode === null) worker.kill();
      if (exit) await exit;
      await disconnectPools();
    } finally { await fixture.close(); }
  });

  const primary = await fixture.startPrimary();
  const admin = connect(primary, 'admin');
  const settings = await admin.query("SELECT current_setting('server_version_num') AS version, current_setting('fsync') AS fsync");
  assert.deepEqual(settings.rows[0], { version: '180006', fsync: 'on' });
  await admin.query(releaseAliasPostgresSchema);
  await admin.query(releaseAliasPostgresGrants);
  await admin.query(postgresCustodyFixtureSchema);
  const { writer, observer, replica: replicationPassword } = fixture.passwords;
  const currentPassword = randomUUID();
  await admin.query(`
    CREATE ROLE alias_writer LOGIN PASSWORD '${writer}';
    CREATE ROLE alias_current LOGIN PASSWORD '${currentPassword}';
    CREATE ROLE alias_observer LOGIN PASSWORD '${observer}';
    CREATE ROLE alias_replica LOGIN REPLICATION PASSWORD '${replicationPassword}';
    REVOKE CONNECT, TEMPORARY ON DATABASE alias_fixture FROM PUBLIC;
    GRANT CONNECT ON DATABASE alias_fixture TO alias_writer, alias_current, alias_observer;
    GRANT release_alias_writer TO alias_writer;
    GRANT release_alias_observer TO alias_observer;
    GRANT receipt_custody_writer TO alias_current;
  `);
  await primary.permitReplication();
  await admin.query('SELECT pg_reload_conf()');
  const replica = await fixture.startStandby();
  await admin.query("ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (alias_sync)'");
  await admin.query('SELECT pg_reload_conf()');
  await waitForAliasFixture(async () => (await admin.query(`SELECT 1 FROM pg_stat_replication
    WHERE application_name = 'alias_sync' AND state = 'streaming' AND sync_state = 'sync'`)).rowCount === 1,
  'PostgreSQL standby did not become synchronous.');
  const standby = connect(replica, 'observer');
  const current = connect(primary, 'writer', { user: 'alias_current', password: currentPassword });
  const competitor = connect(primary, 'writer', { user: 'alias_current', password: currentPassword });
  const migration = createPostgresCustodyFixture(admin, standby, enrollments);

  worker = fork(new URL('./fixtures/releaseReceiptPostgresLegacyWorker.mjs', import.meta.url), [],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], timeout: 45_000 });
  let workerError = '';
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', chunk => { workerError += chunk; });
  exit = once(worker, 'close');
  const started = Promise.race([once(worker, 'message').then(([receipt]) => receipt), exit.then(([code]) => {
    const allowedError = workerError.match(/(?:^|\n)(Error: [^\n]+)/u)?.[1];
    throw new Error(`Legacy fixture exited before signaling readiness (${code})${allowedError ? ` ${allowedError}` : ''}`);
  })]);
  worker.send({ primary: primary.connection('writer'), standby: replica.connection('observer') });
  const { claim, envelopes } = await started;
  const records = envelopes.map(envelope => Buffer.from(envelope, 'base64'));
  const trust = { v1: custodyFixtureTrust('v1', binding) };
  const original = scope.verify(records, trust);
  assert.equal(original.attemptId, claim.ownerId);
  const [intent, legacyStart, legacyResult] = records;
  const oldReceipt = { intent, started: legacyStart, result: legacyResult, trust };
  const oldRows = (await admin.query(`SELECT * FROM ${legacyClaims}`)).rows;
  assert.equal(oldRows[0].result_hash, original.hashes[2]);
  const oldInventory = inventory(oldReceipt);
  const orphan = inventory(receipt('v1', '5', 1));
  await assert.rejects(migration.migrate([oldInventory, orphan]), /legacy writer must be paused/u);
  await admin.query('ALTER ROLE alias_writer NOLOGIN');
  await assert.rejects(migration.migrate([oldInventory, orphan]), /no remaining database sessions/u);
  worker.send('stop');
  assert.deepEqual(await exit, [0, null]);
  await waitForAliasFixture(async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = 'alias_writer'")).rowCount === 0,
    'A legacy PostgreSQL session survived worker exit.');

  await admin.query(`CREATE FUNCTION receipt_custody_fixture.reject_import() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'Synthetic import rollback'; END; $$;
    CREATE TRIGGER reject_import BEFORE INSERT ON ${custodyReceipt} FOR EACH ROW EXECUTE FUNCTION receipt_custody_fixture.reject_import()`);
  await assert.rejects(migration.migrate([oldInventory, orphan]), /Synthetic import rollback/u);
  for (const table of [custodyScope, custodyOperation, custodyReceipt]) {
    assert.equal((await admin.query(`SELECT 1 FROM ${table}`)).rowCount, 0);
  }
  assert.equal((await admin.query("SELECT pg_has_role('alias_writer', 'release_alias_writer', 'MEMBER') AS member")).rows[0].member, true);
  await admin.query(`DROP TRIGGER reject_import ON ${custodyReceipt}; DROP FUNCTION receipt_custody_fixture.reject_import()`);

  assert.deepEqual(await migration.migrate([oldInventory, orphan]), [{ target, blocked: false }, { target: otherTarget, blocked: true }]);
  assert.deepEqual((await admin.query(`SELECT * FROM ${legacyClaims}`)).rows, oldRows);
  const oldWriter = connect(primary, 'writer');
  await assert.rejects(createReleaseAliasPostgresStore(oldWriter, { standby }).enroll({ ...binding, releaseId: '50' }), { code: '28000' });
  const denied = await admin.connect();
  try {
    await denied.query('BEGIN; SET LOCAL ROLE alias_writer');
    await assert.rejects(denied.query(`UPDATE ${legacyClaims} SET result_hash = NULL`), { code: '42501' });
  } finally { denied.release(true); }
  await assert.rejects(current.query(`UPDATE ${custodyScope} SET blocked = false`), { code: '42501' });
  await assert.rejects(current.query(`SELECT * FROM ${legacyClaims}`), { code: '42501' });
  await assert.rejects(standby.query(`DELETE FROM ${custodyReceipt}`), { code: '25006' });

  const first = createPostgresCustodyFixture(current, standby, enrollments);
  const second = createPostgresCustodyFixture(competitor, standby, enrollments);
  assert.equal(await first.rehearse({ ...oldReceipt, target, effect: noEffect }), 'settled');
  assert.equal(await second.rehearse({ ...receipt('v2', binding.releaseId), target, effect: noEffect }), 'conflict');
  assert.equal(await first.rehearse({ ...receipt('v2', '5', 1), target: otherTarget, effect: noEffect }), 'scope_held');

  const adjacent = '9007199254740993';
  const racers = ['v1', 'v2'].map(version => receipt(version, '9007199254740992'));
  let sends = 0;
  const contenders = [first, second];
  const statuses = await Promise.all(racers.map((signed, index) => contenders[index].rehearse({ ...signed, target,
    async effect() {
      const chain = scope.verify([signed.intent, signed.started], signed.trust);
      const saved = await readPostgresCustody(standby, target, chain.custodyId);
      assert.equal(saved.state, 'started');
      assert.equal(saved.receipts[1].hex, signed.started.toString('hex'));
      sends++;
      return signed.result;
    },
  })));
  assert.deepEqual([...statuses].sort(), ['conflict', 'settled']);
  assert.equal(sends, 1);
  const winner = racers[statuses.indexOf('settled')];
  const winnerId = scope.verify([winner.intent], winner.trust).custodyId;
  const complete = await readPostgresCustody(standby, target, winnerId);
  assert.equal(complete.receipts[2].hex, winner.result.toString('hex'));

  // Commit the start on both nodes, then drop its acknowledgement at the client boundary.
  let commits = 0;
  const lostReply = {
    query: (...args) => current.query(...args),
    async connect() {
      const client = await current.connect();
      return {
        on: (...args) => client.on(...args), removeListener: (...args) => client.removeListener(...args),
        release: (...args) => client.release(...args),
        async query(sql, values) {
          const result = await client.query(sql, values);
          if (sql === 'COMMIT' && ++commits === 2) throw new Error('Synthetic lost start acknowledgement');
          return result;
        },
      };
    },
  };
  const held = receipt('v2', adjacent);
  const heldId = scope.verify([held.intent], held.trust).custodyId;
  const interrupted = createPostgresCustodyFixture(lostReply, standby, enrollments);
  await assert.rejects(interrupted.rehearse({ ...held, target, effect: noEffect }), /lost start acknowledgement/u);
  assert.equal(await second.rehearse({ ...held, target, effect: noEffect }), 'started');
  assert.equal(await first.rehearse({ ...receipt('v1', adjacent), target, effect: noEffect }), 'conflict');
  assert.equal(await first.rehearse({ ...receipt('v2', '18446744073709551615'), target, effect: noEffect }), 'target_held');
  const pending = await readPostgresCustody(standby, target, heldId);
  assert.equal(pending.state, 'started');
  await assert.rejects(current.query(`UPDATE ${custodyOperation} SET state = 'settled' WHERE id = $1`, [heldId]), { code: '23514' });

  await disconnectPools();
  await primary.stop();
  const promote = connect(replica, 'admin');
  assert.equal((await promote.query('SELECT pg_promote(true, 10) AS promoted')).rows[0].promoted, true);
  const recovered = connect(replica, 'observer');
  const retainedLegacy = await readPostgresCustody(recovered, target, original.custodyId);
  assert.deepEqual(retainedLegacy.receipts.map(record => Buffer.from(record.hex, 'hex')), records);
  assert.deepEqual(await readPostgresCustody(recovered, target, winnerId), { ...complete, standby: false });
  assert.deepEqual(await readPostgresCustody(recovered, target, heldId), { ...pending, standby: false });
  assert.equal((await readPostgresCustody(recovered, otherTarget)).blocked, true);
  const newPrimary = connect(replica, 'writer', { user: 'alias_current', password: currentPassword });
  const isolated = createPostgresCustodyFixture(newPrimary, recovered, enrollments);
  await assert.rejects(isolated.rehearse({ ...held, target, effect: noEffect }), /distinct standby is required/u);
  await assert.rejects(isolated.rehearse({ ...receipt('v2', '18446744073709551615'), target, effect: noEffect }), /distinct standby is required/u);
  await assert.rejects(connect(replica, 'writer').query('SELECT 1'), { code: '28000' });
  assert.deepEqual(await readPostgresCustody(recovered, target, heldId), { ...pending, standby: false });
  assert.equal(sends, 1);
});

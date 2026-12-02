/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { createReleaseAliasDispatchJournal } from '../lib/releaseAliasDispatchJournal.mjs';
import { createReleaseAliasPostgresStore, releaseAliasPostgresGrants, releaseAliasPostgresSchema } from '../lib/releaseAliasPostgresStore.mjs';
import { binding, ghcr, hub, nextSubject, subject, time } from './fixtures/aliasPromotionSyntheticRegistry.mjs';
import { openAliasPostgresFailover, waitForAliasFixture } from './fixtures/aliasPostgresFailover.mjs';

const { Pool } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
const table = 'release_alias_custody.dispatch_claim';
const resultHash = `sha256:${'c'.repeat(64)}`;
const successor = { ...binding, releaseId: String(nextSubject.releaseId), sourceRevision: nextSubject.sourceRevision,
  requested: { ...binding.requested, index: nextSubject.digest } };
const pools = new Set();
let fixture, primary, replica, admin, writer, primaryObserver, standby;

function pool(node, role) {
  const connection = new Pool({ ...node.connection(role), application_name: `alias_${role}`, max: 3,
    connectionTimeoutMillis: 1800, query_timeout: 6500 });
  // The fixture deliberately disconnects endpoints while their clients are idle.
  connection.on('error', () => {});
  pools.add(connection);
  return connection;
}

async function end(connection) {
  await connection.end();
  pools.delete(connection);
}

before(async () => {
  fixture = await openAliasPostgresFailover();
  primary = await fixture.startPrimary();
  admin = pool(primary, 'admin');
  const settings = await admin.query("SELECT current_setting('server_version_num') AS version, current_setting('fsync') AS fsync");
  assert.deepEqual(settings.rows[0], { version: '180006', fsync: 'on' });
  await admin.query(releaseAliasPostgresSchema);
  await admin.query(releaseAliasPostgresGrants);
  const { writer: writerPassword, observer, replica: replicaPassword } = fixture.passwords;
  await admin.query(`
    CREATE ROLE alias_writer LOGIN PASSWORD '${writerPassword}';
    CREATE ROLE alias_observer LOGIN PASSWORD '${observer}';
    CREATE ROLE alias_replica LOGIN REPLICATION PASSWORD '${replicaPassword}';
    REVOKE CONNECT, TEMPORARY ON DATABASE alias_fixture FROM PUBLIC;
    GRANT CONNECT ON DATABASE alias_fixture TO alias_writer, alias_observer;
    GRANT release_alias_writer TO alias_writer;
    GRANT release_alias_observer TO alias_observer;
  `);
  await primary.permitReplication();
  await admin.query('SELECT pg_reload_conf()');
  replica = await fixture.startStandby();
  await admin.query("ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (alias_sync)'");
  await admin.query('SELECT pg_reload_conf()');
  await waitForAliasFixture(async () => (await admin.query(`
    SELECT 1 FROM pg_stat_replication WHERE application_name = 'alias_sync' AND state = 'streaming' AND sync_state = 'sync'
  `)).rowCount === 1, 'Named standby did not become synchronous.');
  writer = pool(primary, 'writer');
  primaryObserver = pool(primary, 'observer');
  standby = pool(replica, 'observer');
});

after(async () => {
  try { await Promise.all([...pools].map(end)); }
  finally { await fixture?.close(); }
});

function journal(store, claim, release = binding) {
  return createReleaseAliasDispatchJournal({ binding: release, ownerId: claim.ownerId, store: store.journal, clock: () => time });
}

async function readJournal(connection, ownerId) {
  return (await connection.query(`SELECT journal, result_hash FROM ${table} WHERE owner_id = $1`, [ownerId])).rows[0];
}

test('writer and observer logins have only their required schema and column privileges', async () => {
  for (const query of [
    `INSERT INTO ${table} (result_hash) VALUES (NULL)`,
    `UPDATE ${table} SET target = 'unapproved'`,
    `DELETE FROM ${table}`,
    `TRUNCATE ${table}`,
    'CREATE TABLE release_alias_custody.unapproved(id int)',
    'CREATE TEMP TABLE unapproved(id int)',
  ]) {
    await assert.rejects(writer.query(query), { code: '42501' });
  }
  for (const query of [
    `UPDATE ${table} SET journal = '{}'`,
    `UPDATE ${table} SET result_hash = NULL`,
    `INSERT INTO ${table} (journal) VALUES ('{}')`,
    `DELETE FROM ${table}`,
    'SET ROLE release_alias_writer',
  ]) {
    await assert.rejects(primaryObserver.query(query), { code: '42501' });
  }
  assert.equal((await primaryObserver.query(`SELECT * FROM ${table}`)).rowCount, 0);
});

test('a reachable standby with a stale journal cannot confirm a primary-local write', async () => {
  const release = { ...binding, releaseId: '14' };
  const store = createReleaseAliasPostgresStore(writer, { standby });
  const claim = await store.enroll(release);
  const initial = await store.journal.read(claim.ownerId);
  const control = pool(replica, 'admin');
  await control.query('SELECT pg_wal_replay_pause()');
  try {
    await waitForAliasFixture(async () =>
      (await control.query('SELECT pg_get_wal_replay_pause_state() AS status')).rows[0].status === 'paused',
    'The standby did not pause replay.');
    const local = await admin.connect();
    try {
      await local.query("BEGIN; SET LOCAL synchronous_commit = 'local'");
      await local.query(`UPDATE ${table} SET journal = journal || ' ' WHERE owner_id = $1`, [claim.ownerId]);
      await local.query('COMMIT');
    } finally { local.release(true); }
    assert.equal((await readJournal(primaryObserver, claim.ownerId)).journal, initial + ' ');
    assert.equal((await readJournal(standby, claim.ownerId)).journal, initial);
    await assert.rejects(store.journal.read(claim.ownerId), /Exact PostgreSQL standby readback/u);
  } finally {
    await control.query('SELECT pg_wal_replay_resume()');
    await end(control);
  }
  await admin.query(`UPDATE ${table} SET journal = $2 WHERE owner_id = $1`, [claim.ownerId, initial]);
  await waitForAliasFixture(async () => (await readJournal(standby, claim.ownerId)).journal === initial,
    'The standby did not recover the restored fixture row.');
  await journal(store, claim, release).fence();
  await store.settle(claim, resultHash);
});

test('acknowledged state survives promotion and a canceled replication wait authorizes no send', async () => {
  const store = createReleaseAliasPostgresStore(writer, { standby });
  const complete = await store.enroll(binding);
  const first = journal(store, complete);
  let sends = 0;
  await first.dispatch(hub, async () => {
    assert.equal(JSON.parse((await readJournal(standby, complete.ownerId)).journal).slots[hub].acknowledgedAt, null);
    sends++;
    return { status: 201, digest: subject.digest };
  });
  await first.fence();
  await store.settle(complete, resultHash);
  const completed = await readJournal(standby, complete.ownerId);
  assert.equal(completed.result_hash, resultHash);

  const claim = await store.enroll(successor);
  await assert.rejects(journal(store, claim, successor).dispatch(hub, async () => {
    assert.ok(JSON.parse((await readJournal(standby, claim.ownerId)).journal).slots[hub]);
    sends++;
    throw new Error('Synthetic lost registry reply.');
  }), /outcome is unresolved/u);
  const held = await readJournal(standby, claim.ownerId);

  // Stop the standby after preflight and DML, immediately before the real COMMIT.
  const notices = [];
  const interruptedPool = {
    query: (...args) => writer.query(...args),
    async connect() {
      const client = await writer.connect();
      return {
        on: (...args) => client.on(...args),
        removeListener: (...args) => client.removeListener(...args),
        release: (...args) => client.release(...args),
        async query(sql, values) {
          if (sql !== 'COMMIT') return client.query(sql, values);
          await replica.stop();
          const capture = notice => notices.push(notice.message);
          client.on('notice', capture);
          try { return await client.query(sql); }
          finally { client.removeListener('notice', capture); }
        },
      };
    },
  };
  const interrupted = createReleaseAliasPostgresStore(interruptedPool, { standby });
  const blocked = journal(interrupted, claim, successor).dispatch(ghcr, () => { sends++; });
  const refusal = assert.rejects(blocked, /write was not confirmed/u);
  const pid = await waitForAliasFixture(async () => (await admin.query(`
    SELECT pid FROM pg_stat_activity WHERE application_name = 'alias_writer' AND wait_event = 'SyncRep'
  `)).rows[0]?.pid, 'Writer never waited for synchronous replication.', 8000);
  assert.equal((await admin.query('SELECT pg_cancel_backend($1) AS canceled', [pid])).rows[0].canceled, true);
  await refusal;
  assert.ok(notices.some(message => message.includes('canceling wait for synchronous replication')));
  assert.equal(sends, 2);
  assert.ok(JSON.parse((await readJournal(primaryObserver, claim.ownerId)).journal).slots[ghcr]);
  await assert.rejects(store.journal.read(claim.ownerId));

  await Promise.all([admin, writer, primaryObserver, standby].map(end));
  await primary.stop();
  await replica.restart();
  const promote = pool(replica, 'admin');
  assert.equal((await promote.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby, true);
  assert.equal((await promote.query('SELECT pg_promote(true, 10) AS promoted')).rows[0].promoted, true);
  const recovered = pool(replica, 'observer');
  assert.equal((await recovered.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby, false);
  assert.deepEqual(await readJournal(recovered, complete.ownerId), completed);
  assert.deepEqual(await readJournal(recovered, claim.ownerId), held);

  const promotedWriter = pool(replica, 'writer');
  const isolated = createReleaseAliasPostgresStore(promotedWriter, { standby: recovered });
  await assert.rejects(isolated.enroll({ ...successor, releaseId: '15' }), /standby is required/u);
  await assert.rejects(isolated.journal.compareAndSet(claim.ownerId, held.journal, held.journal), /standby is required/u);
  assert.deepEqual(await readJournal(recovered, claim.ownerId), held);
});

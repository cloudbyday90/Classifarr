/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { after, before, beforeEach } from 'node:test';
import { createReleaseAliasDispatchJournal, initialReleaseAliasDispatchRecord } from '../lib/releaseAliasDispatchJournal.mjs';
import { createReleaseAliasPostgresStore, releaseAliasPostgresSchema } from '../lib/releaseAliasPostgresStore.mjs';
import { binding, ghcr, hub, nextSubject, subject, time } from './fixtures/aliasPromotionSyntheticRegistry.mjs';
import { startAliasPostgresContainer } from './fixtures/aliasPostgresContainer.mjs';

const { Pool } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
const table = 'release_alias_custody.dispatch_claim';
const successor = { ...binding, releaseId: String(nextSubject.releaseId), sourceRevision: nextSubject.sourceRevision,
  requested: { ...binding.requested, index: nextSubject.digest } };
const result = `sha256:${'c'.repeat(64)}`;
let fixture, first, second;

function openPools() {
  const options = { ...fixture.connection(), max: 2, connectionTimeoutMillis: 5000, query_timeout: 8000 };
  first = new Pool(options);
  second = new Pool(options);
}

before(async () => {
  fixture = await startAliasPostgresContainer();
  openPools();
  const settings = await first.query("SELECT current_setting('server_version_num') AS version, current_setting('fsync') AS fsync");
  assert.deepEqual(settings.rows[0], { version: '180006', fsync: 'on' });
  await first.query(releaseAliasPostgresSchema);
});
after(async () => {
  try { await Promise.all([first?.end(), second?.end()]); }
  finally { await fixture?.close(); }
});
beforeEach(async () => { await first.query(`TRUNCATE ${table}`); });

function getJournal(store, claim, release = binding) {
  return createReleaseAliasDispatchJournal({ binding: release, ownerId: claim.ownerId, store: store.journal, clock: () => time });
}

// Inject only at the transaction acknowledgement boundary of a real PostgreSQL client.
function faultAtCommit(pool, inspectCommit) {
  return {
    query: (...args) => pool.query(...args),
    async connect() {
      const client = await pool.connect();
      return {
        release: destroy => client.release(destroy),
        query: (sql, values) => sql === 'COMMIT'
          ? inspectCommit(() => client.query(sql)) : client.query(sql, values),
      };
    },
  };
}

test('independent sessions enroll only one complete claim and preserve permanent operation uniqueness', async () => {
  const a = createReleaseAliasPostgresStore(first), b = createReleaseAliasPostgresStore(second);
  const attempts = await Promise.allSettled([a.enroll(binding), b.enroll(successor)]);
  const winners = attempts.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : []);
  assert.equal(winners.length, 1);
  const claim = winners[0];
  const release = claim.digest === subject.digest ? binding : successor;
  assert.equal(await b.journal.read(claim.ownerId), initialReleaseAliasDispatchRecord(release, claim.ownerId));
  await assert.rejects(a.settle(claim, result), /fenced and drained/u);
  await getJournal(a, claim, release).fence();
  await a.settle(claim, result);
  await assert.rejects(b.enroll(release), /held or the operation was already recorded/u);
  assert.ok(await b.enroll(release === binding ? successor : binding));
});

test('closing a client before commit rolls back enrollment while a lost committed reply keeps the target held', async () => {
  const beforeCommit = createReleaseAliasPostgresStore(faultAtCommit(first, async () => {
    assert.equal((await second.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count, 0);
    throw new Error('fixture disconnected before commit');
  }));
  await assert.rejects(beforeCommit.enroll(binding), /before commit/u);
  assert.equal((await second.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count, 0);

  const afterCommit = createReleaseAliasPostgresStore(faultAtCommit(first, async commit => {
    await commit();
    throw new Error('fixture lost enrollment reply');
  }));
  await assert.rejects(afterCommit.enroll(binding), /lost enrollment reply/u);
  const saved = (await second.query(`SELECT owner_id, journal FROM ${table}`)).rows[0];
  assert.equal(saved.journal, initialReleaseAliasDispatchRecord(binding, saved.owner_id));
  await assert.rejects(createReleaseAliasPostgresStore(second).enroll(successor), /alias is held/u);
});

test('a pending dispatch fences across clients and the exact acknowledgement permits one settlement', async () => {
  const a = createReleaseAliasPostgresStore(first), b = createReleaseAliasPostgresStore(second);
  const claim = await a.enroll(binding);
  const writer = getJournal(a, claim), reader = getJournal(b, claim);
  let sends = 0;
  const { promise: started, resolve: notify } = Promise.withResolvers();
  const { promise: reply, resolve: finish } = Promise.withResolvers();
  const send = () => { sends++; notify(); return reply; };
  const dispatch = writer.dispatch(hub, send);
  await Promise.race([started, dispatch.then(() => assert.fail('Expected an in-flight request'))]);
  try {
    const reserved = await b.journal.read(claim.ownerId);
    assert.equal(JSON.parse(reserved).slots[hub].acknowledgedAt, null);
    await assert.rejects(reader.dispatch(hub, send), /already recorded/u);
    await reader.fence();
    assert.equal(await a.journal.compareAndSet(claim.ownerId, reserved, reserved), false);
    assert.equal(await reader.readWriterDrain(claim), null);
    await assert.rejects(reader.dispatch(ghcr, send), /fenced/u);
    await assert.rejects(b.settle(claim, result), /fenced and drained/u);
    await assert.rejects(b.enroll(successor), /alias is held/u);
  } finally { finish({ status: 201, digest: claim.digest }); }
  await dispatch;
  assert.equal(sends, 1);
  assert.equal((await reader.readWriterDrain(claim)).registries.length, 2);
  await assert.rejects(a.settle({ ...claim, digest: successor.requested.index }, result), /exact fenced and drained/iu);
  await b.settle(claim, result);
  assert.ok(await a.enroll(successor));
});

test('a lost reservation acknowledgement authorizes no send and survives a PostgreSQL crash', async () => {
  const active = createReleaseAliasPostgresStore(first);
  const claim = await active.enroll(binding);
  const lost = createReleaseAliasPostgresStore(faultAtCommit(first, async commit => {
    await commit();
    throw new Error('fixture lost reservation reply');
  }));
  await assert.rejects(getJournal(lost, claim).dispatch(hub, () => assert.fail('Unknown reservation sent')),
    /write was not confirmed/u);
  const exact = await active.journal.read(claim.ownerId);
  assert.equal(JSON.parse(exact).slots[hub].acknowledgedAt, null);
  await Promise.all([first.end(), second.end()]);
  first = second = undefined;
  await fixture.crashAndRestart();
  openPools();
  const replacement = createReleaseAliasPostgresStore(second);
  assert.equal(await replacement.journal.read(claim.ownerId), exact);
  const journal = getJournal(replacement, claim);
  await journal.fence();
  assert.equal(await journal.readWriterDrain(claim), null);
  await assert.rejects(replacement.enroll(successor), /alias is held/u);
});

test('lost commit replies for acknowledgement and settlement recover only from exact terminal readback', async () => {
  const a = createReleaseAliasPostgresStore(first), b = createReleaseAliasPostgresStore(second);
  const claim = await a.enroll(binding);
  let writes = 0, sends = 0;
  const faulty = createReleaseAliasPostgresStore(faultAtCommit(first, async commit => {
    const confirmation = await commit();
    if (++writes > 1) throw new Error('fixture lost terminal reply');
    return confirmation;
  }));
  await getJournal(faulty, claim).dispatch(hub, () => { sends++; return { status: 201, digest: claim.digest }; });
  await getJournal(b, claim).fence();
  await faulty.settle(claim, result);
  await b.settle(claim, result);
  await assert.rejects(b.settle(claim, subject.digest), /settlement was not confirmed/u);
  assert.equal((await second.query(`SELECT result_hash FROM ${table}`)).rows[0].result_hash, result);
  assert.equal(writes, 3);
  assert.equal(sends, 1);
});

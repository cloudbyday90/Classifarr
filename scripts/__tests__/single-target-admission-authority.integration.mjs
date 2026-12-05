/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { publisherHash } from '../lib/releasePublisherRequest.mjs';
import { createSingleTargetRequestVerifier } from '../lib/singleTargetPublisherRequest.mjs';
import { startAliasPostgresContainer } from './fixtures/aliasPostgresContainer.mjs';
import { enrollAliasAdmission, pinAliasAdmission, readAliasAdmission, submitAliasAdmission } from './fixtures/singleTargetAdmissionAuthority.mjs';
import { admissionAuthoritySchema, authorityOwner, authorityReader, authoritySubmitter } from './fixtures/singleTargetAdmissionAuthoritySchema.mjs';
import { openAliasAdmissionProjection } from './fixtures/singleTargetAdmissionProjection.mjs';
import { createSingleTargetScenario } from './fixtures/singleTargetPublisherScenario.mjs';
import { receive } from './fixtures/singleTargetSupervisorIdentity.mjs';

const { Pool } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
const scratch = fileURLToPath(new URL('../../.tmp/', import.meta.url));
const worker = new URL('./fixtures/singleTargetAdmissionAuthorityProcess.mjs', import.meta.url);

async function killSubmitter(connection, pin, stopAt, checkBoundary) {
  const child = fork(worker, [], { env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true, timeout: 15_000 });
  const closed = once(child, 'close');
  const messages = [];
  child.on('message', message => messages.push(message));
  const { authority, previous_head: previousHead } = pin.scope;
  try {
    assert.deepEqual(await receive(child, { connection, authority, previousHead, wire: pin.wire.toString('base64'), stopAt }),
      { boundary: stopAt });
    await checkBoundary();
  } finally {
    assert.ok(child.kill('SIGKILL'));
    assert.deepEqual(await closed, [null, 'SIGKILL']);
  }
  assert.deepEqual(messages, [{ boundary: stopAt }]);
}

async function backupProjection(source, destination) {
  const db = new DatabaseSync(source, { readOnly: true });
  try { await backup(db, destination); }
  finally { db.close(); }
}

test('one independently owned admission survives reply loss and rebuilds its local projection', async t => {
  await mkdir(scratch, { recursive: true });
  const scratchRoot = await realpath(scratch);
  const directory = await mkdtemp(join(scratchRoot, 'classifarr-admission-authority-'));
  const pools = new Set();
  const projections = new Set();
  let fixture;
  async function closePools() {
    await Promise.all([...pools].map(pool => pool.end()));
    pools.clear();
  }
  t.after(async () => {
    try {
      for (const projection of projections) projection.close();
      await closePools();
    } finally {
      try { await fixture?.close(); }
      finally {
        const path = await realpath(directory);
        assert.equal(path, directory);
        assert.equal(dirname(path), scratchRoot);
        assert.match(basename(path), /^classifarr-admission-authority-[a-zA-Z0-9]+$/u);
        await rm(path, { recursive: true });
      }
    }
  });

  fixture = await startAliasPostgresContainer();
  const connection = fixture.connection();
  const connectionBounds = { connectionTimeoutMillis: 5000, query_timeout: 8000,
    options: '-c statement_timeout=7000 -c lock_timeout=4000' };
  const submitConnection = { ...connection, ...connectionBounds, user: authoritySubmitter, password: randomUUID() };
  const readConnection = { ...connection, ...connectionBounds, user: authorityReader, password: randomUUID() };
  function connect(settings) {
    const pool = new Pool({ ...settings, max: 1 });
    pools.add(pool);
    return pool;
  }
  const admin = connect({ ...connection, ...connectionBounds });
  await admin.query(`BEGIN;
    CREATE ROLE ${authoritySubmitter} LOGIN PASSWORD '${submitConnection.password}';
    CREATE ROLE ${authorityReader} LOGIN PASSWORD '${readConnection.password}';
    ALTER ROLE ${authoritySubmitter} SET synchronous_commit = 'local';
    ${admissionAuthoritySchema}
    COMMIT;`);
  assert.deepEqual((await admin.query(`SELECT current_setting('server_version_num') AS version,
    current_setting('fsync') AS fsync`)).rows[0], { version: '180006', fsync: 'on' });
  const source = createSingleTargetScenario(join(directory, 'staged'), 'one');
  const verifier = createSingleTargetRequestVerifier([{ publicKey: source.publicKey, approvals: source.approvals }],
    { manifestOnlyRehearsal: true });
  const pin = pinAliasAdmission({ authority: randomUUID(), previousHead: publisherHash('fixture prior head'), verifier, wire: source.wire(2) });
  const { authority, previous_head: previousHead } = pin.scope;
  await enrollAliasAdmission(admin, pin);
  const submitter = connect(submitConnection);
  const reader = connect(readConnection);
  const localPath = join(directory, 'projection.sqlite');
  const backupPath = join(directory, 'older-projection.sqlite');
  function openProjection(path, initialize) {
    const projection = openAliasAdmissionProjection({ path, pin, initialize });
    projections.add(projection);
    return projection;
  }
  let local = openProjection(localPath, true);
  await backupProjection(localPath, backupPath);

  await t.test('database privileges and exact enrollment constrain submission', async () => {
    assert.equal((await submitter.query('SHOW synchronous_commit')).rows[0].synchronous_commit, 'local');
    for (const role of [submitter, reader]) {
      for (const sql of [
        'SELECT * FROM oci_admission.binding',
        'INSERT INTO oci_admission.event DEFAULT VALUES',
        'UPDATE oci_admission.event SET wire = NULL',
        'DELETE FROM oci_admission.event',
        'TRUNCATE oci_admission.event',
        'CREATE TABLE oci_admission.extra (id integer)',
        `SET ROLE ${authorityOwner}`,
      ]) await assert.rejects(role.query(sql), { code: '42501' });
    }
    await assert.rejects(submitAliasAdmission(reader, authority, previousHead, pin.wire), { code: '42501' });
    await assert.rejects(submitAliasAdmission(submitter, authority, previousHead, source.wire(4)), { code: '22023' });
    await assert.rejects(submitAliasAdmission(submitter, authority, publisherHash('unrelated head'), pin.wire), { code: '22023' });
    await assert.rejects(submitAliasAdmission(submitter, randomUUID(), previousHead, pin.wire), { code: '22023' });
    assert.equal(await local.sync(reader), 'pending');
    assert.equal(local.inspect(), null);
  });

  await t.test('losing the submitter on either side of commit leaves precise authority evidence', async () => {
    await killSubmitter(submitConnection, pin, 'before-commit', async () => {
      assert.equal(await readAliasAdmission(reader, pin), null);
    });
    assert.equal(await readAliasAdmission(reader, pin), null);
    await killSubmitter(submitConnection, pin, 'after-commit', async () => {
      assert.equal((await readAliasAdmission(reader, pin)).transition_id, pin.transition_id);
    });
    assert.equal(local.inspect(), null);
  });

  await closePools();
  await fixture.crashAndRestart();
  const restarted = fixture.connection();
  const recoveredReader = connect({ ...readConnection, port: restarted.port });
  const recoveredAdmin = connect({ ...restarted, ...connectionBounds });
  await t.test('a restarted primary returns one exact admission and exact retries do not append', async () => {
    const saved = await readAliasAdmission(recoveredReader, pin);
    assert.equal(saved.transition_id, pin.transition_id);
    assert.equal(saved.head, pin.resulting_head);
    const submitters = Array.from({ length: 2 }, () => connect({ ...submitConnection, port: restarted.port }));
    const attempts = await Promise.all(submitters.map(pool => submitAliasAdmission(pool, authority, previousHead, pin.wire)));
    assert.deepEqual(attempts, [pin.transition_id, pin.transition_id]);
    await assert.rejects(readAliasAdmission(recoveredReader, { ...pin, scope: { ...pin.scope, enrollment: publisherHash('wrong enrollment') } }),
      /authority scope is unavailable/u);
    await assert.rejects(readAliasAdmission(recoveredReader, { ...pin, wire: source.wire(4) }), /differs from enrollment/u);
    const { rows: [count] } = await recoveredAdmin.query('SELECT count(*)::int AS events FROM oci_admission.event');
    assert.equal(count.events, 1);
  });

  await t.test('missing and restored projections converge while a conflicting row stays untouched', async () => {
    const expected = { ...await readAliasAdmission(recoveredReader, pin), state: 'queued' };
    assert.equal(await local.sync(recoveredReader), 'projected');
    assert.deepEqual(local.inspect(), expected);
    assert.equal(await local.sync(recoveredReader), 'current');

    const missing = openProjection(join(directory, 'rebuilt.sqlite'), true);
    assert.equal(await missing.sync(recoveredReader), 'projected');
    assert.deepEqual(missing.inspect(), expected);

    const conflicting = new DatabaseSync(localPath);
    try { conflicting.prepare('UPDATE projected_alias SET head = ?').run(publisherHash('conflicting local head')); }
    finally { conflicting.close(); }
    const preserved = local.inspect();
    await assert.rejects(local.sync(recoveredReader), /local projection conflicts/u);
    assert.deepEqual(local.inspect(), preserved);

    local.close();
    projections.delete(local);
    await backupProjection(backupPath, localPath);
    local = openProjection(localPath, false);
    assert.equal(local.inspect(), null);
    assert.equal(await local.sync(recoveredReader), 'projected');
    assert.deepEqual(local.inspect(), expected);
    assert.equal(await local.sync(recoveredReader), 'current');
  });
});

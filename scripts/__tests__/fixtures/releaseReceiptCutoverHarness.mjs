/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseAliasPostgresGrants, releaseAliasPostgresSchema } from '../../lib/releaseAliasPostgresStore.mjs';
import { startAliasPostgresContainer } from './aliasPostgresContainer.mjs';
import { waitForAliasFixture } from './aliasPostgresFailover.mjs';
import { observeLegacyWriterCheckpoint } from './releaseReceiptCutoverCheckpoint.mjs';

const { Pool } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');

export async function setupReceiptCutover(t, options, worker = new URL('./releaseReceiptPostgresLegacyWorker.mjs', import.meta.url)) {
  const folder = mkdtempSync(join(tmpdir(), 'classifarr-custody-export-'));
  const path = join(folder, 'receipts.sqlite');
  const sourceId = randomUUID();
  const pools = [];
  let postgres, child, exit;
  t.after(async () => {
    try {
      if (child && child.exitCode === null && child.signalCode === null) child.kill();
      if (exit) await exit;
      await Promise.all(pools.map(pool => pool.end()));
    } finally {
      try { await postgres?.close(); }
      finally { rmSync(folder, { recursive: true, force: true }); }
    }
  });
  postgres = await startAliasPostgresContainer();
  const connect = options => {
    const pool = new Pool({ ...postgres.connection(), max: 2, connectionTimeoutMillis: 1800,
      query_timeout: 6500, ...options });
    pools.push(pool);
    return pool;
  };
  const admin = connect();
  const version = (await admin.query("SELECT current_setting('server_version_num') AS version")).rows[0].version;
  assert.equal(version, '180006');
  await admin.query(releaseAliasPostgresSchema);
  await admin.query(releaseAliasPostgresGrants);
  const writerPassword = randomUUID();
  const observerPassword = randomUUID();
  await admin.query(`CREATE ROLE alias_writer LOGIN PASSWORD '${writerPassword}';
    CREATE ROLE alias_observer LOGIN PASSWORD '${observerPassword}';
    GRANT release_alias_writer TO alias_writer;
    GRANT release_alias_observer TO alias_observer;
    CREATE TABLE release_alias_custody.export_source (id uuid PRIMARY KEY);
    GRANT SELECT ON release_alias_custody.export_source TO release_alias_observer;`);
  await admin.query('INSERT INTO release_alias_custody.export_source VALUES ($1)', [sourceId]);
  const pool = connect({ user: 'alias_observer', password: observerPassword });

  child = fork(worker, [],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 40_000 });
  exit = once(child, 'close');
  let unconfirmed;
  child.once('message', message => { unconfirmed = message; });
  const supervisor = observeLegacyWriterCheckpoint(child, sourceId);
  child.send({ primary: { ...postgres.connection(), user: 'alias_writer', password: writerPassword },
    capture: { path, sourceId, ...options } });
  await supervisor.ready;

  async function pause({ revoke = false } = {}) {
    await admin.query('ALTER ROLE alias_writer NOLOGIN');
    if (revoke) await admin.query('REVOKE release_alias_writer FROM alias_writer');
  }
  async function stop() {
    child.send('stop');
    const checkpoint = await supervisor.confirmExit();
    await waitForAliasFixture(async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = 'alias_writer'")).rowCount === 0,
      'Legacy PostgreSQL session survived worker exit.');
    return checkpoint;
  }

  return { admin, pool, path, folder, unconfirmed, pause, stop };
}

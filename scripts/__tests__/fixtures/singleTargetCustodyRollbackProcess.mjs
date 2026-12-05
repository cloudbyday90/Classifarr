/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openPublisherSqliteCustody } from '../../lib/publisherSqliteCustody.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { assertIdentity, coordinatorUid, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

const schemas = ['main', 'witness'];
const padRows = 48;
const originalPad = Buffer.alloc(3000, 0x41);
const journalMagic = Buffer.from('d9d505f920a163d7', 'hex');
const readOnlyRollback = 776;

function image(path) {
  assert.ok(statSync(path).size <= 1024 * 1024, 'The rollback fixture file is outside its size bound.');
  return readFileSync(path);
}

function snapshot(files, marker) {
  return files.map(path => {
    const contents = image(path);
    const journal = image(`${path}-journal`);
    assert.ok(journal.length > 512 && journal.subarray(0, 8).equals(journalMagic), 'Expected a flushed SQLite rollback journal.');
    if (marker) assert.ok(contents.includes(marker), 'The uncommitted custody head did not spill to disk.');
    return { database: publisherHash(contents), journal: publisherHash(journal) };
  });
}

function assertReadOnlyBlocked(files) {
  for (const path of files) {
    assert.throws(() => {
      const db = new DatabaseSync(path, { readOnly: true });
      try { db.prepare('SELECT head FROM control WHERE id = 1').get(); }
      finally { db.close(); }
    }, { errcode: readOnlyRollback });
  }
  return { recoveryRequired: files.length };
}

function populatePads(custody) {
  custody.transaction(() => {
    for (const schema of schemas) {
      custody.db.exec(`CREATE TABLE ${schema}.rollback_fixture_pad (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL) STRICT`);
      const insert = custody.db.prepare(`INSERT INTO ${schema}.rollback_fixture_pad(bytes) VALUES (?)`);
      for (let row = 0; row < padRows; row++) insert.run(originalPad);
    }
  });
}

async function spillAndWait(custody, files) {
  populatePads(custody);
  const marker = randomBytes(32).toString('hex');
  const { db } = custody;
  db.exec('PRAGMA main.cache_size = 4; PRAGMA witness.cache_size = 4; PRAGMA cache_spill = ON; BEGIN IMMEDIATE');
  for (const schema of schemas) {
    db.prepare(`UPDATE ${schema}.control SET head = ? WHERE id = 1`).run(marker);
    db.exec(`UPDATE ${schema}.rollback_fixture_pad SET bytes = zeroblob(3000)`);
  }
  const spilled = snapshot(files, marker);
  const disconnected = once(process, 'disconnect');
  process.send({ spilled });
  // The fixture kills this process while SQLite owns its open write transaction.
  await disconnected;
}

function assertRecovered(custody, files, head) {
  custody.transaction(() => {
    for (const schema of schemas) {
      const saved = custody.db.prepare(`SELECT head FROM ${schema}.control WHERE id = 1`).get();
      assert.ok(saved?.head === head, 'The custody head differs from its pre-crash value.');
      const pages = custody.db.prepare(`SELECT bytes FROM ${schema}.rollback_fixture_pad`).all();
      assert.ok(pages.length === padRows && pages.every(row => originalPad.equals(row.bytes)), 'The pre-crash scratch pages were not restored.');
    }
  }, { write: false });
  assert.ok(files.every(path => !existsSync(`${path}-journal`)), 'The writable owner did not remove both rollback journals.');
  return { recovered: files.length };
}

try {
  const [{ action, paths, checkpoint }] = await once(process, 'message');
  const files = [paths.queuePath, paths.witnessPath];
  assertIdentity(action === 'probe' ? gatewayUid : coordinatorUid);
  if (action === 'snapshot') process.send(snapshot(files));
  else if (action === 'probe') process.send(assertReadOnlyBlocked(files));
  else {
    assert.ok(action === 'spill' || action === 'recover', 'Unexpected rollback fixture action.');
    const custody = openPublisherSqliteCustody({ ...paths, fingerprint: checkpoint.config });
    try {
      if (action === 'spill') await spillAndWait(custody, files);
      else process.send(assertRecovered(custody, files, checkpoint.head));
    } finally { custody.close(); }
  }
} finally {
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';
import { assertIdentity, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

function properties(path) {
  const file = statSync(path);
  assert.ok(file.isFile() && file.size <= 1024 * 1024, 'The custody fixture file is outside its size bound.');
  assert.ok(!existsSync(`${path}-journal`), 'The custody fixture has a pending rollback journal.');
  return { uid: file.uid, gid: file.gid, mode: file.mode };
}

function readControl(path) {
  properties(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare('SELECT lineage, config, head FROM control WHERE id = 1').get();
    assert.ok(row?.head, 'The custody fixture control row is missing.');
    return row;
  } finally { db.close(); }
}

async function copyDatabase(sourcePath, destinationPath) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try { await backup(source, destinationPath, { rate: 64 }); }
  finally { source.close(); }
}

function snapshotPaths(paths, generation) {
  assert.ok(generation === 'before' || generation === 'current', 'Expected a prepared custody generation.');
  const parent = join(dirname(paths.queuePath), 'restore-fixture');
  const directory = join(parent, generation);
  return { parent, directory, copies: [join(directory, 'primary.sqlite'), join(directory, 'witness.sqlite')] };
}

async function capture(paths, originals, generation, head) {
  const { parent, directory, copies } = snapshotPaths(paths, generation);
  const controls = originals.map(readControl);
  assert.deepEqual(controls[0], controls[1]);
  assert.equal(controls[0].head, head);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  for (const [index, original] of originals.entries()) await copyDatabase(original, copies[index]);
  assert.deepEqual(copies.map(readControl), controls);
  assert.deepEqual(originals.map(readControl), controls);
  return { captured: generation };
}

async function restore(paths, originals, generation, member) {
  const { copies } = snapshotPaths(paths, generation);
  assert.ok(member === 0 || member === 1, 'Expected the primary or witness member.');
  const attributes = originals.map(properties);
  const identities = gatewayCustodyFiles(paths);
  const expected = originals.map(readControl);
  const selected = readControl(copies[member]);
  assert.equal(selected.lineage, expected[member].lineage);
  assert.equal(selected.config, expected[member].config);
  const peer = originals[1 - member];
  const peerBytes = publisherHash(readFileSync(peer));
  await copyDatabase(copies[member], originals[member]);
  expected[member] = selected;
  assert.deepEqual(gatewayCustodyFiles(paths), identities);
  assert.deepEqual(originals.map(properties), attributes);
  assert.equal(publisherHash(readFileSync(peer)), peerBytes);
  const controls = originals.map(readControl);
  assert.deepEqual(controls, expected);
  return controls.map(row => row.head);
}

try {
  const [{ paths, files, action, generation, head, member }] = await once(process, 'message');
  assertIdentity(coordinatorUid);
  assert.deepEqual(gatewayCustodyFiles(paths), files);
  const originals = [paths.queuePath, paths.witnessPath];
  assert.ok(action === 'capture' || action === 'restore', 'Unexpected custody restore fixture action.');
  const report = action === 'capture' ? await capture(paths, originals, generation, head)
    : await restore(paths, originals, generation, member);
  process.send(report);
} finally {
  if (process.connected) process.disconnect();
}

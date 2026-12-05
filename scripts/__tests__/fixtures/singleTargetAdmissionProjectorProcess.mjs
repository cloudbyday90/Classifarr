/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync } from 'node:fs';
import { backup, DatabaseSync } from 'node:sqlite';
import { decodeAdmissionPin, readAdmissionFromSocket } from './singleTargetAdmissionGatewayCheck.mjs';
import { openAliasAdmissionProjection } from './singleTargetAdmissionProjection.mjs';
import { assertIdentity, coordinatorUid, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

async function copyProjection(source, destination) {
  const db = new DatabaseSync(source, { readOnly: true });
  try { await backup(db, destination); }
  finally { db.close(); }
}

async function run(action, { socketPath, projectionPath: path, pin: encodedPin }) {
  const pin = decodeAdmissionPin(encodedPin);
  const older = `${path}.older`;
  if (action === 'restore') return copyProjection(older, path);
  if (action === 'conflict') {
    const db = new DatabaseSync(path);
    try { db.prepare('UPDATE projected_alias SET head = ?').run(pin.scope.previous_head); }
    finally { db.close(); }
    return;
  }
  const initialize = action === 'initialize';
  const projection = openAliasAdmissionProjection({ path, pin, initialize });
  try {
    if (initialize) {
      chmodSync(path, 0o640);
      await copyProjection(path, older);
      return;
    }
    const event = await readAdmissionFromSocket(socketPath, pin);
    assert.ok(event, 'Projection requires a fresh authority result.');
    if (action === 'apply') assert.equal(projection.apply(event), 'projected');
    else if (action === 'verify-current') assert.equal(projection.matches(), true);
    else {
      assert.equal(action, 'verify-conflict');
      const existing = projection.inspect();
      assert.equal(existing.head, pin.scope.previous_head);
      assert.throws(() => projection.apply(event), /local projection conflicts/u);
      assert.deepEqual(projection.inspect(), existing);
    }
  } finally { projection.close(); }
}

try {
  const [{ action, admission }] = await once(process, 'message');
  assertIdentity(coordinatorUid, gatewayUid);
  await run(action, admission);
  process.send({ completed: action });
} finally {
  if (process.connected) process.disconnect();
}

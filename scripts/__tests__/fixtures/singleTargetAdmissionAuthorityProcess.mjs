/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { submitAliasAdmission } from './singleTargetAdmissionAuthority.mjs';

const { Client } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');

async function stopAtBarrier(boundary) {
  const disconnected = once(process, 'disconnect');
  process.send({ boundary });
  await disconnected;
}

const [{ connection, authority, previousHead, wire, stopAt }] = await once(process, 'message');
assert.ok([undefined, 'before-commit', 'after-commit'].includes(stopAt));
const client = new Client(connection);
try {
  await client.connect();
  await client.query('BEGIN');
  await client.query("SET LOCAL synchronous_commit = 'local'");
  const transition = await submitAliasAdmission(client, authority, previousHead, Buffer.from(wire, 'base64'));
  if (stopAt === 'before-commit') await stopAtBarrier(stopAt);
  else {
    await client.query('COMMIT');
    if (stopAt === 'after-commit') await stopAtBarrier(stopAt);
    else process.send({ transition });
  }
} catch {
  // Connection details and SQL errors stay inside the synthetic writer.
  process.exitCode = 1;
} finally {
  try { await client.end(); }
  finally { if (process.connected) process.disconnect(); }
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { readAliasAdmission } from './singleTargetAdmissionAuthority.mjs';
import { decodeAdmissionPin } from './singleTargetAdmissionGatewayCheck.mjs';
import { admissionReaderUid, assertIdentity, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

const { Client } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');
const [{ socketPath, connection, pin: encodedPin, allowReadBarrier }] = await once(process, 'message');
assertIdentity(admissionReaderUid, gatewayUid);
const pin = decodeAdmissionPin(encodedPin);
let nextRead;
const server = createServer(async socket => {
  socket.on('error', () => {});
  const reader = new Client(connection);
  let transition;
  try {
    await reader.connect();
    transition = (await readAliasAdmission(reader, pin))?.transition_id;
  } catch { /* An unavailable or inexact authority supplies no result. */ }
  finally {
    await reader.end().catch(() => {});
  }
  if (transition && nextRead && !nextRead.reached) {
    nextRead.reached = true;
    process.send({ atReadBarrier: true });
    if (!await nextRead.promise) return socket.end();
  }
  socket.end(transition);
});
server.maxConnections = 8;
const disconnected = once(process, 'disconnect');
const shutdown = Promise.withResolvers();
try {
  server.listen(socketPath);
  await once(server, 'listening');
  chmodSync(socketPath, 0o660);
  process.on('message', action => {
    if (action === 'shutdown') shutdown.resolve();
    else if (action === 'arm-read') {
      assert.ok(allowReadBarrier && !nextRead, 'Unexpected admission read barrier.');
      nextRead = Promise.withResolvers();
      process.send({ armed: true });
    } else {
      assert.ok((action === 'release-read' || action === 'cancel-read') && nextRead, 'Unexpected broker command.');
      nextRead.resolve(action === 'release-read');
      nextRead = undefined;
    }
  });
  process.send({ listening: true });
  await Promise.race([shutdown.promise, disconnected]);
  nextRead?.resolve(false);
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
} finally {
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { once } from 'node:events';
import { chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { readAliasAdmission } from './singleTargetAdmissionAuthority.mjs';
import { decodeAdmissionPin } from './singleTargetAdmissionGatewayCheck.mjs';
import { admissionReaderUid, assertIdentity, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

const { Client } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');
const [{ socketPath, connection, pin: encodedPin }] = await once(process, 'message');
assertIdentity(admissionReaderUid, gatewayUid);
const pin = decodeAdmissionPin(encodedPin);
const server = createServer(async socket => {
  socket.on('error', () => {});
  const reader = new Client(connection);
  let transition;
  try {
    await reader.connect();
    transition = (await readAliasAdmission(reader, pin))?.transition_id;
  } catch { /* An unavailable or inexact authority supplies no result. */ }
  finally {
    socket.end(transition);
    await reader.end().catch(() => {});
  }
});
server.maxConnections = 8;
const disconnected = once(process, 'disconnect');
try {
  server.listen(socketPath);
  await once(server, 'listening');
  chmodSync(socketPath, 0o660);
  const shutdown = once(process, 'message');
  process.send({ listening: true });
  await Promise.race([shutdown, disconnected]);
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
} finally {
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { assertIdentity, assertJournalProtected, gatewayUid, readSupervisorLaunch } from './singleTargetSupervisorIdentity.mjs';

assertIdentity(gatewayUid);
const { paths, grantHash } = readSupervisorLaunch(process.argv[2]);
assertJournalProtected(paths);
const listener = createServer((_, response) => response.writeHead(204).end());
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const shutdown = once(process, 'message').then(([action]) => assert.equal(action, 'shutdown'));
const disconnected = once(process, 'disconnect');
process.send({ origin: `http://127.0.0.1:${listener.address().port}`, grantHash });
try { await Promise.race([shutdown, disconnected]); }
finally {
  const closed = once(listener, 'close');
  listener.close();
  listener.closeAllConnections();
  await closed;
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { openCurrentCoordinatorAuthority } from './singleTargetCoordinatorCustody.mjs';
import { startReplacementGateway } from './singleTargetReplacementGateway.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const observerPublicKey = publicKey.export({ type: 'spki', format: 'pem' });
const disconnected = once(process, 'disconnect');
const launch = once(process, 'message');
process.send({ observerPublicKey });
const [input] = await Promise.race([launch, disconnected]);
let authority;
try {
  if (input?.action === 'launch') {
    const { grant, authorityContext, routeOptions, paths, port, holdReply, holdExitRecord } = input;
    authority = openCurrentCoordinatorAuthority(authorityContext);
    const observation = authority.exitObservationBytes(grant, observerPublicKey);
    let closed;
    let stopGateway;
    try {
      const gateway = await startReplacementGateway({ handoff: process.argv[2], onClose: stop => { stopGateway = stop; } }, {
        grant, authorityContext, routeOptions, paths, port, holdReply, configuration: grant.configuration,
      }, { authorityMode: 'durable-coordinator', observe: child => { closed = once(child, 'close'); } });
      const shutdown = once(process, 'message').then(([message]) => {
        requireReceipt(message?.action === 'shutdown', 'Unexpected observer command.');
      });
      if (holdReply) void gateway.forwarded.then(() => {
        if (process.connected) process.send({ indexForwarded: true }, () => {});
      });
      const { origin, status, reader, writer, pid } = gateway;
      if (process.connected) process.send({ origin, status, reader, writer, gatewayPid: pid }, () => {});
      await Promise.race([shutdown, disconnected, closed]);
    } finally {
      await stopGateway?.();
    }
    const [code, signal] = await closed;
    if (code === 0 && signal === null) {
      const signature = sign(null, observation, privateKey);
      if (holdExitRecord) {
        // The test parent kills this observer here. A disconnect alone also discards the volatile proof.
        if (process.connected) process.send({ exitRecordPending: true }, () => {});
        await disconnected;
      } else {
        authority.recordGatewayExit(grant, signature);
      }
    }
  }
} finally {
  authority?.close();
  if (process.connected) process.disconnect();
}

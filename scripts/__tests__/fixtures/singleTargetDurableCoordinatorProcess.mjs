/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { openCurrentCoordinatorAuthority } from './singleTargetCoordinatorCustody.mjs';
import { gatewayCustodyFiles, gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';
import { startReplacementGateway } from './singleTargetReplacementGateway.mjs';

const handoff = process.argv[2];
const [{ authorityContext, routeOptions, port, holdReply, holdDispatch, replayGrant, omitAuthorityContext,
  observerPublicKey, recoverObserved }] = await once(process, 'message');
const input = JSON.parse(readFileSync(handoff, 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
let authority;
let store;
let grant;
let gateway;

async function start() {
  try {
    authority = openCurrentCoordinatorAuthority(authorityContext);
    if (recoverObserved) authority.retireObserved();
  }
  catch { return { status: 'authority_unavailable' }; }
  const { generation, outstanding } = authority.status();
  if (outstanding) return { status: 'owner_outstanding', generation };
  const { scope } = authorityContext;
  let checkpoint;
  try {
    requireReceipt(gatewayRouteFingerprint(routeOptions) === scope.route &&
      gatewayCustodyJson(gatewayCustodyFiles(input.paths)) === gatewayCustodyJson(scope.files), 'The coordinator custody differs from enrollment.');
    store = openSingleTargetPublisherStore({ queuePath: input.paths.queuePath, witnessPath: input.paths.witnessPath, enrollments });
    checkpoint = store.inspectRegistryCustody(Buffer.from(input.wire, 'base64'));
  } catch { return { status: 'custody_unavailable', generation }; }
  grant = authority.reserve(checkpoint, observerPublicKey);
  // The transaction also checks ownership when two processes read an empty slot.
  if (!grant) return { status: 'owner_outstanding', generation: authority.status().generation };
  if (observerPublicKey !== undefined) return { status: 'reserved', generation: grant.configuration.generation, grant };
  const candidate = replayGrant ?? grant;
  gateway = await startReplacementGateway({ handoff, onClose() {} }, {
    configuration: candidate.configuration,
    grant: candidate, routeOptions, paths: input.paths, port, holdReply, holdDispatch,
    authorityContext: omitAuthorityContext ? undefined : authorityContext,
  }, {
    observe: child => authority.observeGateway(grant, child),
    authorityMode: 'durable-coordinator',
  });
  if (holdReply) void gateway.forwarded.then(() => {
    if (process.connected) process.send({ indexForwarded: true }, () => {});
  });
  if (holdDispatch) void gateway.dispatching.then(() => {
    if (process.connected) process.send({ dispatching: true }, () => {});
  });
  const { origin, reader, writer, status, pid } = gateway;
  return { origin, reader, writer, status, gatewayPid: pid, generation: grant.configuration.generation, grant };
}

try {
  const report = await start();
  const shutdown = Promise.withResolvers();
  process.on('message', message => {
    if (message.action === 'shutdown') shutdown.resolve();
    if (message.action === 'release-dispatch') gateway?.releaseDispatch();
  });
  const disconnected = once(process, 'disconnect');
  process.send(report);
  await Promise.race([shutdown.promise, disconnected]);
  if (gateway) {
    await gateway.stop();
    authority.retire(grant);
  }
} finally {
  store?.close();
  authority?.close();
  if (process.connected) process.disconnect();
}

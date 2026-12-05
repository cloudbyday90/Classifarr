/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { openSync, readFileSync } from 'node:fs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { singleTargetCoordinatorGrantSchema } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { checkGatewayAdmission } from './singleTargetAdmissionGatewayCheck.mjs';
import { openCurrentCoordinatorAuthority } from './singleTargetCoordinatorCustody.mjs';
import { startSingleTargetCredentialGateway } from './singleTargetCredentialGateway.mjs';
import { assessGatewayAdmission, gatewayCustodyFiles, gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';
import { createAliasBarrier } from './singleTargetAliasBarrier.mjs';
import { assertFreshnessProtected, assertIdentity, assertJournalProtected, assertReadOnlyCustody, gatewayUid,
  readSupervisorLaunch } from './singleTargetSupervisorIdentity.mjs';

const [{ configuration, grant, routeOptions, paths, port, holdReply, holdDispatch, authorityContext }] = await once(process, 'message');
const [handoff, authorityMode, launchPath] = process.argv.slice(2);
const readOnly = authorityMode === 'supervised-registry';
let freshness, authorizeForwarding, writeJobId, barrierMode, aliasBarrier;
let disconnectBeforeDispatch = false;
let disconnectAfterAcceptance = false;
if (readOnly) {
  assertIdentity(gatewayUid);
  const launch = readSupervisorLaunch(launchPath);
  assert.ok(gatewayCustodyJson(launch.grant) === gatewayCustodyJson(grant), 'The gateway received a different launch grant.');
  assertJournalProtected(launch.paths);
  assert.throws(() => openSync(launch.paths.journalPath, 'r'), { code: 'EACCES' });
  assertReadOnlyCustody(paths, authorityContext.paths);
  freshness = launch.registry.freshness;
  if (freshness) assertFreshnessProtected(freshness.path);
  if (launch.registry.admission) {
    const check = checkGatewayAdmission(launch.registry.admission);
    writeJobId = launch.registry.admission.pin.job.job_id;
    assert.match(writeJobId, /^[a-f0-9]{64}$/u, 'The admission requires an exact write job.');
    authorizeForwarding = check;
    barrierMode = launch.registry.aliasBarrier;
    if (barrierMode !== undefined) {
      assert.ok(['rotate-writer', 'pause-custody', 'hold-alias', 'overlap-alias', 'disconnect-client',
        'disconnect-after-acceptance'].includes(barrierMode), 'Unexpected alias barrier mode.');
      disconnectBeforeDispatch = barrierMode === 'disconnect-client';
      disconnectAfterAcceptance = barrierMode === 'disconnect-after-acceptance';
      aliasBarrier = createAliasBarrier(message => process.send(message, () => {}),
        { observeDisconnect: disconnectBeforeDispatch || disconnectAfterAcceptance });
      if (!disconnectAfterAcceptance) {
        authorizeForwarding = async (method, path, response) => await check() && active && await aliasBarrier.wait(method, path, response);
      }
    }
  }
}
const input = JSON.parse(readFileSync(handoff, 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
const wire = Buffer.from(input.wire, 'base64');
let store;
let authority;
let freshnessStore;
let gateway;
let active = true;
const pendingReply = Promise.withResolvers();
const pendingDispatch = Promise.withResolvers();
let reachedDispatch = false;

try {
  const admission = assessGatewayAdmission({ configuration, grant, route: gatewayRouteFingerprint(routeOptions), writeJobId,
    custodyFiles: () => gatewayCustodyFiles(paths),
    authorizes(candidate) {
      if (authorityMode === 'replacement-rehearsal') return candidate.schema === undefined && !authorityContext;
      if ((!readOnly && authorityMode !== 'durable-coordinator') || candidate.schema !== singleTargetCoordinatorGrantSchema ||
          !authorityContext) return false;
      authority ??= openCurrentCoordinatorAuthority(authorityContext, { readOnly });
      return authority.authorizes(candidate);
    },
    inspect() {
      store ??= openSingleTargetPublisherStore({ ...paths, enrollments, readOnly });
      const snapshot = store.inspectRegistryCustody(wire);
      if (freshness) {
        freshnessStore ??= openCustodyFreshness(freshness);
        freshnessStore.assertCurrent(snapshot);
      }
      return snapshot;
    },
  });
  const afterIndexPut = holdReply ? () => {
    if (process.connected) process.send({ indexForwarded: true }, () => {});
    return pendingReply.promise;
  } : undefined;
  const beforeManifestDispatch = holdDispatch ? path => {
    if (path !== holdDispatch || reachedDispatch) return;
    reachedDispatch = true;
    if (process.connected) process.send({ dispatching: true }, () => {});
    return pendingDispatch.promise;
  } : undefined;
  const afterAliasPut = disconnectAfterAcceptance ? ({ headers }, response, digest) => {
    assert.deepEqual(headers['docker-content-digest'], [digest]);
    assert.ok(!response.headersSent && !response.writableEnded && !response.destroyed, 'The client reply must still be pending.');
    return aliasBarrier.wait('PUT', 'manifests/latest', response);
  } : undefined;
  gateway = await startSingleTargetCredentialGateway({ ...routeOptions, port,
    afterIndexPut, beforeManifestDispatch, authorizeForwarding, afterAliasPut,
    onDisconnectedBeforeDispatch: disconnectBeforeDispatch ? aliasBarrier.reportSkipped : undefined,
    onDisconnectedBeforeReply: disconnectAfterAcceptance ? aliasBarrier.reportSkipped : undefined,
    admits: (method, path, dispatch) => active && admission.admits(method, path, dispatch) });
  const stopped = Promise.withResolvers();
  process.on('message', async message => {
    if (message.action === 'shutdown') stopped.resolve();
    if (message.action === 'release-dispatch') pendingDispatch.resolve();
    if (message.action === 'release-alias-barrier') {
      let replacementWriter;
      const aliasBarrierReleased = disconnectBeforeDispatch || disconnectAfterAcceptance
        ? await aliasBarrier.releaseAfterDisconnect()
        : aliasBarrier?.release(() => {
          if (barrierMode === 'rotate-writer') replacementWriter = gateway.rotateWriter();
        }) === true;
      process.send({ aliasBarrierReleased, replacementWriter }, () => {});
    }
  });
  const disconnected = once(process, 'disconnect');
  process.send({ origin: gateway.origin, writer: gateway.writer, reader: gateway.reader, status: admission.status });
  await Promise.race([stopped.promise, disconnected]);
} finally {
  active = false;
  aliasBarrier?.cancel();
  pendingDispatch.resolve();
  pendingReply.resolve(false);
  await gateway?.close();
  authority?.close();
  freshnessStore?.close();
  store?.close();
  if (process.connected) process.disconnect();
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { indexMediaType, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';
import { rehearseAcceptedAliasReplacement } from './singleTargetAcceptedAliasReplacement.mjs';
import { gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';
import { seedProtectedPublisherRegistry } from './seedProtectedPublisherRegistry.mjs';
import { prepareAdmissionGateway } from './singleTargetAdmissionGatewayRehearsal.mjs';
import { rehearseAdmissionPutRace } from './singleTargetAdmissionPutRace.mjs';
import { rehearseCustodyCommit } from './singleTargetCustodyCommitRehearsal.mjs';
import { prepareCustodyCompletion } from './singleTargetCustodyCompletionRehearsal.mjs';
import { custodyFreshnessProbes, prepareCustodyFreshnessRehearsal } from './singleTargetCustodyFreshnessRehearsal.mjs';
import { createCustodyRestoreRehearsal } from './singleTargetCustodyRestoreRehearsal.mjs';
import { rehearseCustodyRollback } from './singleTargetCustodyRollbackRehearsal.mjs';
import { coordinatorUid, gatewayUid, receive, runSupervisorActor, sealSupervisorLaunch, startSupervisorActor,
  supervisorDirectory, supervisorUid } from './singleTargetSupervisorIdentity.mjs';

const distribution = 'http://127.0.0.1:5000';
const actorTimeout = 35_000;
const stopAt = process.argv[2];
const aliasBarrierMode = {
  'admission-writer-rotation': 'rotate-writer',
  'admission-custody-pause': 'pause-custody',
  'admission-permit-withdrawal': 'hold-alias',
  'admission-overlapping-alias-puts': 'overlap-alias',
  'admission-client-disconnect': 'disconnect-client',
  'admission-post-acceptance-disconnect': 'disconnect-after-acceptance',
  'admission-unresolved-alias-replacement': 'disconnect-after-acceptance',
}[stopAt];
const replaceAcceptedAlias = stopAt === 'admission-unresolved-alias-replacement';
const verifyPermitIssuance = stopAt === 'admission-permit-issuance';
const exerciseAlias = Boolean(aliasBarrierMode) || stopAt === 'admission-put-race' || verifyPermitIssuance;

async function waitForRegistry() {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const result = await fetch(`${distribution}/v2/`, { redirect: 'error', signal: AbortSignal.timeout(350) });
      await result.body?.cancel();
      if (result.status === 401) return;
    } catch { /* Distribution is starting in its private namespace. */ }
    await delay(100);
  }
  assert.fail('The protected Distribution fixture did not become ready.');
}

async function openGateway(root, name, input, issued, { details, upstreamAuthorization, port, holdReply, freshness, admission, barrierMode }) {
  const launchPath = sealSupervisorLaunch(root, name, input, issued, { handoff: details.handoff, route: details.route,
    publisherPaths: details.paths, authorityContext: issued.authorityContext, port, holdReply, freshness, admission,
    aliasBarrier: barrierMode });
  const { child, exited } = startSupervisorActor('singleTargetSupervisorExitProcess.mjs', ['observe', launchPath], undefined, actorTimeout);
  const forwarded = Promise.withResolvers();
  const aliasBarrierReady = Promise.withResolvers();
  child.on('message', report => {
    if (report.indexForwarded === true) forwarded.resolve();
    if (report.aliasBarrierReady === true) aliasBarrierReady.resolve();
  });
  const gateway = await receive(child, { upstreamAuthorization });
  const aliasBarrier = barrierMode ? { mode: barrierMode, ready: aliasBarrierReady.promise, async release() {
    const reply = await receive(child, 'release-alias-barrier');
    assert.equal(reply.aliasBarrierReleased, true, 'The supervisor did not verify release of the alias barrier.');
    return reply;
  } } : undefined;
  return { gateway, forwarded: forwarded.promise, aliasBarrier, async stopAfterCommit() {
    assert.deepEqual(await receive(child, 'shutdown'), { committed: true });
    await assert.rejects(fetch(gateway.origin, { signal: AbortSignal.timeout(2000) }), error => error.cause?.code === 'ECONNREFUSED');
    assert.ok(child.kill('SIGKILL'));
    assert.deepEqual(await exited, [null, 'SIGKILL']);
  } };
}

test(`the separated credential gateway handles ${stopAt}`, { timeout: 34_000 }, async () => {
  assert.ok(exerciseAlias || ['before-insert', 'after-commit', 'admission-authority'].includes(stopAt));
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid(), 0);
  process.setgroups([]);
  const lines = createInterface({ input: process.stdin, terminal: false });
  const [launchInput] = await once(lines, 'line');
  lines.close();
  const { upstreamAuthorization, databasePassword } = JSON.parse(launchInput);
  assert.ok(/^Basic [A-Za-z0-9+/=]{20,100}$/u.test(upstreamAuthorization), 'The fixture registry login is unavailable.');
  await waitForRegistry();

  const root = mkdtempSync('/work/protected-exit-');
  chmodSync(root, 0o755);
  const privateDir = supervisorDirectory(root, 'supervisor-key', supervisorUid, supervisorUid, 0o700);
  const journalDir = supervisorDirectory(root, 'supervisor-journal', supervisorUid, coordinatorUid, 0o2750);
  const publisherDir = supervisorDirectory(root, 'publisher', coordinatorUid, gatewayUid, 0o2750);
  const stageDirectory = supervisorDirectory(root, 'stage', coordinatorUid, coordinatorUid, 0o755);
  const authorityDir = supervisorDirectory(root, 'authority', coordinatorUid, gatewayUid, 0o2750);
  const keyPath = join(privateDir, 'observer.pem');
  const journalPath = join(journalDir, 'original.sqlite');
  const nextJournal = join(journalDir, 'successor.sqlite');
  const successorJournal = { keyPath, journalPath: nextJournal };
  const replacementJournal = replaceAcceptedAlias ? join(journalDir, 'replacement.sqlite') : undefined;
  const journals = [journalPath, nextJournal];
  if (replacementJournal) journals.push(replacementJournal);
  const { publicKey } = await runSupervisorActor('singleTargetSupervisorExitProcess.mjs', ['provision'], supervisorUid,
    { keyPath, journals });
  const issuer = startSupervisorActor('singleTargetProtectedPublisherProcess.mjs', [], coordinatorUid, actorTimeout);
  const details = await receive(issuer.child, { origin: distribution, directory: publisherDir, stageDirectory });
  await seedProtectedPublisherRegistry({ layout: details.layout, origin: distribution, authorization: upstreamAuthorization });
  const publish = (action, gateway, observedDigest) => receive(issuer.child, { action, gateway, observedDigest });
  const paths = { queuePath: join(authorityDir, 'authority.sqlite'), witnessPath: join(authorityDir, 'witness.sqlite') };
  const { checkpoint, files, route, index } = details;
  const scope = { registry: checkpoint.registry, lineage: checkpoint.lineage, enrollment: checkpoint.config,
    route: gatewayRouteFingerprint(route), files, exitObserverKey: publicKey };
  const original = { paths, scope, checkpoint, journal: { keyPath, journalPath }, readOnlyGateway: true };
  const coordinate = command => runSupervisorActor('singleTargetSupervisorCoordinatorProcess.mjs', [], coordinatorUid, command);
  async function reserveReplacement(recovery) {
    const contenders = await Promise.all([coordinate(recovery), coordinate(recovery)]);
    const winners = contenders.filter(result => result.reserved);
    assert.equal(winners.length, 1);
    const [winner] = winners;
    assert.equal(winner.generation, recovery.grant.configuration.generation + 1);
    assert.deepEqual(winner.grant.checkpoint, recovery.checkpoint);
    return winner;
  }
  const issued = await coordinate({ ...original, initialize: true });
  const predecessor = await openGateway(root, 'original', original, issued, { details, upstreamAuthorization, holdReply: !exerciseAlias });
  assert.equal(predecessor.gateway.status, 'ready');
  assert.deepEqual(await publish('prepare', predecessor.gateway), { ready: true });
  const effect = publish('index', predecessor.gateway);
  if (exerciseAlias) {
    assert.equal((await effect).state, 'held');
    const reconciled = await publish('reconcile-index', predecessor.gateway);
    assert.deepEqual([reconciled.state, reconciled.receipt?.outcome], ['settled', 'reconciled_write']);
  } else {
    await Promise.race([predecessor.forwarded, effect.then(() => assert.fail('Distribution did not accept the index before exit.'))]);
  }
  await predecessor.stopAfterCommit();
  const held = await effect;
  if (!exerciseAlias) assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);

  const freshCheckpoint = await publish('inspect');
  assert.equal(freshCheckpoint.active, exerciseAlias ? null : 'held');
  const successorGrant = await reserveReplacement({ ...original, checkpoint: freshCheckpoint, grant: issued.grant, evidence: journalPath });
  const freshness = exerciseAlias ? null : await prepareCustodyFreshnessRehearsal({ snapshot: freshCheckpoint, handoff: details.handoff,
    promotionWire: details.promotionWire });
  const protectedAdmission = exerciseAlias || stopAt === 'admission-authority'
    ? await prepareAdmissionGateway({ root, details, checkpoint: freshCheckpoint, password: databasePassword,
      allowReadBarrier: stopAt === 'admission-put-race' }) : null;
  const port = Number(new URL(predecessor.gateway.origin).port);
  const successor = await openGateway(root, 'successor', { ...original, journal: successorJournal }, successorGrant,
    { details, upstreamAuthorization, port, freshness: freshness?.freshness, admission: protectedAdmission?.admission,
      barrierMode: aliasBarrierMode });
  assert.equal(successor.gateway.origin, predecessor.gateway.origin);
  assert.equal(successor.gateway.status, exerciseAlias ? 'ready' : 'target_held');
  const { exchange } = openLocalRegistryExchange(successor.gateway.origin, publisherFixtureRepository);
  const indexPath = `manifests/${index.tag}`;
  const bytes = Buffer.from(index.bytes, 'base64');
  assert.equal((await exchange(indexPath, 'GET', { Authorization: predecessor.gateway.writer })).status, 401);
  const probes = custodyFreshnessProbes({ exchange, indexPath, bytes, reader: successor.gateway.reader, writer: successor.gateway.writer });
  async function finish(lastGateway = successor) {
    await lastGateway.stopAfterCommit();
    issuer.child.send({ action: 'shutdown' });
    assert.deepEqual(await issuer.exited, [0, null]);
    process.stdout.write(`verified-protected-gateway ${stopAt} ${index.tag}\n`);
  }

  if (protectedAdmission) {
    let lastGateway = successor;
    try {
      if (replaceAcceptedAlias) {
        lastGateway = await rehearseAcceptedAliasReplacement({ authority: protectedAdmission, previous: successor, publish,
          async replace(checkpoint) {
            const recovery = { ...original, checkpoint, grant: successorGrant.grant,
              journal: successorJournal, evidence: successorJournal.journalPath };
            assert.deepEqual(await coordinate(recovery), { generation: successorGrant.generation, outstanding: true });
            await successor.stopAfterCommit();
            const replacementGrant = await reserveReplacement(recovery);
            return openGateway(root, 'replacement', { ...original, journal: { keyPath, journalPath: replacementJournal } },
              replacementGrant, { details, upstreamAuthorization, port, admission: protectedAdmission.admission });
          },
        });
      } else if (exerciseAlias) await rehearseAdmissionPutRace({ authority: protectedAdmission, gateway: successor.gateway, publish,
        aliasBarrier: successor.aliasBarrier, verifyPermitIssuance });
      else {
        await protectedAdmission.verify(probes);
        assert.deepEqual(await publish('inspect-held'), held);
        assert.deepEqual(await publish('inspect'), freshCheckpoint);
      }
    } finally { await protectedAdmission.close(); }
    await finish(lastGateway);
    return;
  }

  await rehearseCustodyRollback({ paths: details.paths, checkpoint: freshCheckpoint, exchange,
    reader: successor.gateway.reader, writer: successor.gateway.writer, indexPath, bytes });
  const restore = createCustodyRestoreRehearsal({ paths: details.paths, files });
  await restore.capture('before', freshCheckpoint.head);
  const pending = await freshness.arm();
  assert.deepEqual([pending.sequence, pending.phase, pending.head], [2, 'pending', freshCheckpoint.head]);
  const otherCheckpoint = await freshness.otherPendingCheckpoint();
  const completion = await prepareCustodyCompletion({ root, freshness: freshness.freshness, otherCheckpoint,
    otherPublicKey: publicKey, requests: details.completionRequests, promotionWire: details.promotionWire, files, stopAt });
  const beforeAdmission = stopAt === 'before-insert' ? await completion.inventory() : null;
  await probes.assertDenied();
  const committed = await rehearseCustodyCommit({ handoff: details.handoff, promotionWire: details.promotionWire,
    checkpoint: freshCheckpoint, held, freshness: freshness.freshness, pending });
  await completion.killObserver();
  assert.deepEqual(freshness.read(), pending);
  await restore.capture('current', committed.head);
  const heads = { before: freshCheckpoint.head, current: committed.head };
  await probes.assertDenied();
  let checkpointAfter = pending;
  if (stopAt === 'before-insert') {
    assert.ok(beforeAdmission.previousHead && !beforeAdmission.aliasQueued && beforeAdmission.receiptEmpty,
      'Expected a pending intent with the previous custody pair and an empty journal.');
    const afterAdmission = await completion.inventory();
    assert.ok(!afterAdmission.previousHead && afterAdmission.aliasQueued && afterAdmission.receiptEmpty,
      'Expected the queued alias and an advanced pair with an empty journal.');
    assert.ok(afterAdmission.checkpoint === beforeAdmission.checkpoint && afterAdmission.custody !== beforeAdmission.custody,
      'Only the observed custody state should change after admission.');
    await restore.withOlderPair(heads, async () => {
      assert.deepEqual(await completion.inventory(), beforeAdmission);
      await probes.assertDenied();
    });
    assert.deepEqual(await Promise.all([completion.recover(), completion.recover()]), [{ accepted: false }, { accepted: false }]);
    assert.deepEqual(await completion.inventory(), afterAdmission);
    await probes.assertDenied();
  } else {
    await completion.killController();
    assert.deepEqual(await completion.recoverWithWrongObserver(), { accepted: false });
    assert.deepEqual(await completion.recoverOtherCheckpoint(), { accepted: false });
    assert.deepEqual(freshness.read(otherCheckpoint), pending);
    assert.deepEqual(freshness.read(), pending);
    await restore.withOlderPair(heads, async () => {
      await probes.assertDenied();
      assert.deepEqual(await completion.recover(), { accepted: false });
      assert.deepEqual(freshness.read(), pending);
    });
    await probes.assertDenied();
    const recoveries = await completion.raceRecovery();
    checkpointAfter = { sequence: 2, phase: 'current', head: committed.head, intent: null };
    assert.deepEqual(recoveries.filter(result => result.phase === 'current'), [checkpointAfter]);
    assert.deepEqual(recoveries.filter(result => result.accepted === false), [{ accepted: false }]);
    assert.deepEqual(await completion.recover(), { accepted: false });
    const visible = await exchange(indexPath, 'GET', { Authorization: successor.gateway.reader, Accept: indexMediaType });
    assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
    await restore.withOlderPair(heads, probes.assertDenied);
    await probes.assertAvailable();
    await restore.verify(heads, probes);
    const retried = await exchange(indexPath, 'PUT', { Authorization: successor.gateway.writer,
      'Content-Type': indexMediaType, 'Content-Length': bytes.length }, bytes);
    assert.equal(retried.status, 503);
  }
  assert.deepEqual(await publish('verify-held', successor.gateway), { held, promotion: 'target_held' });
  await committed.assertRetained();
  assert.deepEqual(freshness.read(), checkpointAfter);
  await finish();
});

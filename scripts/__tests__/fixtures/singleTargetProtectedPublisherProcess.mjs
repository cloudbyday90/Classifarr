/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { chmodSync } from 'node:fs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';
import { prepareProtectedPublisher } from './protectedPublisherRehearsal.mjs';
import { startReferrerIdentity } from './singleTargetRegistryIdentity.mjs';
import { assertIdentity, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

const [{ directory, origin, stageDirectory }] = await once(process, 'message');
assertIdentity(coordinatorUid);
const fixture = await prepareProtectedPublisher({ directory, origin, stageDirectory });
const { paths, gatewayOptions, handoff, source, store, publisher } = fixture;
const inspect = () => store.inspectRegistryCustody(source.wire(5));
const resources = [];
let aliasClaim;

async function run({ action, gateway, observedDigest }) {
  switch (action) {
    case 'prepare': {
      for (const op of [0, 1]) assert.equal((await publisher(gateway).run(source.wire(op))).state, 'settled');
      return { ready: true };
    }
    case 'index': {
      const writer = await startReferrerIdentity(close => resources.push(close), handoff,
        { origin: gateway.origin, authorization: gateway.writer });
      return writer('index');
    }
    case 'reconcile-index': {
      const reader = await startReferrerIdentity(close => resources.push(close), handoff,
        { origin: gateway.origin, authorization: gateway.reader });
      return reader('recover');
    }
    case 'inspect': return inspect();
    case 'pause-custody':
    case 'unpause-custody': {
      const paused = action === 'pause-custody';
      assert.deepEqual(store.setPaused(paused), { paused });
      return inspect();
    }
    case 'read-alias-manifest': {
      const { digest, mediaType } = source.layout.root;
      const { bytes } = await source.staged.registry.manifest(digest);
      return { digest, mediaType, bytes: bytes.toString('base64') };
    }
    case 'claim-alias': {
      assert.equal(aliasClaim, undefined);
      const { id } = store.admit(source.wire(2));
      const { owner } = store.claim(id);
      assert.ok(owner && store.beginWrite(id, owner), 'The enrolled alias has no live write permit.');
      aliasClaim = { id, owner };
      return inspect();
    }
    case 'hold-alias': {
      assert.ok(aliasClaim);
      const { id, owner } = aliasClaim;
      const held = store.hold(id, owner);
      assert.deepEqual(held, { id, state: 'held', attempted: true, receipt: null });
      assert.deepEqual(store.admit(source.wire(2)), held);
      assert.deepEqual(store.claim(id), held);
      return inspect();
    }
    case 'verify-unresolved-alias': {
      assert.ok(aliasClaim);
      const { id, owner } = aliasClaim;
      const custody = inspect();
      assert.equal(custody.active, 'write_started');
      assert.deepEqual([custody.permit?.id, custody.permit?.owner], [id, owner]);
      assert.deepEqual(store.admit(source.wire(2)), { id, state: 'write_started', attempted: true, receipt: null });
      assert.deepEqual(inspect(), custody);
      return custody;
    }
    case 'settle-alias': {
      assert.ok(aliasClaim);
      return store.settle(aliasClaim.id, aliasClaim.owner, observedDigest);
    }
    case 'inspect-held':
    case 'verify-held': {
      const anonymous = await fetch(`${origin}/v2/`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      await anonymous.body?.cancel();
      assert.equal(anonymous.status, 401);
      const held = store.admit(source.wire(5));
      assert.throws(() => store.readReferrerReconciliation(held.id), /no durable drain acknowledgement/u);
      if (action === 'inspect-held') return held;
      return { held, promotion: (await publisher(gateway).run(source.wire(2))).reason };
    }
    default: throw new Error('Unexpected protected publisher fixture action.');
  }
}

try {
  for (const path of [paths.queuePath, paths.witnessPath]) chmodSync(path, 0o640);
  const messages = on(process, 'message', { close: ['disconnect'] });
  const { root, sourceProof, staged } = source.layout;
  const completionRequests = { paths, wire: source.wire(5).toString('base64'),
    enrollments: [{ publicKey: source.publicKey.export({ type: 'spki', format: 'pem' }), approvals: source.approvals }] };
  process.send({ handoff, route: gatewayOptions, paths, files: gatewayCustodyFiles(paths), checkpoint: inspect(),
    layout: { root, sourceProof, staged }, completionRequests,
    promotionWire: source.wire(2).toString('base64'),
    index: { tag: source.index.tag, bytes: source.index.bytes.toString('base64') } });
  for await (const [message] of messages) {
    if (message.action === 'shutdown') break;
    process.send(await run(message));
  }
} finally {
  try { await Promise.all(resources.map(close => close())); }
  finally {
    store.close();
    if (process.connected) process.disconnect();
  }
}

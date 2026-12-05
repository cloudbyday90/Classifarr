/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { indexMediaType, openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { openProtectedPublisherRehearsal } from './fixtures/protectedPublisherRehearsal.mjs';
import { createGatewayReplacementRehearsal } from './fixtures/singleTargetReplacementGateway.mjs';

async function indexProbe(gateway, source) {
  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  const reply = await exchange(`manifests/${source.index.tag}`, 'PUT', { Authorization: gateway.writer,
    'Content-Type': indexMediaType, 'Content-Length': source.index.bytes.length }, source.index.bytes);
  return reply.status;
}

async function readIndexStatus(gateway, source) {
  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  return (await exchange(`manifests/${source.index.tag}`, 'GET', { Authorization: gateway.reader })).status;
}

async function prepareReplacement(t, holdReply = false) {
  const fixture = await openProtectedPublisherRehearsal(t);
  const coordinator = createGatewayReplacementRehearsal(fixture);
  const predecessor = await coordinator.replace({ holdReply });
  assert.equal(predecessor.status, 'ready');
  const publisher = fixture.publisher(predecessor);
  for (const operation of [0, 1]) assert.equal((await publisher.run(fixture.source.wire(operation))).state, 'settled');
  return { fixture, coordinator, predecessor };
}

test('a replacement binds to current authority and reconciles verified custody before promotion', async t => {
  const { fixture, coordinator, predecessor } = await prepareReplacement(t);
  const { source, store, directory, paths, puts } = fixture;
  const stale = { queuePath: join(directory, 'prior-queue.sqlite'), witnessPath: join(directory, 'prior-witness.sqlite') };
  await copyFile(paths.queuePath, stale.queuePath);
  await copyFile(paths.witnessPath, stale.witnessPath);

  const retired = await fixture.connect(predecessor, predecessor.writer);
  const held = await retired('index');
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.ok(store.readReferrerReconciliation(held.id).claim, 'The original reply must be durable.');
  assert.equal(await puts(), 1);

  const staleAuthority = await coordinator.replace({ configuration: predecessor.configuration });
  assert.equal(staleAuthority.origin, predecessor.origin);
  assert.notEqual(staleAuthority.pid, predecessor.pid);
  assert.equal(staleAuthority.status, 'stale_authorization');
  assert.equal(await readIndexStatus(staleAuthority, source), 503);
  assert.equal(await indexProbe(staleAuthority, source), 503);

  for (const witnessPath of [paths.witnessPath, stale.witnessPath]) {
    const invalidCustody = await coordinator.replace({ paths: { queuePath: stale.queuePath, witnessPath } });
    assert.equal(invalidCustody.status, 'invalid_custody');
    assert.equal(await readIndexStatus(invalidCustody, source), 503);
    assert.equal(await indexProbe(invalidCustody, source), 503);
  }

  const readOnly = await coordinator.replace();
  assert.equal(readOnly.status, 'target_held');
  assert.equal(await indexProbe(readOnly, source), 503);
  const recovery = await fixture.connect(readOnly, readOnly.reader);
  assert.deepEqual(await recovery('read'), { mode: 'tag', bytes: source.index.bytes.toString('base64') });
  assert.equal((await recovery('recover')).receipt?.outcome, 'reconciled_write');
  assert.equal(await indexProbe(readOnly, source), 503, 'The read-only launch cannot enable itself.');
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);

  // Even byte-identical current copies would diverge once jobs advance the originals.
  await copyFile(paths.queuePath, stale.queuePath);
  await copyFile(paths.witnessPath, stale.witnessPath);
  const detachedCopy = await coordinator.replace({ paths: stale });
  assert.equal(detachedCopy.status, 'invalid_custody');
  assert.equal(await readIndexStatus(detachedCopy, source), 503);
  assert.equal(await indexProbe(detachedCopy, source), 503);

  const replacement = await coordinator.replace();
  assert.equal(replacement.status, 'ready');
  const witness = new DatabaseSync(paths.witnessPath);
  try {
    const { head } = witness.prepare('SELECT head FROM control WHERE id = 1').get();
    const update = witness.prepare('UPDATE control SET head = ? WHERE id = 1');
    update.run('synthetic-mismatch');
    try { assert.equal(await readIndexStatus(replacement, source), 503); }
    finally { update.run(head); }
  } finally { witness.close(); }
  assert.equal(await indexProbe(replacement, source), 503, 'A ready gateway still needs a live permit for the exact route.');
  assert.deepEqual(await retired('probe'), { status: 401 });
  assert.equal(await puts(), 1);
  const writer = await fixture.connect(replacement, replacement.writer);
  assert.equal((await writer('promote', { wire: source.wire(2).toString('base64') })).state, 'settled');
  assert.equal(await puts('latest'), 1);
});

test('replacing a gateway before it returns the registry reply preserves the unresolved slot', async t => {
  const { fixture, coordinator, predecessor } = await prepareReplacement(t, true);
  const { source, store, puts } = fixture;
  const original = await fixture.connect(predecessor, predecessor.writer);
  const effect = original('index');
  await Promise.race([predecessor.forwarded, effect.then(() => assert.fail('The forwarded reply was not held.'))]);
  assert.equal(store.inspectRegistryCustody(source.wire(5)).active, 'write_started');
  assert.equal(await indexProbe(predecessor, source), 503, 'The same active permit cannot forward a duplicate PUT.');
  assert.equal(store.inspectRegistryCustody(source.wire(5)).active, 'write_started');

  const replacing = coordinator.replace();
  await assert.rejects(coordinator.replace(), /already in progress/u);
  const during = await replacing;
  assert.ok(['target_held', 'invalid_custody'].includes(during.status));
  assert.equal(await indexProbe(during, source), 503);
  const held = await effect;
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.equal(await puts(), 1);

  const replacement = await coordinator.replace();
  assert.equal(replacement.origin, predecessor.origin);
  assert.notEqual(replacement.pid, predecessor.pid);
  assert.equal(replacement.status, 'target_held');
  const recovery = await fixture.connect(replacement, replacement.reader);
  assert.deepEqual(await recovery('read'), { mode: 'tag', bytes: source.index.bytes.toString('base64') });
  assert.deepEqual(await recovery('recover'), { outcome: 'no_durable_acknowledgement' });
  assert.equal(await indexProbe(replacement, source), 503);
  assert.deepEqual(store.admit(source.wire(5)), held);
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { digestBytes, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';

async function assertUnavailable(result) {
  const { status, headers } = await result;
  assert.equal(status, 503);
  assert.equal(headers['www-authenticate'], undefined);
}

function assertManifestAccepted({ status, headers }, digest) {
  assert.equal(status, 201);
  assert.deepEqual(headers['docker-content-digest'], [digest]);
}

export async function rehearseAdmissionPutRace({ authority, gateway, publish, aliasBarrier, verifyPermitIssuance,
  leaveAcceptedAliasUnresolved = false }) {
  const disconnectAfterAcceptance = aliasBarrier?.mode === 'disconnect-after-acceptance';
  if (leaveAcceptedAliasUnresolved) assert.ok(disconnectAfterAcceptance, 'An unresolved alias requires a verified lost reply.');
  await authority.commitAfterReplyLoss();
  await authority.project('initialize');
  await authority.project('apply');
  const { digest, mediaType, bytes: encoded } = await publish('read-alias-manifest');
  const bytes = Buffer.from(encoded, 'base64');
  assert.equal(digestBytes(bytes), digest);
  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  const put = (writer, signal) => exchange('manifests/latest', 'PUT', { Authorization: writer,
    'Content-Type': mediaType, 'Content-Length': bytes.length }, bytes, { signal });

  let writer = gateway.writer;
  if (verifyPermitIssuance) {
    const idle = await publish('inspect');
    assert.deepEqual([idle.paused, idle.active, idle.permit], [false, null, null]);
    await assertUnavailable(put(writer));
    assert.deepEqual(await publish('inspect'), idle);
  }
  const custody = await publish('claim-alias');
  assert.deepEqual([custody.paused, custody.active], [false, 'write_started']);
  assert.equal(custody.permit?.reference, 'latest');
  assert.equal(custody.permit.id, authority.admission.pin.job.job_id);
  let expectedCustody = custody;
  const overlappingPuts = aliasBarrier?.mode === 'overlap-alias';
  if (aliasBarrier) {
    const client = aliasBarrier.mode === 'disconnect-client' || disconnectAfterAcceptance ? new AbortController() : undefined;
    const pending = put(writer, client?.signal);
    await Promise.race([aliasBarrier.ready, pending.then(() => assert.fail('The PUT bypassed the alias barrier.'))]);
    if (aliasBarrier.mode === 'hold-alias') {
      const held = await publish('hold-alias');
      assert.notEqual(held.head, custody.head);
      assert.deepEqual(held, { ...custody, head: held.head, active: 'held', permit: null });
      await aliasBarrier.release();
      await assertUnavailable(pending);
      await assertUnavailable(put(writer));
      await authority.project('verify-current');
      assert.deepEqual(await publish('inspect'), held);
      return;
    }
    if (client) {
      client.abort();
      await assert.rejects(pending, { name: 'AbortError' });
      await aliasBarrier.release();
      await authority.project('verify-current');
      assert.deepEqual(await publish('inspect'), custody);
      if (leaveAcceptedAliasUnresolved) return { bytes, digest, mediaType, custody };
    } else if (overlappingPuts) {
      assertManifestAccepted(await put(writer), digest);
      // A successful release proves the first request was still held when the second completed.
      await aliasBarrier.release();
      await assertUnavailable(pending);
      await authority.project('verify-current');
    } else if (aliasBarrier.mode === 'rotate-writer') {
      const { replacementWriter } = await aliasBarrier.release();
      assert.ok(replacementWriter && replacementWriter !== writer, 'The writer credential did not change.');
      const rejected = await pending;
      assert.equal(rejected.status, 401);
      assert.deepEqual(rejected.headers['www-authenticate'], ['Bearer realm="classifarr-fixture"']);
      assert.equal((await put(writer)).status, 401);
      assert.deepEqual(await publish('inspect'), custody);
      await authority.project('verify-current');
      writer = replacementWriter;
    } else {
      assert.equal(aliasBarrier.mode, 'pause-custody');
      const paused = await publish('pause-custody');
      assert.notEqual(paused.head, custody.head);
      assert.deepEqual(paused, { ...custody, head: paused.head, paused: true });
      await aliasBarrier.release();
      await assertUnavailable(pending);
      assert.deepEqual(await publish('inspect'), paused);
      await authority.project('verify-current');

      expectedCustody = await publish('unpause-custody');
      assert.notEqual(expectedCustody.head, paused.head);
      assert.notEqual(expectedCustody.head, custody.head);
      assert.deepEqual(expectedCustody, { ...custody, head: expectedCustody.head });
    }
  } else if (!verifyPermitIssuance) {
    const rejected = await authority.changeDuringRead(() => put(writer), () => authority.project('conflict'));
    assert.equal(rejected.status, 503);
    assert.deepEqual(await publish('inspect'), custody);
    await authority.project('verify-conflict');
    await authority.project('restore');
    await authority.project('apply');
  }

  if (!overlappingPuts && !disconnectAfterAcceptance) assertManifestAccepted(await put(writer), digest);
  const visible = await exchange('manifests/latest', 'GET', { Authorization: gateway.reader, Accept: mediaType });
  assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
  if (!overlappingPuts) await assertUnavailable(put(writer));
  assert.deepEqual(await publish('inspect'), expectedCustody);
  const settled = await publish('settle-alias', undefined, digestBytes(visible.bytes));
  assert.equal(settled.state, 'settled');
  assert.equal(settled.receipt.observedDigest, digest);
}

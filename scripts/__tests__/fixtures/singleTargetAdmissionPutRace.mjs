/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { digestBytes, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';

export async function rehearseAdmissionPutRace({ authority, gateway, publish, writerRotation }) {
  await authority.commitAfterReplyLoss();
  await authority.project('initialize');
  await authority.project('apply');
  const { digest, mediaType, bytes: encoded, custody } = await publish('claim-alias');
  const bytes = Buffer.from(encoded, 'base64');
  assert.equal(digestBytes(bytes), digest);
  assert.equal(custody.active, 'write_started');
  assert.equal(custody.permit?.reference, 'latest');
  assert.equal(custody.permit.id, authority.admission.pin.job.job_id);
  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  const put = writer => exchange('manifests/latest', 'PUT', { Authorization: writer,
    'Content-Type': mediaType, 'Content-Length': bytes.length }, bytes);

  let writer = gateway.writer;
  if (writerRotation) {
    const pending = put(writer);
    await Promise.race([writerRotation.ready, pending.then(() => assert.fail('The PUT bypassed the credential rotation barrier.'))]);
    const replacement = await writerRotation.rotateAndResume();
    assert.ok(replacement !== writer, 'The writer credential did not change.');
    const rejected = await pending;
    assert.equal(rejected.status, 401);
    assert.deepEqual(rejected.headers['www-authenticate'], ['Bearer realm="classifarr-fixture"']);
    assert.equal((await put(writer)).status, 401);
    assert.deepEqual(await publish('inspect'), custody);
    await authority.project('verify-current');
    writer = replacement;
  } else {
    const rejected = await authority.changeDuringRead(() => put(writer), () => authority.project('conflict'));
    assert.equal(rejected.status, 503);
    assert.deepEqual(await publish('inspect'), custody);
    await authority.project('verify-conflict');
    await authority.project('restore');
    await authority.project('apply');
  }

  const accepted = await put(writer);
  assert.equal(accepted.status, 201);
  assert.deepEqual(accepted.headers['docker-content-digest'], [digest]);
  const visible = await exchange('manifests/latest', 'GET', { Authorization: gateway.reader, Accept: mediaType });
  assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
  assert.equal((await put(writer)).status, 503);
  assert.deepEqual(await publish('inspect'), custody);
  const settled = await publish('settle-alias', undefined, digestBytes(visible.bytes));
  assert.equal(settled.state, 'settled');
  assert.equal(settled.receipt.observedDigest, digest);
}

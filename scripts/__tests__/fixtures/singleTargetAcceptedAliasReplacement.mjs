/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';
import { rehearseAdmissionPutRace } from './singleTargetAdmissionPutRace.mjs';

export async function rehearseAcceptedAliasReplacement({ authority, previous, publish, replace }) {
  const { bytes, digest, mediaType, custody } = await rehearseAdmissionPutRace({ authority, gateway: previous.gateway,
    publish, aliasBarrier: previous.aliasBarrier, leaveAcceptedAliasUnresolved: true });
  assert.deepEqual(await publish('verify-unresolved-alias'), custody);

  const successor = await replace(custody);
  const { gateway } = successor;
  assert.equal(gateway.origin, previous.gateway.origin);
  assert.equal(gateway.status, 'target_held');
  assert.ok(gateway.writer !== previous.gateway.writer, 'The successor reused the retired writer credential.');

  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  const put = writer => exchange('manifests/latest', 'PUT', { Authorization: writer,
    'Content-Type': mediaType, 'Content-Length': bytes.length }, bytes);
  const retired = await put(previous.gateway.writer);
  assert.equal(retired.status, 401);
  assert.deepEqual(retired.headers['www-authenticate'], ['Bearer realm="classifarr-fixture"']);
  const replay = await put(gateway.writer);
  assert.equal(replay.status, 503);
  assert.equal(replay.headers['www-authenticate'], undefined);

  const visible = await exchange('manifests/latest', 'GET', { Authorization: gateway.reader, Accept: mediaType });
  assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
  assert.deepEqual(visible.headers['docker-content-digest'], [digest]);
  await authority.project('verify-current');
  assert.deepEqual(await publish('verify-unresolved-alias'), custody);
  return successor;
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { digestBytes, indexMediaType, manifestMediaType } from '../lib/localStagingRegistry.mjs';
import { buildReferrersIndex, includesExactReferrer, readOciPublisherReferrers, referrersTag } from '../lib/ociPublisherReferrers.mjs';

const subject = digestBytes('image');
const proof = { digest: digestBytes('proof'), mediaType: manifestMediaType, size: 20,
  artifactType: 'application/vnd.classifarr.fixture-signature.v1+json' };
const header = { 'content-type': [indexMediaType] };
const empty = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: indexMediaType, manifests: [] }));

test('an empty native discovery response is authoritative', async () => {
  const routes = [];
  const result = await readOciPublisherReferrers(async path => {
    routes.push(path);
    return { status: 200, headers: header, bytes: empty };
  }, subject);
  assert.deepEqual(result, { mode: 'native', bytes: empty });
  assert.deepEqual(routes, [`referrers/${subject}`]);
  assert.equal(includesExactReferrer(result.bytes, proof), false);
});

test('only a native 404 selects the compatibility tag and the response needs its exact digest', async () => {
  const routes = [];
  const bytes = buildReferrersIndex(null, proof);
  const exchange = async path => {
    routes.push(path);
    return path.startsWith('referrers/')
      ? { status: 404 }
      : { status: 200, headers: { ...header, 'docker-content-digest': [digestBytes(bytes)] }, bytes };
  };
  assert.deepEqual(await readOciPublisherReferrers(exchange, subject), { mode: 'tag', bytes });
  assert.deepEqual(routes, [`referrers/${subject}`, `manifests/${referrersTag(subject)}`]);
  await assert.rejects(readOciPublisherReferrers(async path => path.startsWith('referrers/')
    ? { status: 404 }
    : { status: 200, headers: { ...header, 'docker-content-digest': [subject] }, bytes }, subject), /tag digest/u);
});

test('failed, filtered, or partial native discovery stops at the native endpoint', async () => {
  const cases = [
    { status: 403, headers: header, bytes: empty },
    { status: 500, headers: header, bytes: empty },
    { status: 200, headers: { ...header, link: ['<next>; rel="next"'] }, bytes: empty },
    { status: 200, headers: { ...header, 'oci-filters-applied': ['artifactType'] }, bytes: empty },
  ];
  for (const result of cases) {
    const routes = [];
    await assert.rejects(readOciPublisherReferrers(async path => {
      routes.push(path);
      return result;
    }, subject), /complete OCI referrers/u);
    assert.deepEqual(routes, [`referrers/${subject}`]);
  }
});

test('index extension preserves unrelated descriptors and rejects conflicting or duplicate proof entries', () => {
  const sibling = { ...proof, digest: digestBytes('another proof'), annotations: { 'example.owner': 'other' } };
  const before = buildReferrersIndex(null, sibling);
  const extended = buildReferrersIndex(before, proof);
  assert.deepEqual(JSON.parse(extended).manifests, [sibling, proof]);
  assert.equal(buildReferrersIndex(extended, proof), extended);
  const conflicting = buildReferrersIndex(null, { ...proof, size: proof.size + 1 });
  assert.equal(includesExactReferrer(conflicting, proof), false);
  assert.throws(() => buildReferrersIndex(conflicting, proof), /descriptor differs/u);
  assert.equal(includesExactReferrer(buildReferrersIndex(null, { ...proof, urls: ['https://example.test/proof'] }), proof), false);
  const duplicate = Buffer.from(JSON.stringify({ ...JSON.parse(extended), manifests: [proof, proof] }));
  assert.throws(() => includesExactReferrer(duplicate, proof), /index is inexact/u);
});

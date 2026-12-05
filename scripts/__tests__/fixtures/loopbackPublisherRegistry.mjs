/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isV2Digest } from '../../lib/classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { digestBytes, indexMediaType, manifestMediaType, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { readOciPublisherReferrers, referrersTag } from '../../lib/ociPublisherReferrers.mjs';

export const publisherFixtureRepository = 'fixture/publisher';

export function createLoopbackPublisherRegistry({ name, origin, version, imageDigest, proofDigest, referrerIndexDigest, authorization }) {
  requireReceipt(typeof version === 'string' && /^v[0-9][a-z0-9.-]{0,126}$/u.exec(version)?.[0] === version &&
    isV2Digest(imageDigest) && isV2Digest(proofDigest) && imageDigest !== proofDigest, 'Expected pinned OCI references.');
  const { exchange: request } = openLocalRegistryExchange(origin, publisherFixtureRepository);
  const exchange = (path, method, headers = {}, bytes) =>
    request(path, method, authorization ? { ...headers, Authorization: authorization } : headers, bytes);
  const manifests = new Map([
    [version, { mediaType: indexMediaType, digest: imageDigest }],
    ['latest', { mediaType: indexMediaType, digest: imageDigest }],
    [proofDigest, { mediaType: manifestMediaType, digest: proofDigest }],
  ]);
  if (referrerIndexDigest !== undefined) {
    requireReceipt(isV2Digest(referrerIndexDigest), 'Expected a pinned referrers index digest.');
    manifests.set(referrersTag(imageDigest), { mediaType: indexMediaType, digest: referrerIndexDigest });
  }
  const options = reference => {
    const expected = manifests.get(reference);
    requireReceipt(expected, 'Unexpected single-target registry reference.');
    return expected;
  };
  return {
    name,
    referrers(subject) {
      requireReceipt(subject === imageDigest, 'Unexpected discovery subject.');
      return readOciPublisherReferrers(exchange, subject);
    },
    async read(reference) {
      const { mediaType } = options(reference);
      const result = await exchange(`manifests/${reference}`, 'GET', { Accept: mediaType });
      if (result.status === 404) return null;
      const digest = digestBytes(result.bytes);
      requireReceipt(result.status === 200 && result.headers['content-type']?.length === 1 &&
        result.headers['content-type'][0] === mediaType && result.headers['docker-content-digest']?.length === 1 &&
        result.headers['docker-content-digest'][0] === digest && (!isV2Digest(reference) || reference === digest),
      'Single-target registry readback was inexact.');
      return result.bytes;
    },
    async put(reference, { bytes, mediaType }) {
      const expected = options(reference);
      requireReceipt(expected.mediaType === mediaType && Buffer.isBuffer(bytes) && bytes.length > 0 &&
        bytes.length <= 1024 * 1024 && digestBytes(bytes) === expected.digest, 'Single-target OCI write was not enrolled.');
      const reply = await exchange(`manifests/${reference}`, 'PUT', {
        'Content-Type': mediaType, 'Content-Length': bytes.length,
      }, bytes);
      requireReceipt(reply.status === 201 && reply.headers['docker-content-digest']?.length === 1 &&
        reply.headers['docker-content-digest'][0] === expected.digest, 'Distribution did not confirm the exact manifest write.');
    },
  };
}

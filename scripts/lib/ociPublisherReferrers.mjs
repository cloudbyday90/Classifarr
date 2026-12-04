/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalV2, hasV2Fields, isV2Digest } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { decodeCopyJson, digestBytes, indexMediaType, manifestMediaType } from './localStagingRegistry.mjs';

export function referrersTag(subject) {
  requireReceipt(isV2Digest(subject), 'Expected an exact referrer subject digest.');
  return subject.replace(':', '-');
}

function validDescriptor(descriptor) {
  return descriptor && isV2Digest(descriptor.digest) && [indexMediaType, manifestMediaType].includes(descriptor.mediaType) &&
    Number.isSafeInteger(descriptor.size) && descriptor.size > 0 &&
    (descriptor.annotations === undefined || (descriptor.annotations && typeof descriptor.annotations === 'object' &&
      !Array.isArray(descriptor.annotations) && Object.values(descriptor.annotations).every(value => typeof value === 'string')));
}

function readIndex(bytes) {
  requireReceipt(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1024 * 1024,
    'OCI referrers index is unavailable or too large.');
  const index = decodeCopyJson(bytes);
  requireReceipt(index?.schemaVersion === 2 && index.mediaType === indexMediaType && Array.isArray(index.manifests) &&
    index.manifests.length <= 32 && index.manifests.every(validDescriptor) &&
    new Set(index.manifests.map(({ digest }) => digest)).size === index.manifests.length, 'OCI referrers index is inexact.');
  return index;
}

function matchesProof(descriptor, proof) {
  return hasV2Fields(descriptor, Object.keys(proof)) && descriptor.digest === proof.digest && descriptor.mediaType === proof.mediaType &&
    descriptor.size === proof.size && descriptor.artifactType === proof.artifactType &&
    canonicalV2(descriptor.annotations ?? {}) === canonicalV2(proof.annotations ?? {});
}

export function includesExactReferrer(bytes, proof) {
  requireReceipt(validDescriptor(proof), 'Expected an enrolled referrer descriptor.');
  return bytes !== null && readIndex(bytes).manifests.some(descriptor => matchesProof(descriptor, proof));
}

export function buildReferrersIndex(prior, proof) {
  requireReceipt(validDescriptor(proof), 'Expected an enrolled referrer descriptor.');
  const index = prior === null ? { schemaVersion: 2, mediaType: indexMediaType, manifests: [] } : readIndex(prior);
  const existing = index.manifests.find(descriptor => descriptor.digest === proof.digest);
  if (existing) {
    requireReceipt(matchesProof(existing, proof), 'Existing referrer descriptor differs.');
    return prior;
  }
  requireReceipt(index.manifests.length < 32, 'OCI referrers index has reached the fixture bound.');
  return Buffer.from(JSON.stringify({ ...index, manifests: [...index.manifests, proof] }));
}

export async function readOciPublisherReferrers(exchange, subject) {
  const tag = referrersTag(subject);
  const headers = { Accept: indexMediaType };
  const native = await exchange(`referrers/${subject}`, 'GET', headers);
  const mode = native.status === 404 ? 'tag' : 'native';
  const result = mode === 'native' ? native : await exchange(`manifests/${tag}`, 'GET', headers);
  if (mode === 'tag' && result.status === 404) return { mode, bytes: null };
  requireReceipt(result.status === 200 && result.headers['content-type']?.length === 1 &&
    result.headers['content-type'][0] === indexMediaType && result.headers.link === undefined &&
    result.headers['oci-filters-applied'] === undefined, 'An exact complete OCI referrers response is required.');
  if (mode === 'tag') {
    requireReceipt(result.headers['docker-content-digest']?.length === 1 &&
      result.headers['docker-content-digest'][0] === digestBytes(result.bytes), 'OCI referrers tag digest differs.');
  }
  readIndex(result.bytes);
  return { mode, bytes: result.bytes };
}

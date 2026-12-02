/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { request } from 'node:https';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { PUBLISHED_IMAGE_REPOSITORIES } from './publishedDigestConsumerSmoke.mjs';
import { createReleaseAliasDispatchJournal } from './releaseAliasDispatchJournal.mjs';

const indexTypes = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
];
const maxIndexBytes = 4 * 1024 * 1024;
const maxResponseBytes = 16 * 1024;
const invalid = 'Invalid local alias manifest transport configuration.';

function verifyIndex(manifest, digest) {
  requireReceipt(Buffer.isBuffer(manifest) && manifest.length > 0 && manifest.length <= maxIndexBytes,
    'Invalid release alias index bytes.');
  const bytes = Buffer.from(manifest);
  requireReceipt(`sha256:${createHash('sha256').update(bytes).digest('hex')}` === digest,
    'Release alias index digest does not match the claim.');
  let index;
  try { index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch {
    throw new Error('Invalid release alias index bytes.');
  }
  requireReceipt(index?.schemaVersion === 2 && indexTypes.includes(index.mediaType) && Array.isArray(index.manifests),
    'Invalid release alias index type.');
  return { bytes, mediaType: index.mediaType };
}

async function acknowledgement(response) {
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    requireReceipt(size <= maxResponseBytes, 'Alias manifest response is too large.');
  }
  requireReceipt(response.complete, 'Alias manifest response is incomplete.');
  const digests = response.headersDistinct['docker-content-digest'];
  return { status: response.statusCode, digest: digests?.length === 1 ? digests[0] : null };
}

function putManifest(target, { ca, token, timeoutMs }, { bytes, mediaType }) {
  return new Promise((resolve, reject) => {
    // Use a private connection instead of the global agent. HTTPS does not follow redirects.
    const send = request(target, {
      method: 'PUT', agent: false, ca, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      signal: AbortSignal.timeout(timeoutMs), maxHeaderSize: maxResponseBytes,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': mediaType, 'Content-Length': bytes.length },
    }, response => { acknowledgement(response).then(resolve, reject); });
    // Keep every field under the byte limit so a late duplicate cannot go unseen.
    send.maxHeadersCount = 0;
    send.once('upgrade', (_, socket) => {
      socket.destroy();
      reject(new Error('Unexpected alias manifest protocol upgrade.'));
    });
    send.once('error', reject);
    send.end(bytes);
  });
}

/** Local qualification only. Configuration and the enrolled store belong to a trusted caller. */
export function createLocalReleaseAliasManifestTransport({ repository, origin, token, ca, timeoutMs = 4000 }) {
  const base = typeof origin === 'string' ? URL.parse(origin) : null;
  requireReceipt(PUBLISHED_IMAGE_REPOSITORIES.includes(repository)
    && base?.protocol === 'https:' && base.hostname === '127.0.0.1' && base.port && base.origin === origin
    && typeof token === 'string' && token.length <= 8192 && /^[a-zA-Z0-9._~+/-]+=*$/u.exec(token)?.[0] === token
    && typeof ca === 'string' && ca.length > 0 && ca.length <= maxResponseBytes
    && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 10_000, invalid);
  const name = repository.slice(repository.indexOf('/') + 1);
  const target = new URL(`/v2/${name}/manifests/latest`, base);

  return async function dispatch({ binding, ownerId, store, clock, manifest }) {
    const journal = createReleaseAliasDispatchJournal({ binding, ownerId, store, clock });
    const digest = binding.requested.index;
    const index = verifyIndex(manifest, digest);
    await journal.dispatch(repository, descriptor => {
      requireReceipt(descriptor.repository === repository && descriptor.tag === 'latest' && descriptor.digest === digest,
        'Alias manifest does not match the dispatch reservation.');
      return putManifest(target, { ca, token, timeoutMs }, index);
    });
  };
}

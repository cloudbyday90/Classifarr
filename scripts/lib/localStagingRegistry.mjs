/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export const indexMediaType = 'application/vnd.oci.image.index.v1+json';
export const manifestMediaType = 'application/vnd.oci.image.manifest.v1+json';
export const versionTag = 'v0.0.0-copy-fixture';
export const candidateTag = 'copy-fixture-candidate';
const maxBytes = 1024 * 1024;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const isDigest = value => typeof value === 'string' && value.length === 71 && digestPattern.test(value);
export const digestBytes = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export function verifyCopyDescriptor(descriptor, bytes, mediaType) {
  requireReceipt(isDigest(descriptor?.digest) && Number.isSafeInteger(descriptor.size)
    && descriptor.size > 0 && descriptor.size <= maxBytes && typeof descriptor.mediaType === 'string'
    && Buffer.isBuffer(bytes) && bytes.length === descriptor.size && digestBytes(bytes) === descriptor.digest
    && (mediaType === undefined || descriptor.mediaType === mediaType), 'OCI descriptor did not match the returned bytes.');
}

export function decodeCopyJson(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('The local registry returned invalid OCI JSON.'); }
}

async function readResponse(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    requireReceipt(size <= maxBytes, 'The local registry response is too large.');
    chunks.push(chunk);
  }
  requireReceipt(response.complete, 'The local registry response was incomplete.');
  return { status: response.statusCode, headers: response.headersDistinct, bytes: Buffer.concat(chunks) };
}

/** Shared transport for the closed set of loopback OCI fixture repositories. */
export function openLocalRegistryExchange(origin, repository) {
  const base = typeof origin === 'string' ? URL.parse(origin) : null;
  requireReceipt(base?.protocol === 'http:' && base.hostname === '127.0.0.1' && base.port && base.origin === origin
    && ['fixture/staging', 'fixture/public', 'fixture/publisher'].includes(repository), 'Expected a local staging-copy fixture.');
  const name = `${base.host}/${repository}`;

  function exchange(path, method, headers = {}, bytes, { signal } = {}) {
    requireReceipt(typeof path === 'string' && /^(?:manifests|blobs|referrers)\/[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/u.exec(path)?.[0] === path &&
      (method === 'GET' || (method === 'PUT' && path.startsWith('manifests/'))), 'Unexpected local OCI request.');
    return new Promise((resolve, reject) => {
      const deadline = AbortSignal.timeout(4000);
      const req = request(new URL(`/v2/${repository}/${path}`, base), {
        method, headers, agent: false, signal: signal ? AbortSignal.any([signal, deadline]) : deadline, maxHeaderSize: 8192,
      }, response => { readResponse(response).then(resolve, reject); });
      req.maxHeadersCount = 0;
      req.once('upgrade', (_, socket) => { socket.destroy(); reject(new Error('Unexpected registry upgrade.')); });
      req.once('error', error => {
        if (error.code === 'ABORT_ERR' && signal?.aborted && error.cause === signal.reason) {
          reject(new DOMException('The local registry request was aborted.', 'AbortError'));
        } else reject(new Error('The local registry request failed.'));
      });
      req.end(bytes);
    });
  }
  return { name, exchange };
}

/** Local rehearsal only. Paths and methods are constrained by the caller-facing methods. */
export function createLocalStagingRegistry(origin, repository) {
  requireReceipt(['fixture/staging', 'fixture/public'].includes(repository), 'Expected a local staging-copy repository.');
  const { name, exchange } = openLocalRegistryExchange(origin, repository);

  async function readManifest(reference) {
    const result = await exchange(`manifests/${reference}`, 'GET', { Accept: `${indexMediaType}, ${manifestMediaType}` });
    if (result.status === 404 && !isDigest(reference)) return null;
    const digest = digestBytes(result.bytes);
    requireReceipt(result.status === 200 && result.headers['docker-content-digest']?.length === 1
      && result.headers['docker-content-digest'][0] === digest
      && (!isDigest(reference) || digest === reference), 'OCI manifest is unavailable or inexact.');
    return { bytes: result.bytes, digest };
  }

  return {
    name,
    manifest(reference) {
      requireReceipt(isDigest(reference) || [versionTag, candidateTag].includes(reference), 'Unexpected manifest reference.');
      return readManifest(reference);
    },
    async blob(descriptor) {
      requireReceipt(isDigest(descriptor?.digest), 'Invalid OCI blob descriptor.');
      const result = await exchange(`blobs/${descriptor.digest}`, 'GET');
      requireReceipt(result.status === 200, 'OCI blob is unavailable.');
      verifyCopyDescriptor(descriptor, result.bytes);
      return result.bytes;
    },
    async referrers(digest) {
      requireReceipt(isDigest(digest), 'Invalid OCI referrer subject.');
      // Distribution 3.1.2 uses the OCI 1.1 referrers-tag compatibility scheme.
      const result = await readManifest(digest.replace(':', '-'));
      if (result === null) return [];
      const index = decodeCopyJson(result.bytes);
      requireReceipt(index?.schemaVersion === 2 && index.mediaType === indexMediaType && Array.isArray(index.manifests)
        && index.manifests.length <= 8, 'Invalid local referrer inventory.');
      return index.manifests;
    },
    async publishVersion(descriptor, bytes) {
      requireReceipt(repository === 'fixture/public', 'Only the destination fixture may publish a version.');
      verifyCopyDescriptor(descriptor, bytes, indexMediaType);
      const result = await exchange(`manifests/${versionTag}`, 'PUT',
        { 'Content-Type': indexMediaType, 'Content-Length': bytes.length }, bytes);
      requireReceipt(result.status === 201 && result.headers['docker-content-digest']?.length === 1
        && result.headers['docker-content-digest'][0] === descriptor.digest, 'The synthetic version write was not confirmed.');
    },
  };
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const maxResponseBytes = 64 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const githubReceiptApiOrigin = 'https://api.github.com';

async function readBoundedJson(body) {
  const chunks = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.byteLength;
    requireReceipt(length <= maxResponseBytes, 'Receipt inventory response exceeded its byte bound.');
    chunks.push(chunk);
  }
  try { return JSON.parse(decoder.decode(Buffer.concat(chunks, length))); }
  catch { throw new Error('Receipt inventory response was not exact UTF-8 JSON.'); }
}

function requestDirect(get, url, signal, headers) {
  return new Promise((resolve, reject) => {
    const request = get(url, { agent: false, signal, headers }, resolve);
    request.once('error', reject);
  });
}

function createReader({ get, origin, totalMs, requestMs, headers }) {
  const deadline = AbortSignal.timeout(totalMs);
  return async route => {
    const url = new URL(route, origin);
    requireReceipt(url.origin === origin && !url.username && !url.password && !url.hash,
      'Receipt inventory address is outside the disposable provider.');
    let response;
    try {
      response = await requestDirect(get, url, AbortSignal.any([deadline, AbortSignal.timeout(requestMs)]), headers);
    } catch { throw new Error('Receipt inventory request was unavailable.'); }
    const type = response.headers['content-type'];
    if (response.statusCode !== 200 || !/^application\/json(?:\s*;|$)/iu.test(type ?? '')) {
      response.destroy();
      throw new Error('Receipt inventory endpoint did not return a JSON success.');
    }
    return { body: await readBoundedJson(response), link: response.headers.link ?? null };
  };
}

const readHeaders = { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' };

/** Transport for the credential-free disposable provider only. */
export function createGitHubReceiptLoopbackReader(origin) {
  const endpoint = typeof origin === 'string' ? URL.parse(origin) : null;
  requireReceipt(endpoint && endpoint.origin === origin && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && endpoint.port,
    'Expected the exact disposable loopback origin.');
  return createReader({ get: httpGet, origin, totalMs: 15000, requestMs: 2500, headers: readHeaders });
}

/** Anonymous GET transport on the fixed public API. No proxy or redirects. */
export function createGitHubReceiptPublicReader() {
  return createReader({ get: httpsGet, origin: githubReceiptApiOrigin, totalMs: 45000, requestMs: 6000,
    headers: { ...readHeaders, 'User-Agent': 'Classifarr-archived-receipt-observer', 'X-GitHub-Api-Version': '2026-03-10' } });
}

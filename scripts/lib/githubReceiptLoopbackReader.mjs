/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { get } from 'node:http';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const maxResponseBytes = 64 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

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

function requestDirect(url, signal) {
  return new Promise((resolve, reject) => {
    const request = get(url, { agent: false, signal, headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' } }, resolve);
    request.once('error', reject);
  });
}

/** Transport for the credential-free disposable provider only. */
export function createGitHubReceiptLoopbackReader(origin) {
  const endpoint = typeof origin === 'string' ? URL.parse(origin) : null;
  requireReceipt(endpoint && endpoint.origin === origin && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && endpoint.port,
    'Expected the exact disposable loopback origin.');
  const deadline = AbortSignal.timeout(15000);
  return async route => {
    const url = new URL(route, origin);
    requireReceipt(url.origin === origin && !url.username && !url.password && !url.hash,
      'Receipt inventory address is outside the disposable provider.');
    let response;
    try {
      response = await requestDirect(url, AbortSignal.any([deadline, AbortSignal.timeout(2500)]));
    } catch { throw new Error('Receipt inventory request was unavailable.'); }
    const type = response.headers['content-type'];
    if (response.statusCode !== 200 || !/^application\/json(?:\s*;|$)/iu.test(type ?? '')) {
      response.destroy();
      throw new Error('Receipt inventory endpoint did not return a JSON success.');
    }
    return { body: await readBoundedJson(response), link: response.headers.link ?? null };
  };
}

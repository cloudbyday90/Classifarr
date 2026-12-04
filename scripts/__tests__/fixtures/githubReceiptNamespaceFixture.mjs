/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { receiptPhases } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { encodeQualificationMessage, qualificationReceiptTag } from '../../lib/githubReceiptQualificationTags.mjs';
import { signedCustodyFixture } from './releaseReceiptCustodySynthetic.mjs';

const repository = 'fixture-owner/receipt-inventory';
const repositoryId = 93016;
const targetCommit = 'a'.repeat(40);
const namespace = 'classifarr-receipt-qualification-20261204-ac1a5500d19e';
const base = `/repos/${repository}`;
export const fixtureTagsPath = `${base}/tags`;
export const fixturePrefixPath = `${base}/git/matching-refs/tags/${namespace}-`;
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function annotate({ tag, envelope }) {
  const message = encodeQualificationMessage(envelope);
  const raw = `object ${targetCommit}\ntype commit\ntag ${tag}\ntagger Fixture <fixture@example.test> 1796385600 +0000\n\n${message}`;
  const sha = createHash('sha1').update(`tag ${Buffer.byteLength(raw)}\0`).update(raw).digest('hex');
  return { tag, sha, message, object: { type: 'commit', sha: targetCommit } };
}

function makeInventory(counts, replaceEnvelope) {
  const receipts = counts.map((count, index) => ({ count,
    ...signedCustodyFixture('v1', { releaseId: String(9007199254740992n + BigInt(index)) }) }));
  const entries = receipts.flatMap(receipt => [receipt.intent, receipt.started, receipt.result].slice(0, receipt.count)
    .map((original, index) => {
      const phase = receiptPhases[index];
      const envelope = replaceEnvelope(original, phase);
      const tag = qualificationReceiptTag(namespace, receipt.operationId, phase);
      const object = annotate({ tag, envelope });
      return { tag, object, envelope: original, slot: { operationId: receipt.operationId, phase, sha: object.sha,
        envelopeHash: digest(envelope) } };
    }));
  const manifest = Buffer.from(JSON.stringify({ schema: 'classifarr.provider-receipt-inventory.v1', repository,
    repositoryId, targetCommit, namespace, slots: entries.map(entry => entry.slot) }));
  return { entries, manifest, expectedDigest: digest(manifest), trust: receipts.map(receipt => receipt.trust.v1) };
}

const toRef = (tag, sha) => ({ ref: `refs/tags/${tag}`, object: { type: 'tag', sha } });

export async function serveGitHubReceiptInventory(t, { counts = [3, 3, 2], edit = state => state.reply,
  replaceEnvelope = bytes => bytes } = {}) {
  const { entries, manifest, expectedDigest, trust } = makeInventory(counts, replaceEnvelope);
  const refs = new Map(entries.map(entry => [entry.tag, entry.object.sha]));
  const objects = new Map(entries.map(entry => [entry.object.sha, entry.object]));
  const calls = [];
  let origin;

  function pageResponse(url) {
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('per_page'));
    const names = [...refs.keys()].sort();
    const last = Math.max(1, Math.ceil(names.length / size));
    const links = new Map();
    if (page > 1 && page <= last) links.set('prev', page - 1);
    if (page < last) { links.set('next', page + 1); links.set('last', last); }
    const link = [...links].map(([rel, number]) =>
      `<${origin}/repositories/${repositoryId}/tags?per_page=${size}&page=${number}>; rel="${rel}"`).join(', ');
    const body = names.slice((page - 1) * size, page * size).map(name => ({ name, commit: { sha: targetCommit } }));
    return { body, headers: link ? { Link: link } : {} };
  }

  function replyFor(url) {
    if (url.pathname === base) return { body: { id: repositoryId, full_name: repository, private: false } };
    if (url.pathname === fixtureTagsPath) return pageResponse(url);
    if (url.pathname === fixturePrefixPath) return { body: [...refs].map(([tag, sha]) => toRef(tag, sha)) };
    const exact = `${base}/git/ref/tags/`;
    if (url.pathname.startsWith(exact)) {
      const tag = url.pathname.slice(exact.length);
      if (refs.has(tag)) return { body: toRef(tag, refs.get(tag)) };
    }
    const annotated = `${base}/git/tags/`;
    if (url.pathname.startsWith(annotated)) {
      const tag = objects.get(url.pathname.slice(annotated.length));
      if (tag) return { body: tag };
    }
    return { status: 404, body: {} };
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    calls.push({ method: request.method, path: url.pathname, page: url.searchParams.get('page'), authorization: request.headers.authorization });
    const reply = request.method === 'GET' ? edit({ url, refs, reply: replyFor(url), calls, origin }) : { status: 405, body: {} };
    response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
    response.end(reply.raw ?? JSON.stringify(reply.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { inputs: { origin, manifest, expectedDigest, trust }, calls, records: entries.map(({ slot, envelope }) =>
    ({ operationId: slot.operationId, phase: slot.phase, envelope })) };
}

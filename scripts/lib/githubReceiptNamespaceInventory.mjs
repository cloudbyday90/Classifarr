/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { verifyReleaseReceiptSequence } from './classifarrReleaseReceiptSequence.mjs';
import { receiptPhases, releaseReceiptOperationId, requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { receiptInventoryLimit, verifyReceiptTagPages } from './githubReceiptInventoryPages.mjs';
import { createGitHubReceiptLoopbackReader, createGitHubReceiptPublicReader, githubReceiptApiOrigin } from './githubReceiptHttpReader.mjs';
import { isGitObjectId, isQualificationNamespace, qualificationReceiptTag, qualificationReferenceSha, readQualificationTagObject,
  requirePublicQualificationRepository, requireQualificationRepository } from './githubReceiptQualificationTags.mjs';

const manifestSchema = 'classifarr.provider-receipt-inventory.v1';
const summarySchema = 'classifarr.provider-receipt-inventory-summary.v1';
const maxManifestBytes = 16 * 1024;
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function readManifest(manifest, expectedDigest) {
  requireReceipt(Buffer.isBuffer(manifest) && manifest.length > 0 && manifest.length <= maxManifestBytes,
    'Receipt inventory manifest exceeded its byte bound.');
  const pinned = Buffer.from(manifest);
  requireReceipt(digest(pinned) === expectedDigest, 'Receipt inventory manifest differs from its independent seal.');
  let parsed;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pinned)); }
  catch { throw new Error('Invalid receipt inventory manifest.'); }
  requireReceipt(parsed?.schema === manifestSchema && isQualificationNamespace(parsed.namespace) &&
    Array.isArray(parsed.slots) && parsed.slots.length <= receiptInventoryLimit, 'Invalid receipt inventory manifest.');
  requireQualificationRepository(parsed);
  const tags = new Map();
  const objects = new Set();
  for (const slot of parsed.slots) {
    const { operationId, phase, sha, envelopeHash } = slot ?? {};
    const tag = qualificationReceiptTag(parsed.namespace, operationId, phase);
    requireReceipt(!tags.has(tag) && !objects.has(sha) && isGitObjectId(sha) && typeof envelopeHash === 'string' &&
      /^sha256:[a-f0-9]{64}$/u.exec(envelopeHash)?.[0] === envelopeHash, 'Invalid or duplicate receipt inventory slot.');
    tags.set(tag, { operationId, phase, sha, envelopeHash });
    objects.add(sha);
  }
  return { repository: parsed.repository, repositoryId: parsed.repositoryId, targetCommit: parsed.targetCommit,
    namespace: parsed.namespace, tags };
}

function trustByOperation(trust) {
  requireReceipt(Array.isArray(trust) && trust.length <= receiptInventoryLimit, 'Expected a bounded receipt trust inventory.');
  const operations = new Map();
  for (const expected of trust) {
    const id = releaseReceiptOperationId(expected.expectedBinding);
    requireReceipt(!operations.has(id), 'Receipt inventory trust must be unique by operation.');
    operations.set(id, { ...expected, expectedBinding: structuredClone(expected.expectedBinding) });
  }
  return operations;
}

async function readNamespaceRefs(read, prefixRoute, tags) {
  const { body, link } = await read(prefixRoute);
  requireReceipt(link === null && Array.isArray(body) && body.length === tags.size,
    'Receipt namespace ref inventory differs from the sealed set.');
  const seen = new Set();
  for (const ref of body) {
    const tag = typeof ref?.ref === 'string' ? ref.ref.slice('refs/tags/'.length) : null;
    const approved = tags.get(tag);
    requireReceipt(approved && !seen.has(tag) && qualificationReferenceSha(ref, tag) === approved.sha,
      'Unknown, repeated, or changed ref in the receipt namespace.');
    seen.add(tag);
  }
}

function verifyExportedSequences(records, trust) {
  const groups = new Map();
  for (const record of records) {
    if (!groups.has(record.operationId)) groups.set(record.operationId, []);
    groups.get(record.operationId).push(record);
  }
  let unresolvedCount = 0;
  for (const [operationId, group] of groups) {
    group.sort((a, b) => receiptPhases.indexOf(a.phase) - receiptPhases.indexOf(b.phase));
    requireReceipt(group.every((record, index) => record.phase === receiptPhases[index]), 'Expected a complete receipt phase prefix.');
    const { disposition } = verifyReleaseReceiptSequence(group.map(record => record.envelope), trust.get(operationId));
    if (disposition === 'unknown' || disposition === 'intent_only') unresolvedCount++;
  }
  return { operationCount: groups.size, unresolvedCount };
}

async function exportNamespace({ origin, manifest, expectedDigest, trust, requireArchive }, createRead) {
  const subject = readManifest(manifest, expectedDigest);
  const trusted = trustByOperation(trust);
  requireReceipt([...subject.tags.values()].every(slot => trusted.has(slot.operationId)),
    'Receipt inventory has a slot without independent trust.');
  const read = createRead(origin);
  const { repository, repositoryId, targetCommit, tags, namespace } = subject;
  const base = `/repos/${repository}`;
  const prefixRoute = `${base}/git/matching-refs/tags/${namespace}-`;
  async function requireRepository() {
    const { body, link } = await read(base);
    requireReceipt(link === null, 'Unexpected continuation on the receipt repository identity.');
    requirePublicQualificationRepository(body, repository, repositoryId);
    requireReceipt(!requireArchive || body.archived === true, 'Receipt repository is not verified as archived.');
  }

  await requireRepository();
  await readNamespaceRefs(read, prefixRoute, tags);
  await verifyReceiptTagPages({ read, origin, repository, repositoryId, targetCommit, tags });

  const records = [];
  for (const [tag, { operationId, phase, sha, envelopeHash }] of tags) {
    const ref = await read(`${base}/git/ref/tags/${tag}`);
    requireReceipt(ref.link === null && qualificationReferenceSha(ref.body, tag) === sha, 'Exact receipt ref changed during export.');
    const object = await read(`${base}/git/tags/${sha}`);
    requireReceipt(object.link === null, 'Unexpected continuation on the annotated receipt object.');
    const envelope = readQualificationTagObject(object.body, { sha, tag, targetCommit });
    requireReceipt(digest(envelope) === envelopeHash, 'Receipt bytes differ from the sealed inventory.');
    records.push({ operationId, phase, envelope });
  }
  const counts = verifyExportedSequences(records, trusted);
  await readNamespaceRefs(read, prefixRoute, tags);
  await requireRepository();
  return { records, summary: { schema: summarySchema, status: 'complete', receiptCount: records.length, ...counts } };
}

/** Disposable export. Receipt bytes stay in the caller's private assessment boundary. */
export async function exportGitHubReceiptNamespace({ origin, manifest, expectedDigest, trust, requireArchive = false }) {
  return exportNamespace({ origin, manifest, expectedDigest, trust, requireArchive }, createGitHubReceiptLoopbackReader);
}

/** Hosted export is anonymous and requires archive on both identity reads. */
export async function exportArchivedGitHubReceiptNamespace({ manifest, expectedDigest, trust }) {
  return exportNamespace({ origin: githubReceiptApiOrigin, manifest, expectedDigest, trust, requireArchive: true },
    createGitHubReceiptPublicReader);
}

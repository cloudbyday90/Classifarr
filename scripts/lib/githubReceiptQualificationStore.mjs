/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { receiptPhases, releaseReceiptMaxEnvelopeBytes, requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const messagePrefix = 'classifarr-release-receipt-v1:';
const maxEncodedBytes = Math.ceil(releaseReceiptMaxEnvelopeBytes * 4 / 3);

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function isObjectId(value) {
  return matches(value, /^[a-f0-9]{40}$/u);
}

export function qualificationReceiptTag(namespace, operationId, phase) {
  requireReceipt(matches(namespace, /^classifarr-receipt-qualification-[0-9]{8}-[a-f0-9]{12}$/u)
    && matches(operationId, /^sha256:[a-f0-9]{64}$/u) && receiptPhases.includes(phase),
  'Invalid receipt qualification slot.');
  return `${namespace}-${operationId.slice('sha256:'.length)}-${phase}`;
}

function requireEnvelope(bytes) {
  requireReceipt(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= releaseReceiptMaxEnvelopeBytes,
    'Invalid qualification receipt bytes.');
}

function decodeMessage(message) {
  requireReceipt(typeof message === 'string' && message.startsWith(messagePrefix)
    && message.length <= messagePrefix.length + maxEncodedBytes, 'Invalid qualification tag message.');
  const encoded = message.slice(messagePrefix.length);
  const bytes = Buffer.from(encoded, 'base64url');
  requireEnvelope(bytes);
  requireReceipt(bytes.toString('base64url') === encoded, 'Noncanonical qualification tag message.');
  return bytes;
}

/** Synchronous GET/POST transport and public, disposable namespace only. */
export function createGitHubReceiptQualificationStore({ repository, repositoryId, namespace, targetCommit, slots, request }) {
  requireReceipt(matches(repository, /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/iu)
    && Number.isSafeInteger(repositoryId) && repositoryId > 0 && isObjectId(targetCommit),
  'Invalid receipt qualification repository.');
  requireReceipt(typeof request === 'function', 'Receipt qualification transport is required.');
  requireReceipt(Array.isArray(slots) && slots.length > 0 && slots.length <= 4
    && slots.every(slot => Array.isArray(slot) && slot.length === 2), 'Expected up to four qualification slots.');
  const approvedTags = new Set(slots.map(([id, phase]) => qualificationReceiptTag(namespace, id, phase)));
  requireReceipt(approvedTags.size === slots.length, 'Duplicate receipt qualification slots.');
  const base = `/repos/${repository}`;
  const git = `${base}/git`;
  const name = (id, phase) => {
    const tag = qualificationReceiptTag(namespace, id, phase);
    requireReceipt(approvedTags.has(tag), 'Receipt slot is outside the approved qualification.');
    return tag;
  };

  function checkRepository() {
    const { status, body } = request('GET', base);
    requireReceipt(status === 200 && body?.id === repositoryId && body.full_name === repository
      && body.private === false, 'Receipt qualification repository differs or is unavailable.');
  }

  function referenceSha(ref, tag) {
    requireReceipt(ref?.ref === `refs/tags/${tag}` && ref.object?.type === 'tag'
      && isObjectId(ref.object.sha), 'Invalid qualification ref.');
    return ref.object.sha;
  }

  function loadRef(tag) {
    const { status, body } = request('GET', `${git}/matching-refs/tags/${tag}`);
    requireReceipt(status === 200 && Array.isArray(body) && body.length <= 1,
      'Qualification ref read is inconclusive.');
    return body.length === 0 ? null : referenceSha(body[0], tag);
  }

  return {
    read(id, phase) {
      const tag = name(id, phase);
      checkRepository();
      const sha = loadRef(tag);
      if (sha === null) return null;
      const { status, body } = request('GET', `${git}/tags/${sha}`);
      requireReceipt(status === 200 && body?.sha === sha && body.tag === tag
        && body.object?.type === 'commit' && body.object.sha === targetCommit,
      'Qualification tag object differs or is unavailable.');
      return decodeMessage(body.message);
    },
    create(id, phase, bytes) {
      const tag = name(id, phase);
      requireEnvelope(bytes);
      checkRepository();
      const message = messagePrefix + bytes.toString('base64url');
      const stored = request('POST', `${git}/tags`, { tag, message, object: targetCommit, type: 'commit',
        tagger: { name: 'Classifarr synthetic receipt', email: 'classifarr-fixture@users.noreply.github.com',
          date: new Date().toISOString() } });
      requireReceipt(stored.status === 201 && isObjectId(stored.body?.sha) && stored.body.tag === tag
        && stored.body.message === message && stored.body.object?.type === 'commit'
        && stored.body.object.sha === targetCommit, 'Qualification tag object was not confirmed.');
      const sha = stored.body.sha;
      const created = request('POST', `${git}/refs`, { ref: `refs/tags/${tag}`, sha });
      if (created.status === 201) {
        requireReceipt(referenceSha(created.body, tag) === sha, 'Qualification ref acknowledgement differs.');
        return true;
      }
      if ([409, 422].includes(created.status) && loadRef(tag) !== null) return false;
      throw new Error('Qualification ref creation is inconclusive.');
    },
  };
}

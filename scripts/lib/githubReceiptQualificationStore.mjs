/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { encodeQualificationMessage, isGitObjectId, qualificationReceiptTag, qualificationReferenceSha,
  readQualificationTagObject, requirePublicQualificationRepository, requireQualificationRepository } from './githubReceiptQualificationTags.mjs';

export { qualificationReceiptTag } from './githubReceiptQualificationTags.mjs';

/** Synchronous GET/POST transport and public, disposable namespace only. */
export function createGitHubReceiptQualificationStore({ repository, repositoryId, namespace, targetCommit, slots, request }) {
  requireQualificationRepository({ repository, repositoryId, targetCommit });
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
    requireReceipt(status === 200, 'Receipt qualification repository differs or is unavailable.');
    requirePublicQualificationRepository(body, repository, repositoryId);
  }

  function loadRef(tag) {
    const { status, body } = request('GET', `${git}/matching-refs/tags/${tag}`);
    requireReceipt(status === 200 && Array.isArray(body) && body.length <= 1,
      'Qualification ref read is inconclusive.');
    return body.length === 0 ? null : qualificationReferenceSha(body[0], tag);
  }

  return {
    read(id, phase) {
      const tag = name(id, phase);
      checkRepository();
      const sha = loadRef(tag);
      if (sha === null) return null;
      const { status, body } = request('GET', `${git}/tags/${sha}`);
      requireReceipt(status === 200, 'Qualification tag object differs or is unavailable.');
      return readQualificationTagObject(body, { sha, tag, targetCommit });
    },
    create(id, phase, bytes) {
      const tag = name(id, phase);
      const message = encodeQualificationMessage(bytes);
      checkRepository();
      const stored = request('POST', `${git}/tags`, { tag, message, object: targetCommit, type: 'commit',
        tagger: { name: 'Classifarr synthetic receipt', email: 'classifarr-fixture@users.noreply.github.com',
          date: new Date().toISOString() } });
      requireReceipt(stored.status === 201 && isGitObjectId(stored.body?.sha) && stored.body.tag === tag
        && stored.body.message === message && stored.body.object?.type === 'commit'
        && stored.body.object.sha === targetCommit, 'Qualification tag object was not confirmed.');
      const sha = stored.body.sha;
      const created = request('POST', `${git}/refs`, { ref: `refs/tags/${tag}`, sha });
      if (created.status === 201) {
        requireReceipt(qualificationReferenceSha(created.body, tag) === sha, 'Qualification ref acknowledgement differs.');
        return true;
      }
      if ([409, 422].includes(created.status) && loadRef(tag) !== null) return false;
      throw new Error('Qualification ref creation is inconclusive.');
    },
  };
}

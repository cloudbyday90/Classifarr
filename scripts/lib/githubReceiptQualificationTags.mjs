/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { receiptPhases, releaseReceiptMaxEnvelopeBytes, requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const messagePrefix = 'classifarr-release-receipt-v1:';
const maxEncodedBytes = Math.ceil(releaseReceiptMaxEnvelopeBytes * 4 / 3);
const matches = (value, pattern) => typeof value === 'string' && pattern.exec(value)?.[0] === value;

export const isGitObjectId = value => matches(value, /^[a-f0-9]{40}$/u);
export const isQualificationNamespace = value => matches(value, /^classifarr-receipt-qualification-[0-9]{8}-[a-f0-9]{12}$/u);

export function requireQualificationRepository({ repository, repositoryId, targetCommit }) {
  requireReceipt(matches(repository, /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/iu) &&
    Number.isSafeInteger(repositoryId) && repositoryId > 0 && isGitObjectId(targetCommit),
  'Invalid receipt qualification repository.');
}

export function requirePublicQualificationRepository(body, repository, repositoryId) {
  requireReceipt(body?.id === repositoryId && body.full_name === repository && body.private === false,
    'Receipt qualification repository differs or is unavailable.');
}

export function qualificationReceiptTag(namespace, operationId, phase) {
  requireReceipt(isQualificationNamespace(namespace) && matches(operationId, /^sha256:[a-f0-9]{64}$/u) && receiptPhases.includes(phase),
    'Invalid receipt qualification slot.');
  return `${namespace}-${operationId.slice('sha256:'.length)}-${phase}`;
}

export function qualificationReferenceSha(ref, tag) {
  requireReceipt(ref?.ref === `refs/tags/${tag}` && ref.object?.type === 'tag' && isGitObjectId(ref.object.sha),
    'Invalid qualification ref.');
  return ref.object.sha;
}

function requireEnvelope(bytes) {
  requireReceipt(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= releaseReceiptMaxEnvelopeBytes,
    'Invalid qualification receipt bytes.');
}

export function encodeQualificationMessage(bytes) {
  requireEnvelope(bytes);
  return messagePrefix + bytes.toString('base64url');
}

export function readQualificationTagObject(body, { sha, tag, targetCommit }) {
  requireReceipt(body?.sha === sha && body.tag === tag && body.object?.type === 'commit' && body.object.sha === targetCommit,
    'Qualification tag object differs or is unavailable.');
  const message = body.message;
  requireReceipt(typeof message === 'string' && message.startsWith(messagePrefix) &&
    message.length <= messagePrefix.length + maxEncodedBytes, 'Invalid qualification tag message.');
  const encoded = message.slice(messagePrefix.length);
  const bytes = Buffer.from(encoded, 'base64url');
  requireEnvelope(bytes);
  requireReceipt(bytes.toString('base64url') === encoded, 'Noncanonical qualification tag message.');
  return bytes;
}

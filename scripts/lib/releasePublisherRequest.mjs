/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash, KeyObject, sign, verify } from 'node:crypto';
import { decodeReceiptEnvelope } from './classifarrReleaseReceiptV2.mjs';
import { canonicalV2, hasV2Fields, isV2Digest, validateV2Binding } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export const publisherRequestSchema = 'classifarr.release-publisher-request.v1';
export const publisherOperations = Object.freeze(['publish_version_tag', 'publish_attestation', 'promote_alias']);
const publisherRequestBytes = payload => Buffer.from(`${publisherRequestSchema}\0${canonicalV2(payload)}`);
export const publisherHash = value => createHash('sha256').update(value).digest('hex');
const hashFields = value => publisherHash(canonicalV2(value));

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function validateRequest(payload) {
  requireReceipt(hasV2Fields(payload, ['schema', 'publisher', 'operation', 'destinations', 'build', 'releaseId', 'previousLatest']) &&
    payload.schema === publisherRequestSchema && publisherOperations.includes(payload.operation) &&
    hasV2Fields(payload.destinations, ['hub', 'ghcr']) &&
    hasV2Fields(payload.build, ['workflow', 'workflowRevision', 'sourceRevision', 'runId', 'runAttempt', 'tagObject',
      'versionTag', 'stagingRepository', 'requested', 'attestationDigest']), 'Invalid publisher request.');
  const { build, destinations, operation, releaseId, previousLatest } = payload;
  requireReceipt(matches(build.workflow, /^\.github\/workflows\/[a-z0-9_-]+\.ya?ml$/u) && build.workflow.length <= 120 &&
    [build.workflowRevision, build.sourceRevision, build.tagObject].every(value => matches(value, /^[a-f0-9]{40}$/u)) &&
    [build.runId, build.runAttempt].every(value => matches(value, /^[1-9][0-9]{0,29}$/u)) &&
    matches(build.versionTag, /^v[0-9][a-z0-9.-]{0,126}$/u) && isV2Digest(build.attestationDigest) &&
    (operation === 'promote_alias'
      ? releaseId !== null && hasV2Fields(previousLatest, ['hub', 'ghcr']) &&
        Object.values(previousLatest).every(value => value === null || isV2Digest(value))
      : releaseId === null && previousLatest === null), 'Invalid publisher build or release binding.');
  requireReceipt(typeof build.stagingRepository === 'string' && build.stagingRepository.length <= 255 &&
    matches(build.stagingRepository, /^[a-z0-9.-]+\.test\/[a-z0-9]+(?:[._/-][a-z0-9]+)*$/u),
  'A synthetic staging repository is required.');
  for (const target of Object.values(destinations)) {
    requireReceipt(hasV2Fields(target, ['authority', 'repository']) &&
      typeof target.authority === 'string' && target.authority.endsWith('.test'), 'A synthetic registry is required.');
    validateV2Binding({
      publisher: payload.publisher,
      operation: operation === 'promote_alias' ? operation : 'publish_version_tag',
      purpose: 'local_publisher',
      releaseId: releaseId === null ? build.tagObject : releaseId,
      target: { ...target, tag: operation === 'promote_alias' ? 'latest' : build.versionTag },
      sourceRevision: build.sourceRevision,
      requested: build.requested,
    });
  }
}

function identify(payload) {
  const { destinations, publisher, operation, build, releaseId } = payload;
  const target = hashFields(destinations);
  const subject = hashFields({ publisher, target, build });
  const identity = operation === 'promote_alias' ? releaseId : build.versionTag;
  return { target, subject, id: hashFields({ target, operation, identity }), operation };
}

export function encodePublisherRequest(payload, privateKey) {
  validateRequest(payload);
  requireReceipt(privateKey instanceof KeyObject && privateKey.type === 'private' && privateKey.asymmetricKeyType === 'ed25519',
    'An Ed25519 publisher signing key is required.');
  const signature = sign(null, publisherRequestBytes(payload), privateKey).toString('base64url');
  return Buffer.from(canonicalV2({ payload, signature }));
}

/** Trust pins are supplied independently of each signed, canonical request. */
export function createPublisherRequestVerifier(enrollments) {
  requireReceipt(Array.isArray(enrollments) && enrollments.length > 0 && enrollments.length <= 20,
    'Invalid publisher enrollment inventory.');
  const pins = new Map();
  const repositories = new Set();
  const destinations = new Set();
  const keys = new Set();
  for (const { publicKey, requests } of enrollments) {
    requireReceipt(publicKey instanceof KeyObject && publicKey.type === 'public' &&
      publicKey.asymmetricKeyType === 'ed25519' && Array.isArray(requests) && requests.length > 0 &&
      requests.length <= 100, 'Invalid publisher enrollment.');
    const keyId = publisherHash(publicKey.export({ type: 'spki', format: 'der' }));
    const first = requests[0];
    validateRequest(first);
    const publisher = canonicalV2(first.publisher);
    const pair = canonicalV2(first.destinations);
    requireReceipt(!repositories.has(publisher) && !keys.has(keyId), 'Publisher enrollment is duplicated.');
    repositories.add(publisher);
    keys.add(keyId);
    for (const target of Object.values(first.destinations)) {
      const name = canonicalV2(target);
      requireReceipt(!destinations.has(name), 'Publisher destinations overlap.');
      destinations.add(name);
    }
    for (const payload of requests) {
      validateRequest(payload);
      const pin = canonicalV2(payload);
      requireReceipt(canonicalV2(payload.publisher) === publisher && canonicalV2(payload.destinations) === pair &&
        !pins.has(pin), 'Publisher request is outside its enrollment or is duplicated.');
      pins.set(pin, { publicKey, keyId, approved: pin });
    }
  }
  return {
    fingerprint: hashFields([...pins.entries()].map(([pin, { keyId }]) => [pin, keyId]).sort()),
    verify(raw) {
      const envelope = decodeReceiptEnvelope(raw);
      requireReceipt(hasV2Fields(envelope, ['payload', 'signature']) &&
        matches(envelope.signature, /^[A-Za-z0-9_-]{86}$/u), 'Invalid publisher envelope.');
      validateRequest(envelope.payload);
      requireReceipt(raw.equals(Buffer.from(canonicalV2(envelope))), 'Noncanonical publisher envelope.');
      const trust = pins.get(canonicalV2(envelope.payload));
      const signature = Buffer.from(envelope.signature, 'base64url');
      requireReceipt(trust && signature.toString('base64url') === envelope.signature &&
        verify(null, publisherRequestBytes(envelope.payload), trust.publicKey, signature), 'Untrusted publisher request.');
      const payload = JSON.parse(trust.approved);
      return { ...identify(payload), payload };
    },
  };
}

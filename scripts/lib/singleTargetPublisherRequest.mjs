/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { KeyObject, sign, verify } from 'node:crypto';
import { decodeReceiptEnvelope } from './classifarrReleaseReceiptV2.mjs';
import { canonicalV2, hasV2Fields, isV2Digest } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { referrersTag } from './ociPublisherReferrers.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';

export const singleTargetRequestSchema = 'classifarr.publisher-request.v1';
export const referrerIndexOperation = 'publish-referrer-index';
export const referrerIndexRequestSchema = 'classifarr.local-publisher-referrer-index.v1';
const operations = ['publish-version', 'publish-attestation', 'promote-alias'];
const versionRef = /^refs\/tags\/v[0-9][a-z0-9.-]{0,126}$/u;
const dnsFixture = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/u;
const repositoryPath = /^[a-z0-9]+(?:[._/-][a-z0-9]+)+$/u;
const draftIdentity = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u;
const githubRevision = /^[a-f0-9]{40}$/u;

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function signingBytes(request) {
  return Buffer.from(`${request.schema}\0${canonicalV2(request)}`);
}

function isFixtureRepository({ registryAuthority, repositoryPath: path }) {
  return matches(registryAuthority, dnsFixture) && registryAuthority.length <= 253 &&
    matches(path, repositoryPath) && path.length <= 255;
}

function validateRequest(request) {
  const attestation = request?.operation === 'publish-attestation';
  const index = request?.operation === referrerIndexOperation;
  const fields = ['schema', 'source', 'subject', 'operation', 'artifact', 'target'];
  if (attestation || index) fields.push('ociSubjectDigest');
  requireReceipt(hasV2Fields(request, fields) && (index
    ? request.schema === referrerIndexRequestSchema
    : request.schema === singleTargetRequestSchema && operations.includes(request.operation)), 'Invalid single-target publisher request.');
  const { source, subject, operation, artifact, target } = request;
  requireReceipt(hasV2Fields(source, ['providerInstance', 'repositoryId', 'revision', 'workflowIdentity', 'workflowRef']) &&
    typeof source.providerInstance === 'string' && source.providerInstance.startsWith('https://') &&
    source.providerInstance.length <= 256 && matches(source.providerInstance.slice(8), dnsFixture) &&
    matches(source.repositoryId, draftIdentity) && matches(source.revision, githubRevision) &&
    matches(source.workflowIdentity, draftIdentity) && matches(source.workflowRef, versionRef),
  'Invalid single-target source identity.');
  const release = operation === 'promote-alias';
  const subjectField = release ? 'releaseId' : 'tagObjectId';
  requireReceipt(hasV2Fields(subject, ['kind', subjectField, 'buildAttemptId']) &&
    subject.kind === (release ? 'release' : 'version-build') &&
    matches(subject[subjectField], release ? draftIdentity : githubRevision) && matches(subject.buildAttemptId, draftIdentity),
  'Invalid single-target subject identity.');
  requireReceipt(hasV2Fields(artifact, ['digest', 'provenanceDigest']) && Object.values(artifact).every(isV2Digest) &&
    hasV2Fields(target, ['registryAuthority', 'repositoryPath', 'reference']) && isFixtureRepository(target),
  'Invalid single-target artifact or registry reference.');
  if (attestation || index) requireReceipt(isV2Digest(request.ociSubjectDigest), 'Invalid OCI subject digest.');
  const expectedReference = index ? referrersTag(request.ociSubjectDigest)
    : release ? 'latest' : attestation ? artifact.digest : source.workflowRef.slice('refs/tags/'.length);
  requireReceipt(target.reference === expectedReference, 'Invalid single-target registry reference.');
}

function validateApproval({ request, build, previousDigest, referrers }) {
  validateRequest(request);
  const attestation = request.operation === 'publish-attestation';
  const index = request.operation === referrerIndexOperation;
  const staging = typeof build?.stagingRepository === 'string' ? build.stagingRepository.indexOf('/') : -1;
  requireReceipt(hasV2Fields(build, ['stagingRepository', 'sourceRevision', 'tagObjectId', 'requested', 'attestationDigest']) &&
    staging > 0 && isFixtureRepository({ registryAuthority: build.stagingRepository.slice(0, staging),
      repositoryPath: build.stagingRepository.slice(staging + 1) }) &&
    hasV2Fields(build.requested, ['index', 'amd64', 'arm64']) && Object.values(build.requested).every(isV2Digest) &&
    matches(build.tagObjectId, githubRevision) &&
    (request.subject.kind === 'release' || request.subject.tagObjectId === build.tagObjectId) &&
    build.sourceRevision === request.source.revision && build.attestationDigest === request.artifact.provenanceDigest &&
    (attestation || index ? request.ociSubjectDigest === build.requested.index : request.artifact.digest === build.requested.index) &&
    (!attestation || request.artifact.digest === build.attestationDigest) && (!index || referrers === 'tag') &&
    (previousDigest === null || ((index || request.operation === 'promote-alias') && isV2Digest(previousDigest))),
  'Single-target approval does not bind the staged proof and prior reference.');
}

export function encodeSingleTargetPublisherRequest(payload, privateKey) {
  validateRequest(payload);
  requireReceipt(privateKey instanceof KeyObject && privateKey.type === 'private' && privateKey.asymmetricKeyType === 'ed25519',
    'An Ed25519 single-target signing key is required.');
  return Buffer.from(canonicalV2({ payload, signature: sign(null, signingBytes(payload), privateKey).toString('base64url') }));
}

export function createSingleTargetRequestVerifier(enrollments, { manifestOnlyRehearsal = false } = {}) {
  requireReceipt(Array.isArray(enrollments) && enrollments.length > 0 && enrollments.length <= 20,
    'Invalid single-target enrollment inventory.');
  const approved = new Map();
  const sourceScopes = new Set();
  const registryScopes = new Set();
  const keys = new Set();
  for (const { publicKey, approvals } of enrollments) {
    requireReceipt(publicKey instanceof KeyObject && publicKey.type === 'public' && publicKey.asymmetricKeyType === 'ed25519' &&
      Array.isArray(approvals) && approvals.length > 0 && approvals.length <= 100, 'Invalid single-target enrollment.');
    const key = publisherHash(publicKey.export({ type: 'spki', format: 'der' }));
    requireReceipt(!keys.has(key), 'Duplicate single-target signing authority.');
    keys.add(key);
    let scope;
    for (const entry of approvals) {
      const fields = ['request', 'build', 'previousDigest'];
      if (entry?.referrers !== undefined) fields.push('referrers');
      requireReceipt(hasV2Fields(entry, fields) &&
        (entry.referrers === undefined || ['native', 'tag'].includes(entry.referrers)), 'Invalid single-target approval.');
      validateApproval(entry);
      requireReceipt(entry.request.operation !== 'promote-alias' || entry.referrers || manifestOnlyRehearsal === true,
        'Alias promotion requires an enrolled OCI discovery mode.');
      const { source: { providerInstance, repositoryId }, target: { registryAuthority, repositoryPath: path } } = entry.request;
      const source = canonicalV2({ providerInstance, repositoryId });
      const registry = `${registryAuthority}/${path}`;
      if (!scope) {
        requireReceipt(!sourceScopes.has(source) && !registryScopes.has(registry), 'Overlapping single-target enrollment.');
        sourceScopes.add(source);
        registryScopes.add(registry);
        scope = { source, registry, referrers: entry.referrers };
      }
      requireReceipt(scope.source === source && scope.registry === registry && scope.referrers === entry.referrers,
        'Single-target approval crosses its enrollment.');
      const pin = canonicalV2(entry.request);
      requireReceipt(!approved.has(pin), 'Duplicate single-target approval.');
      approved.set(pin, { key, publicKey, registry, entry: canonicalV2(entry) });
    }
  }
  return {
    fingerprint: publisherHash(canonicalV2({ schema: singleTargetRequestSchema,
      approvals: [...approved.values()].map(({ key, entry }) => [key, entry]).sort() })),
    verify(raw) {
      const envelope = decodeReceiptEnvelope(raw);
      requireReceipt(hasV2Fields(envelope, ['payload', 'signature']) &&
        matches(envelope.signature, /^[A-Za-z0-9_-]{86}$/u), 'Invalid single-target publisher envelope.');
      validateRequest(envelope.payload);
      const pin = approved.get(canonicalV2(envelope.payload));
      const signature = Buffer.from(envelope.signature, 'base64url');
      requireReceipt(pin && raw.equals(Buffer.from(canonicalV2(envelope))) &&
        signature.toString('base64url') === envelope.signature &&
        verify(null, signingBytes(envelope.payload), pin.publicKey, signature), 'Untrusted single-target publisher request.');
      const entry = JSON.parse(pin.entry);
      const { schema, source, target, operation, subject } = entry.request;
      const id = publisherHash(canonicalV2({ schema, source, subject, target, operation }));
      const effect = publisherHash(canonicalV2({ schema, target, operation,
        release: subject.kind === 'release' ? subject.releaseId : null }));
      const buildKey = publisherHash(canonicalV2({ source, attempt: subject.buildAttemptId, build: entry.build }));
      return { ...entry, id, effect, buildKey, registry: pin.registry };
    },
  };
}

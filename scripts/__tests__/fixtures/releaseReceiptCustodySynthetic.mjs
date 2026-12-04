/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { encodeReleaseReceipt, receiptSchema, releaseReceiptOperationId } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { encodeReleaseReceiptV2, releaseReceiptV2OperationId } from '../../lib/classifarrReleaseReceiptV2.mjs';
import { receiptSchemaV2 } from '../../lib/classifarrReleaseReceiptV2Contract.mjs';

const digest = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const instant = '2026-12-04T12:00:00.000Z';
const targetV1 = { registry: 'docker.io', repository: 'fixtures/classifarr', tag: 'latest' };
const targetV2 = { authority: 'registry.example.test', repository: targetV1.repository, tag: targetV1.tag };
const publisher = { instance: 'synthetic-primary', repositoryId: '9007199254740993' };
const issuer = 'synthetic-custody';
const purpose = 'offline-custody';

// Public, reproducible test keys so independent worker processes can verify the same fixtures.
function keys(label) {
  const seed = createHash('sha256').update(`Classifarr public offline custody fixture ${label}`).digest();
  const privateKey = createPrivateKey({
    format: 'der', type: 'pkcs8', key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

export function custodyEnrollment({ repository = targetV1.repository, authority = targetV2.authority } = {}) {
  return {
    legacy: { repositoryId: publisher.repositoryId, target: { ...targetV1, repository }, publicKey: keys('v1').publicKey },
    current: { enrollment: { issuer, purpose, publisher: { ...publisher }, target: { ...targetV2, repository, authority } },
      publicKey: keys('v2').publicKey },
  };
}

export function custodyFixtureTrust(version, binding, keyLabel = version) {
  const trust = { expectedBinding: binding, publicKey: keys(keyLabel).publicKey,
    notBefore: instant, notAfter: instant, now: instant };
  if (version === 'v2') trust.enrollment = { issuer, publisher: binding.publisher, target: binding.target, purpose: binding.purpose };
  return trust;
}

export function signedCustodyFixture(version, { releaseId = '9007199254740992', attempt = '1', source = 'a',
  outcome = 'verified', overrides = {}, beforeDigest = 'absent', keyLabel = version,
  ownerId = `22a76b5b-d0a3-4322-b04a-${attempt.padStart(12, '0')}` } = {}) {
  const { privateKey } = keys(keyLabel);
  const isV1 = version === 'v1';
  const parts = isV1
    ? { publisherRepository: 'fixtures/classifarr', publisherRepositoryId: publisher.repositoryId, target: { ...targetV1 } }
    : { publisher: { ...publisher }, purpose, target: { ...targetV2 } };
  const binding = { ...parts, releaseId, sourceRevision: source.repeat(40), operation: 'promote_alias',
    requested: { index: digest('index'), amd64: digest('amd64'), arm64: digest('arm64') }, ...overrides };
  const operationId = isV1 ? releaseReceiptOperationId(binding) : releaseReceiptV2OperationId(binding);
  const common = { ...binding, schema: isV1 ? receiptSchema : receiptSchemaV2, operationId, attemptId: ownerId, issuedAt: instant };
  const encode = payload => isV1 ? encodeReleaseReceipt(payload, privateKey) :
    encodeReleaseReceiptV2(payload, { issuer, privateKey });
  const intent = encode({ ...common, phase: 'intent', predecessor: null });
  const started = encode({ ...common, phase: 'write_started', predecessor: digest(intent), beforeDigest, before: null });
  const result = encode({ ...common, phase: 'result', predecessor: digest(started), outcome,
    reason: { verified: null, unconfirmed: 'verification_unavailable', unchanged: 'no_digest_change' }[outcome],
    observedDigest: outcome === 'unconfirmed' ? null : binding.requested.index, after: null });
  return { binding, operationId, attemptId: common.attemptId, intent, started, result, resultHash: digest(result),
    trust: { [version]: custodyFixtureTrust(version, binding, keyLabel) } };
}

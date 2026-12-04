/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { encodeReleaseReceiptV2, releaseReceiptV2OperationId, verifyReleaseReceiptV2 } from '../lib/classifarrReleaseReceiptV2.mjs';
import { verifyVersionedReleaseReceiptSequence } from '../lib/classifarrReleaseReceiptVersioned.mjs';

const fixture = version => readFileSync(new URL(`../fixtures/classifarr-release-receipt-${version}.json`, import.meta.url));
const bytes = fixture('v2');
const corpus = JSON.parse(bytes);
const v1 = JSON.parse(fixture('v1'));
const key = spki => createPublicKey({ key: Buffer.from(spki, 'base64url'), type: 'spki', format: 'der' });
const sha256 = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const wire = name => Buffer.from(corpus.envelopes[name].wire, 'base64url');
const v1Wire = name => Buffer.from(v1.envelopes[name].wire, 'base64url');

function trust(subject = 'primary', enrollmentOverride, now = corpus.now) {
  const { expectedBinding, enrollment } = corpus.subjects[subject];
  return { expectedBinding, enrollment: { ...enrollment, ...enrollmentOverride }, publicKey: key(corpus.publicKeySpki),
    notBefore: corpus.notBefore, notAfter: corpus.notAfter, now };
}

test('golden v2 bytes, public key and every envelope have pinned digests', () => {
  assert.equal(sha256(bytes), 'sha256:cf3e7778f44ead5e45b1cfe7a3fe0b28d4a660a9bbb9b2c86a07d756e905266a');
  assert.equal(sha256(Buffer.from(corpus.publicKeySpki, 'base64url')), corpus.keyId);
  for (const [name, { hash }] of Object.entries(corpus.envelopes)) assert.equal(sha256(wire(name)), hash);
});

for (const { name, subject, records, disposition, enrollmentOverride, now } of corpus.cases) {
  test(`receipt v2 fixture: ${name}`, () => {
    const envelopes = records.map(wire);
    const context = { v2: trust(subject, enrollmentOverride, now) };
    if (disposition === null) {
      assert.throws(() => verifyVersionedReleaseReceiptSequence(envelopes, context));
    } else {
      const expected = { disposition, operationId: corpus.subjects[subject].operationId,
        hashes: records.map(record => corpus.envelopes[record].hash) };
      assert.deepEqual(verifyVersionedReleaseReceiptSequence(envelopes, context), expected);
    }
  });
}

test('operation identity preserves opaque values and ignores changing signed evidence', () => {
  const { expectedBinding: binding, operationId } = corpus.subjects.primary;
  const hashes = Object.values(corpus.subjects).map(subject => subject.operationId);
  assert.equal(new Set(hashes).size, hashes.length);
  assert.ok(wire('composed').includes(Buffer.from(' 試験-é ', 'utf8')));
  assert.ok(wire('decomposed').includes(Buffer.from(' 試験-e\u0301 ', 'utf8')));
  assert.equal(releaseReceiptV2OperationId({ ...binding, sourceRevision: 'other-revision', purpose: 'other-purpose',
    requested: { ...binding.requested, index: `sha256:${'d'.repeat(64)}` } }), operationId);
  assert.notEqual(releaseReceiptV2OperationId({ ...binding, releaseId: `0${binding.releaseId}` }), operationId);
  assert.notEqual(releaseReceiptV2OperationId({ ...binding, target: { ...binding.target, tag: 'testing' } }), operationId);
});

test('the encoder round trips v2 with an independent local Ed25519 key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const original = trust('composed');
  const { payload } = verifyReleaseReceiptV2(wire('composed'), original);
  const encoded = encodeReleaseReceiptV2(payload, { issuer: original.enrollment.issuer, privateKey });
  assert.deepEqual(verifyReleaseReceiptV2(encoded, { ...original, publicKey }).payload, payload);
  assert.throws(() => verifyReleaseReceiptV2(encoded, original), /Untrusted v2 receipt signature/u);
  for (const authority of ['HTTPS://registry.example', 'Registry.example', '127.0.0.1', 'registry.example:443',
    'registry.example:05443', 'registry.example:65536', 'registry.example.', 'user@registry.example']) {
    const expectedBinding = { ...original.expectedBinding, target: { ...payload.target, authority } };
    assert.throws(() => releaseReceiptV2OperationId(expectedBinding), /Invalid v2 receipt binding/u);
  }
  assert.throws(() => releaseReceiptV2OperationId({ ...original.expectedBinding, releaseId: '🚀'.repeat(65) }));
});

test('the versioned reader preserves the original v1 verdict and rejects mixed chains', () => {
  const v1Trust = { ...v1.trust, publicKey: key(v1.trust.publicKeySpki) };
  const context = { v1: v1Trust, v2: trust() };
  const names = ['intent', 'started', 'result'];
  assert.equal(sha256(fixture('v1')), 'sha256:6d3f5b3626612010c83cd8232ca5b55f06504e82a033169e91a1cfed7459a49e');
  assert.deepEqual(verifyVersionedReleaseReceiptSequence(names.map(v1Wire), context), {
    operationId: v1.operationId, hashes: names.map(name => v1.envelopes[name].hash), disposition: 'measured_transition',
  });
  for (const mixed of [[v1Wire('intent'), wire('started')], [wire('intent'), v1Wire('started')]]) {
    assert.throws(() => verifyVersionedReleaseReceiptSequence(mixed, context));
  }
  assert.throws(() => verifyVersionedReleaseReceiptSequence([wire('intent')], { v1: v1Trust }), /independent v2/u);
});

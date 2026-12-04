/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  encodeReleaseReceipt,
  releaseReceiptOperationId,
  verifyReleaseReceipt,
} from '../lib/classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptSequence } from '../lib/classifarrReleaseReceiptSequence.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/classifarr-release-receipt-v1.json', import.meta.url)));
const publicKeyDer = Buffer.from(fixture.trust.publicKeySpki, 'base64url');
const trust = {
  ...fixture.trust,
  publicKey: createPublicKey({ key: publicKeyDer, type: 'spki', format: 'der' }),
};

function wire(name) {
  const record = fixture.envelopes[name];
  return record.repeatSpace ? Buffer.alloc(record.repeatSpace, ' ') : Buffer.from(record.wire, 'base64url');
}

test('the fixture pins all envelope bytes and the exact trusted key', () => {
  const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  assert.equal(digest(publicKeyDer), fixture.trust.keyId);
  for (const [name, record] of Object.entries(fixture.envelopes)) {
    assert.equal(digest(wire(name)), record.hash, name);
  }
});

for (const { name, disposition, records, binding } of fixture.cases) {
  test(`receipt v1 fixture: ${name}`, () => {
    const envelopes = records.map(wire);
    const expected = binding ? fixture.bindings[binding] : { ...fixture.trust, operationId: fixture.operationId };
    const keys = { ...trust, expectedBinding: expected.expectedBinding };
    if (disposition === null) {
      assert.throws(() => verifyReleaseReceiptSequence(envelopes, keys));
    } else {
      assert.deepEqual(verifyReleaseReceiptSequence(envelopes, keys), {
        operationId: expected.operationId,
        hashes: records.map(record => fixture.envelopes[record].hash),
        disposition,
      });
    }
  });
}

test('signed and verified counts preserve adjacent large values as strings', () => {
  assert.equal(verifyReleaseReceipt(wire('started'), trust).payload.before.count, '9007199254740992');
  assert.equal(verifyReleaseReceipt(wire('result'), trust).payload.after.count, '9007199254740993');
  assert.equal(verifyReleaseReceipt(wire('intent'), trust).payload.releaseId, '18446744073709551615');
});

test('operation identity remains stable with competing source revisions and image digests', () => {
  const binding = trust.expectedBinding;
  assert.equal(releaseReceiptOperationId(binding), fixture.operationId);
  assert.equal(releaseReceiptOperationId({ ...binding, sourceRevision: '2'.repeat(40) }), fixture.operationId);
  assert.equal(releaseReceiptOperationId({
    ...binding,
    requested: { ...binding.requested, amd64: `sha256:${'e'.repeat(64)}` },
  }), fixture.operationId);
  for (const changed of [
    { publisherRepositoryId: '9007199254740992' },
    { releaseId: '18446744073709551614' },
    { operation: 'publish_version_tag' },
    { target: { ...binding.target, tag: 'v0.1.0' } },
  ]) {
    assert.notEqual(releaseReceiptOperationId({ ...binding, ...changed }), fixture.operationId);
  }
});

test('the encoder round trips a synthetic intent with a new independent key', () => {
  const keys = generateKeyPairSync('ed25519');
  const { payload } = verifyReleaseReceipt(wire('intent'), trust);
  const envelope = encodeReleaseReceipt(payload, keys.privateKey);
  assert.throws(() => verifyReleaseReceipt(envelope, trust), /Untrusted receipt signature/u);
  assert.deepEqual(verifyReleaseReceipt(envelope, { ...trust, publicKey: keys.publicKey }).payload, payload);
});

test('v1 refuses an unknown schema or a signature from another format', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const { payload: original } = verifyReleaseReceipt(wire('intent'), trust);
  const encoded = encodeReleaseReceipt(original, privateKey);
  const { keyId, payload } = JSON.parse(encoded.toString('utf8'));
  const localTrust = { ...trust, publicKey };
  const baseline = verifyReleaseReceiptSequence([encoded], localTrust);
  const alternate = 'classifarr.release-receipt.synthetic';

  for (const { schema, domain, refusal } of [
    { schema: alternate, domain: payload.schema, refusal: /Invalid receipt payload/u },
    { schema: payload.schema, domain: alternate, refusal: /Untrusted receipt signature/u },
  ]) {
    // Parsing the v1 control preserves the sorted ASCII keys for this fixture.
    const body = { keyId, payload: { ...payload, schema } };
    const message = Buffer.from(`${domain}\0${JSON.stringify(body)}`, 'utf8');
    const signature = sign(null, message, privateKey);
    assert.equal(verify(null, message, publicKey, signature), true);
    const envelope = Buffer.from(JSON.stringify({ ...body, signature: signature.toString('base64url') }), 'utf8');
    assert.throws(() => verifyReleaseReceiptSequence([envelope], localTrust), refusal);
  }
  assert.deepEqual(verifyReleaseReceiptSequence([encoded], localTrust), baseline);
});

test('v1 refuses an escaped duplicate field and invalid UTF-8', () => {
  const raw = wire('intent');
  const text = raw.toString('utf8');
  const duplicate = text.replace('"phase":"intent"', '"phase":"intent","ph\\u0061se":"intent"');
  assert.notEqual(duplicate, text);
  assert.deepEqual(JSON.parse(duplicate), JSON.parse(text));
  assert.throws(() => verifyReleaseReceipt(Buffer.from(duplicate), trust), /Noncanonical envelope/u);

  const phase = raw.indexOf('"phase":"intent"');
  assert.ok(phase >= 0);
  const malformed = Buffer.from(raw);
  malformed[phase + '"phase":"'.length] = 0xff;
  assert.throws(() => verifyReleaseReceipt(malformed, trust));
  assert.equal(verifyReleaseReceipt(raw, trust).hash, fixture.envelopes.intent.hash);
});

test('adjacent large publisher IDs with the same release ID and target verify under distinct bindings', () => {
  const firstBinding = trust.expectedBinding;
  const secondBinding = {
    ...firstBinding,
    publisherRepository: 'another-project/receipt-fixture',
    publisherRepositoryId: '9007199254740992',
  };
  assert.equal(Number(firstBinding.publisherRepositoryId), Number(secondBinding.publisherRepositoryId));
  const firstChain = ['intent', 'started', 'result'].map(wire);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const secondOperationId = releaseReceiptOperationId(secondBinding);
  let predecessor = null;
  const secondChain = firstChain.map(envelope => {
    const { payload } = verifyReleaseReceipt(envelope, trust);
    const signed = encodeReleaseReceipt(
      { ...payload, ...secondBinding, operationId: secondOperationId, predecessor },
      privateKey,
    );
    predecessor = `sha256:${createHash('sha256').update(signed).digest('hex')}`;
    return signed;
  });
  const secondTrust = { ...trust, publicKey, expectedBinding: secondBinding };
  const first = verifyReleaseReceiptSequence(firstChain, trust);
  const second = verifyReleaseReceiptSequence(secondChain, secondTrust);
  assert.notEqual(first.operationId, second.operationId);
  assert.equal(second.disposition, first.disposition);
  assert.deepEqual(verifyReleaseReceiptSequence(secondChain, secondTrust), second);

  assert.throws(() => verifyReleaseReceiptSequence(secondChain, { ...secondTrust, expectedBinding: firstBinding }));
  assert.throws(() => verifyReleaseReceiptSequence(secondChain, {
    ...secondTrust,
    expectedBinding: { ...secondBinding, publisherRepositoryId: firstBinding.publisherRepositoryId },
  }));
  assert.throws(() => verifyReleaseReceiptSequence(secondChain, { ...secondTrust, publicKey: trust.publicKey }));
  assert.throws(() => verifyReleaseReceiptSequence(secondChain, {
    ...secondTrust,
    expectedBinding: { ...secondBinding, target: { ...secondBinding.target, tag: 'beta' } },
  }));
});

test('repository and release IDs must be strings before receipt signing', () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const { payload } = verifyReleaseReceipt(wire('intent'), trust);
  for (const field of ['publisherRepositoryId', 'releaseId']) {
    for (const numericId of [41, Number(payload[field])]) {
      assert.throws(() => encodeReleaseReceipt({ ...payload, [field]: numericId }, privateKey));
    }
  }
});

test('the verifier requires an Ed25519 trust key', () => {
  const { publicKey } = generateKeyPairSync('ed448');
  assert.throws(() => verifyReleaseReceipt(wire('intent'), { ...trust, publicKey }), /Expected a pinned Ed25519/u);
});

test('rechecking the same sequence produces the same evidence', () => {
  const envelopes = ['intent', 'started', 'result'].map(wire);
  assert.deepEqual(verifyReleaseReceiptSequence(envelopes, trust), verifyReleaseReceiptSequence(envelopes, trust));
});

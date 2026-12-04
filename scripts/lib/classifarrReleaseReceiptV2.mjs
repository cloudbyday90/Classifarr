/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash, createPublicKey, KeyObject, sign, verify } from 'node:crypto';
import { releaseReceiptMaxEnvelopeBytes, requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import {
  canonicalV2, hasV2Fields, isV2Digest, isV2Instant, isV2Label, receiptSchemaV2, selectV2Binding,
  selectV2Enrollment, selectV2Identity, validateV2Binding, validateV2Enrollment, validateV2Payload,
} from './classifarrReleaseReceiptV2Contract.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export function decodeReceiptEnvelope(raw) {
  requireReceipt(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= releaseReceiptMaxEnvelopeBytes,
    'Invalid envelope size.');
  try {
    return JSON.parse(decoder.decode(raw));
  } catch {
    throw new Error('Invalid receipt UTF-8 or JSON.');
  }
}

function operationHash(binding) {
  return digest(`classifarr.release-receipt.operation.v2\0${canonicalV2(selectV2Identity(binding))}`);
}

export function releaseReceiptV2OperationId(binding) {
  validateV2Binding(binding);
  return operationHash(binding);
}

function publicKeyId(publicKey) {
  requireReceipt(publicKey instanceof KeyObject && publicKey.type === 'public' &&
    publicKey.asymmetricKeyType === 'ed25519', 'Expected a pinned Ed25519 public key.');
  return digest(publicKey.export({ type: 'spki', format: 'der' }));
}

const signedBytes = (issuer, keyId, payload) =>
  Buffer.from(`${receiptSchemaV2}\0${canonicalV2({ issuer, keyId, payload })}`, 'utf8');

function validateOperation(payload) {
  validateV2Payload(payload);
  requireReceipt(payload.operationId === operationHash(payload), 'Invalid v2 operation ID.');
}

export function encodeReleaseReceiptV2(payload, { issuer, privateKey }) {
  validateOperation(payload);
  requireReceipt(isV2Label(issuer), 'Invalid v2 receipt issuer.');
  const keyId = publicKeyId(createPublicKey(privateKey));
  const signature = sign(null, signedBytes(issuer, keyId, payload), privateKey).toString('base64url');
  const raw = Buffer.from(canonicalV2({ issuer, keyId, payload, signature }), 'utf8');
  requireReceipt(raw.length <= releaseReceiptMaxEnvelopeBytes, 'Invalid envelope size.');
  return raw;
}

export function verifyReleaseReceiptV2(raw, { enrollment, expectedBinding, publicKey, notBefore, notAfter, now }) {
  const envelope = decodeReceiptEnvelope(raw);
  requireReceipt(hasV2Fields(envelope, ['issuer', 'keyId', 'payload', 'signature']) &&
    isV2Label(envelope.issuer) && isV2Digest(envelope.keyId) &&
    typeof envelope.signature === 'string' && /^[A-Za-z0-9_-]{86}$/u.exec(envelope.signature)?.[0] === envelope.signature,
  'Invalid v2 receipt envelope.');
  const { issuer, keyId, payload, signature } = envelope;
  validateOperation(payload);
  requireReceipt(raw.equals(Buffer.from(canonicalV2(envelope), 'utf8')), 'Noncanonical v2 envelope.');
  validateV2Binding(expectedBinding);
  validateV2Enrollment(enrollment);
  requireReceipt(canonicalV2(selectV2Binding(payload)) === canonicalV2(expectedBinding), 'Wrong v2 receipt binding.');
  requireReceipt(canonicalV2(selectV2Enrollment(payload, issuer)) === canonicalV2(enrollment), 'Wrong v2 enrollment scope.');
  requireReceipt(isV2Instant(notBefore) && isV2Instant(notAfter) && isV2Instant(now) &&
    notBefore <= payload.issuedAt && payload.issuedAt <= notAfter && payload.issuedAt <= now,
  'V2 receipt timestamp is outside the trusted window.');
  const signatureBytes = Buffer.from(signature, 'base64url');
  requireReceipt(signatureBytes.length === 64 && signatureBytes.toString('base64url') === signature,
    'Noncanonical v2 signature encoding.');
  requireReceipt(publicKeyId(publicKey) === keyId && verify(null, signedBytes(issuer, keyId, payload), publicKey, signatureBytes),
    'Untrusted v2 receipt signature.');
  return { payload, hash: digest(raw) };
}

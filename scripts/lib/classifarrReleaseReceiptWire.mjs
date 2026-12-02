/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash, createPublicKey, KeyObject, sign, verify } from 'node:crypto';

export const receiptSchema = 'classifarr.release-receipt.v1';
export const releaseReceiptMaxEnvelopeBytes = 8192;
const uint64Max = '18446744073709551615';
export const receiptPhases = Object.freeze(['intent', 'write_started', 'result']);

const bindingFields = ['publisherRepository', 'publisherRepositoryId', 'releaseId',
  'sourceRevision', 'operation', 'target', 'requested'];
const identityFields = ['publisherRepositoryId', 'releaseId', 'operation', 'target'];
const commonFields = [...bindingFields, 'schema', 'phase', 'attemptId', 'operationId',
  'issuedAt', 'predecessor'];
const extraFields = new Map([
  ['intent', []],
  ['write_started', ['beforeDigest', 'before']],
  ['result', ['outcome', 'reason', 'observedDigest', 'after']],
]);

export function requireReceipt(condition, message) {
  if (!condition) throw new Error(message);
}

function hasFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function isUint64(value, allowZero = false) {
  return matches(value, /^(?:0|[1-9][0-9]{0,19})$/u)
    && (allowZero || value !== '0') && (value.length < 20 || value <= uint64Max);
}

export function isReleaseReceiptCount(value) {
  return isUint64(value, true);
}

function isInstant(value) {
  return matches(value, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u)
    && !value.startsWith('0000') && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function isDigest(value) {
  return matches(value, /^sha256:[a-f0-9]{64}$/u);
}

function isObservation(value) {
  return value === null || (hasFields(value, ['observedAt', 'count'])
    && isInstant(value.observedAt) && isReleaseReceiptCount(value.count));
}

function validateBinding(value) {
  const publisherSegment = /^[a-z0-9][a-z0-9_.-]{0,99}$/u;
  const hubSegment = /^[a-z0-9](?:[a-z0-9_.-]{0,98}[a-z0-9])?$/u;
  const repoMatches = (name, pattern) => {
    if (typeof name !== 'string') return false;
    const segments = name.split('/');
    return segments.length === 2 && segments.every(segment => matches(segment, pattern));
  };
  const { target, requested } = value;
  requireReceipt(repoMatches(value.publisherRepository, publisherSegment)
    && isUint64(value.publisherRepositoryId) && isUint64(value.releaseId)
    && matches(value.sourceRevision, /^[a-f0-9]{40}$/u)
    && ['promote_alias', 'publish_version_tag'].includes(value.operation)
    && hasFields(target, ['registry', 'repository', 'tag']) && target.registry === 'docker.io'
    && repoMatches(target.repository, hubSegment) && matches(target.tag, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u)
    && hasFields(requested, ['index', 'amd64', 'arm64']) && Object.values(requested).every(isDigest),
  'Invalid receipt binding.');
}

// Call only for the validated v1 object subset. Its strings and keys are ASCII.
function canonical(value) {
  if (value === null || typeof value === 'string') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function select(value, fields) {
  return Object.fromEntries(fields.map(field => [field, value[field]]));
}

function digest(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function signedBytes(keyId, payload) {
  return Buffer.from(`${receiptSchema}\0${canonical({ keyId, payload })}`, 'utf8');
}

export function releaseReceiptOperationId(binding) {
  validateBinding(binding);
  return digest(`classifarr.release-receipt.operation.v1\0${canonical(select(binding, identityFields))}`);
}

function validatePayload(payload) {
  const fields = extraFields.get(payload?.phase);
  requireReceipt(fields && hasFields(payload, [...commonFields, ...fields])
    && payload.schema === receiptSchema && isInstant(payload.issuedAt)
    && matches(payload.attemptId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u)
    && (payload.phase === 'intent' ? payload.predecessor === null : isDigest(payload.predecessor)),
  'Invalid receipt payload.');
  requireReceipt(payload.operationId === releaseReceiptOperationId(payload), 'Invalid operation ID.');
  if (payload.phase === 'write_started') {
    requireReceipt((payload.beforeDigest === 'absent' || isDigest(payload.beforeDigest))
      && isObservation(payload.before), 'Invalid before evidence.');
  }
  if (payload.phase === 'result') {
    const valid = payload.outcome === 'unconfirmed'
      ? payload.reason === 'verification_unavailable' && payload.observedDigest === null && payload.after === null
      : ((payload.outcome === 'verified' && payload.reason === null)
        || (payload.outcome === 'unchanged' && payload.reason === 'no_digest_change'))
        && payload.observedDigest === payload.requested.index && isObservation(payload.after);
    requireReceipt(valid, 'Invalid result evidence.');
  }
}

function publicKeyId(publicKey) {
  requireReceipt(publicKey instanceof KeyObject && publicKey.type === 'public'
    && publicKey.asymmetricKeyType === 'ed25519', 'Expected a pinned Ed25519 public key.');
  return digest(publicKey.export({ type: 'spki', format: 'der' }));
}

export function encodeReleaseReceipt(payload, privateKey) {
  validatePayload(payload);
  const keyId = publicKeyId(createPublicKey(privateKey));
  const signature = sign(null, signedBytes(keyId, payload), privateKey).toString('base64url');
  return Buffer.from(canonical({ keyId, payload, signature }), 'utf8');
}

export function verifyReleaseReceipt(raw, { expectedBinding, publicKey, notBefore, notAfter, now }) {
  requireReceipt(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= releaseReceiptMaxEnvelopeBytes,
    'Invalid envelope size.');
  let envelope;
  try {
    envelope = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('Invalid receipt JSON.');
  }
  requireReceipt(hasFields(envelope, ['keyId', 'payload', 'signature']) && isDigest(envelope.keyId)
    && matches(envelope.signature, /^[A-Za-z0-9_-]{86}$/u), 'Invalid receipt envelope.');
  const { keyId, payload, signature } = envelope;
  validatePayload(payload);
  requireReceipt(raw.equals(Buffer.from(canonical(envelope), 'utf8')), 'Noncanonical envelope.');
  const signatureBytes = Buffer.from(signature, 'base64url');
  requireReceipt(signatureBytes.length === 64 && signatureBytes.toString('base64url') === signature,
    'Noncanonical signature encoding.');
  requireReceipt(publicKeyId(publicKey) === keyId
    && verify(null, signedBytes(keyId, payload), publicKey, signatureBytes), 'Untrusted receipt signature.');
  requireReceipt(isInstant(notBefore) && isInstant(notAfter) && isInstant(now)
    && notBefore <= payload.issuedAt && payload.issuedAt <= notAfter && payload.issuedAt <= now,
  'Receipt timestamp is outside the trusted window.');
  requireReceipt(hasFields(expectedBinding, bindingFields), 'Expected an independently supplied receipt binding.');
  validateBinding(expectedBinding);
  requireReceipt(canonical(select(payload, bindingFields)) === canonical(expectedBinding), 'Wrong receipt binding.');
  return { payload, hash: digest(raw) };
}

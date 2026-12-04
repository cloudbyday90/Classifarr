/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isReleaseReceiptCount, requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export const receiptSchemaV2 = 'classifarr.release-receipt.v2';
const bindingFields = ['publisher', 'releaseId', 'purpose', 'sourceRevision', 'operation', 'target', 'requested'];
const common = [...bindingFields, 'schema', 'phase', 'attemptId', 'operationId', 'issuedAt', 'predecessor'];
const phaseFields = new Map([
  ['intent', []],
  ['write_started', ['beforeDigest', 'before']],
  ['result', ['outcome', 'reason', 'observedDigest', 'after']],
]);

export const selectV2Binding = payload => Object.fromEntries(bindingFields.map(field => [field, payload[field]]));
export const selectV2Identity = ({ publisher, releaseId, operation, target }) => ({ publisher, releaseId, operation, target });
export const selectV2Enrollment = ({ publisher, target, purpose }, issuer) => ({ issuer, publisher, target, purpose });

export function hasV2Fields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.prototype.propertyIsEnumerable.call(value, field));
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

export const isV2Digest = value => matches(value, /^sha256:[a-f0-9]{64}$/u);
export const isV2Label = value => matches(value, /^[a-z][a-z0-9_-]{0,63}$/u);

function isOpaqueId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 ||
      !value.isWellFormed() || Buffer.byteLength(value, 'utf8') > 256) return false;
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point < 0x20 || (point >= 0x7f && point <= 0x9f) || (point >= 0xfdd0 && point <= 0xfdef) ||
        (point & 0xffff) >= 0xfffe) return false;
  }
  return true;
}

function isRegistryAuthority(value) {
  if (typeof value !== 'string' || value.length > 259) return false;
  const [host, port, extra] = value.split(':');
  if (extra !== undefined || host.length > 253) return false;
  if (port !== undefined && (!matches(port, /^[1-9][0-9]{0,4}$/u) || Number(port) > 65535 || port === '443')) return false;
  const labels = host.split('.');
  return /^[a-z]/u.test(labels.at(-1)) &&
    labels.every(label => matches(label, /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u));
}

function isV2Target(target) {
  return hasV2Fields(target, ['authority', 'repository', 'tag']) && isRegistryAuthority(target.authority) &&
    typeof target.repository === 'string' && target.repository.length <= 255 &&
    target.repository.split('/').every(part => matches(part, /^[a-z0-9]+(?:(?:[.]|_{1,2}|-+)[a-z0-9]+)*$/u)) &&
    matches(target.tag, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u);
}

export function isV2Instant(value) {
  return matches(value, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u) &&
    !value.startsWith('0000') && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function isV2Publisher(value) {
  return hasV2Fields(value, ['instance', 'repositoryId']) && isV2Label(value.instance) && isOpaqueId(value.repositoryId);
}

export function validateV2Binding(binding) {
  requireReceipt(hasV2Fields(binding, bindingFields) && isV2Publisher(binding.publisher) &&
    isOpaqueId(binding.releaseId) && isV2Label(binding.purpose) && isOpaqueId(binding.sourceRevision) &&
    ['promote_alias', 'publish_version_tag'].includes(binding.operation) && isV2Target(binding.target) &&
    hasV2Fields(binding.requested, ['index', 'amd64', 'arm64']) && Object.values(binding.requested).every(isV2Digest),
  'Invalid v2 receipt binding.');
}

export function validateV2Enrollment(enrollment) {
  requireReceipt(hasV2Fields(enrollment, ['issuer', 'publisher', 'target', 'purpose']) &&
    isV2Label(enrollment.issuer) && isV2Publisher(enrollment.publisher) && isV2Target(enrollment.target) &&
    isV2Label(enrollment.purpose), 'Invalid v2 trust enrollment.');
}

function isObservation(value) {
  return value === null || (hasV2Fields(value, ['observedAt', 'count']) &&
    isV2Instant(value.observedAt) && isReleaseReceiptCount(value.count));
}

export function validateV2Payload(payload) {
  const fields = phaseFields.get(payload?.phase);
  requireReceipt(fields && hasV2Fields(payload, [...common, ...fields]) && payload.schema === receiptSchemaV2 &&
    isV2Instant(payload.issuedAt) && matches(payload.attemptId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u) &&
    (payload.phase === 'intent' ? payload.predecessor === null : isV2Digest(payload.predecessor)) &&
    isV2Digest(payload.operationId), 'Invalid v2 receipt payload.');
  validateV2Binding(selectV2Binding(payload));
  if (payload.phase === 'write_started') {
    requireReceipt((payload.beforeDigest === 'absent' || isV2Digest(payload.beforeDigest)) && isObservation(payload.before),
      'Invalid v2 before evidence.');
  }
  if (payload.phase === 'result') {
    const confirmed = (payload.outcome === 'verified' && payload.reason === null) ||
      (payload.outcome === 'unchanged' && payload.reason === 'no_digest_change');
    const valid = payload.outcome === 'unconfirmed'
      ? payload.reason === 'verification_unavailable' && payload.observedDigest === null && payload.after === null
      : confirmed && payload.observedDigest === payload.requested.index && isObservation(payload.after);
    requireReceipt(valid, 'Invalid v2 result evidence.');
  }
}

// Call only after validating the closed, Unicode-scalar object/string/null schema.
export function canonicalV2(value) {
  if (value === null || typeof value === 'string') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalV2(value[key])}`).join(',')}}`;
}

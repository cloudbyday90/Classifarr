/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export const stagedCopyPredicateType = 'https://github.com/cloudbyday90/Classifarr/blob/main/docs/architecture/classifarr-staged-copy-attestation-v1.md';

const hostedRepository = /^(?:ghcr\.io|(?:index\.)?docker\.io)\/[a-z0-9][a-z0-9-]*\/[a-z0-9]+(?:[._/-][a-z0-9]+)*$/u;
const fixtureRepository = /^127\.0\.0\.1:([1-9][0-9]{0,4})\/fixture\/[a-z0-9]+(?:[.-][a-z0-9]+)*$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;

export function isHostedBundleRepository(name) {
  return typeof name === 'string' && name.length <= 256 && hostedRepository.exec(name)?.[0] === name;
}

function isCopyRepository(name) {
  if (isHostedBundleRepository(name)) return true;
  if (typeof name !== 'string' || name.length > 256) return false;
  const fixture = fixtureRepository.exec(name);
  return fixture?.[0] === name && Number(fixture[1]) <= 65535;
}

function sameRepository(source, destination) {
  // Transport aliases name one Docker Hub repository. Preserve the signed spelling everywhere else.
  return source.replace(/^index\.docker\.io\//u, 'docker.io/') === destination.replace(/^index\.docker\.io\//u, 'docker.io/');
}

/** Build the copy predicate from independently trusted inputs, after digest readback. */
export function createStagedCopyPredicate({ sourceRepository, destinationRepository, digest }) {
  requireReceipt(isCopyRepository(sourceRepository) && isCopyRepository(destinationRepository)
    && !sameRepository(sourceRepository, destinationRepository)
    && typeof digest === 'string' && digestPattern.exec(digest)?.[0] === digest, 'Invalid staged copy binding.');
  return { source: { name: sourceRepository, digest: { sha256: digest.slice(7) } } };
}

function hasFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

export function matchesStagedCopyPredicate(predicate, expected) {
  return hasFields(predicate, ['source']) && hasFields(predicate.source, ['name', 'digest'])
    && hasFields(predicate.source.digest, ['sha256']) && predicate.source.name === expected.source.name
    && predicate.source.digest.sha256 === expected.source.digest.sha256;
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { isFixturePackageId, parseFixturePackage } from './fixture-package.mjs';
import { isDigest, rehearsalRepositoryId, requireCheck } from './registry.mjs';

const maxAgeMs = 60 * 60 * 1000;
const observedGrant = Object.freeze({
  schema: 'classifarr.ghcr-rehearsal-grant.v1',
  source: 'https://github.com/users/cloudbyday90/packages/container/classifarr/settings',
  package: 'ghcr.io/cloudbyday90/classifarr',
  sourceRepositoryId: '1118329568',
  rehearsalRepositoryId,
  reviewedBy: '56266760',
  visibility: 'public',
  inheritsFromSource: true,
});

function isFresh(value, now) {
  const observedAt = Date.parse(value);
  return Number.isSafeInteger(now) && Number.isFinite(observedAt) && new Date(observedAt).toISOString() === value
    && observedAt <= now && now - observedAt < maxAgeMs;
}

function hasSingleGrant(access, repositoryId, role) {
  if (!Array.isArray(access) || access.length !== 1) return false;
  const [grant] = access;
  return grant && Object.keys(grant).length === 2 && grant.repositoryId === repositoryId && grant.role === role;
}

/** Bound the manually reviewed provider evidence to this workflow's checked-out bytes. */
export function verifyProductionGrant(review, workflowBytes, now = Date.now()) {
  requireCheck(review && Object.keys(review).length === Object.keys(observedGrant).length + 4
    && Object.entries(observedGrant).every(([field, value]) => review[field] === value)
    && hasSingleGrant(review.actionsAccess, observedGrant.sourceRepositoryId, 'admin')
    && Buffer.isBuffer(workflowBytes) && review.workflowSha256 === createHash('sha256').update(workflowBytes).digest('hex'),
  'The production package review did not match the authorized rehearsal.');
  requireCheck(isFresh(review.observedAt, now), 'The production package review is stale or invalid.');
  const fixture = review.fixture;
  const identity = parseFixturePackage(fixture?.package);
  requireCheck(identity && Object.keys(fixture).length === 9 && isFixturePackageId(fixture.packageId)
    && fixture.source === identity.settingsUrl && fixture.sourceRepositoryId === null && fixture.inheritsFromSource === false
    && fixture.visibility === 'private' && isDigest(fixture.digest) && isFresh(fixture.observedAt, now),
  'An existing private fixture with current provider evidence is required.');
  requireCheck(hasSingleGrant(fixture.actionsAccess, rehearsalRepositoryId, 'write'),
    'The private fixture requires an explicit Write grant for the rehearsal repository.');
  return { observedAt: review.observedAt, fixturePackage: fixture.package, fixtureDigest: fixture.digest, packageId: fixture.packageId };
}

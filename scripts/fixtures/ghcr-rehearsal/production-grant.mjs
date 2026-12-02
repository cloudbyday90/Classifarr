/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { isDigest, rehearsalRepository, rehearsalRepositoryId, requireCheck } from './registry.mjs';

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

/** Bound the manually reviewed provider evidence to this workflow's checked-out bytes. */
export function verifyProductionGrant(review, workflowBytes, now = Date.now()) {
  const grant = review?.actionsAccess?.[0];
  requireCheck(review && Object.keys(review).length === Object.keys(observedGrant).length + 4
    && Object.entries(observedGrant).every(([field, value]) => review[field] === value)
    && Array.isArray(review.actionsAccess) && review.actionsAccess.length === 1 && grant
    && Object.keys(grant).length === 2 && grant.repositoryId === observedGrant.sourceRepositoryId && grant.role === 'admin'
    && Buffer.isBuffer(workflowBytes) && review.workflowSha256 === createHash('sha256').update(workflowBytes).digest('hex'),
  'The production package review did not match the authorized rehearsal.');
  requireCheck(isFresh(review.observedAt, now), 'The production package review is stale or invalid.');
  const fixture = review.fixture;
  requireCheck(fixture && Object.keys(fixture).length === 6
    && fixture.source === 'https://github.com/users/cloudbyday90/packages/container/classifarr-release-rehearsal/settings'
    && fixture.package === `ghcr.io/${rehearsalRepository}` && fixture.sourceRepositoryId === rehearsalRepositoryId
    && fixture.visibility === 'private' && isDigest(fixture.digest) && isFresh(fixture.observedAt, now),
  'An existing private fixture with current provider evidence is required.');
  return { observedAt: review.observedAt, fixtureDigest: fixture.digest };
}

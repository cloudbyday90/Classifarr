/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { PUBLISHED_IMAGE_REPOSITORIES } from './publishedDigestConsumerSmoke.mjs';

const schema = 'classifarr.release.registry-grant-evidence.v1';
const maxAge = 24 * 60 * 60 * 1000;
const surfaces = {
  'docker.io': {
    repository_access: 'docker_repository_settings',
    credential_scopes: 'docker_credential_settings',
    automation_bindings: 'credential_custody_review',
  },
  'ghcr.io': {
    package_access: 'github_package_settings',
    repository_inheritance: 'github_package_and_repository_settings',
    actions_access: 'github_package_and_workflow_settings',
    credential_scopes: 'github_credential_settings',
    automation_bindings: 'credential_custody_review',
  },
};
const required = PUBLISHED_IMAGE_REPOSITORIES.flatMap(repository =>
  Object.entries(surfaces[repository.split('/')[0]]).map(([surface, source]) => ({ repository, surface, source })));
const capabilities = ['read', 'write', 'delete', 'manage'];
const mutations = capabilities.slice(1);
const coverage = ['complete', 'partial', 'unavailable'];
const identityPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

const validIdentity = value => typeof value === 'string' && value.length === 36 && identityPattern.test(value);
const fields = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const surfaceKey = ({ repository, surface }) => `${repository}:${surface}`;

function instant(value) {
  const timestamp = typeof value === 'string' && value.length === 24 ? Date.parse(value) : NaN;
  requireReceipt(Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value,
    'An exact registry grant review timestamp is required.');
  return timestamp;
}

function validateGrants(grants, state) {
  requireReceipt(Array.isArray(grants) && grants.length <= 128 && (state !== 'unavailable' || grants.length === 0),
    'Invalid registry grant list.');
  const seen = new Set();
  for (const grant of grants) {
    requireReceipt(fields(grant, ['identity', 'capabilities']) && validIdentity(grant.identity) && !seen.has(grant.identity)
      && Array.isArray(grant.capabilities) && grant.capabilities.length > 0 && grant.capabilities.length <= capabilities.length
      && new Set(grant.capabilities).size === grant.capabilities.length
      && [...grant.capabilities].every(capability => capabilities.includes(capability)), 'Invalid or duplicate registry grant.');
    seen.add(grant.identity);
  }
}

function indexEvidence(observations, now) {
  requireReceipt(Array.isArray(observations) && observations.length <= required.length, 'Invalid registry evidence inventory.');
  const indexed = new Map();
  for (const observation of observations) {
    requireReceipt(fields(observation, ['repository', 'surface', 'source', 'collectedAt', 'coverage', 'grants'])
      && PUBLISHED_IMAGE_REPOSITORIES.includes(observation.repository) && typeof observation.surface === 'string'
      && coverage.includes(observation.coverage), 'Invalid registry evidence observation.');
    const expected = required.find(surface =>
      surface.repository === observation.repository && surface.surface === observation.surface);
    requireReceipt(expected && expected.source === observation.source && !indexed.has(surfaceKey(expected)),
      'Unexpected, duplicate, or insufficient-source registry evidence.');
    const collectedAt = instant(observation.collectedAt);
    requireReceipt(collectedAt <= now, 'Registry evidence is dated in the future.');
    validateGrants(observation.grants, observation.coverage);
    indexed.set(surfaceKey(expected), { ...observation, stale: now - collectedAt > maxAge });
  }
  return indexed;
}

function summarizeSurface(surface, observation, publisherId) {
  const status = observation?.stale ? 'stale' : observation?.coverage ?? 'missing';
  const outsidePublisher = { write: 0, delete: 0, manage: 0 };
  const publisherExcess = { delete: 0, manage: 0 };
  let publisherWriteObserved = false;
  for (const grant of observation?.grants ?? []) {
    if (grant.identity === publisherId) {
      publisherWriteObserved ||= status === 'complete' && grant.capabilities.includes('write');
      for (const capability of ['delete', 'manage']) {
        if (grant.capabilities.includes(capability)) publisherExcess[capability]++;
      }
    } else {
      for (const capability of mutations) {
        if (grant.capabilities.includes(capability)) outsidePublisher[capability]++;
      }
    }
  }
  return { ...surface, status, collectedAt: observation?.collectedAt ?? null, publisherWriteObserved, outsidePublisher, publisherExcess };
}

function summarizePublisher(repository, inventory) {
  const observed = new Set(inventory.filter(surface => surface.repository === repository && surface.publisherWriteObserved)
    .map(surface => surface.surface));
  const scopedCredential = observed.has('credential_scopes');
  const providerWriteObserved = repository.startsWith('docker.io/')
    ? scopedCredential && observed.has('repository_access')
    : observed.has('actions_access')
      || (scopedCredential && (observed.has('package_access') || observed.has('repository_inheritance')));
  return { repository, providerWriteObserved, custodyWriteObserved: observed.has('automation_bindings') };
}

/** Evaluate an independently reviewed offline inventory. The report has no mutation authority. */
export function assessReleaseRegistryGrants(evidence, { expectedRevision, publisherIds, now }) {
  requireReceipt(typeof expectedRevision === 'string' && expectedRevision.length === 40 && /^[a-f0-9]{40}$/u.test(expectedRevision)
    && fields(evidence, ['schema', 'sourceRevision', 'observations'])
    && evidence.schema === schema && evidence.sourceRevision === expectedRevision, 'Registry evidence revision or schema mismatch.');
  requireReceipt(fields(publisherIds, PUBLISHED_IMAGE_REPOSITORIES)
    && Object.values(publisherIds).every(value => value === null || validIdentity(value)), 'Invalid publisher designations.');
  const indexed = indexEvidence(evidence.observations, instant(now));
  const inventory = required.map(surface =>
    summarizeSurface(surface, indexed.get(surfaceKey(surface)), publisherIds[surface.repository]));
  const publishers = PUBLISHED_IMAGE_REPOSITORIES.map(repository => summarizePublisher(repository, inventory));
  const complete = publishers.every(publisher => publisher.providerWriteObserved && publisher.custodyWriteObserved)
    && inventory.every(surface => surface.status === 'complete'
      && Object.values(surface.outsidePublisher).every(count => count === 0)
      && Object.values(surface.publisherExcess).every(count => count === 0));
  return { schema: 'classifarr.release.registry-grant-review.v1', sourceRevision: expectedRevision,
    reviewedAt: now, disposition: complete ? 'evidence_complete' : 'open', publishers, inventory };
}

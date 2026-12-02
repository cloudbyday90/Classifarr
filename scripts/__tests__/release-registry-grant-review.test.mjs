/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { assessReleaseRegistryGrants } from '../lib/releaseRegistryGrantReview.mjs';
import { ghcr, hub, subject } from './fixtures/aliasPromotionSyntheticRegistry.mjs';

const now = '2026-12-02T18:00:00.000Z';
const sourceRevision = subject.sourceRevision;
const publisherIds = { [hub]: randomUUID(), [ghcr]: randomUUID() };
const outsideId = randomUUID();
const options = { now, expectedRevision: sourceRevision, publisherIds };
const report = (input, overrides = {}) => assessReleaseRegistryGrants(input, { ...options, ...overrides });
const observation = (repository, surface, source, grants = []) =>
  ({ repository, surface, source, grants, collectedAt: now, coverage: 'complete' });
const grant = (identity, ...capabilities) => ({ identity, capabilities });
const find = (review, repository, surface) => review.inventory.find(row => row.repository === repository && row.surface === surface);

function evidence() {
  return { schema: 'classifarr.release.registry-grant-evidence.v1', sourceRevision, observations: [
    observation(hub, 'repository_access', 'docker_repository_settings', [grant(publisherIds[hub], 'write')]),
    observation(hub, 'credential_scopes', 'docker_credential_settings', [grant(publisherIds[hub], 'read', 'write')]),
    observation(hub, 'automation_bindings', 'credential_custody_review', [
      grant(outsideId, 'read'), grant(publisherIds[hub], 'write'),
    ]),
    observation(ghcr, 'package_access', 'github_package_settings'),
    observation(ghcr, 'repository_inheritance', 'github_package_and_repository_settings'),
    observation(ghcr, 'actions_access', 'github_package_and_workflow_settings', [grant(publisherIds[ghcr], 'write')]),
    observation(ghcr, 'credential_scopes', 'github_credential_settings'),
    observation(ghcr, 'automation_bindings', 'credential_custody_review', [grant(publisherIds[ghcr], 'write')]),
  ] };
}

test('fresh reviewed coverage and designated write access complete the offline review without emitting identity IDs', () => {
  const input = evidence();
  const assessment = report(input);
  assert.equal(assessment.disposition, 'evidence_complete');
  assert.equal(assessment.inventory.length, 8);
  assert.ok(assessment.publishers.every(entry => entry.providerWriteObserved && entry.custodyWriteObserved));
  assert.ok(assessment.inventory.every(entry => entry.status === 'complete'));
  assert.deepEqual(report({ ...input, observations: [...input.observations].reverse() }), assessment);
  const output = JSON.stringify(assessment);
  for (const identity of [...Object.values(publisherIds), outsideId]) assert.equal(output.includes(identity), false);
});

test('missing authorization sources, stale observations and incomplete inventories keep the review open', () => {
  const input = evidence();
  const [repository, , automation, , inherited] = input.observations;
  repository.coverage = 'unavailable';
  repository.grants = [];
  automation.coverage = 'partial';
  inherited.collectedAt = '2026-12-01T17:59:59.999Z';
  input.observations = input.observations.filter(row => row.surface !== 'package_access');
  const assessment = report(input);
  assert.equal(assessment.disposition, 'open');
  assert.equal(find(assessment, hub, 'repository_access').status, 'unavailable');
  assert.equal(find(assessment, hub, 'automation_bindings').status, 'partial');
  assert.equal(find(assessment, ghcr, 'repository_inheritance').status, 'stale');
  assert.equal(find(assessment, ghcr, 'package_access').status, 'missing');
  inherited.collectedAt = '2026-12-01T18:00:00.000Z';
  assert.equal(find(report(input), ghcr, 'repository_inheritance').status, 'complete');
});

test('outside writers, deletion-only and grant managers are reported even when the coverage is partial', () => {
  const input = evidence();
  input.observations[0].grants = [grant(outsideId, 'delete')];
  input.observations[1].grants.push(grant(outsideId, 'write'));
  input.observations[5].coverage = 'partial';
  input.observations[5].grants.push(grant(outsideId, 'manage'));
  const assessment = report(input);
  assert.equal(assessment.disposition, 'open');
  assert.equal(find(assessment, hub, 'repository_access').outsidePublisher.delete, 1);
  assert.equal(find(assessment, hub, 'credential_scopes').outsidePublisher.write, 1);
  assert.equal(find(assessment, ghcr, 'actions_access').outsidePublisher.manage, 1);
  assert.equal(find(assessment, ghcr, 'actions_access').publisherWriteObserved, false);
});

test('empty evidence, unassigned publishers and excessive publisher grants remain open', () => {
  const input = evidence();
  assert.equal(report({ ...input, observations: [] }).disposition, 'open');
  assert.equal(report(input, { publisherIds: { ...publisherIds, [hub]: null } }).disposition, 'open');
  input.observations[1].grants[0].capabilities = ['read'];
  assert.equal(report(input).disposition, 'open');
  input.observations[1].grants[0].capabilities.push('write', 'delete', 'manage');
  const assessment = report(input);
  assert.equal(assessment.disposition, 'open');
  assert.deepEqual(find(assessment, hub, 'credential_scopes').publisherExcess, { delete: 1, manage: 1 });
});

test('provider write evidence and the publisher binding must both confirm the same designation', () => {
  for (const [repository, surface, flag] of [
    [hub, 'repository_access', 'providerWriteObserved'],
    [hub, 'credential_scopes', 'providerWriteObserved'],
    [hub, 'automation_bindings', 'custodyWriteObserved'],
    [ghcr, 'actions_access', 'providerWriteObserved'],
    [ghcr, 'automation_bindings', 'custodyWriteObserved'],
  ]) {
    const input = evidence();
    input.observations.find(row => row.repository === repository && row.surface === surface).grants = [];
    const assessment = report(input);
    assert.equal(assessment.disposition, 'open');
    assert.equal(assessment.publishers.find(entry => entry.repository === repository)[flag], false);
  }
});

test('GHCR credential grants require matching package or inherited access instead of the Actions path', () => {
  const input = evidence();
  const role = grant(publisherIds[ghcr], 'write');
  const row = surface => input.observations.find(observation => observation.repository === ghcr && observation.surface === surface);
  row('actions_access').grants = [];
  row('credential_scopes').grants = [role];
  assert.equal(report(input).disposition, 'open');
  row('package_access').grants = [role];
  assert.equal(report(input).disposition, 'evidence_complete');
  row('package_access').grants = [grant(outsideId, 'read')];
  assert.equal(report(input).disposition, 'open');
  row('repository_inheritance').grants = [role];
  assert.equal(report(input).disposition, 'evidence_complete');
});

test('redirected subjects, wrong source types and duplicate evidence are refused before review', () => {
  for (const patch of [
    { repository: 'ghcr.io/other/classifarr' },
    { source: 'github_package_metadata' },
    { surface: 'package_access' },
    { source: 'credential_custody_review' },
  ]) {
    const input = evidence();
    Object.assign(input.observations[0], patch);
    assert.throws(() => report(input), /registry evidence/iu);
  }
  const input = evidence();
  input.observations[2] = input.observations[0];
  assert.throws(() => report(input), /duplicate/u);
  assert.throws(() => report(evidence(), { expectedRevision: 'b'.repeat(40) }), /revision or schema mismatch/u);
});

test('future timestamps, freeform fields, unknown and duplicate grants, and oversized inventories fail closed', () => {
  for (const patch of [
    { grants: [grant(outsideId, 'push')] },
    { grants: [grant(outsideId, 'delete', 'delete')] },
    { grants: [grant(outsideId, 'write'), grant(outsideId, 'delete')] },
    { grants: [grant(outsideId, 'manage')], coverage: 'unavailable' },
    { grants: Array.from({ length: 129 }, () => grant(randomUUID(), 'read')) },
    { grants: [{ ...grant(outsideId, 'read'), token: 'synthetic-raw-value' }] },
    { collectedAt: '2026-12-02T18:00:00.001Z' },
    { collectedAt: '2026-12-02T18:00:00-05:00' },
  ]) {
    const input = evidence();
    Object.assign(input.observations[0], patch);
    assert.throws(() => report(input), error => error instanceof Error && !error.message.includes('synthetic-raw-value'));
  }
  const input = evidence();
  input.observations.push(input.observations[0]);
  assert.throws(() => report(input), /inventory/u);
});

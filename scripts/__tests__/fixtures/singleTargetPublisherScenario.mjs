/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytes } from '../../lib/localStagingRegistry.mjs';
import { encodeSingleTargetPublisherRequest, singleTargetRequestSchema } from '../../lib/singleTargetPublisherRequest.mjs';
import { writeStagingCopyLayouts } from './stagingCopyOciLayout.mjs';

export const publisherFixtureVersion = 'v1.0.0-fixture';
export const priorPublisherAlias = Buffer.from('prior fixture manifest');

export function openPublisherFixtureStage({ staged, root, sourceProof, sourceKey }, stagingRepository, stageReads = []) {
  const blob = digest => readFileSync(join(staged, 'blobs', 'sha256', digest.slice(7)));
  return { root, sourceProof, sourceKey, registry: {
    name: stagingRepository,
    manifest: async digest => {
      stageReads.push(digest);
      return { bytes: blob(digest) };
    },
    blob: async descriptor => blob(descriptor.digest),
    referrers: async () => [sourceProof],
  } };
}

export function createSingleTargetScenario(directory, owner, { previousDigest = digestBytes(priorPublisherAlias) } = {}) {
  const keys = generateKeyPairSync('ed25519');
  const stagingRepository = `staging.publisher.test/fixtures/${owner}`;
  const name = `registry.publisher.test/fixtures/${owner}`;
  const layout = writeStagingCopyLayouts(directory, { stagingName: stagingRepository, publicName: name });
  const { root, sourceProof, sourceRevision } = layout;
  const blob = digest => readFileSync(join(layout.staged, 'blobs', 'sha256', digest.slice(7)));
  const manifests = JSON.parse(blob(root.digest)).manifests.filter(entry => entry.platform.os === 'linux');
  const requested = { index: root.digest, ...Object.fromEntries(manifests.map(entry => [entry.platform.architecture, entry.digest])) };
  const build = { stagingRepository, sourceRevision, tagObjectId: 'a'.repeat(40), requested, attestationDigest: sourceProof.digest };
  const source = { providerInstance: 'https://source.publisher.test',
    repositoryId: owner === 'one' ? '9007199254740992' : '9007199254740993',
    revision: sourceRevision, workflowIdentity: 'fixture-build', workflowRef: `refs/tags/${publisherFixtureVersion}` };
  const subject = { kind: 'version-build', tagObjectId: build.tagObjectId, buildAttemptId: 'attempt-01' };
  const artifact = { digest: root.digest, provenanceDigest: sourceProof.digest };
  const target = { registryAuthority: 'registry.publisher.test', repositoryPath: `fixtures/${owner}`, reference: publisherFixtureVersion };
  const publish = { schema: singleTargetRequestSchema, source, subject, operation: 'publish-version', artifact, target };
  const attest = { ...publish, operation: 'publish-attestation', ociSubjectDigest: root.digest,
    artifact: { ...artifact, digest: sourceProof.digest }, target: { ...target, reference: sourceProof.digest } };
  const promote = { ...publish, operation: 'promote-alias', target: { ...target, reference: 'latest' },
    subject: { kind: 'release', releaseId: 'release-01', buildAttemptId: subject.buildAttemptId } };
  const retryBuild = { ...publish, subject: { ...subject, buildAttemptId: 'attempt-02' } };
  const nextRelease = { ...promote, subject: { ...promote.subject, releaseId: 'release-02' } };
  const approvals = [publish, attest, promote, retryBuild, nextRelease].map(request => ({ request, build,
    previousDigest: request.operation === 'promote-alias' ? previousDigest : null }));
  const stageReads = [];
  const staged = openPublisherFixtureStage(layout, stagingRepository, stageReads);
  return { ...keys, name, approvals, staged, stageReads, layout, wire: index => encodeSingleTargetPublisherRequest(approvals[index].request, keys.privateKey) };
}

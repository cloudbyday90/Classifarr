/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { PUBLISHED_IMAGE_REPOSITORIES, EXPECTED_RELEASE_REPOSITORY, EXPECTED_SIGNER_WORKFLOW,
  assertSourceRevision } from './publishedDigestConsumerSmoke.mjs';
import { inspectRegistryReference, readRegistryDigest, verifyPromotionGraph } from './releaseRegistryInspection.mjs';
import { ROUTING_PLATFORMS } from './publishedRoutingSubject.mjs';
import { publishDockerHubAlias } from './dockerHubAliasReceiptPublisher.mjs';
import { acquireReleaseAliasAdmission } from './releaseAliasAdmission.mjs';
export { verifyPromotionGraph } from './releaseRegistryInspection.mjs';

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const dockerHubRepository = PUBLISHED_IMAGE_REPOSITORIES.find(repository => repository.startsWith('docker.io/'));

function attest(command, image, revision) {
  command('gh', ['attestation', 'verify', `oci://${image}`, '--repo', EXPECTED_RELEASE_REPOSITORY,
    '--signer-workflow', EXPECTED_SIGNER_WORKFLOW, '--source-digest', revision, '--deny-self-hosted-runners']);
}

function currentDigest(command, repository) {
  // Missing aliases and transport/auth failures all stop; absence is not inferred from CLI text.
  return readRegistryDigest(command, `${repository}:latest`);
}

function assertForwardPromotion(command, repository, current, subject) {
  if (current === subject.digest) return;
  const image = `${repository}@${current}`;
  const index = verifyPromotionGraph(command, image);
  const child = index.manifests.find(item => item.platform?.os === 'linux' && item.platform?.architecture === 'amd64');
  const config = JSON.parse(inspectRegistryReference(command, `${repository}@${child.digest}`, ['--format', '{{json .Image}}']));
  const revision = assertSourceRevision(config?.config?.Labels?.['org.opencontainers.image.revision']);
  attest(command, image, revision);
  // Serialization alone cannot prevent a delayed old run from rolling latest back.
  command('git', ['merge-base', '--is-ancestor', revision, subject.sourceRevision]);
}

function dockerHubReceiptBinding(subject, evidence) {
  const platforms = Object.fromEntries(subject.routingSubjects.map(({ platform, manifestDigest }) =>
    [platform.split('/')[1], manifestDigest]));
  return { publisherRepository: EXPECTED_RELEASE_REPOSITORY.toLowerCase(),
    publisherRepositoryId: evidence.publisherRepositoryId, releaseId: String(subject.releaseId),
    sourceRevision: subject.sourceRevision, operation: 'promote_alias',
    target: { registry: 'docker.io', repository: dockerHubRepository.slice('docker.io/'.length), tag: 'latest' },
    requested: { index: subject.digest, ...platforms } };
}

/** Both registries preflight before writing. Opt-in evidence requires durable admission. */
export function promoteReleaseImages({ subject, command, write = false, record = () => {}, dockerHubEvidence }) {
  assertSourceRevision(subject.sourceRevision);
  assert.match(subject.digest, digestPattern);
  const receipt = { schemaVersion: 'classifarr.release.image-promotion.v2', status: 'checking',
    tag: subject.tag, sourceRevision: subject.sourceRevision, digest: subject.digest,
    releaseId: subject.releaseId, phase: 'preflight', activeRepository: null, registries: [] };
  const phase = (name, repository) => {
    receipt.phase = name; receipt.activeRepository = repository; record(receipt);
  };
  record(receipt);
  try {
    const publishEvidence = write && dockerHubEvidence?.enabled === true;
    const routingSubjects = publishEvidence ? subject.routingSubjects : [];
    if (publishEvidence) {
      assert.deepEqual(routingSubjects.map(entry => entry.platform).sort(), ROUTING_PLATFORMS);
      assert.ok(typeof subject.releaseId === 'string' || Number.isSafeInteger(subject.releaseId));
    }
    const binding = publishEvidence ? dockerHubReceiptBinding(subject, dockerHubEvidence) : null;
    for (const repository of PUBLISHED_IMAGE_REPOSITORIES) {
      const image = `${repository}@${subject.digest}`;
      phase('candidate_provenance', repository);
      attest(command, image, subject.sourceRevision);
      phase('candidate_graph', repository);
      verifyPromotionGraph(command, image, { routingSubjects });
      phase('current_alias', repository);
      const current = currentDigest(command, repository);
      phase('source_ancestry', repository);
      assertForwardPromotion(command, repository, current, subject);
      receipt.registries.push({ repository, previousDigest: current, status: 'preflight_passed' });
    }
    let settleAdmission;
    if (publishEvidence) {
      phase('alias_admission', dockerHubRepository);
      settleAdmission = acquireReleaseAliasAdmission(binding, dockerHubEvidence.admissionStore);
    }
    // Recheck the pair before the first mutation; all workflow writers share one lock.
    for (const registry of receipt.registries) {
      phase('alias_recheck', registry.repository);
      assert.equal(currentDigest(command, registry.repository), registry.previousDigest);
    }
    if (!write) {
      receipt.status = 'dry_run_passed';
      phase('complete', null);
      return receipt;
    }
    let hubResult;
    for (const registry of receipt.registries) {
      phase('alias_recheck', registry.repository);
      assert.equal(currentDigest(command, registry.repository), registry.previousDigest);
      registry.status = 'write_started';
      phase('alias_write', registry.repository);
      const copyAlias = () => {
        command('docker', ['buildx', 'imagetools', 'create', '--tag', `${registry.repository}:latest`,
          `${registry.repository}@${subject.digest}`], 300_000);
      };
      const verifyAlias = () => {
        phase('alias_verification', registry.repository);
        assert.equal(currentDigest(command, registry.repository), subject.digest);
        verifyPromotionGraph(command, `${registry.repository}@${subject.digest}`, { routingSubjects });
      };
      if (publishEvidence && registry.repository === dockerHubRepository) {
        hubResult = publishDockerHubAlias({ ...dockerHubEvidence, beforeDigest: registry.previousDigest, binding,
          writeAlias: () => {
            assert.equal(currentDigest(command, registry.repository), registry.previousDigest);
            copyAlias();
          },
          verifyAlias: () => {
            verifyAlias();
            assert.equal(currentDigest(command, registry.repository), subject.digest);
          } });
        assert.equal(hubResult.replayed, false);
      } else {
        if (registry.previousDigest !== subject.digest) copyAlias();
        verifyAlias();
      }
      phase('native_pull', registry.repository);
      command('docker', ['pull', `${registry.repository}:latest`], 300_000);
      assert.equal(currentDigest(command, registry.repository), subject.digest);
      registry.status = 'verified';
      record(receipt);
    }
    if (settleAdmission) {
      for (const registry of receipt.registries) {
        phase('alias_recheck', registry.repository);
        assert.equal(currentDigest(command, registry.repository), subject.digest);
      }
      phase('alias_settlement', null);
      settleAdmission(hubResult);
    }
    receipt.status = 'passed';
    phase('complete', null);
    return receipt;
  } catch {
    receipt.status = 'failed';
    record(receipt);
    throw new Error('release_image_promotion_failed');
  }
}

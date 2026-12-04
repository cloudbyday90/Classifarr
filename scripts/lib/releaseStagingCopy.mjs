/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { verify } from 'node:crypto';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { ROUTING_PLATFORMS } from './publishedRoutingSubject.mjs';
import { candidateTag, createLocalStagingRegistry, decodeCopyJson, indexMediaType, manifestMediaType,
  verifyCopyDescriptor, versionTag } from './localStagingRegistry.mjs';
import { createStagedCopyPredicate, matchesStagedCopyPredicate, stagedCopyPredicateType } from './stagedCopyAttestation.mjs';

export const inTotoType = 'application/vnd.in-toto+json';
export const fixtureSignatureType = 'application/vnd.classifarr.fixture-signature.v1+json';
export const statementType = 'https://in-toto.io/Statement/v1';
export const provenanceType = 'https://slsa.dev/provenance/v1';
const descriptorEqual = (left, right) => left?.digest === right.digest && left.size === right.size && left.mediaType === right.mediaType;

async function readManifest(registry, descriptor, mediaType) {
  const { bytes } = await registry.manifest(descriptor.digest);
  verifyCopyDescriptor(descriptor, bytes, mediaType);
  const document = decodeCopyJson(bytes);
  requireReceipt(document?.schemaVersion === 2 && document.mediaType === mediaType, 'Unexpected OCI manifest format.');
  return { document, bytes };
}

async function verifyManifestBlobs(registry, manifest) {
  requireReceipt(Array.isArray(manifest.layers) && manifest.layers.length > 0 && manifest.layers.length <= 4,
    'Unexpected synthetic OCI layer inventory.');
  await registry.blob(manifest.config);
  return Promise.all(manifest.layers.map(descriptor => registry.blob(descriptor)));
}

function subjectsMatch(statement, name, digest) {
  return Array.isArray(statement?.subject) && statement.subject.length === 1 && statement.subject[0]?.name === name
    && statement.subject[0].digest?.sha256 === digest.slice(7);
}

async function verifyBuildGraph(registry, root, sourceRevision) {
  const { document: index, bytes } = await readManifest(registry, root, indexMediaType);
  requireReceipt(Array.isArray(index.manifests) && index.manifests.length === 4
    && index.manifests.every(entry => entry !== null && typeof entry === 'object')
    && new Set(index.manifests.map(entry => entry.digest)).size === 4, 'Unexpected synthetic platform graph.');
  const images = ROUTING_PLATFORMS.map(platform => {
    const matches = index.manifests.filter(entry => `${entry.platform?.os}/${entry.platform?.architecture}` === platform);
    requireReceipt(matches.length === 1, 'The copied platform inventory is incomplete.');
    return matches[0];
  });
  for (const image of images) {
    const { document } = await readManifest(registry, image, manifestMediaType);
    await verifyManifestBlobs(registry, document);
    const attachments = index.manifests.filter(entry => entry.platform?.os === 'unknown' && entry.platform?.architecture === 'unknown'
      && entry.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest'
      && entry.annotations?.['vnd.docker.reference.digest'] === image.digest);
    requireReceipt(attachments.length === 1, 'An embedded BuildKit attestation is missing.');
    const { document: attestation } = await readManifest(registry, attachments[0], manifestMediaType);
    const layers = await verifyManifestBlobs(registry, attestation);
    const statement = decodeCopyJson(layers[0]);
    requireReceipt(layers.length === 1 && attestation.layers[0].mediaType === inTotoType
      && statement?._type === statementType && statement.predicateType === provenanceType
      && statement.predicate?.sourceRevision === sourceRevision
      && subjectsMatch(statement, 'fixture-image', image.digest), 'An embedded attestation has the wrong subject or predicate.');
  }
  return bytes;
}

async function verifyReferrers(registry, root, observed, expected) {
  requireReceipt(observed.length === expected.length && expected.every(entry =>
    observed.filter(descriptor => descriptorEqual(descriptor, entry.descriptor) && descriptor.artifactType === fixtureSignatureType).length === 1),
  'Expected OCI referrers are missing or inexact.');
  for (const { descriptor, name, key, predicateType, matchesPredicate } of expected) {
    const { document } = await readManifest(registry, descriptor, manifestMediaType);
    requireReceipt(descriptorEqual(document.subject, root) && document.artifactType === fixtureSignatureType,
      'An external referrer points to the wrong OCI subject.');
    const layers = await verifyManifestBlobs(registry, document);
    const proof = decodeCopyJson(layers[0]);
    const signature = typeof proof?.signature === 'string' ? Buffer.from(proof.signature, 'base64') : Buffer.alloc(0);
    requireReceipt(layers.length === 1 && document.layers[0].mediaType === fixtureSignatureType
      && proof?.statement?._type === statementType && proof.statement.predicateType === predicateType
      && matchesPredicate(proof.statement.predicate) && subjectsMatch(proof.statement, name, root.digest)
      && signature.length === 64 && verify(null, Buffer.from(JSON.stringify(proof.statement)), key, signature),
    'A synthetic signature does not bind the expected repository, predicate and digest.');
  }
}

/** Verify the enrolled build before issuing a local publisher permit. */
export async function verifyStagedPublisherArtifact(build, { registry, root, sourceProof, sourceKey }) {
  requireReceipt(registry.name === build.stagingRepository && root.digest === build.requested.index &&
    sourceProof.digest === build.attestationDigest, 'The staged artifact differs from its enrollment.');
  // Verify adapter-returned blob bytes here as well as the manifest bytes checked by readManifest.
  const checkedRegistry = {
    manifest: reference => registry.manifest(reference),
    async blob(descriptor) {
      const bytes = await registry.blob(descriptor);
      verifyCopyDescriptor(descriptor, bytes);
      return bytes;
    },
  };
  const index = decodeCopyJson(await verifyBuildGraph(checkedRegistry, root, build.sourceRevision));
  for (const architecture of ['amd64', 'arm64']) {
    const entry = index.manifests.find(item => item.platform?.os === 'linux' && item.platform?.architecture === architecture);
    requireReceipt(entry?.digest === build.requested[architecture], 'A staged platform digest differs from its enrollment.');
  }
  await verifyReferrers(checkedRegistry, root, await registry.referrers(root.digest), [
    { descriptor: sourceProof, name: build.stagingRepository, key: sourceKey, predicateType: provenanceType,
      matchesPredicate: predicate => predicate?.sourceRevision === build.sourceRevision },
  ]);
}

/** Single-writer, loopback-only rehearsal. The proof and tool callbacks are supplied by the fixture. */
export async function qualifyLocalStagingCopy({ stagingOrigin, publicOrigin, root, sourceProof, sourceKey, destinationKey,
  sourceRevision, copy, attachPublicProof }) {
  requireReceipt(stagingOrigin !== publicOrigin
    && typeof sourceRevision === 'string' && sourceRevision.length === 40 && /^[a-f0-9]{40}$/u.test(sourceRevision),
  'Separate synthetic registries and evidence are required.');
  const staging = createLocalStagingRegistry(stagingOrigin, 'fixture/staging');
  const target = createLocalStagingRegistry(publicOrigin, 'fixture/public');
  const expectedCopy = createStagedCopyPredicate({ sourceRepository: staging.name, destinationRepository: target.name, digest: root.digest });
  const copied = [{ descriptor: sourceProof, name: staging.name, key: sourceKey, predicateType: provenanceType,
    matchesPredicate: predicate => predicate?.sourceRevision === sourceRevision }];

  async function verifyDestinationReferrers(copyRequired) {
    const observed = await target.referrers(root.digest);
    const copyProof = observed.find(descriptor => !descriptorEqual(descriptor, sourceProof));
    requireReceipt(copyProof || !copyRequired, 'Expected OCI referrers are missing or inexact.');
    const expected = copyProof ? [...copied, { descriptor: copyProof, name: target.name, key: destinationKey,
      predicateType: stagedCopyPredicateType, matchesPredicate: predicate => matchesStagedCopyPredicate(predicate, expectedCopy) }] : copied;
    await verifyReferrers(target, root, observed, expected);
    return Boolean(copyProof);
  }

  async function versionExists() {
    const current = await target.manifest(versionTag);
    requireReceipt(!current || current.digest === root.digest, 'The destination version tag already points to a different digest.');
    return current !== null;
  }

  const alreadyPublished = await versionExists();
  await verifyBuildGraph(staging, root, sourceRevision);
  await verifyReferrers(staging, root, await staging.referrers(root.digest), copied);
  if (!alreadyPublished) {
    await copy(`${staging.name}@${root.digest}`, `${target.name}:${candidateTag}`);
    const candidate = await target.manifest(candidateTag);
    requireReceipt(candidate?.digest === root.digest, 'The copied candidate tag is missing or inexact.');
    await verifyBuildGraph(target, root, sourceRevision);
    // A verified destination proof can survive an interrupted scratch attempt.
    if (!await verifyDestinationReferrers(false)) await attachPublicProof(target.name);
  }
  const bytes = await verifyBuildGraph(target, root, sourceRevision);
  await verifyDestinationReferrers(true);
  if (!await versionExists()) await target.publishVersion(root, bytes);
  requireReceipt(await versionExists(), 'The independently read version tag is missing.');
  return { status: 'synthetic_copy_verified', digest: root.digest, replayed: alreadyPublished };
}

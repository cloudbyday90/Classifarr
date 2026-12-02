/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytes, indexMediaType, manifestMediaType } from '../../lib/localStagingRegistry.mjs';
import { fixtureSignatureType, inTotoType, provenanceType, statementType } from '../../lib/releaseStagingCopy.mjs';
import { createStagedCopyPredicate, stagedCopyPredicateType } from '../../lib/stagedCopyAttestation.mjs';

const configType = 'application/vnd.oci.image.config.v1+json';
const emptyType = 'application/vnd.oci.empty.v1+json';
const layerType = 'application/vnd.oci.image.layer.v1.tar';
const sourceRevision = 'a'.repeat(40);

function statement(name, digest) {
  return { _type: statementType, subject: [{ name, digest: { sha256: digest.slice(7) } }],
    predicateType: provenanceType, predicate: { sourceRevision } };
}

export function writeStagingCopyLayouts(directory, { stagingName, publicName, badEmbedded = false, wrongRevision = false,
  invalidPublicSignature = false, wrongCopySource = false, version = 'fixture' }) {
  const contents = new Map();
  const builder = generateKeyPairSync('ed25519');
  const copier = generateKeyPairSync('ed25519');
  function record(mediaType, content) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(JSON.stringify(content));
    const digest = digestBytes(bytes);
    contents.set(digest.slice(7), bytes);
    return { digest, size: bytes.length, mediaType };
  }
  const layer = record(layerType, Buffer.alloc(1024)); // Empty tar archive with its two end-of-archive blocks.
  const images = ['amd64', 'arm64'].map(architecture => {
    const platform = { os: 'linux', architecture };
    const config = record(configType, { ...platform, rootfs: { type: 'layers', diff_ids: [layer.digest] } });
    const manifest = record(manifestMediaType, { schemaVersion: 2, mediaType: manifestMediaType, config, layers: [layer] });
    return { ...manifest, platform };
  });
  const empty = record(emptyType, {});
  const attestations = images.map(image => {
    const wrongSubject = badEmbedded && image.platform.architecture === 'amd64';
    const document = statement('fixture-image', wrongSubject ? layer.digest : image.digest);
    if (wrongRevision) document.predicate.sourceRevision = 'b'.repeat(40);
    const evidence = record(inTotoType, document);
    const attestation = record(manifestMediaType, { schemaVersion: 2, mediaType: manifestMediaType, config: empty,
      layers: [evidence] });
    return { ...attestation, platform: { os: 'unknown', architecture: 'unknown' },
      annotations: { 'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': image.digest } };
  });
  const root = record(indexMediaType, { schemaVersion: 2, mediaType: indexMediaType, manifests: [...images, ...attestations],
    annotations: { 'org.opencontainers.image.version': version } });

  function attach(document, key) {
    const signature = sign(null, Buffer.from(JSON.stringify(document)), key).toString('base64');
    const proof = record(fixtureSignatureType, { statement: document, signature });
    const descriptor = record(manifestMediaType, { schemaVersion: 2, mediaType: manifestMediaType,
      artifactType: fixtureSignatureType, subject: root, config: empty, layers: [proof] });
    return { ...descriptor, artifactType: fixtureSignatureType };
  }
  const sourceProof = attach(statement(stagingName, root.digest), builder.privateKey);

  function writeLayout(name, manifests) {
    const layout = join(directory, name);
    const blobs = join(layout, 'blobs', 'sha256');
    mkdirSync(blobs, { recursive: true });
    writeFileSync(join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));
    writeFileSync(join(layout, 'index.json'), JSON.stringify({ schemaVersion: 2, mediaType: indexMediaType, manifests }));
    for (const [digest, bytes] of contents) writeFileSync(join(blobs, digest), bytes);
    return layout;
  }
  return { root, layer, sourceProof, sourceKey: builder.publicKey, destinationKey: copier.publicKey, sourceRevision,
    staged: writeLayout('staged', [root, sourceProof]),
    signCopy() {
      const copyStatement = { ...statement(publicName, root.digest), predicateType: stagedCopyPredicateType,
        predicate: createStagedCopyPredicate({ sourceRepository: wrongCopySource ? `${stagingName}-different` : stagingName,
          destinationRepository: publicName, digest: root.digest }) };
      const proof = attach(copyStatement, invalidPublicSignature ? builder.privateKey : copier.privateKey);
      return { path: writeLayout('public-proof', [proof]), digest: proof.digest };
    } };
}

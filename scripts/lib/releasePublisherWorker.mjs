/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { verifyStagedPublisherArtifact } from './releaseStagingCopy.mjs';

const providers = ['hub', 'ghcr'];

function operationReferences({ build, operation, previousLatest }, slot) {
  const version = { kind: 'version', reference: build.versionTag };
  const attestation = { kind: 'attestation', reference: build.requested.index };
  if (operation === 'publish_version_tag') {
    return { address: version, desired: build.requested.index, before: null, prerequisites: [] };
  }
  const versionProof = [version, build.requested.index];
  if (operation === 'publish_attestation') {
    return { address: attestation, desired: build.attestationDigest, before: null, prerequisites: [versionProof] };
  }
  return { address: { kind: 'alias', reference: 'latest' }, desired: build.requested.index, before: previousLatest[slot],
    prerequisites: [versionProof, [attestation, build.attestationDigest]] };
}

/** Local adapters are bound by exact staging and destination names. No network transport is installed here. */
export function createLocalPublisherWorker({ queue, stagedArtifacts, registries }) {
  async function settleProvider(id, owner, request, slot) {
    const { authority, repository } = request.destinations[slot];
    const registry = registries.get(`${authority}/${repository}`);
    requireReceipt(registry, 'Missing synthetic registry adapter.');
    const { address, desired, before, prerequisites } = operationReferences(request, slot);
    for (const [reference, digest] of prerequisites) {
      requireReceipt(await registry.read(reference) === digest, 'A verified publication prerequisite changed.');
    }
    const current = await registry.read(address);
    requireReceipt(current === desired || current === before, 'The provider contains conflicting evidence.');
    if (!queue.beginProvider(id, owner, slot)) return false;
    if (current !== desired) await registry.write(address, desired);
    requireReceipt(await registry.read(address) === desired, 'Provider readback differs from the publisher request.');
    queue.verifyProvider(id, owner, slot);
    return true;
  }

  return {
    async run(id) {
      const request = queue.readQueued(id);
      if (!request) return queue.inspect(id);
      const staged = stagedArtifacts.get(request.build.requested.index);
      requireReceipt(staged, 'Missing enrolled staged artifact.');
      await verifyStagedPublisherArtifact(request.build, staged);
      const { owner, reason } = queue.start(id);
      if (!owner) return { ...queue.inspect(id), reason };
      for (const slot of providers) {
        let verified;
        try {
          verified = await settleProvider(id, owner, request, slot);
        } catch {
          // A reply lost after dispatch is unresolved even if the registry applied the write.
          return queue.stop(id, owner, false);
        }
        if (!verified) return queue.stop(id, owner, true);
      }
      return queue.inspect(id);
    },
  };
}

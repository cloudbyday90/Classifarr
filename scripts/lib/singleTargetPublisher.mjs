/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { digestBytes, verifyCopyDescriptor } from './localStagingRegistry.mjs';
import { verifyStagedPublisherArtifact } from './releaseStagingCopy.mjs';

export const singleTargetStageKey = build => `${build.stagingRepository}@${build.requested.index}`;

async function readDigest(registry, reference) {
  const bytes = await registry.read(reference);
  if (bytes === null) return null;
  requireReceipt(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1024 * 1024,
    'Single-target readback is unavailable.');
  return digestBytes(bytes);
}

async function prerequisitesMatch(registry, request, build) {
  if (request.operation === 'publish-version') return true;
  const version = request.source.workflowRef.slice('refs/tags/'.length);
  if (await readDigest(registry, version) !== build.requested.index) return false;
  return request.operation !== 'promote-alias' ||
    await readDigest(registry, build.attestationDigest) === build.attestationDigest;
}

/** Disabled local rehearsal. Every approved registry name resolves to one prebound adapter. */
export function createSingleTargetPublisher({ store, stagedArtifacts, registries }) {
  async function verifyStage(approval) {
    const { build } = approval;
    const staged = await stagedArtifacts.get(singleTargetStageKey(build), approval);
    requireReceipt(staged, 'Missing enrolled single-target staged artifact.');
    await verifyStagedPublisherArtifact(build, staged);
    return staged;
  }
  function heldStatus(admitted) {
    if (admitted.state !== 'held' || !stagedArtifacts.status) return admitted;
    const { reason } = stagedArtifacts.status(store.readApproval(admitted.id));
    return reason ? { ...admitted, reason } : admitted;
  }

  return {
    async stage(raw) {
      requireReceipt(typeof stagedArtifacts.status === 'function', 'Explicit staging requires durable artifact custody.');
      const admitted = store.admit(raw);
      if (admitted.state !== 'queued') return heldStatus(admitted);
      const approval = store.readApproval(admitted.id);
      await verifyStage(approval);
      requireReceipt(stagedArtifacts.status(approval).state === 'staged', 'The artifact custody commit was not confirmed.');
      return { ...admitted, artifact: 'verified' };
    },
    async run(raw) {
      const admitted = store.admit(raw);
      const { id } = admitted;
      if (admitted.state !== 'queued') return heldStatus(admitted);
      const claimed = store.claim(id);
      if (!claimed.owner) return claimed;
      const { owner, approval: { request, build, previousDigest, registry: name } } = claimed;
      let observed;
      try {
        const registry = registries.get(name);
        requireReceipt(registry?.name === name, 'Missing prebound single-target registry.');
        const staged = await verifyStage(claimed.approval);
        if (!await prerequisitesMatch(registry, request, build)) return store.park(id, owner, 'prerequisites');
        const desired = request.artifact.digest;
        const { reference } = request.target;
        const current = await readDigest(registry, reference);
        if (current === desired) {
          observed = current;
        } else {
          requireReceipt(current === previousDigest, 'Single-target prior reference changed.');
          const descriptor = request.operation === 'publish-attestation' ? staged.sourceProof : staged.root;
          const { bytes } = await staged.registry.manifest(descriptor.digest);
          verifyCopyDescriptor(descriptor, bytes);
          requireReceipt(descriptor.digest === desired, 'The staged manifest is inexact.');
          if (!store.beginWrite(id, owner)) return store.park(id, owner, 'paused');
          await registry.put(reference, { bytes, mediaType: descriptor.mediaType });
          observed = await readDigest(registry, reference);
          requireReceipt(observed === desired, 'Single-target independent readback differs.');
        }
      } catch {
        // A lost response leaves this exact effect held, even when the adapter applied it.
        return heldStatus(store.hold(id, owner));
      }
      return store.settle(id, owner, observed);
    },
  };
}

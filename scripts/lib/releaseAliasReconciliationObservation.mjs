/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { PUBLISHED_IMAGE_REPOSITORIES } from './publishedDigestConsumerSmoke.mjs';
import { ROUTING_PLATFORMS } from './publishedRoutingSubject.mjs';
import { attestPromotionImage, readRegistryDigest, verifyPromotionGraph } from './releaseRegistryInspection.mjs';

/** Observe the fixed alias pair with inspection, attestation and pull commands only. */
export function observeReleaseAliasPair(binding, routingSubjects, command) {
  const { index: digest } = binding.requested;
  const run = (...args) => {
    const output = command(...args);
    assert.equal(typeof output, 'string');
    return output;
  };
  const checkAliases = () => PUBLISHED_IMAGE_REPOSITORIES.map(repository => {
    const aliasDigest = readRegistryDigest(run, `${repository}:latest`);
    assert.equal(aliasDigest, digest);
    return { repository, digest: aliasDigest };
  });

  try {
    assert.deepEqual(routingSubjects.map(entry => entry.platform).sort(), ROUTING_PLATFORMS);
    for (const { platform, manifestDigest } of routingSubjects) {
      assert.equal(manifestDigest, binding.requested[platform.split('/')[1]]);
    }
    checkAliases();
    for (const repository of PUBLISHED_IMAGE_REPOSITORIES) {
      const image = `${repository}@${digest}`;
      attestPromotionImage(run, image, binding.sourceRevision);
      verifyPromotionGraph(run, image, { routingSubjects });
      run('docker', ['pull', image], 300_000);
    }
    return checkAliases();
  } catch {
    throw new Error('Release alias pair could not be independently verified.');
  }
}

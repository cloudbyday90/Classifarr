/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { verifySignerLinkedFixtureMetadata } from './package-metadata.mjs';
import { createRegistryCheck } from './registry.mjs';

const fixture = Object.freeze({
  fixturePackage: 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1',
  packageId: '17532693',
  tag: 'run-47004470272-1',
  digest: 'sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3',
});

export async function verifyPublishedFixtureSubject({ env, request }) {
  const { fixturePackage, packageId } = fixture;
  const token = env.REHEARSAL_TOKEN;
  const metadata = await verifySignerLinkedFixtureMetadata({ fixturePackage, packageId, token, request });
  const registry = createRegistryCheck({ fixturePackage, actor: env.GITHUB_ACTOR, token, request });
  return { subject: { ...fixture, ...metadata }, registry };
}

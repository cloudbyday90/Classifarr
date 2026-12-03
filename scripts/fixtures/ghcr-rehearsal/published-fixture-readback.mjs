/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { verifySignerLinkedFixtureMetadata } from './package-metadata.mjs';
import { createRegistryCheck, RehearsalCheckError, requireCheck, requireRehearsalContext } from './registry.mjs';

const fixture = Object.freeze({
  fixturePackage: 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1',
  packageId: '17532693',
  tag: 'run-47004470272-1',
  digest: 'sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3',
});

export async function readPublishedFixture({ env, request = fetch }) {
  requireRehearsalContext(env, 'read-ghcr-published-fixture.yml');
  requireCheck(env.GITHUB_RUN_ATTEMPT === '1', 'Published fixture readback requires a first attempt.');
  function readOnlyRequest(url, options) {
    requireCheck(options.method === 'GET', 'Published fixture readback accepts only GET requests.');
    return request(url, options);
  }

  const { fixturePackage, packageId, tag, digest } = fixture;
  const token = env.REHEARSAL_TOKEN;
  const metadata = await verifySignerLinkedFixtureMetadata({ fixturePackage, packageId, token, request: readOnlyRequest });
  const registry = createRegistryCheck({ fixturePackage, actor: env.GITHUB_ACTOR, token, request: readOnlyRequest });
  await registry.verifyPublishedFixture(tag, digest);
  return { result: 'published_fixture_readback_verified', fixturePackage, tag, digest, ...metadata, anonymousPull: 'denied' };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await readPublishedFixture({ env: process.env })));
  } catch (error) {
    console.error(error instanceof RehearsalCheckError ? error.message : 'Published GHCR fixture readback failed.');
    process.exitCode = 1;
  }
}

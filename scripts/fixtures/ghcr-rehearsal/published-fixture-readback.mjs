/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { verifyPublishedFixtureSubject } from './published-fixture.mjs';
import { RehearsalCheckError, requireCheck, requireRehearsalContext } from './registry.mjs';

export async function readPublishedFixture({ env, request = fetch }) {
  requireRehearsalContext(env, 'read-ghcr-published-fixture.yml');
  requireCheck(env.GITHUB_RUN_ATTEMPT === '1', 'Published fixture readback requires a first attempt.');
  function readOnlyRequest(url, options) {
    requireCheck(options.method === 'GET', 'Published fixture readback accepts only GET requests.');
    return request(url, options);
  }

  const { subject, registry } = await verifyPublishedFixtureSubject({ env, request: readOnlyRequest });
  await registry.verifyPublishedFixture(subject.tag, subject.digest);
  return { result: 'published_fixture_readback_verified', ...subject, anonymousPull: 'denied' };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await readPublishedFixture({ env: process.env })));
  } catch (error) {
    console.error(error instanceof RehearsalCheckError ? error.message : 'Published GHCR fixture readback failed.');
    process.exitCode = 1;
  }
}

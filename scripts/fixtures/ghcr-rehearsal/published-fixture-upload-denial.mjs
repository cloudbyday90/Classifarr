/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { verifyPublishedFixtureSubject } from './published-fixture.mjs';
import { RehearsalCheckError, requireCheck, requireRehearsalContext } from './registry.mjs';

export async function checkPublishedFixtureUploadDenial({ env, request = fetch }) {
  requireRehearsalContext(env, 'check-ghcr-fixture-upload-denial.yml');
  requireCheck(env.GITHUB_RUN_ATTEMPT === '1', 'Published fixture upload denial requires a first attempt.');
  const { subject, registry } = await verifyPublishedFixtureSubject({ env, request });
  const readerPush = await registry.verifyPublishedFixtureUploadDenial(subject.tag, subject.digest);
  return {
    result: 'published_fixture_upload_denial_verified', ...subject, readerPush, anonymousPull: 'denied',
    signerRevision: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await checkPublishedFixtureUploadDenial({ env: process.env })));
  } catch (error) {
    console.error(error instanceof RehearsalCheckError ? error.message : 'Published fixture upload denial was inconclusive.');
    process.exitCode = 1;
  }
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { appendFileSync, readFileSync } from 'node:fs';
import { createRegistryCheck, isDigest, rehearsalTag, RehearsalCheckError, requireCheck } from './registry.mjs';

async function run() {
  const env = process.env;
  const tag = rehearsalTag(env);
  const mode = process.argv[2];
  if (mode === 'tag') {
    console.log(tag);
    return;
  }
  if (mode === 'record-push') {
    const metadata = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    const digest = metadata['containerimage.digest'];
    requireCheck(isDigest(digest), 'Buildx did not report an exact manifest digest.');
    appendFileSync(env.GITHUB_OUTPUT, `digest=${digest}\n`);
    console.log(JSON.stringify({ result: 'fixture_pushed', tag, digest }));
    return;
  }
  const check = createRegistryCheck({ actor: env.GITHUB_ACTOR, token: env.REHEARSAL_TOKEN });
  if (mode === 'writer-scope') {
    await check.requireProductionPushDenied();
    console.log(JSON.stringify({ result: 'production_push_scope_denied', tag }));
    return;
  }
  if (mode === 'fixture-writer-scope') {
    await check.requireFixtureWriterScope();
    console.log(JSON.stringify({ result: 'fixture_writer_scope_issued', tag }));
    return;
  }
  requireCheck(mode === 'reader', 'Unexpected rehearsal command.');
  await check.requireFixturePushDenied();
  await check.requireAnonymousFixturePullDenied();
  await check.verifyFixture(tag, env.WRITER_DIGEST);
  const result = { result: 'private_fixture_verified', tag, digest: env.WRITER_DIGEST, readerPush: 'denied', anonymousPull: 'denied' };
  console.log(JSON.stringify(result));
  appendFileSync(env.GITHUB_STEP_SUMMARY, `Verified private GHCR fixture \`${tag}@${env.WRITER_DIGEST}\`. Reader push and anonymous pull scopes were denied.\n`);
}

try {
  await run();
} catch (error) {
  console.error(error instanceof RehearsalCheckError ? error.message : 'GHCR rehearsal check failed.');
  process.exitCode = 1;
}

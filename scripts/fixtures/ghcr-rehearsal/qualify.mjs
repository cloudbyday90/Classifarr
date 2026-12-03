/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { appendFileSync, readFileSync } from 'node:fs';
import { verifyFixtureMetadata } from './package-metadata.mjs';
import { verifyProductionGrant } from './production-grant.mjs';
import { createRegistryCheck, isDigest, rehearsalTag, RehearsalCheckError, requireCheck } from './registry.mjs';

async function run() {
  const env = process.env;
  const tag = rehearsalTag(env);
  const mode = process.argv[2];
  if (mode === 'tag') {
    console.log(tag);
    return;
  }
  requireCheck(['grant-review', 'record-push', 'fixture-writer-scope', 'reader'].includes(mode), 'Unexpected rehearsal command.');
  const record = JSON.parse(readFileSync(new URL('./production-grant-review.json', import.meta.url), 'utf8'));
  const workflow = readFileSync(new URL('./.github/workflows/qualify-ghcr.yml', import.meta.url));
  const { observedAt, fixturePackage, fixtureDigest, packageId } = verifyProductionGrant(record, workflow);
  if (mode === 'grant-review') {
    const check = createRegistryCheck({ fixturePackage, actor: env.GITHUB_ACTOR, token: env.REHEARSAL_TOKEN });
    await check.verifyPrivateBaseline(fixtureDigest);
    const metadata = await verifyFixtureMetadata({ fixturePackage, packageId, token: env.REHEARSAL_TOKEN });
    console.error(JSON.stringify({ result: 'production_grant_and_private_fixture_verified', tag, observedAt, fixturePackage, fixtureDigest, ...metadata }));
    console.log(fixturePackage);
    return;
  }
  if (mode === 'record-push') {
    const metadata = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    const digest = metadata['containerimage.digest'];
    requireCheck(isDigest(digest), 'Buildx did not report an exact manifest digest.');
    appendFileSync(env.GITHUB_OUTPUT, `digest=${digest}\npackage=${fixturePackage}\n`);
    console.log(JSON.stringify({ result: 'fixture_pushed', fixturePackage, tag, digest }));
    return;
  }
  if (mode === 'reader') requireCheck(env.WRITER_PACKAGE === fixturePackage, 'Writer result did not match the reviewed fixture package.');
  const check = createRegistryCheck({ fixturePackage, actor: env.GITHUB_ACTOR, token: env.REHEARSAL_TOKEN });
  if (mode === 'fixture-writer-scope') {
    await check.requireFixtureWriterScope();
    console.log(JSON.stringify({ result: 'fixture_writer_scope_issued', fixturePackage, tag }));
    return;
  }
  const metadata = await verifyFixtureMetadata({ fixturePackage, packageId, token: env.REHEARSAL_TOKEN });
  const restrictions = await check.verifyFixture(tag, env.WRITER_DIGEST);
  const result = { result: 'private_fixture_verified', fixturePackage, tag, digest: env.WRITER_DIGEST, ...restrictions, ...metadata };
  console.log(JSON.stringify(result));
  appendFileSync(env.GITHUB_STEP_SUMMARY, `Verified private GHCR fixture \`${fixturePackage}:${tag}@${env.WRITER_DIGEST}\`. Reader write and anonymous pull were refused.\n\nGitHub package ID: ${metadata.packageId}. Repository link field: ${metadata.sourceLink}.\n`);
}

try {
  await run();
} catch (error) {
  console.error(error instanceof RehearsalCheckError ? error.message : 'GHCR rehearsal check failed.');
  process.exitCode = 1;
}

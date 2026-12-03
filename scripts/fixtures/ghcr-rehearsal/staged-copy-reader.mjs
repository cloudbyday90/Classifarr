/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateRegistryLocalBundlePolicy, verifyRegistryLocalStagedCopyEvidence } from '../../lib/registryLocalBundleVerification.mjs';
import { registryCommand } from '../../lib/registryCommand.mjs';
import { parseFixturePackage } from './fixture-package.mjs';
import { verifyPublishedFixtureSubject } from './published-fixture.mjs';
import { isDigest, rehearsalRepository, rehearsalRepositoryId, RehearsalCheckError, requireCheck,
  requireRehearsalContext } from './registry.mjs';

const readerWorkflow = 'verify-ghcr-staged-copy.yml';
const writerWorkflow = `${rehearsalRepository}/.github/workflows/qualify-ghcr-staged-copy.yml`;
const productionRepositoryId = '1118329568';
const destinationPackage = 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1';
const exact = (value, pattern) => typeof value === 'string' && pattern.exec(value)?.[0] === value;

export function stagedCopyReaderPolicies(admission) {
  const build = { ...admission?.build };
  const { writerRevision, writerRunId } = admission ?? {};
  requireCheck(admission?.schema === 'classifarr.ghcr-staged-copy.v1'
    && parseFixturePackage(build.registryRepository) && build.registryRepository !== destinationPackage
    && exact(build.sourceRepository, /^cloudbyday90\/[a-z0-9][a-z0-9_.-]{0,99}$/u)
    && build.sourceRepository !== rehearsalRepository && build.sourceRepository !== 'cloudbyday90/classifarr'
    && exact(build.sourceRepositoryId, /^[1-9][0-9]{0,19}$/u)
    && ![rehearsalRepositoryId, productionRepositoryId].includes(build.sourceRepositoryId)
    && isDigest(build.digest)
    && exact(writerRevision, /^[a-f0-9]{40}$/u) && exact(writerRunId, /^[1-9][0-9]{0,19}$/u),
  'A reviewed staged copy admission is required.');

  validateRegistryLocalBundlePolicy(build);
  return {
    build,
    copy: { registryRepository: destinationPackage, sourceRegistryRepository: build.registryRepository,
      digest: build.digest, sourceRepository: rehearsalRepository, sourceRepositoryId: rehearsalRepositoryId,
      sourceRevision: writerRevision, signerWorkflow: writerWorkflow, signerRevision: writerRevision,
      signerRef: 'refs/heads/main', sourceRef: 'refs/heads/main', runId: writerRunId, runAttempt: '1' },
  };
}

export async function readHostedStagedCopy({ env, admission, request = fetch, execute = registryCommand }) {
  requireRehearsalContext(env, readerWorkflow);
  requireCheck(env.GITHUB_RUN_ATTEMPT === '1', 'Staged copy verification requires a first reader attempt.');
  const policies = stagedCopyReaderPolicies(admission);
  const { subject, registry } = await verifyPublishedFixtureSubject({ env, request });
  requireCheck(subject.fixturePackage === policies.copy.registryRepository && subject.digest !== policies.copy.digest,
    'The staged copy must use the exact private package and a distinct source image.');
  await registry.verifyPublishedFixture(subject.tag, subject.digest);

  const credentials = mkdtempDisposableSync(join(tmpdir(), 'classifarr-ghcr-copy-'));
  try {
    const dockerEnv = { ...env, DOCKER_CONFIG: credentials.path };
    delete dockerEnv.REHEARSAL_TOKEN;
    delete dockerEnv.GH_TOKEN;
    delete dockerEnv.GITHUB_TOKEN;
    const login = await execute('docker', ['login', 'ghcr.io', '--username', env.GITHUB_ACTOR, '--password-stdin'],
      { input: env.REHEARSAL_TOKEN, env: dockerEnv });
    requireCheck(login.ok, 'The staged copy reader could not authenticate to GHCR.');
    const evidence = await verifyRegistryLocalStagedCopyEvidence(policies, {
      execute: (command, args, options) => execute(command, args, { ...options, env: { ...dockerEnv, GH_TOKEN: env.REHEARSAL_TOKEN } }),
    });
    return { ...evidence, packageId: subject.packageId, readerRevision: env.GITHUB_SHA,
      readerRunId: env.GITHUB_RUN_ID, readerRunAttempt: env.GITHUB_RUN_ATTEMPT };
  } finally {
    credentials.remove();
  }
}

if (import.meta.main) {
  try {
    let admission;
    try { admission = JSON.parse(readFileSync(new URL('./staged-copy-admission.json', import.meta.url), 'utf8')); }
    catch { throw new RehearsalCheckError('A reviewed staged copy admission is required.'); }
    console.log(JSON.stringify(await readHostedStagedCopy({ env: process.env, admission })));
  } catch (error) {
    console.error(error instanceof RehearsalCheckError ? error.message : 'Hosted staged copy verification failed.');
    process.exitCode = 1;
  }
}

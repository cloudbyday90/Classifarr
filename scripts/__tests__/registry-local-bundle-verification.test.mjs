/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readHostedStagedCopy, stagedCopyReaderPolicies } from '../fixtures/ghcr-rehearsal/staged-copy-reader.mjs';
import { verifyRegistryLocalBundle, verifyRegistryLocalStagedCopyBundle, verifyRegistryLocalStagedCopyEvidence }
  from '../lib/registryLocalBundleVerification.mjs';
import { createStagedCopyPredicate, stagedCopyPredicateType } from '../lib/stagedCopyAttestation.mjs';

const policy = {
  registryRepository: 'ghcr.io/fixture/registry-proof',
  digest: `sha256:${'c'.repeat(64)}`,
  sourceRepository: 'fixture/build',
  sourceRepositoryId: '9007199254740993',
  signerWorkflow: 'fixture/sign/.github/workflows/publish.yml',
  signerRevision: 'a'.repeat(40),
  signerRef: 'refs/heads/trusted',
  sourceRevision: 'b'.repeat(40),
  sourceRef: 'refs/tags/v1.2.3',
  runId: '123456',
  runAttempt: '2',
};

function entry(expected = policy) {
  return { verificationResult: {
    statement: { _type: 'https://in-toto.io/Statement/v1', predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: expected.registryRepository, digest: { sha256: expected.digest.slice(7) } }],
      predicate: { fixture: 'not an identity source' } },
    signature: { certificate: { sourceRepositoryIdentifier: expected.sourceRepositoryId, sourceRepositoryDigest: expected.sourceRevision,
      sourceRepositoryRef: expected.sourceRef, buildSignerDigest: expected.signerRevision,
      buildSignerURI: `https://github.com/${expected.signerWorkflow}@${expected.signerRef}`,
      runInvocationURI: `https://github.com/${expected.sourceRepository}/actions/runs/${expected.runId}/attempts/${expected.runAttempt}`,
      runnerEnvironment: 'github-hosted' } },
  }, attestation: { fixture: 'private-raw-bundle' } };
}

function verify(entries, expected = policy) {
  return verifyRegistryLocalBundle(expected, { execute: async () => ({ ok: true, stdout: JSON.stringify(entries) }) });
}

test('pins the digest, registry-local retrieval, signer policy and source while projecting only verification evidence', async () => {
  const outcome = await verifyRegistryLocalBundle(policy, {
    async execute(binary, args, options) {
      assert.equal(binary, 'gh');
      assert.deepEqual(args, ['attestation', 'verify', `oci://${policy.registryRepository}@${policy.digest}`, '--bundle-from-oci',
        '--repo', policy.sourceRepository, '--signer-workflow', policy.signerWorkflow, '--source-digest', policy.sourceRevision,
        '--signer-digest', policy.signerRevision, '--source-ref', policy.sourceRef,
        '--cert-oidc-issuer', 'https://token.actions.githubusercontent.com', '--deny-self-hosted-runners',
        '--predicate-type', 'https://slsa.dev/provenance/v1', '--limit', '12', '--format', 'json']);
      assert.ok(options.timeoutMs > 0 && options.maxBytes > 0);
      return { ok: true, stdout: JSON.stringify([entry()]), stderr: 'unpublished-diagnostic' };
    },
  });
  assert.deepEqual(outcome, { status: 'registry_bundle_verified', subject: `${policy.registryRepository}@${policy.digest}`,
    sourceRevision: policy.sourceRevision, signerWorkflow: policy.signerWorkflow, runId: policy.runId, runAttempt: policy.runAttempt });
});

test('rejects tags, unsafe policy values and inexact identifiers before any command', async () => {
  for (const patch of [
    { registryRepository: policy.registryRepository + ':latest' },
    { registryRepository: 'https://ghcr.io/fixture/registry-proof' },
    { registryRepository: 'fixture/registry-proof' },
    { registryRepository: 'registry-1.docker.io/fixture/registry-proof' },
    { registryRepository: 'docker.io.example.com/fixture/registry-proof' },
    { registryRepository: 'docker.io:443/fixture/registry-proof' },
    { digest: policy.digest + '\n' },
    { sourceRepositoryId: Number(policy.sourceRepositoryId) },
    { runAttempt: '02' },
    { sourceRef: 'main' },
    { signerWorkflow: '--help' },
    { signerRef: 'trusted' },
  ]) {
    await assert.rejects(verifyRegistryLocalBundle({ ...policy, ...patch }, {
      execute: async () => assert.fail('Unexpected external read'),
    }), /exact registry bundle verification policy/u);
  }
});

test('preserves both explicitly pinned Docker Hub names in the OCI request and verified outcome', async () => {
  for (const host of ['docker.io', 'index.docker.io']) {
    const registryRepository = `${host}/fixture/registry-proof`;
    const signed = entry();
    signed.verificationResult.statement.subject[0].name = registryRepository;
    const outcome = await verifyRegistryLocalBundle({ ...policy, registryRepository }, { execute: async (_binary, args) => {
      assert.equal(args[2], `oci://${registryRepository}@${policy.digest}`);
      return { ok: true, stdout: JSON.stringify([signed]) };
    } });
    assert.equal(outcome.subject, `${registryRepository}@${policy.digest}`);
  }
});

test('rejects a signed Docker Hub subject with the other hostname', async () => {
  const signed = entry();
  signed.verificationResult.statement.subject[0].name = 'index.docker.io/fixture/registry-proof';
  await assert.rejects(verify([signed], { ...policy, registryRepository: 'docker.io/fixture/registry-proof' }),
    /does not bind the expected subject and run/u);
});

test('does not fall back to GitHub API or report raw diagnostics after an OCI verifier failure', async () => {
  let calls = 0;
  await assert.rejects(verifyRegistryLocalBundle(policy, { execute: async () => {
    calls++;
    return { ok: false, stdout: JSON.stringify([entry()]), stderr: 'unpublished-diagnostic' };
  } }), /^Error: Registry-local GitHub attestation verification failed\.$/u);
  assert.equal(calls, 1);
});

test('rejects the same digest signed for another repository and split name/digest entries', async () => {
  const differentRepo = entry();
  differentRepo.verificationResult.statement.subject[0].name = 'ghcr.io/fixture/staging';
  await assert.rejects(verify([differentRepo]), /does not bind the expected subject/u);
  const differentDigest = entry();
  differentDigest.verificationResult.statement.subject[0].digest.sha256 = '0'.repeat(64);
  await assert.rejects(verify([differentRepo, differentDigest]), /does not bind the expected subject/u);
  const differentRun = entry();
  differentRun.verificationResult.signature.certificate.runInvocationURI = 'https://github.com/fixture/build/actions/runs/123456/attempts/1';
  await assert.rejects(verify([differentRepo, differentRun]), /does not bind the expected subject/u);
  differentDigest.verificationResult.statement.subject.push(...differentRepo.verificationResult.statement.subject);
  await assert.rejects(verify([differentDigest]), /Invalid registry bundle verifier output/u);
});

test('pins repository ID, source, ref, exact signer identity and revision, runner and run attempt from the verified certificate', async () => {
  for (const patch of [
    { sourceRepositoryIdentifier: '9007199254740992' },
    { sourceRepositoryDigest: '0'.repeat(40) },
    { sourceRepositoryRef: 'refs/tags/v1.2.4' },
    { buildSignerURI: 'https://github.com/fixture/sign/.github/workflows/publish.yml.shadow@refs/heads/trusted' },
    { buildSignerURI: 'https://github.com/fixture/sign/.github/workflows/publish.yml@refs/heads/other' },
    { buildSignerURI: undefined },
    { buildSignerDigest: '0'.repeat(40) },
    { runnerEnvironment: 'self-hosted' },
    { runInvocationURI: 'https://github.com/fixture/build/actions/runs/123456/attempts/1' },
  ]) {
    const wrong = entry();
    Object.assign(wrong.verificationResult.signature.certificate, patch);
    await assert.rejects(verify([wrong]), /does not bind the expected subject and run/u);
  }
});

test('rejects malformed, empty, wrong-predicate and oversized successful command output', async () => {
  const wrong = entry();
  wrong.verificationResult.statement.predicateType = 'https://example.invalid/other';
  for (const output of ['not-json', 'x'.repeat(1024 * 1024 + 1), '[]', '{}', '[null]',
    JSON.stringify([wrong]), JSON.stringify(Array.from({ length: 13 }, entry))]) {
    await assert.rejects(verifyRegistryLocalBundle(policy, { execute: async () => ({ ok: true, stdout: output }) }),
      /Invalid registry bundle verifier output/u);
  }
});

test('keeps the caller policy fixed across the verifier call', async () => {
  const mutable = { ...policy };
  const signed = entry();
  signed.verificationResult.statement.subject[0].name = 'ghcr.io/fixture/staging';
  await assert.rejects(verifyRegistryLocalBundle(mutable, { execute: async () => {
    mutable.registryRepository = 'ghcr.io/fixture/staging';
    return { ok: true, stdout: JSON.stringify([signed]) };
  } }), /does not bind the expected subject/u);
});

const copyPolicy = { ...policy, sourceRegistryRepository: 'ghcr.io/fixture/staging' };

function copyEntry(expected = copyPolicy) {
  const signed = entry(expected);
  const statement = signed.verificationResult.statement;
  statement.predicateType = stagedCopyPredicateType;
  statement.predicate = { source: { name: expected.sourceRegistryRepository, digest: { sha256: expected.digest.slice(7) } } };
  return signed;
}

function verifyCopy(entries, expected = copyPolicy) {
  return verifyRegistryLocalStagedCopyBundle(expected, { execute: async () => ({ ok: true, stdout: JSON.stringify(entries) }) });
}

test('requests only the copy predicate and returns a distinct, exact copy result', async () => {
  const result = await verifyRegistryLocalStagedCopyBundle(copyPolicy, { async execute(binary, args) {
    assert.equal(binary, 'gh');
    assert.equal(args[2], `oci://${policy.registryRepository}@${policy.digest}`);
    assert.ok(args.includes('--bundle-from-oci'));
    assert.equal(args[args.indexOf('--predicate-type') + 1], stagedCopyPredicateType);
    return { ok: true, stdout: JSON.stringify([copyEntry()]) };
  } });
  assert.deepEqual(result, { status: 'registry_copy_bundle_verified', subject: `${policy.registryRepository}@${policy.digest}`,
    source: `${copyPolicy.sourceRegistryRepository}@${policy.digest}`, sourceRevision: policy.sourceRevision,
    signerWorkflow: policy.signerWorkflow, runId: policy.runId, runAttempt: policy.runAttempt });
});

test('copy evidence requires the original source and same digest in the verified destination statement', async () => {
  for (const source of [null, { name: copyPolicy.sourceRegistryRepository },
    { name: copyPolicy.sourceRegistryRepository, digest: { sha256: 'f'.repeat(64) } },
    { name: 'ghcr.io/fixture/other', digest: { sha256: policy.digest.slice(7) } },
    { name: copyPolicy.sourceRegistryRepository, digest: { sha256: policy.digest.slice(7), sha512: 'extra' } }]) {
    const signed = copyEntry();
    signed.verificationResult.statement.predicate.source = source;
    await assert.rejects(verifyCopy([signed]), /does not bind the expected subject and run/u);
  }
  const wrongSigner = copyEntry();
  wrongSigner.verificationResult.signature.certificate.runInvocationURI = 'https://github.com/fixture/build/actions/runs/123456/attempts/1';
  const wrongSubject = copyEntry();
  wrongSubject.verificationResult.statement.subject[0].name = copyPolicy.sourceRegistryRepository;
  await assert.rejects(verifyCopy([wrongSigner, wrongSubject]), /does not bind the expected subject and run/u);
});

test('build and copy evidence are separate even when their signed destination digests match', async () => {
  await assert.rejects(verifyCopy([entry()]), /Invalid registry bundle verifier output/u);
  await assert.rejects(verify([copyEntry()]), /Invalid registry bundle verifier output/u);
});

test('rejects non-hosted, tagged or equivalent sources before requesting a copy bundle', async () => {
  for (const expected of [
    { ...copyPolicy, sourceRegistryRepository: '127.0.0.1:5000/fixture/staging' },
    { ...copyPolicy, sourceRegistryRepository: `${copyPolicy.sourceRegistryRepository}:latest` },
    { ...copyPolicy, sourceRegistryRepository: policy.registryRepository },
    { ...copyPolicy, sourceRegistryRepository: 'docker.io/fixture/registry-proof',
      registryRepository: 'index.docker.io/fixture/registry-proof' },
  ]) {
    await assert.rejects(verifyRegistryLocalStagedCopyBundle(expected, {
      execute: async () => assert.fail('Unexpected external read'),
    }), /exact hosted copy source|Invalid staged copy binding/u);
  }
});

test('builds the copy predicate for separate fixture namespaces with an exact digest', () => {
  const binding = { sourceRepository: '127.0.0.1:5000/fixture/staging',
    destinationRepository: '127.0.0.1:5001/fixture/public', digest: policy.digest };
  assert.deepEqual(createStagedCopyPredicate(binding), { source: { name: binding.sourceRepository, digest: { sha256: policy.digest.slice(7) } } });
  assert.throws(() => createStagedCopyPredicate({ ...binding, digest: `${binding.digest}\n` }), /Invalid staged copy binding/u);
  assert.throws(() => createStagedCopyPredicate({ ...binding, sourceRepository: '127.0.0.1:65536/fixture/staging' }), /Invalid staged copy binding/u);
});

const originalBuildPolicy = { ...policy, registryRepository: copyPolicy.sourceRegistryRepository, runId: '111222',
  sourceRevision: 'd'.repeat(40), signerRevision: 'e'.repeat(40), signerWorkflow: 'fixture/build/.github/workflows/build.yml' };
const combined = { build: originalBuildPolicy, copy: copyPolicy };

test('retrieves both independently pinned proofs from the destination and preserves the build subject', async () => {
  const calls = [];
  const receipt = await verifyRegistryLocalStagedCopyEvidence(combined, { async execute(binary, args) {
    assert.equal(binary, 'gh');
    assert.equal(args[2], `oci://${copyPolicy.registryRepository}@${copyPolicy.digest}`);
    assert.ok(args.includes('--bundle-from-oci'));
    const type = args[args.indexOf('--predicate-type') + 1];
    calls.push(type);
    const original = type === 'https://slsa.dev/provenance/v1';
    assert.equal(args[args.indexOf('--signer-workflow') + 1], original ? originalBuildPolicy.signerWorkflow : copyPolicy.signerWorkflow);
    return { ok: true, stdout: JSON.stringify([original ? entry(originalBuildPolicy) : copyEntry()]) };
  } });
  assert.deepEqual(calls, ['https://slsa.dev/provenance/v1', stagedCopyPredicateType]);
  assert.equal(receipt.status, 'registry_staged_copy_proofs_verified');
  assert.equal(receipt.originalBuild.subject, `${originalBuildPolicy.registryRepository}@${policy.digest}`);
  assert.equal(receipt.originalBuild.runId, originalBuildPolicy.runId);
  assert.equal(receipt.signedCopy.subject, `${copyPolicy.registryRepository}@${policy.digest}`);
  assert.equal(receipt.signedCopy.runId, copyPolicy.runId);
  assert.doesNotMatch(JSON.stringify(receipt), /private-raw-bundle/u);
});

test('the paired check refuses missing, renamed, substituted and wrong-attempt destination proofs', async () => {
  const renamedBuild = entry(originalBuildPolicy);
  renamedBuild.verificationResult.statement.subject[0].name = copyPolicy.registryRepository;
  const copyFromOriginalSigner = copyEntry(originalBuildPolicy);
  copyFromOriginalSigner.verificationResult.statement.subject[0].name = copyPolicy.registryRepository;
  copyFromOriginalSigner.verificationResult.statement.predicate = copyEntry().verificationResult.statement.predicate;
  for (const [buildEntries, copyEntries, callCount] of [
    [[], [copyEntry()], 1],
    [[renamedBuild], [copyEntry()], 1],
    [[entry({ ...originalBuildPolicy, runAttempt: '1' })], [copyEntry()], 1],
    [[copyEntry()], [copyEntry()], 1],
    [[entry(originalBuildPolicy)], [], 2],
    [[entry(originalBuildPolicy)], [copyFromOriginalSigner], 2],
    [[entry(originalBuildPolicy)], [copyEntry({ ...copyPolicy, runAttempt: '1' })], 2],
  ]) {
    const calls = [];
    await assert.rejects(verifyRegistryLocalStagedCopyEvidence(combined, { async execute(_, args) {
      calls.push(args[2]);
      return { ok: true, stdout: JSON.stringify(calls.length === 1 ? buildEntries : copyEntries) };
    } }), /verifier output|expected subject and run/u);
    assert.deepEqual(calls, Array(callCount).fill(`oci://${copyPolicy.registryRepository}@${policy.digest}`));
  }
});

test('checks both policies before a registry request and freezes them across the two verifications', async () => {
  for (const badCopy of [{ ...copyPolicy, digest: `sha256:${'7'.repeat(64)}` },
    { ...copyPolicy, sourceRegistryRepository: 'ghcr.io/fixture/foreign' }, { ...copyPolicy, signerRef: 'main' }]) {
    await assert.rejects(verifyRegistryLocalStagedCopyEvidence({ ...combined, copy: badCopy }, {
      execute: async () => assert.fail('Unexpected registry read'),
    }), /same source and digest|exact registry bundle verification policy/u);
  }
  const mutable = { build: { ...originalBuildPolicy }, copy: { ...copyPolicy } };
  const result = await verifyRegistryLocalStagedCopyEvidence(mutable, { async execute(_, args) {
    if (args.includes('https://slsa.dev/provenance/v1')) {
      mutable.build.registryRepository = 'ghcr.io/fixture/foreign';
      mutable.copy.runId = '90';
      return { ok: true, stdout: JSON.stringify([entry(originalBuildPolicy)]) };
    }
    return { ok: true, stdout: JSON.stringify([copyEntry()]) };
  } });
  assert.equal(result.signedCopy.runId, copyPolicy.runId);
});

const readerAdmission = { schema: 'classifarr.ghcr-staged-copy.v1', writerRevision: 'f'.repeat(40), writerRunId: '1234567890',
  build: { ...originalBuildPolicy, registryRepository: 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-source',
    sourceRepository: 'cloudbyday90/owned-fixture-source' } };

test('the disabled reader pins the private target and the reviewed original and writer policies', () => {
  const { build, copy } = stagedCopyReaderPolicies(readerAdmission);
  assert.deepEqual(build, readerAdmission.build);
  assert.equal(copy.registryRepository, 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1');
  assert.equal(copy.sourceRegistryRepository, build.registryRepository);
  assert.equal(copy.digest, build.digest);
  assert.equal(copy.sourceRepositoryId, '1481208656');
  assert.equal(copy.signerWorkflow, 'cloudbyday90/classifarr-release-rehearsal/.github/workflows/qualify-ghcr-staged-copy.yml');
  assert.equal(copy.signerRevision, readerAdmission.writerRevision);
  assert.equal(copy.runId, readerAdmission.writerRunId);
  assert.equal(copy.runAttempt, '1');
  const workflow = readFileSync(new URL('../fixtures/ghcr-rehearsal/verify-ghcr-staged-copy.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^on: workflow_dispatch$/mu);
  assert.match(workflow, /github\.run_attempt == '1' && vars\.CLASSIFARR_GHCR_STAGED_COPY_READER == 'reviewed'/u);
  assert.match(workflow, /^      packages: read$/mu);
  assert.doesNotMatch(workflow, /: write(?:\s|$)|id-token:|continue-on-error/u);
});

test('rejects missing policy, production identity, renamed target and repeat reader before contacting GHCR', async () => {
  const env = { GITHUB_REPOSITORY: 'cloudbyday90/classifarr-release-rehearsal', GITHUB_REPOSITORY_ID: '1481208656',
    GITHUB_ACTOR_ID: '56266760', GITHUB_TRIGGERING_ACTOR: 'cloudbyday90', RUNNER_ENVIRONMENT: 'github-hosted',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '1234', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SHA: 'a'.repeat(40), GITHUB_WORKFLOW_SHA: 'a'.repeat(40),
    GITHUB_WORKFLOW_REF: 'cloudbyday90/classifarr-release-rehearsal/.github/workflows/verify-ghcr-staged-copy.yml@refs/heads/main' };
  const never = () => assert.fail('Unreviewed staged-copy evidence reached an external provider');
  for (const admission of [null, { ...readerAdmission, writerRunId: '1234\n' },
    { ...readerAdmission, build: { ...readerAdmission.build, signerWorkflow: undefined } },
    { ...readerAdmission, build: { ...readerAdmission.build, signerRef: 'main' } },
    { ...readerAdmission, build: { ...readerAdmission.build, sourceRepositoryId: '1118329568' } },
    { ...readerAdmission, build: { ...readerAdmission.build,
      registryRepository: 'ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1' } }]) {
    await assert.rejects(readHostedStagedCopy({ env, admission, execute: never, request: never }),
      /reviewed staged copy admission|exact registry bundle verification policy/u);
  }
  await assert.rejects(readHostedStagedCopy({ env: { ...env, GITHUB_RUN_ATTEMPT: '2' }, admission: readerAdmission,
    execute: never, request: never }), /first reader attempt/u);
  const calls = [];
  await assert.rejects(readHostedStagedCopy({ env: { ...env, GITHUB_ACTOR: 'fixture-reader', REHEARSAL_TOKEN: 'synthetic-reader-token' },
    admission: readerAdmission, execute: never, async request(url, { method }) {
      assert.equal(method, 'GET');
      calls.push(url.pathname);
      if (url.host === 'api.github.com') return Response.json({ id: 17532693, name: 'classifarr-release-rehearsal-fixture-private-v1',
        visibility: 'private', package_type: 'container', owner: { id: 56266760, login: 'cloudbyday90' },
        repository: { id: 1481208656, full_name: env.GITHUB_REPOSITORY } });
      if (url.pathname === '/token') return Response.json({ token: 'synthetic-pull' });
      return new Response(null, { status: 404 });
    } }), /private fixture manifest did not match/u);
  assert.deepEqual(calls.slice(0, 2), ['/user/packages/container/classifarr-release-rehearsal-fixture-private-v1', '/token']);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /\/manifests\/sha256:9880d472/u);
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRegistryLocalBundle, verifyRegistryLocalStagedCopyBundle } from '../lib/registryLocalBundleVerification.mjs';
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

function entry() {
  return { verificationResult: {
    statement: { _type: 'https://in-toto.io/Statement/v1', predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: policy.registryRepository, digest: { sha256: policy.digest.slice(7) } }],
      predicate: { fixture: 'not an identity source' } },
    signature: { certificate: { sourceRepositoryIdentifier: policy.sourceRepositoryId, sourceRepositoryDigest: policy.sourceRevision,
      sourceRepositoryRef: policy.sourceRef, buildSignerDigest: policy.signerRevision,
      buildSignerURI: 'https://github.com/fixture/sign/.github/workflows/publish.yml@refs/heads/trusted',
      runInvocationURI: 'https://github.com/fixture/build/actions/runs/123456/attempts/2', runnerEnvironment: 'github-hosted' } },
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

function copyEntry() {
  const signed = entry();
  const statement = signed.verificationResult.statement;
  statement.predicateType = stagedCopyPredicateType;
  statement.predicate = { source: { name: copyPolicy.sourceRegistryRepository, digest: { sha256: policy.digest.slice(7) } } };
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

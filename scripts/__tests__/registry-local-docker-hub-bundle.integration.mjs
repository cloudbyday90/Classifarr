/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registryCommand } from '../lib/registryCommand.mjs';
import { verifyRegistryLocalBundle } from '../lib/registryLocalBundleVerification.mjs';

// Pinned from Docker Hub tag metadata and the publishers' completed GitHub Actions runs.
const anthias = Object.freeze({
  registryRepository: 'docker.io/screenly/anthias-server',
  digest: 'sha256:8c16cb69d1eedec04fce43815f9dbeb204d12c70d5840938e7a6a9663b0f5f10',
  sourceRepository: 'Screenly/Anthias',
  sourceRepositoryId: '5169716',
  sourceRevision: '3a48f1ff91ecb10c0742cca3a503fd24654c4ac0',
  signerWorkflow: 'Screenly/Anthias/.github/workflows/docker-build.yaml',
  signerRevision: '3a48f1ff91ecb10c0742cca3a503fd24654c4ac0',
  signerRef: 'refs/heads/master',
  sourceRef: 'refs/heads/master',
  runId: '46847658426',
  runAttempt: '1',
});

const stalwart = Object.freeze({
  registryRepository: 'index.docker.io/stalwartlabs/stalwart',
  digest: 'sha256:7e81ee9912eb3b45eee2e5b75c3c85b316162fdb88257c22a891506d19e4ffa2',
  sourceRepository: 'stalwartlabs/stalwart',
  sourceRepositoryId: '610292163',
  sourceRevision: '9944df8083af24022c64d586dd6ac949781ad6e2',
  signerWorkflow: 'stalwartlabs/stalwart/.github/workflows/ci.yml',
  signerRevision: '9944df8083af24022c64d586dd6ac949781ad6e2',
  signerRef: 'refs/tags/v1.2.2',
  sourceRef: 'refs/tags/v1.2.2',
  runId: '46368934775',
  runAttempt: '1',
});

for (const policy of [anthias, stalwart]) {
  test(`verifies the exact signed subject ${policy.registryRepository} from Docker Hub`, async () => {
    assert.deepEqual(await verifyRegistryLocalBundle(policy), {
      status: 'registry_bundle_verified',
      subject: `${policy.registryRepository}@${policy.digest}`,
      sourceRevision: policy.sourceRevision,
      signerWorkflow: policy.signerWorkflow,
      runId: policy.runId,
      runAttempt: policy.runAttempt,
    });
  });
}

test('rejects the other Docker Hub name after GitHub CLI verifies the real bundle', async () => {
  await assert.rejects(verifyRegistryLocalBundle({ ...stalwart, registryRepository: 'docker.io/stalwartlabs/stalwart' }, {
    async execute(binary, args, options) {
      const result = await registryCommand(binary, args, options);
      assert.equal(result.ok, true, 'Expected GitHub CLI to retrieve and verify the bundle through the other Docker Hub name.');
      return result;
    },
  }), /does not bind the expected subject and run/u);
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registryCommand } from '../lib/registryCommand.mjs';
import { verifyRegistryLocalBundle } from '../lib/registryLocalBundleVerification.mjs';

// Independent expectations from the public demo package, source repository and successful run.
const policy = Object.freeze({
  registryRepository: 'ghcr.io/nirmata/demo-github-attestations-sbom',
  digest: 'sha256:3292db0c9bef1d9d2ba67f0b6e9e2ad99a3be79ce4205f78d2bc7eb86df95638',
  sourceRepository: 'nirmata/demo-attestations-kyverno',
  sourceRepositoryId: '1160238415',
  sourceRevision: '0e8abfbdd1957da261975bfbcf09f8f4a7000f7d',
  signerWorkflow: 'nirmata/demo-attestations-kyverno/.github/workflows/reusable-build-attest.yml',
  signerRevision: '0e8abfbdd1957da261975bfbcf09f8f4a7000f7d',
  signerRef: 'refs/heads/main',
  sourceRef: 'refs/heads/main',
  runId: '31570029854',
  runAttempt: '1',
});

test('retrieves and verifies the exact demo image bundle from GHCR', async () => {
  assert.deepEqual(await verifyRegistryLocalBundle(policy), {
    status: 'registry_bundle_verified', subject: `${policy.registryRepository}@${policy.digest}`, sourceRevision: policy.sourceRevision,
    signerWorkflow: policy.signerWorkflow, runId: policy.runId, runAttempt: policy.runAttempt,
  });
});

test('the public unattested image exists and fails registry-local verification', async () => {
  const digest = 'sha256:c102cc6a2501423613ced62631cc8c0aa3892cf63827b785171fe3995b072474';
  const manifest = await registryCommand('docker', ['buildx', 'imagetools', 'inspect', '--format', '{{json .Manifest}}',
    `${policy.registryRepository}@${digest}`], { timeoutMs: 25_000 });
  assert.equal(manifest.ok, true, 'Expected the pinned unattested image to exist.');
  assert.equal(JSON.parse(manifest.stdout).digest, digest);
  let missing = false;
  await assert.rejects(verifyRegistryLocalBundle({ ...policy, digest }, {
    async execute(binary, args, options) {
      const result = await registryCommand(binary, args, options);
      missing = /no attestations found in the OCI registry/iu.test(result.stderr ?? '');
      return result;
    },
  }), /Registry-local GitHub attestation verification failed/u);
  assert.equal(missing, true, 'Expected missing OCI evidence, independent of manifest availability.');
});

test('a real bundle cannot verify against a different source revision', async () => {
  let mismatch = false;
  await assert.rejects(verifyRegistryLocalBundle({ ...policy, sourceRevision: '0'.repeat(40) }, {
    async execute(binary, args, options) {
      const result = await registryCommand(binary, args, options);
      mismatch = /SourceRepositoryDigest/u.test(result.stderr ?? '');
      return result;
    },
  }), /Registry-local GitHub attestation verification failed/u);
  assert.equal(mismatch, true, 'Expected a source digest refusal from GitHub CLI.');
});

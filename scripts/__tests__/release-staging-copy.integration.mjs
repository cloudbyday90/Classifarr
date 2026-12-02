/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { candidateTag, createLocalStagingRegistry, digestBytes, versionTag } from '../lib/localStagingRegistry.mjs';
import { qualifyLocalStagingCopy } from '../lib/releaseStagingCopy.mjs';
import { writeStagingCopyLayouts } from './fixtures/stagingCopyOciLayout.mjs';
import { openStagingCopyRegistryPair } from './fixtures/stagingCopyRegistryPair.mjs';

const run = promisify(execFile);
const orasBinary = fileURLToPath(new URL('../../.tmp/release-staged-copy-tools/oras-1.4.0/oras.exe', import.meta.url));
const orasDigest = 'sha256:8fe6d21668c18e0e27f895ba0e8537c0b7ccdd0188150e0351a2b7a6a37c02e2';
const referrersMode = 'v1.1-referrers-tag';

async function setup(t, { wrongPublicName = false, ...layoutOptions } = {}) {
  assert.equal(digestBytes(readFileSync(orasBinary)), orasDigest, 'Expected the attested ORAS 1.4.0 Windows AMD64 binary.');
  const dir = mkdtempSync(join(tmpdir(), 'classifarr-stage-copy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  writeFileSync(config, '{"auths":{}}');
  const env = { SYSTEMROOT: process.env.SystemRoot, TEMP: dir, TMP: dir, USERPROFILE: dir, HOME: dir };
  const { stagingOrigin, publicOrigin } = await openStagingCopyRegistryPair(t);
  const staging = createLocalStagingRegistry(stagingOrigin, 'fixture/staging');
  const target = createLocalStagingRegistry(publicOrigin, 'fixture/public');
  const layout = writeStagingCopyLayouts(dir, {
    stagingName: staging.name, publicName: wrongPublicName ? `${target.name}-different` : target.name, ...layoutOptions,
  });

  async function oras(args) {
    await run(orasBinary, args, { env, timeout: 20_000, maxBuffer: 32 * 1024, windowsHide: true });
  }

  function seed(path, digest, destination, recursive = false) {
    return oras(['cp', '--from-oci-layout', '--to-plain-http', '--to-distribution-spec', referrersMode, '--to-registry-config', config,
      ...(recursive ? ['--recursive'] : []), `${path}@${digest}`, destination]);
  }

  await seed(layout.staged, layout.root.digest, `${staging.name}:source-fixture`, true);
  let copies = 0, attaches = 0;
  return { layout, target, counts: () => ({ copies, attaches }),
    async conflict() {
      const alternateDir = join(dir, 'alternate');
      mkdirSync(alternateDir);
      const alternate = writeStagingCopyLayouts(alternateDir, { stagingName: staging.name, publicName: target.name, version: 'conflict' });
      await seed(alternate.staged, alternate.root.digest, `${target.name}:${versionTag}`);
      return alternate.root.digest;
    },
    rehearse({ recursive = true, removeLayer = false, loseProofAcknowledgement = false } = {}) {
      return qualifyLocalStagingCopy({ stagingOrigin, publicOrigin, ...layout,
        async copy(from, to) {
          copies++;
          await oras(['cp', '--from-plain-http', '--to-plain-http', '--from-distribution-spec', referrersMode,
            '--to-distribution-spec', referrersMode, '--from-registry-config', config, '--to-registry-config', config,
            ...(recursive ? ['--recursive'] : []), from, to]);
          if (removeLayer) {
            const response = await fetch(`${publicOrigin}/v2/fixture/public/blobs/${layout.layer.digest}`,
              { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(3000) });
            assert.equal(response.status, 202);
            await response.body?.cancel();
          }
        },
        async attachPublicProof(repository) {
          attaches++;
          const proof = layout.signCopy();
          await seed(proof.path, proof.digest, `${repository}:public-proof-fixture`);
          if (loseProofAcknowledgement) throw new Error('Fixture lost the proof acknowledgement.');
        },
      });
    },
  };
}

test('a missing external referrer blocks version publication and a complete retry preserves both namespaces', async t => {
  const f = await setup(t);
  await assert.rejects(f.rehearse({ recursive: false }), /OCI referrers are missing/u);
  assert.equal(await f.target.manifest(versionTag), null);
  assert.equal((await f.target.manifest(candidateTag)).digest, f.layout.root.digest);
  assert.deepEqual(f.counts(), { copies: 1, attaches: 0 });
  const outcome = await f.rehearse();
  assert.deepEqual(outcome, { status: 'synthetic_copy_verified', digest: f.layout.root.digest, replayed: false });
  const again = await f.rehearse();
  assert.deepEqual(again, { ...outcome, replayed: true });
  assert.deepEqual(f.counts(), { copies: 2, attaches: 1 });
});

test('the same bytes and a valid signature for a different repository do not authorize the version', async t => {
  const f = await setup(t, { wrongPublicName: true });
  await assert.rejects(f.rehearse(), /signature does not bind the expected repository/u);
  assert.equal((await f.target.manifest(candidateTag)).digest, f.layout.root.digest);
  assert.equal(await f.target.manifest(versionTag), null);
  assert.deepEqual(f.counts(), { copies: 1, attaches: 1 });
});

test('a correct destination statement under the original builder key does not authorize the version', async t => {
  const f = await setup(t, { invalidPublicSignature: true });
  await assert.rejects(f.rehearse(), /synthetic signature does not bind/u);
  assert.deepEqual(f.counts(), { copies: 1, attaches: 1 });
  assert.equal(await f.target.manifest(versionTag), null);
});

test('a signed copy statement with the wrong source repository does not authorize the version', async t => {
  const f = await setup(t, { wrongCopySource: true });
  await assert.rejects(f.rehearse(), /signature does not bind the expected repository, predicate and digest/u);
  assert.equal((await f.target.manifest(candidateTag)).digest, f.layout.root.digest);
  assert.equal(await f.target.manifest(versionTag), null);
});

test('an attached proof survives a lost acknowledgement without signing it again', async t => {
  const f = await setup(t);
  await assert.rejects(f.rehearse({ loseProofAcknowledgement: true }), /lost the proof acknowledgement/u);
  assert.equal(await f.target.manifest(versionTag), null);
  assert.deepEqual(f.counts(), { copies: 1, attaches: 1 });
  assert.equal((await f.rehearse()).digest, f.layout.root.digest);
  assert.equal((await f.target.manifest(versionTag)).digest, f.layout.root.digest);
  assert.deepEqual(f.counts(), { copies: 2, attaches: 1 });
});

test('a wrong embedded attestation subject is refused before any copy', async t => {
  const f = await setup(t, { badEmbedded: true });
  await assert.rejects(f.rehearse(), /embedded attestation has the wrong subject/u);
  assert.equal(await f.target.manifest(candidateTag), null);
  assert.deepEqual(f.counts(), { copies: 0, attaches: 0 });
});

test('a destination index with a missing layer cannot publish a version', async t => {
  const f = await setup(t);
  await assert.rejects(f.rehearse({ removeLayer: true }), /OCI blob is unavailable/u);
  assert.equal((await f.target.manifest(candidateTag)).digest, f.layout.root.digest);
  assert.equal(await f.target.manifest(versionTag), null);
  assert.deepEqual(f.counts(), { copies: 1, attaches: 0 });
});

test('an incorrect embedded source revision is refused before any copy', async t => {
  const f = await setup(t, { wrongRevision: true });
  await assert.rejects(f.rehearse(), /embedded attestation has the wrong subject or predicate/u);
  assert.deepEqual(f.counts(), { copies: 0, attaches: 0 });
});

test('an occupied destination version is preserved without starting a copy', async t => {
  const f = await setup(t);
  const prior = await f.conflict();
  await assert.rejects(f.rehearse(), /version tag already points to a different digest/u);
  assert.equal((await f.target.manifest(versionTag)).digest, prior);
  assert.deepEqual(f.counts(), { copies: 0, attaches: 0 });
});

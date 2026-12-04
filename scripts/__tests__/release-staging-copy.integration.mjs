/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { candidateTag, createLocalStagingRegistry, versionTag } from '../lib/localStagingRegistry.mjs';
import { qualifyLocalStagingCopy } from '../lib/releaseStagingCopy.mjs';
import { writeStagingCopyLayouts } from './fixtures/stagingCopyOciLayout.mjs';
import { openStagingCopyRegistryPair } from './fixtures/stagingCopyRegistryPair.mjs';
import { openStagingCopyOras } from './fixtures/stagingCopyOras.mjs';

async function setup(t, { wrongPublicName = false, ...layoutOptions } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'classifarr-stage-copy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { seed, copy: copyArtifact } = openStagingCopyOras(dir);
  const { stagingOrigin, publicOrigin } = await openStagingCopyRegistryPair(t);
  const staging = createLocalStagingRegistry(stagingOrigin, 'fixture/staging');
  const target = createLocalStagingRegistry(publicOrigin, 'fixture/public');
  const layout = writeStagingCopyLayouts(dir, {
    stagingName: staging.name, publicName: wrongPublicName ? `${target.name}-different` : target.name, ...layoutOptions,
  });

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
          await copyArtifact(from, to, recursive);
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

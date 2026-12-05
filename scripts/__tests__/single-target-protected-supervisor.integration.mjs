/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { aliasPostgresImage, openAliasLocalDocker } from './fixtures/aliasPostgresContainer.mjs';
import { createProtectedRegistryLogin } from './fixtures/protectedPublisherRehearsal.mjs';
import { assessGatewayAdmission } from './fixtures/singleTargetGatewayAdmission.mjs';
import { countRegistryManifestPuts, countRegistryManifestRequests, distributionFixtureImage } from './fixtures/stagingCopyRegistryPair.mjs';

const nodeImage = 'node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const scripts = fileURLToPath(new URL('../', import.meta.url));
const scratch = fileURLToPath(new URL('../../.tmp/', import.meta.url));
const dependencies = fileURLToPath(new URL('../../server/node_modules', import.meta.url));

async function startRunner(context, id, input) {
  const child = spawn('docker', ['--context', context, 'start', '-ai', id], { windowsHide: true });
  const output = [];
  let size = 0;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
    size += bytes.length;
    if (size <= 16_384) output.push(bytes);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(`${JSON.stringify(input)}\n`);
  const timer = setTimeout(() => child.kill(), 40_000);
  try {
    const [exit] = await once(child, 'close');
    let report = Buffer.concat(output).toString('utf8');
    for (const secret of Object.values(input)) if (secret) report = report.replaceAll(secret, '[redacted]');
    assert.ok(exit === 0 && size <= 16_384, `The protected supervisor fixture failed.\n${report}`);
    return report;
  } finally { clearTimeout(timer); }
}

async function startAdmissionDatabase(docker, { name, label, registryId, passwordFile, password }) {
  await writeFile(passwordFile, `${password}\n`, { flag: 'wx', mode: 0o600 });
  const id = await docker('create', '--pull=never', '--name', name, '--label', label, `--network=container:${registryId}`,
    '--memory=256m', '--cpus=1', '--pids-limit=96', '-e', 'POSTGRES_USER=alias_fixture', '-e', 'POSTGRES_DB=alias_fixture',
    '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
    '-e', 'POSTGRES_PASSWORD_FILE=/tmp/admission-password', aliasPostgresImage);
  assert.match(id, /^[a-f0-9]{64}$/u);
  await docker('cp', passwordFile, `${id}:/tmp/admission-password`);
  await docker('start', id);
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'alias_fixture', '-d', 'alias_fixture', '-t', '1');
      return;
    } catch (error) {
      if (error.code !== 1 && error.code !== 2) throw error;
      await delay(250);
    }
  }
  assert.fail('The protected admission database did not become ready.');
}

async function rehearseProtectedGateway(t, { stopAt, indexReads, aliasReads, aliasWrites = 0 }) {
  const { context, docker } = await openAliasLocalDocker();
  const prefix = `classifarr-protected-exit-${randomUUID()}`;
  const label = `io.classifarr.protected-exit-fixture=${prefix}`;
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'classifarr-protected-exit-'));
  const authFile = join(directory, 'htpasswd');
  const passwordFile = join(directory, 'admission-password');
  t.after(async () => {
    try {
      for (const role of ['runner', 'database', 'registry']) {
        const id = await docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}`, '--filter', `name=^/${prefix}-${role}$`);
        if (!id) continue;
        assert.match(id, /^[a-f0-9]{64}$/u);
        assert.equal(await docker('inspect', id, '--format', '{{.Name}}'), `/${prefix}-${role}`);
        const volumes = (await docker('inspect', id, '--format', '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}')).split(/\s+/u);
        assert.equal(volumes.length, role === 'runner' ? 3 : 1);
        for (const volume of volumes) assert.match(volume, /^[a-f0-9]{64}$/u);
        await docker('rm', '-fv', id);
        for (const volume of volumes) assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${volume}`), '');
      }
      assert.equal(await docker('ps', '-aq', '--filter', `label=${label}`), '');
    } finally {
      await rm(authFile, { force: true });
      await rm(passwordFile, { force: true });
      await rmdir(directory);
    }
  });
  const authorization = await createProtectedRegistryLogin(authFile);
  const registryId = await docker('create', '--pull=never', '--name', `${prefix}-registry`, '--label', label,
    '--network=none', '--memory=128m', '--cpus=1', '--pids-limit=64',
    '-e', 'REGISTRY_HTTP_ADDR=127.0.0.1:5000', '-e', 'REGISTRY_LOG_FORMATTER=json',
    '-e', 'REGISTRY_AUTH=htpasswd', '-e', 'REGISTRY_AUTH_HTPASSWD_REALM=protected-exit-fixture',
    '-e', 'REGISTRY_AUTH_HTPASSWD_PATH=/tmp/classifarr-auth', distributionFixtureImage);
  assert.match(registryId, /^[a-f0-9]{64}$/u);
  await docker('cp', authFile, `${registryId}:/tmp/classifarr-auth`);
  await docker('start', registryId);
  const databasePassword = stopAt.startsWith('admission-') ? randomUUID() : undefined;
  if (databasePassword) await startAdmissionDatabase(docker, { name: `${prefix}-database`, label, registryId, passwordFile,
    password: databasePassword });
  const runnerId = await docker('create', '-i', '--pull=never', '--name', `${prefix}-runner`, '--label', label,
    `--network=container:${registryId}`, '--read-only', '--security-opt=no-new-privileges', '--cap-drop=ALL',
    '--cap-add=CHOWN', '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL', '--memory=192m', '--cpus=1', '--pids-limit=80',
    '--mount', `type=bind,source=${scripts},target=/source,readonly`, '--mount', 'type=volume,target=/work',
    '--mount', 'type=volume,target=/freshness', '--mount', 'type=volume,target=/completion',
    ...(databasePassword ? ['--mount', `type=bind,source=${dependencies},target=/server/node_modules,readonly`] : []),
    '--entrypoint', 'node', nodeImage, '/source/__tests__/fixtures/singleTargetProtectedSupervisorRehearsal.mjs', stopAt);
  assert.match(runnerId, /^[a-f0-9]{64}$/u);
  const volumeMounts = await docker('inspect', runnerId, '--format',
    '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Destination .Name}}{{end}}{{end}}');
  const volumesByDestination = new Map(volumeMounts.split(/\r?\n/u).map(line => line.trim().split(/\s+/u)));
  assert.deepEqual([...volumesByDestination.keys()].sort(), ['/completion', '/freshness', '/work']);
  assert.equal(new Set(volumesByDestination.values()).size, 3);
  const report = await startRunner(context, runnerId, { upstreamAuthorization: authorization, databasePassword });
  assert.equal(await docker('inspect', runnerId, '--format', '{{.State.ExitCode}}'), '0');
  const [, boundary, indexTag] = /^verified-protected-gateway ([a-z-]+) (sha256-[a-f0-9]{64})$/mu.exec(report) ?? [];
  assert.equal(boundary, stopAt, 'The protected supervisor fixture did not verify the requested crash boundary.');
  assert.ok(indexTag, 'The protected supervisor fixture did not verify its index.');
  assert.equal(await countRegistryManifestPuts(context, registryId, indexTag), 1);
  assert.equal(await countRegistryManifestPuts(context, registryId, indexTag, { successfulOnly: true }), 1);
  assert.equal(await countRegistryManifestPuts(context, registryId, 'latest'), aliasWrites);
  assert.equal(await countRegistryManifestPuts(context, registryId, 'latest', { successfulOnly: true }), aliasWrites);
  assert.equal(await countRegistryManifestRequests(context, registryId, indexTag, 'GET'), indexReads);
  assert.equal(await countRegistryManifestRequests(context, registryId, 'latest', 'GET'), aliasReads);
}

test('observer loss before receipt insertion leaves the protected gateway held', t =>
  rehearseProtectedGateway(t, { stopAt: 'before-insert', indexReads: 3, aliasReads: 2 }));

test('observer loss after receipt commit preserves recovery without another registry write', t =>
  rehearseProtectedGateway(t, { stopAt: 'after-commit', indexReads: 7, aliasReads: 5 }));

test('authority and exact local projection gate the protected gateway after submission loss', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-authority', indexReads: 4, aliasReads: 3 }));

test('an eligible alias PUT refuses a projection change during the authority check', t =>
  // Initial discovery and the two exact readbacks used to reconcile the predecessor's index.
  rehearseProtectedGateway(t, { stopAt: 'admission-put-race', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an eligible alias PUT refuses the retired writer after authority and projection verification', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-writer-rotation', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an eligible alias PUT refuses paused custody after authority and projection verification', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-custody-pause', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an eligible alias PUT refuses a withdrawn permit while custody remains unpaused', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-permit-withdrawal', indexReads: 3, aliasReads: 0 }));

test('an alias PUT reaches the registry only after a fresh permit is issued', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-permit-issuance', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('two overlapping identical alias PUTs dispatch once under one permit', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-overlapping-alias-puts', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an alias client disconnect before dispatch leaves the same permit usable', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-client-disconnect', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an alias client disconnect after registry acceptance leaves the permit consumed', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-post-acceptance-disconnect', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('gateway replacement refuses alias replay while a previously accepted write remains unresolved', t =>
  rehearseProtectedGateway(t, { stopAt: 'admission-unresolved-alias-replacement', indexReads: 3, aliasReads: 1, aliasWrites: 1 }));

test('an authority-backed permit must belong to the enrolled write job', () => {
  const configuration = { registry: 'registry.publisher.test/fixtures/one', route: 'route' };
  const checkpoint = { registry: configuration.registry, lineage: 'lineage', config: 'enrollment', active: null, paused: false };
  let snapshot = checkpoint;
  const admission = assessGatewayAdmission({ configuration, route: configuration.route,
    grant: { configuration, checkpoint, files: [] }, inspect: () => snapshot, custodyFiles: () => [], writeJobId: 'approved-job' });
  assert.equal(admission.status, 'ready');
  snapshot = { ...checkpoint, permit: { id: 'different-job', reference: 'latest' } };
  assert.equal(admission.admits('PUT', 'manifests/latest', true), false);
  snapshot.permit.id = 'approved-job';
  assert.equal(admission.admits('PUT', 'manifests/latest', true), true);
  assert.equal(admission.admits('PUT', 'manifests/latest', true), false);
});

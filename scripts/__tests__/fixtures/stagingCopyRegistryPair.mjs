/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { openAliasLocalDocker } from './aliasPostgresContainer.mjs';

export const distributionFixtureImage = 'docker.io/library/registry@sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8';
export const nativeReferrersImage =
  'ghcr.io/project-zot/zot-linux-amd64@sha256:b68f727fe35c1eb45b2ae91519dfb0e33192d69b5104882c3e7809b7146c4a02';

export async function countRegistryManifestRequests(context, id, reference, method, { successfulOnly = false } = {}) {
  assert.match(id, /^[a-f0-9]{64}$/u);
  assert.match(reference, /^(?:sha256-[0-9a-f]{64}|latest|v1\.0\.0-fixture)$/u);
  assert.ok(method === 'GET' || method === 'PUT');
  const { stdout, stderr } = await promisify(execFile)('docker', ['--context', context, 'logs', id],
    { timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true });
  const entries = `${stdout}\n${stderr}`.split(/\r?\n/u).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.ok(entries.some(entry => [200, 201].includes(entry['http.response.status'])), 'Registry request logging was not available.');
  const success = method === 'PUT' ? 201 : 200;
  return entries.filter(entry => entry['http.request.method'] === method && entry['http.response.status'] !== undefined &&
    (!successfulOnly || entry['http.response.status'] === success) &&
    entry['http.request.uri'] === `/v2/fixture/publisher/manifests/${reference}`).length;
}

export function countRegistryManifestPuts(context, id, reference, options) {
  return countRegistryManifestRequests(context, id, reference, 'PUT', options);
}

export async function openStagingCopyRegistryPair(t, { nativeConfig, authFile, observeWrites = false } = {}) {
  const { context, docker } = await openAliasLocalDocker();
  const observed = new Map();
  const prefix = `classifarr-stage-copy-${randomUUID()}`;
  const label = `io.classifarr.staging-copy-fixture=${prefix}`;
  t.after(async () => {
    const ids = (await docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}`)).split(/\s+/u).filter(Boolean);
    for (const id of ids) {
      assert.match(id, /^[a-f0-9]{64}$/u);
      const name = await docker('inspect', id, '--format', '{{.Name}}');
      assert.ok([`/${prefix}-staging`, `/${prefix}-public`].includes(name));
      const volumes = (await docker('inspect', id, '--format',
        '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}')).split(/\s+/u).filter(Boolean);
      assert.ok(volumes.every(name => /^[a-f0-9]{64}$/u.test(name)));
      await docker('rm', '-f', '-v', id);
      for (const volume of volumes) assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${volume}`), '');
    }
    assert.equal(await docker('ps', '-aq', '--filter', `label=${label}`), '');
  });

  async function start(role) {
    const native = role === 'public' && nativeConfig !== undefined;
    const requiresAuth = !native && authFile !== undefined;
    const id = await docker('create', '--pull=never', '--name', `${prefix}-${role}`, '--label', label,
      '--publish', '127.0.0.1::5000', '--memory', '128m', '--cpus', '1', '--pids-limit', '64',
      ...(native ? [nativeReferrersImage, 'serve', '/tmp/classifarr-zot.json']
        : ['-e', 'REGISTRY_STORAGE_DELETE_ENABLED=true', ...(observeWrites ? ['-e', 'REGISTRY_LOG_FORMATTER=json'] : []),
          ...(requiresAuth ? ['-e', 'REGISTRY_AUTH=htpasswd', '-e', 'REGISTRY_AUTH_HTPASSWD_REALM=publisher-fixture',
            '-e', 'REGISTRY_AUTH_HTPASSWD_PATH=/tmp/classifarr-auth'] : []), distributionFixtureImage]));
    assert.match(id, /^[a-f0-9]{64}$/u);
    if (native) await docker('cp', nativeConfig, `${id}:/tmp/classifarr-zot.json`);
    if (requiresAuth) await docker('cp', authFile, `${id}:/tmp/classifarr-auth`);
    await docker('start', id);
    const address = await docker('port', id, '5000/tcp');
    assert.match(address, /^127\.0\.0\.1:\d{1,5}$/u);
    const origin = `http://${address}`;
    if (observeWrites && !native) observed.set(origin, id);
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const response = await fetch(`${origin}/v2/`, { redirect: 'error', signal: AbortSignal.timeout(500) });
        await response.body?.cancel();
        if (response.status === (requiresAuth ? 401 : 200)) return origin;
      } catch { /* The managed fixture is still starting. */ }
      await delay(100);
    }
    throw new Error('The disposable OCI registry did not start.');
  }

  const stagingOrigin = await start('staging');
  const publicOrigin = await start('public');

  function manifestPutCount(origin, reference, options) {
    const id = observed.get(origin);
    assert.ok(id, 'Expected an observed fixture registry.');
    return countRegistryManifestPuts(context, id, reference, options);
  }

  return { stagingOrigin, publicOrigin, manifestPutCount };
}

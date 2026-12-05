/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { openAliasLocalDocker } from './aliasPostgresContainer.mjs';

const image = 'docker.io/library/registry@sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8';
export const nativeReferrersImage =
  'ghcr.io/project-zot/zot-linux-amd64@sha256:b68f727fe35c1eb45b2ae91519dfb0e33192d69b5104882c3e7809b7146c4a02';

export async function openStagingCopyRegistryPair(t, { nativeConfig, observeWrites = false } = {}) {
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
    const id = await docker('create', '--pull=never', '--name', `${prefix}-${role}`, '--label', label,
      '--publish', '127.0.0.1::5000', '--memory', '128m', '--cpus', '1', '--pids-limit', '64',
      ...(native ? [nativeReferrersImage, 'serve', '/tmp/classifarr-zot.json']
        : ['-e', 'REGISTRY_STORAGE_DELETE_ENABLED=true', ...(observeWrites ? ['-e', 'REGISTRY_LOG_FORMATTER=json'] : []), image]));
    assert.match(id, /^[a-f0-9]{64}$/u);
    if (native) await docker('cp', nativeConfig, `${id}:/tmp/classifarr-zot.json`);
    await docker('start', id);
    const address = await docker('port', id, '5000/tcp');
    assert.match(address, /^127\.0\.0\.1:\d{1,5}$/u);
    const origin = `http://${address}`;
    if (observeWrites && !native) observed.set(origin, id);
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const response = await fetch(`${origin}/v2/`, { redirect: 'error', signal: AbortSignal.timeout(500) });
        await response.body?.cancel();
        if (response.ok) return origin;
      } catch { /* The managed fixture is still starting. */ }
      await delay(100);
    }
    throw new Error('The disposable OCI registry did not start.');
  }

  const stagingOrigin = await start('staging');
  const publicOrigin = await start('public');

  async function manifestPutCount(origin, reference) {
    const id = observed.get(origin);
    assert.ok(id && /^sha256-[0-9a-f]{64}$/u.test(reference), 'Expected an observed compatibility tag.');
    const { stdout, stderr } = await promisify(execFile)('docker', ['--context', context, 'logs', id],
      { timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true });
    const entries = `${stdout}\n${stderr}`.split(/\r?\n/u).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    assert.ok(entries.some(entry => entry['http.response.status'] === 200), 'Registry request logging was not available.');
    return entries.filter(entry => entry['http.request.method'] === 'PUT' && entry['http.response.status'] !== undefined &&
      entry['http.request.uri'] === `/v2/fixture/publisher/manifests/${reference}`).length;
  }

  return { stagingOrigin, publicOrigin, manifestPutCount };
}

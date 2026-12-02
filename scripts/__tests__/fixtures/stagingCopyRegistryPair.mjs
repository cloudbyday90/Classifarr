/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { openAliasLocalDocker } from './aliasPostgresContainer.mjs';

const image = 'docker.io/library/registry@sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8';

export async function openStagingCopyRegistryPair(t) {
  const { docker } = await openAliasLocalDocker();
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
    const id = await docker('create', '--pull=never', '--name', `${prefix}-${role}`, '--label', label,
      '--publish', '127.0.0.1::5000', '--memory', '128m', '--cpus', '1', '--pids-limit', '64',
      '-e', 'REGISTRY_STORAGE_DELETE_ENABLED=true', image);
    assert.match(id, /^[a-f0-9]{64}$/u);
    await docker('start', id);
    const address = await docker('port', id, '5000/tcp');
    assert.match(address, /^127\.0\.0\.1:\d{1,5}$/u);
    const origin = `http://${address}`;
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
  return { stagingOrigin, publicOrigin };
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const aliasPostgresImage = 'postgres@sha256:d3e1620b530c944afa6e887d22eb899824da68e19c52024bf98f5220c88a65b2';
const options = { timeout: 15_000, maxBuffer: 8192, windowsHide: true };

export async function openAliasLocalDocker() {
  const context = (await run('docker', ['context', 'show'], options)).stdout.trim();
  const docker = async (...args) => (await run('docker', ['--context', context, ...args], options)).stdout.trim();
  const endpoint = await docker('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}');
  assert.match(endpoint, /^(?:npipe:\/\/\/\/\.\/pipe\/[a-zA-Z0-9_.-]+|unix:\/\/\/[^/\r\n][^\r\n]*)$/u,
    'A local Docker daemon is required.');
  return { context, docker };
}

/** Owns only a generated container and its anonymous data volume. No connection overrides. */
export async function startAliasPostgresContainer() {
  const { context, docker } = await openAliasLocalDocker();
  const name = `classifarr-alias-store-${randomUUID()}`;
  const label = `io.classifarr.alias-store-fixture=${name}`;
  const password = randomUUID();
  let port;

  async function close() {
    const owned = await docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}`);
    if (owned) {
      assert.match(owned, /^[0-9a-f]{64}$/u);
      assert.equal(await docker('inspect', owned, '--format', '{{.Name}}'), `/${name}`);
      const volume = await docker('inspect', owned, '--format', '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}');
      await docker('rm', '-f', '-v', owned);
      if (volume) {
        assert.match(volume, /^[0-9a-f]{64}$/u);
        assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${volume}`), '');
      }
    }
    assert.equal(await docker('ps', '-aq', '--filter', `label=${label}`), '');
  }

  async function waitForPostgres(id) {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        await docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'alias_fixture', '-d', 'alias_fixture', '-t', '1');
        const address = await docker('port', id, '5432/tcp');
        assert.match(address, /^127\.0\.0\.1:\d{1,5}$/u);
        port = Number(address.split(':')[1]);
        return;
      } catch (error) {
        if (error.code !== 1 && error.code !== 2) throw error;
        await delay(250);
      }
    }
    throw new Error('Disposable alias PostgreSQL did not start.');
  }

  try {
    const created = await run('docker', ['--context', context, 'create', '--pull=never', '--name', name,
      '--label', label, '--publish', '127.0.0.1::5432', '--memory', '256m', '--cpus', '1', '--pids-limit', '96',
      '-e', 'POSTGRES_USER=alias_fixture', '-e', 'POSTGRES_DB=alias_fixture', '-e', 'POSTGRES_PASSWORD', aliasPostgresImage],
    { ...options, env: { ...process.env, POSTGRES_PASSWORD: password } });
    const id = created.stdout.trim();
    assert.match(id, /^[0-9a-f]{64}$/u);
    await docker('start', id);
    await waitForPostgres(id);
    return {
      close,
      connection: () => ({ host: '127.0.0.1', port, user: 'alias_fixture', database: 'alias_fixture', password }),
      async crashAndRestart() {
        await docker('kill', '--signal', 'KILL', id);
        await docker('start', id);
        await waitForPostgres(id);
      },
    };
  } catch {
    await close();
    throw new Error('Disposable alias PostgreSQL setup failed.');
  }
}

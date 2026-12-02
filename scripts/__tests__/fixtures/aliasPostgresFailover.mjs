/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { aliasPostgresImage, openAliasLocalDocker } from './aliasPostgresContainer.mjs';

export async function waitForAliasFixture(probe, message, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(message);
}

const seedStandby = [
  'umask 077',
  'if [ ! -f "$PGDATA/.alias-seeded" ]; then',
  '  mkdir -p "$PGDATA"',
  '  chown -R postgres:postgres /var/lib/postgresql',
  '  chmod 700 "$PGDATA"',
  '  printf "alias-primary:5432:*:alias_replica:%s\\n" "$PGPASSWORD" > /tmp/alias_fixture.pgpass',
  '  chown postgres:postgres /tmp/alias_fixture.pgpass',
  '  gosu postgres pg_basebackup --dbname="host=alias-primary port=5432 user=alias_replica application_name=alias_sync passfile=/tmp/alias_fixture.pgpass" --pgdata="$PGDATA" --wal-method=stream --write-recovery-conf --no-password',
  '  touch "$PGDATA/.alias-seeded"',
  'fi',
  'unset PGPASSWORD',
  'test -f "$PGDATA/standby.signal"',
  'exec gosu postgres postgres -c listen_addresses=\'*\'',
].join('\n');

/** Only exact labeled resources are mutable. PostgreSQL ports are published on loopback. */
export async function openAliasPostgresFailover() {
  const { docker } = await openAliasLocalDocker();
  const prefix = `classifarr-alias-failover-${randomUUID()}`;
  const label = `io.classifarr.alias-failover-fixture=${prefix}`;
  const passwords = Object.fromEntries(['admin', 'replica', 'writer', 'observer'].map(role => [role, randomUUID()]));
  const login = role => `alias_${role}`;
  const network = await docker('network', 'create', '--label', label, prefix);
  assert.match(network, /^[a-f0-9]{64}$/u);

  async function close() {
    const ids = (await docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}`)).split(/\s+/u).filter(Boolean);
    for (const id of ids) {
      assert.match(id, /^[a-f0-9]{64}$/u);
      const name = await docker('inspect', id, '--format', '{{.Name}}');
      assert.ok([`/${prefix}-primary`, `/${prefix}-standby`].includes(name));
      const volume = await docker('inspect', id, '--format', '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}');
      assert.match(volume, /^[0-9a-f]{64}$/u);
      await docker('rm', '-f', '-v', id);
      assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${volume}`), '');
    }
    assert.equal(await docker('network', 'inspect', network, '--format', '{{.Name}}'), prefix);
    await docker('network', 'rm', network);
    assert.equal(await docker('ps', '-aq', '--filter', `label=${label}`), '');
    assert.equal(await docker('network', 'ls', '-q', '--filter', `label=${label}`), '');
  }

  async function ready(id) {
    await waitForAliasFixture(async () => {
      try {
        await docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', login('admin'), '-d', 'alias_fixture', '-t', '1');
        return true;
      } catch (error) {
        if (![1, 2].includes(error.code)) throw error;
        return null;
      }
    }, 'Disposable failover PostgreSQL did not start.');
    const address = await docker('port', id, '5432/tcp');
    assert.match(address, /^127\.0\.0\.1:\d{1,5}$/u);
    return Number(address.split(':')[1]);
  }

  async function node(role, configuration) {
    const id = await docker('create', '--pull=never', '--name', `${prefix}-${role}`, '--label', label,
      '--network', network, '--network-alias', `alias-${role}`, '--publish', '127.0.0.1::5432',
      '--memory', '256m', '--cpus', '1', '--pids-limit', '96', ...configuration);
    assert.match(id, /^[a-f0-9]{64}$/u);
    await docker('start', id);
    let port = await ready(id);
    return {
      connection: role => ({ host: '127.0.0.1', port, user: login(role), database: 'alias_fixture',
        password: passwords[role], ssl: false }),
      async stop() {
        await docker('kill', '--signal', 'KILL', id);
        assert.equal(await docker('inspect', id, '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}'), 'false no');
      },
      async restart() {
        await docker('start', id);
        port = await ready(id);
      },
      async permitReplication() {
        const cidr = await docker('network', 'inspect', network, '--format', '{{(index .IPAM.Config 0).Subnet}}');
        assert.match(cidr, /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/u);
        await docker('exec', id, 'sh', '-ec',
          `printf '%s\\n' 'host replication alias_replica ${cidr} scram-sha-256' >> "$PGDATA/pg_hba.conf"`);
      },
    };
  }

  return {
    close,
    passwords,
    startPrimary: () => node('primary', ['-e', `POSTGRES_USER=${login('admin')}`, '-e', 'POSTGRES_DB=alias_fixture',
      '-e', `POSTGRES_PASSWORD=${passwords.admin}`, '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
      aliasPostgresImage, 'postgres', '-c', 'wal_keep_size=64MB']),
    startStandby: () => node('standby', ['-e', `PGPASSWORD=${passwords.replica}`, '--entrypoint', 'sh',
      aliasPostgresImage, '-ec', seedStandby]),
  };
}

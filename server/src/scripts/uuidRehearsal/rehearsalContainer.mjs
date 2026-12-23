/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPgvectorReplayContainer } from '../pgvectorReplayContainer.mjs';

/**
 * The rehearsal's own disposable PostgreSQL 18 + pgvector container (the pinned-release
 * replay image, so the previous release's extension version is installable). Every database
 * the rehearsal writes lives inside it under a fixed `uuid_rehearsal_` name; dumps are files
 * inside it. Stopping it removes the container, its volume, every database and every dump.
 */

export const REHEARSAL_IMAGE = 'pgvector/pgvector:0.8.7-pg18';
export const ADMIN_DATABASE = 'uuid_rehearsal_admin';
export const DUMP_DIRECTORY = '/tmp/uuid-rehearsal';
/**
 * For the harness's own index builds only (its copy load and its restores): one worker, whose
 * memory is private instead of the container's 64 MB /dev/shm, with enough of it for ten copies.
 * The rehearsed migrations keep the server's defaults, so they meet the limits a real install has.
 */
export const HARNESS_INDEX_BUILD_SETTINGS = Object.freeze({ max_parallel_maintenance_workers: '0', maintenance_work_mem: '1GB' });
const HARNESS_PGOPTIONS = Object.entries(HARNESS_INDEX_BUILD_SETTINGS).map(([name, value]) => `-c ${name}=${value}`).join(' ');
const CONNECT_TIMEOUT_MS = 5_000;
const CONNECT_ATTEMPTS = 5;
// pg-pool gives its two connection timeouts no code, only these messages.
const UNANSWERED = 'Connection terminated due to connection timeout';
const POOL_BUSY = 'timeout exceeded when trying to connect';
const DATABASE_NAME = /^uuid_rehearsal_[a-z0-9_]{1,40}$/;
const DUMP_NAME = /^[a-z0-9_]{1,40}\.dump$/;
const ROLE = 'rehearsal';

export function rehearsalDatabaseName(name) {
  if (!DATABASE_NAME.test(String(name))) throw new Error('Refusing a database outside the rehearsal container namespace');
  return name;
}

function dumpPath(name) {
  if (!DUMP_NAME.test(String(name))) throw new Error('Refusing a dump path outside the rehearsal dump directory');
  return `${DUMP_DIRECTORY}/${name}`;
}

const ignoreSessionError = () => {};

/**
 * A checked-out session whose backend the rehearsal terminates emits `error`; without a
 * listener that would end the process. The failing query still rejects with the error.
 */
export async function connectTolerant(pool) {
  const client = await pool.connect();
  client.on('error', ignoreSessionError);
  const release = client.release.bind(client);
  client.release = destroy => {
    // A destroyed session keeps the listener: its socket may still report the termination.
    if (!destroy) client.off('error', ignoreSessionError);
    client.release = release;
    return release(destroy);
  };
  return client;
}

/**
 * On Docker Desktop a new connection is now and then accepted, never answered, and reset after
 * 30 seconds. A new connection that has had no answer in time is dropped
 * and opened again: nothing was sent on it, so no statement can run twice. Every other failure
 * is reported as it is, and a caller waiting for a busy pool keeps waiting.
 */
export function retryUnansweredConnections(pool, { attempts = CONNECT_ATTEMPTS, onRetry = () => {} } = {}) {
  const connect = pool.connect.bind(pool);
  const open = async () => {
    let unanswered = 0;
    for (;;) {
      try {
        return await connect();
      } catch (error) {
        if (error?.message === POOL_BUSY) continue;
        unanswered += 1;
        if (error?.message !== UNANSWERED || unanswered >= attempts) throw error;
        onRetry();
      }
    }
  };
  // pool.query checks its client out through this callback form.
  pool.connect = callback => {
    if (!callback) return open();
    open().then(client => callback(undefined, client, client.release), error => callback(error, undefined, () => {}));
    return undefined;
  };
  return pool;
}

/** Wraps a pool as the migration runner's `dbClient` (query plus withTransaction). */
export function poolDbClient(pool) {
  return {
    query: (...args) => pool.query(...args),
    withTransaction: async fn => {
      const client = await connectTolerant(pool);
      let broken = false;
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        broken = true;
        try {
          await client.query('ROLLBACK');
        } catch {
          // A terminated session cannot roll back; the original error is the diagnostic.
        }
        throw error;
      } finally {
        client.release(broken ? true : undefined);
      }
    },
  };
}

export async function startRehearsalContainer({ createContainer = createPgvectorReplayContainer } = {}) {
  const password = randomBytes(32).toString('hex');
  const container = await (await createContainer())
    .withDatabase(ADMIN_DATABASE).withUsername(ROLE).withPassword(password)
    .withCommand(['postgres', '-c', 'shared_preload_libraries=pg_stat_statements'])
    .start();
  const config = { host: container.getHost(), port: container.getPort(), user: ROLE, password, connectionTimeoutMillis: CONNECT_TIMEOUT_MS };
  const pools = new Set();
  let connectionRetries = 0;
  const createPool = (database, max) => {
    const pool = retryUnansweredConnections(new pg.Pool({ ...config, database, max }), { onRetry: () => { connectionRetries += 1; } });
    pool.on('error', () => {});
    pools.add(pool);
    return pool;
  };
  const adminPool = createPool(ADMIN_DATABASE, 2);

  const exec = async (command, { allowFailure = false, env = {} } = {}) => {
    const result = await container.exec(command, { env: { ...env, PGPASSWORD: password } });
    if (result.exitCode !== 0 && !allowFailure) {
      throw new Error(`${command[0]} failed inside the rehearsal container (exit ${result.exitCode}): ${String(result.output).slice(-600)}`);
    }
    return result;
  };
  const connection = database => ['--host', '127.0.0.1', '--username', ROLE, '--dbname', rehearsalDatabaseName(database)];

  const handle = {
    container,
    image: REHEARSAL_IMAGE,
    containerId: container.getId(),
    adminPool,
    /** How many new connections went unanswered and were opened again. */
    connectionRetries: () => connectionRetries,
    exec,
    pool(database, { max = 4 } = {}) {
      const pool = createPool(rehearsalDatabaseName(database), max);
      const end = pool.end.bind(pool);
      pool.end = async () => {
        pools.delete(pool);
        await end();
      };
      return pool;
    },
    async createDatabase(name, { template = null } = {}) {
      const target = pg.escapeIdentifier(rehearsalDatabaseName(name));
      const source = template ? ` TEMPLATE ${pg.escapeIdentifier(template === 'template0' ? 'template0' : rehearsalDatabaseName(template))}` : '';
      await adminPool.query(`CREATE DATABASE ${target}${source}`);
    },
    async dropDatabase(name) {
      await adminPool.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(rehearsalDatabaseName(name))} WITH (FORCE)`);
    },
    async databaseBytes(name) {
      const { rows } = await adminPool.query('SELECT pg_database_size($1)::text AS bytes', [rehearsalDatabaseName(name)]);
      return BigInt(rows[0].bytes);
    },
    async dataDirectory() {
      return (await adminPool.query('SHOW data_directory')).rows[0].data_directory;
    },
    async ensureDumpDirectory() {
      await exec(['mkdir', '-p', DUMP_DIRECTORY]);
    },
    async copyFileIn(hostPath, name) {
      await handle.ensureDumpDirectory();
      await container.copyFilesToContainer([{ source: hostPath, target: dumpPath(name) }]);
      await exec(['chmod', '0644', dumpPath(name)]);
    },
    async dumpDatabase(database, name) {
      await handle.ensureDumpDirectory();
      await exec(['pg_dump', '--format=custom', '--file', dumpPath(name), ...connection(database)]);
      return handle.describeDump(name);
    },
    async describeDump(name) {
      const path = dumpPath(name);
      const size = (await exec(['stat', '-c', '%s', path])).output.trim();
      const digest = (await exec(['sha256sum', path])).output.trim().split(/\s+/)[0];
      const list = (await exec(['pg_restore', '--list', path])).output;
      const tableDataEntries = list.split('\n').filter(line => / TABLE DATA /.test(line)).length;
      if (!/^[0-9]+$/.test(size) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('The rehearsal dump could not be described');
      return { name, bytes: BigInt(size), sha256: digest, tableDataEntries };
    },
    async restoreDump(database, name) {
      await exec(['pg_restore', '--exit-on-error', '--no-owner', '--no-privileges', ...connection(database), dumpPath(name)],
        { env: { PGOPTIONS: HARNESS_PGOPTIONS } });
    },
    async removeDump(name) {
      await exec(['rm', '-f', dumpPath(name)]);
    },
    async dumpCatalog(database) {
      const result = await exec(['pg_dump', '--schema-only', '--no-owner', '--no-privileges', ...connection(database)]);
      return result.stdout ?? result.output;
    },
    async stop() {
      try {
        for (const pool of [...pools]) {
          try {
            await pool.end();
          } catch {
            // A pool whose sessions were terminated may already be closed.
          }
        }
      } finally {
        await container.stop({ remove: true, removeVolumes: true });
      }
    },
  };
  return handle;
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { canonicalDatabaseUuidV7 } from '../../services/databaseUuidValues.mjs';

const MIGRATION = '20261222_120000_add_backfill_uuidv7_constructor.sql';
const MIGRATION_SQL = fs.readFileSync(path.resolve(import.meta.dirname, '../../../../database/migrations', MIGRATION), 'utf8');
const MAX_ORDINAL = 4294967295n;
const MAX_UNIX_MS = 281474976710655n;
const ENTROPY_SQL = 'substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6)';

/** Field values read back from the canonical text, independent of the SQL that built it. */
function decode(uuid) {
  const hex = uuid.replaceAll('-', '');
  return {
    unixMs: BigInt(`0x${hex.slice(0, 12)}`),
    version: Number.parseInt(hex[12], 16),
    variant: Number.parseInt(hex[16], 16) >> 2,
    ordinal: (BigInt(`0x${hex.slice(13, 16)}`) << 20n) | ((BigInt(`0x${hex.slice(16, 20)}`) & 0x3fffn) << 6n) |
      (BigInt(`0x${hex.slice(20, 32)}`) >> 42n),
    entropy: BigInt(`0x${hex.slice(20, 32)}`) & ((1n << 42n) - 1n),
  };
}

/** Seeded, so a failing case is reproducible. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const randomBigInt = (random, bits) => {
  let value = 0n;
  for (let used = 0; used < bits; used += 16) value = (value << 16n) | BigInt(Math.floor(random() * 65536));
  return value & ((1n << BigInt(bits)) - 1n);
};

/** Turns rows of { us, ordinal, entropyHex } into uuids, in input order. */
async function construct(queryable, cases) {
  const { rows } = await queryable.query(`
    SELECT public.classifarr_backfill_uuidv7(timestamptz 'epoch' + (c.us || ' microseconds')::interval,
      c.ordinal, decode(c.entropy, 'hex'))::text AS uuid
    FROM unnest($1::bigint[], $2::bigint[], $3::text[]) WITH ORDINALITY AS c(us, ordinal, entropy, position)
    ORDER BY c.position`, [
    cases.map(entry => String(entry.us)), cases.map(entry => String(entry.ordinal)), cases.map(entry => entry.entropyHex),
  ]);
  return rows.map(row => row.uuid);
}

const sqlState = async promise => (await promise.then(() => null, error => error))?.code ?? null;

describe('classifarr_backfill_uuidv7', () => {
  let client;
  beforeAll(async () => { client = await getPool().connect(); });
  afterAll(() => client?.release());
  afterEach(async () => { await client.query('RESET TIME ZONE'); });

  test('is declared IMMUTABLE, parallel safe, not strict, with a pinned search_path, and is no column default', async () => {
    const { rows: [fn] } = await client.query(`
      SELECT p.provolatile, p.proparallel, p.proisstrict, p.prorettype::regtype::text AS returns,
             p.proconfig, obj_description(p.oid, 'pg_proc') AS comment
      FROM pg_proc p WHERE p.oid = 'public.classifarr_backfill_uuidv7(timestamptz, bigint, bytea)'::regprocedure`);
    expect(fn).toMatchObject({ provolatile: 'i', proparallel: 's', proisstrict: false, returns: 'uuid',
      proconfig: ['search_path=pg_catalog'] });
    expect(fn.comment).toMatch(/Never a column default/);
    const { rows: defaults } = await client.query(`
      SELECT adrelid::regclass::text AS relation FROM pg_attrdef
      WHERE pg_get_expr(adbin, adrelid) LIKE '%classifarr_backfill_uuidv7%'`);
    expect(defaults).toEqual([]);
  });

  test('the migration file replays safely and leaves one unchanged definition', async () => {
    const definition = async () => (await client.query(
      "SELECT pg_get_functiondef('public.classifarr_backfill_uuidv7(timestamptz, bigint, bytea)'::regprocedure) AS body")).rows[0].body;
    const before = await definition();
    await client.query('BEGIN');
    try {
      await client.query(MIGRATION_SQL);
      await client.query(MIGRATION_SQL);
      expect(await definition()).toBe(before);
    } finally {
      await client.query('ROLLBACK');
    }
    const { rows } = await client.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'classifarr_backfill_uuidv7'");
    expect(rows[0].n).toBe(1);
  });

  test('random inputs keep version 7, variant 10, the input millisecond, the ordinal and 42 entropy bits', async () => {
    const random = seededRandom(0x7e57);
    const cases = Array.from({ length: 2000 }, (_, index) => {
      const edge = index % 10 === 0;
      return {
        us: edge ? [0n, MAX_UNIX_MS * 1000n + 999n][index % 20 === 0 ? 0 : 1] : randomBigInt(random, 48) * 1000n + BigInt(Math.floor(random() * 1000)),
        ordinal: edge ? [0n, MAX_ORDINAL, (1n << 20n) - 1n, 1n << 20n][(index / 10) % 4] : randomBigInt(random, 32),
        entropyHex: randomBigInt(random, 48).toString(16).padStart(12, '0'),
      };
    });
    const uuids = await construct(client, cases);
    uuids.forEach((uuid, index) => {
      const fields = decode(uuid);
      expect(canonicalDatabaseUuidV7(uuid)).toBe(uuid);
      expect(fields).toEqual({
        unixMs: cases[index].us / 1000n,
        version: 7,
        variant: 2,
        ordinal: cases[index].ordinal,
        entropy: BigInt(`0x${cases[index].entropyHex}`) & ((1n << 42n) - 1n),
      });
    });
    // PostgreSQL's own readers agree on version and millisecond.
    const { rows } = await client.query(`
      SELECT count(*)::int AS n,
             count(*) FILTER (WHERE uuid_extract_version(c.uuid) = 7
               AND get_byte(uuid_send(c.uuid), 8) >> 6 = 2
               AND uuid_extract_timestamp(c.uuid) = timestamptz 'epoch' + ((c.us / 1000) || ' milliseconds')::interval)::int AS valid
      FROM unnest($1::uuid[], $2::bigint[]) AS c(uuid, us)`, [uuids, cases.map(entry => String(entry.us))]);
    expect(rows[0]).toEqual({ n: 2000, valid: 2000 });
  });

  test('uuid_extract_timestamp equals the input millisecond for an ordinary timestamptz', async () => {
    const { rows: [row] } = await client.query(`
      SELECT uuid_extract_timestamp(u) = date_trunc('milliseconds', t) AS same, uuid_extract_version(u) AS version
      FROM (SELECT t, public.classifarr_backfill_uuidv7(t, 41, '\\x0123456789ab') AS u
            FROM (SELECT timestamptz '2026-12-11 20:23:15.718999+00' AS t) a) b`);
    expect(row).toEqual({ same: true, version: 7 });
  });

  test('within one millisecond, order follows the ordinal whatever the entropy', async () => {
    const random = seededRandom(0x0d1);
    const us = 1_765_000_000_123_000n; // microsecond offsets 0 to 999 stay inside this millisecond
    const ordinals = [...Array.from({ length: 3000 }, (_, index) => BigInt(index)),
      (1n << 20n) - 1n, 1n << 20n, (1n << 20n) + 1n, MAX_ORDINAL - 1n, MAX_ORDINAL];
    // Adversarial entropy: the lower ordinal of each pair carries the larger random bits.
    const cases = ordinals.map((ordinal, index) => ({ us: us + BigInt(index % 1000), ordinal,
      entropyHex: index % 2 === 0 ? 'ffffffffffff' : randomBigInt(random, 48).toString(16).padStart(12, '0') }));
    const shuffled = [...cases].sort(() => random() - 0.5);
    const uuids = await construct(client, shuffled);
    const byUuid = shuffled.map((entry, index) => ({ uuid: uuids[index], ordinal: entry.ordinal }))
      .sort((left, right) => (left.uuid < right.uuid ? -1 : 1));
    expect(byUuid.map(entry => entry.ordinal)).toEqual(ordinals);
    // PostgreSQL's uuid comparison agrees with text order.
    const { rows } = await client.query(`SELECT array_agg(o ORDER BY u) AS ordinals
      FROM unnest($1::uuid[], $2::bigint[]) AS c(u, o)`, [uuids, shuffled.map(entry => String(entry.ordinal))]);
    expect(rows[0].ordinals.map(BigInt)).toEqual(ordinals);
  });

  test('across milliseconds, the earlier millisecond sorts first even at the largest ordinal and entropy', async () => {
    const random = seededRandom(0xacc);
    const cases = Array.from({ length: 1500 }, () => ({
      us: 1_700_000_000_000_000n + randomBigInt(random, 20) * 1000n + BigInt(Math.floor(random() * 1000)),
      ordinal: random() < 0.5 ? MAX_ORDINAL : randomBigInt(random, 32),
      entropyHex: randomBigInt(random, 48).toString(16).padStart(12, '0'),
    }));
    cases.push({ us: 1_700_000_000_000_999n, ordinal: MAX_ORDINAL, entropyHex: 'ffffffffffff' },
      { us: 1_700_000_000_001_000n, ordinal: 0n, entropyHex: '000000000000' });
    const uuids = await construct(client, cases);
    const key = entry => [entry.us / 1000n, entry.ordinal];
    const expected = [...cases].sort((left, right) => {
      const [lm, lo] = key(left); const [rm, ro] = key(right);
      return lm === rm ? (lo < ro ? -1 : lo > ro ? 1 : 0) : (lm < rm ? -1 : 1);
    }).map(key).map(String);
    const actual = cases.map((entry, index) => ({ entry, uuid: uuids[index] }))
      .sort((left, right) => (left.uuid < right.uuid ? -1 : 1)).map(({ entry }) => String(key(entry)));
    // Equal (millisecond, ordinal) pairs may tie; compare the keys, not the rows.
    expect(actual).toEqual(expected);
    const [last, next] = uuids.slice(-2);
    expect(last < next).toBe(true);
  });

  test('the same inputs give the same output, in any session time zone', async () => {
    const call = "SELECT public.classifarr_backfill_uuidv7(timestamptz '2026-03-08 06:59:59.999+00', 123456789, '\\xa1b2c3d4e5f6')::text AS u";
    const first = (await client.query(call)).rows[0].u;
    expect((await client.query(call)).rows[0].u).toBe(first);
    await client.query("SET TIME ZONE 'Asia/Kathmandu'");
    expect((await client.query(call)).rows[0].u).toBe(first);
    await client.query("SET TIME ZONE 'America/St_Johns'");
    expect((await client.query(call)).rows[0].u).toBe(first);
    // Golden value: a later change to the layout must be deliberate.
    expect(first).toBe('019ccc3e-e57f-7075-af34-55b2c3d4e5f6');
    expect(decode(first)).toMatchObject({ ordinal: 123456789n, unixMs: BigInt(Date.parse('2026-03-08T06:59:59.999Z')) });
  });

  describe('refusals', () => {
    test.each([
      ['a negative ordinal', "timestamptz '2026-01-01Z', -1, '\\x000000000000'", '22003'],
      ['an ordinal of 2^32', "timestamptz '2026-01-01Z', 4294967296, '\\x000000000000'", '22003'],
      ['a NULL ordinal', "timestamptz '2026-01-01Z', NULL, '\\x000000000000'", '22004'],
      ['a NULL creation time', "NULL, 0, '\\x000000000000'", '22004'],
      ['NULL entropy', "timestamptz '2026-01-01Z', 0, NULL", '22004'],
      ['5 entropy bytes', "timestamptz '2026-01-01Z', 0, '\\x0000000000'", '22023'],
      ['7 entropy bytes', "timestamptz '2026-01-01Z', 0, '\\x00000000000000'", '22023'],
      ['empty entropy', "timestamptz '2026-01-01Z', 0, ''::bytea", '22023'],
      ['16 entropy bytes from uuid_send', "timestamptz '2026-01-01Z', 0, uuid_send(gen_random_uuid())", '22023'],
      ['a time before 1970', "timestamptz '1969-12-31 23:59:59.999Z', 0, '\\x000000000000'", '22008'],
      ['a time past 48-bit milliseconds', "timestamptz 'epoch' + interval '281474976710656 milliseconds', 0, '\\x000000000000'", '22008'],
      ['infinity', "timestamptz 'infinity', 0, '\\x000000000000'", '22008'],
      ['minus infinity', "timestamptz '-infinity', 0, '\\x000000000000'", '22008'],
    ])('refuses %s', async (_label, args, code) => {
      expect(await sqlState(client.query(`SELECT public.classifarr_backfill_uuidv7(${args})`))).toBe(code);
    });

    test('accepts both ends of every range', async () => {
      const { rows } = await client.query(`SELECT
        public.classifarr_backfill_uuidv7(timestamptz 'epoch', 0, '\\x000000000000')::text AS low,
        public.classifarr_backfill_uuidv7(timestamptz 'epoch' + interval '281474976710655 milliseconds', 4294967295, '\\xffffffffffff')::text AS high`);
      expect(rows[0]).toEqual({ low: '00000000-0000-7000-8000-000000000000', high: 'ffffffff-ffff-7fff-bfff-ffffffffffff' });
      expect(canonicalDatabaseUuidV7(rows[0].low)).toBe(rows[0].low);
      expect(canonicalDatabaseUuidV7(rows[0].high)).toBe(rows[0].high);
    });
  });

  test('a fresh uuidv7() also passes the record-ID contract', async () => {
    const { rows } = await client.query('SELECT uuidv7()::text AS u FROM generate_series(1, 50)');
    for (const { u } of rows) expect(canonicalDatabaseUuidV7(u)).toBe(u);
  });
});

/**
 * The caller patterns from the design, run against suite-owned tables. Order
 * before is (creation millisecond, legacy id); order after is the uuid.
 */
describe('caller patterns', () => {
  let client;
  const table = name => {
    if (!/^backfill_fixture_[a-z_]+$/.test(name)) throw new Error('unowned_fixture_table');
    return name;
  };
  // The expand-file pattern, verbatim from the design apart from the table and column names.
  const expandBackfill = (name, creation) => `
    WITH ceiling AS (SELECT now() - interval '1 millisecond' AS at),
    candidates AS (
      SELECT t.id, GREATEST(LEAST(COALESCE(${creation}, ceiling.at), ceiling.at), timestamptz 'epoch') AS backfill_at
      FROM ${table(name)} t CROSS JOIN ceiling
      WHERE t.uid IS NULL
    ),
    numbered AS (
      SELECT id, backfill_at,
             row_number() OVER (PARTITION BY date_trunc('milliseconds', backfill_at AT TIME ZONE 'UTC') ORDER BY id) - 1 AS ordinal
      FROM candidates
    )
    UPDATE ${table(name)} t
    SET uid = public.classifarr_backfill_uuidv7(n.backfill_at, n.ordinal, ${ENTROPY_SQL})
    FROM numbered n
    WHERE t.id = n.id`;
  // PostgreSQL has no max(uuid) aggregate.
  const greatestUid = name => `(SELECT uid FROM ${table(name)} ORDER BY uid DESC LIMIT 1)`;
  const orderByUuid = async name => (await client.query(`SELECT id FROM ${table(name)} ORDER BY uid`)).rows.map(row => String(row.id));

  beforeAll(async () => { client = await getPool().connect(); });
  afterAll(() => client?.release());
  afterEach(async () => { await client.query('RESET TIME ZONE'); });

  test('many equal created_at values: order before (millisecond, legacy id) equals order after (uuid)', async () => {
    const name = 'backfill_fixture_equal_created';
    await client.query(`DROP TABLE IF EXISTS ${name}`);
    await client.query(`CREATE TABLE ${name} (id bigint PRIMARY KEY, created_at timestamptz DEFAULT now(), uid uuid)`);
    const random = seededRandom(0x64);
    // A whole transaction's batch shares now(); ids are inserted out of order.
    const ids = Array.from({ length: 1200 }, (_, index) => index + 1).sort(() => random() - 0.5);
    await client.query('BEGIN');
    await client.query(`INSERT INTO ${name} (id) SELECT unnest($1::bigint[])`, [ids.slice(0, 600)]);
    await client.query('COMMIT');
    await client.query('SELECT pg_sleep(0.01)'); // keep that instant clear of the backfill ceiling
    // Three more shared instants, and microsecond differences inside one millisecond that must not reorder ids.
    await client.query(`INSERT INTO ${name} (id, created_at) SELECT id, CASE id % 3
        WHEN 0 THEN timestamptz '2025-06-01 12:00:00.000+00'
        WHEN 1 THEN timestamptz '2025-06-01 12:00:00.000999+00'
        ELSE timestamptz '2024-01-01 00:00:00.5+00' END
      FROM unnest($1::bigint[]) AS id`, [ids.slice(600, 1150)]);
    // Restored rows: a higher id with an earlier creation time sorts by time first.
    await client.query(`INSERT INTO ${name} (id, created_at) SELECT id, timestamptz '2020-02-02 02:02:02.002+00' - (id || ' seconds')::interval
      FROM unnest($1::bigint[]) AS id`, [ids.slice(1150)]);
    const { rows: before } = await client.query(`SELECT id FROM ${name}
      ORDER BY date_trunc('milliseconds', created_at AT TIME ZONE 'UTC'), id`);
    const { rows: [{ instants }] } = await client.query(`SELECT count(DISTINCT date_trunc('milliseconds', created_at))::int AS instants FROM ${name}`);
    expect(instants).toBe(53); // the shared now(), two milliseconds from three values, 50 restored rows

    const { rowCount } = await client.query(expandBackfill(name, 't.created_at'));
    expect(rowCount).toBe(1200);
    expect(await orderByUuid(name)).toEqual(before.map(row => String(row.id)));
    const { rows: [check] } = await client.query(`SELECT count(*) FILTER (WHERE uuid_extract_version(uid) = 7
        AND uuid_extract_timestamp(uid) = date_trunc('milliseconds', created_at))::int AS exact,
        count(DISTINCT uid)::int AS distinct_uids FROM ${name}`);
    expect(check).toEqual({ exact: 1200, distinct_uids: 1200 });
    // Dense, 0-based ordinals per millisecond.
    const { rows } = await client.query(`SELECT uid::text AS uid, (row_number() OVER (
        PARTITION BY date_trunc('milliseconds', created_at) ORDER BY id) - 1)::bigint AS ordinal FROM ${name}`);
    for (const row of rows) expect(decode(row.uid).ordinal).toBe(BigInt(row.ordinal));
  });

  test('future and NULL creation times clamp to the ceiling and sort before a fresh uuidv7()', async () => {
    const name = 'backfill_fixture_clamp';
    await client.query(`DROP TABLE IF EXISTS ${name}`);
    await client.query(`CREATE TABLE ${name} (id bigint PRIMARY KEY, created_at timestamptz, uid uuid)`);
    await client.query(`INSERT INTO ${name} (id, created_at) VALUES
      (1, now() + interval '3 days'), (2, NULL), (3, timestamptz '2025-01-01Z'), (4, 'infinity'),
      (6, NULL), (7, timestamptz '1900-01-01Z')`);
    await client.query('BEGIN');
    let ceilingMs;
    try {
      // A row stamped at the migration instant itself is clamped below it too.
      await client.query(`INSERT INTO ${name} (id, created_at) VALUES (5, now())`);
      ceilingMs = Number((await client.query(
        "SELECT floor(extract(epoch FROM now() - interval '1 millisecond') * 1000)::bigint AS ms")).rows[0].ms);
      await client.query(expandBackfill(name, 't.created_at'));
      const { rows: [inTransaction] } = await client.query(`SELECT ${greatestUid(name)} < uuidv7() AS below`);
      expect(inTransaction.below).toBe(true);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    const { rows } = await client.query(`SELECT id, floor(extract(epoch FROM uuid_extract_timestamp(uid)) * 1000)::bigint AS ms
      FROM ${name} ORDER BY uid`);
    // The pre-1970 row floors at the epoch; clamped rows share the ceiling millisecond and keep id order.
    expect(rows.map(row => Number(row.id))).toEqual([7, 3, 1, 2, 4, 5, 6]);
    expect(rows.map(row => Number(row.ms))).toEqual([0, Date.parse('2025-01-01T00:00:00Z'), ...Array(5).fill(ceilingMs)]);
    const { rows: [after] } = await client.query(`WITH fresh AS (SELECT uuidv7() AS u FROM generate_series(1, 2000))
      SELECT ${greatestUid(name)} < (SELECT u FROM fresh ORDER BY u LIMIT 1) AS below`);
    expect(after.below).toBe(true);
  });

  test('a table with no creation column numbers every row in the ceiling millisecond by legacy id', async () => {
    const name = 'backfill_fixture_no_creation';
    await client.query(`DROP TABLE IF EXISTS ${name}`);
    await client.query(`CREATE TABLE ${name} (id integer PRIMARY KEY, uid uuid)`);
    const random = seededRandom(0x9);
    const ids = Array.from({ length: 800 }, (_, index) => (index + 1) * 7).sort(() => random() - 0.5);
    await client.query(`INSERT INTO ${name} (id) SELECT unnest($1::int[])`, [ids]);
    await client.query(expandBackfill(name, 'NULL::timestamptz'));
    expect(await orderByUuid(name)).toEqual([...ids].sort((left, right) => left - right).map(String));
    const { rows } = await client.query(`SELECT count(DISTINCT uuid_extract_timestamp(uid))::int AS instants,
      ${greatestUid(name)} < uuidv7() AS below FROM ${name}`);
    expect(rows[0]).toEqual({ instants: 1, below: true });
  });

  test('timestamp without time zone is read as UTC under a non-UTC session time zone', async () => {
    const name = 'backfill_fixture_naive';
    await client.query(`DROP TABLE IF EXISTS ${name}`);
    await client.query(`CREATE TABLE ${name} (id integer PRIMARY KEY, created_at timestamp, uid uuid)`);
    await client.query(`INSERT INTO ${name} (id, created_at) VALUES
      (1, '2026-03-08 06:30:00.250'), (2, '2026-03-08 06:30:00.250'), (3, '2026-11-01 05:30:00.125')`);
    await client.query("SET TIME ZONE 'America/New_York'");
    // The implicit cast would encode a different instant in this session.
    const { rows: [implicit] } = await client.query(`SELECT created_at::timestamptz = (created_at AT TIME ZONE 'UTC') AS same
      FROM ${name} WHERE id = 1`);
    expect(implicit.same).toBe(false);
    await client.query(expandBackfill(name, "(t.created_at AT TIME ZONE 'UTC')"));
    await client.query('RESET TIME ZONE');
    const { rows } = await client.query(`SELECT id, uid::text AS uid FROM ${name} ORDER BY uid`);
    expect(rows.map(row => row.id)).toEqual([1, 2, 3]);
    expect(rows.map(row => decode(row.uid).unixMs)).toEqual([
      BigInt(Date.parse('2026-03-08T06:30:00.250Z')), BigInt(Date.parse('2026-03-08T06:30:00.250Z')),
      BigInt(Date.parse('2026-11-01T05:30:00.125Z'))]);
    expect(rows.map(row => decode(row.uid).ordinal)).toEqual([0n, 1n, 0n]);
  });

  test('the batched reconciler pattern gives the same ordinals and order as one statement', async () => {
    const name = 'backfill_fixture_batched';
    await client.query(`DROP TABLE IF EXISTS ${name}`);
    await client.query(`CREATE TABLE ${name} (id bigint PRIMARY KEY, created_at timestamptz, uid uuid)`);
    const random = seededRandom(0xba7);
    const ids = Array.from({ length: 300 }, (_, index) => index + 1).sort(() => random() - 0.5);
    await client.query(`INSERT INTO ${name} (id, created_at) SELECT id, CASE WHEN id % 11 = 0 THEN NULL
        ELSE timestamptz '2025-05-05 05:05:05Z' + ((id % 4) || ' milliseconds')::interval END
      FROM unnest($1::bigint[]) AS id`, [ids]);
    const ceiling = (await client.query("SELECT now() - interval '1 millisecond' AS at")).rows[0].at;
    // The reconciler's batch, verbatim from the design; the position is (millisecond, id, ordinal).
    const batch = `
      WITH keyed AS (
        SELECT t.id, b.backfill_at, date_trunc('milliseconds', b.backfill_at AT TIME ZONE 'UTC') AS backfill_ms
        FROM ${name} t
        CROSS JOIN LATERAL (SELECT GREATEST(LEAST(COALESCE(t.created_at, $1::timestamptz), $1::timestamptz),
          timestamptz 'epoch') AS backfill_at) b
        WHERE t.uid IS NULL
      ),
      batch AS (
        SELECT id, backfill_at, backfill_ms FROM keyed
        WHERE $2::timestamp IS NULL OR (backfill_ms, id) > ($2::timestamp, $3::bigint)
        ORDER BY backfill_ms, id
        LIMIT $5
      ),
      numbered AS (
        SELECT id, backfill_at, backfill_ms,
               row_number() OVER (PARTITION BY backfill_ms ORDER BY id) - 1
                 + CASE WHEN backfill_ms = $2::timestamp THEN $4::bigint + 1 ELSE 0 END AS ordinal
        FROM batch
      )
      UPDATE ${name} t
      SET uid = public.classifarr_backfill_uuidv7(n.backfill_at, n.ordinal, ${ENTROPY_SQL})
      FROM numbered n
      WHERE t.id = n.id
      RETURNING to_char(n.backfill_ms, 'YYYY-MM-DD HH24:MI:SS.MS') AS backfill_ms, n.id, n.ordinal`;
    let position = { ms: null, id: null, ordinal: null };
    let batches = 0;
    for (;;) {
      const { rows } = await client.query(batch, [ceiling, position.ms, position.id, position.ordinal, 7]);
      if (rows.length === 0) break;
      batches++;
      const last = rows.reduce((max, row) => (row.backfill_ms > max.backfill_ms ||
        (row.backfill_ms === max.backfill_ms && BigInt(row.id) > BigInt(max.id)) ? row : max));
      position = { ms: last.backfill_ms, id: String(last.id), ordinal: String(last.ordinal) };
    }
    expect(batches).toBe(Math.ceil(300 / 7));
    const { rows: expected } = await client.query(`
      SELECT id, uid::text AS uid, (row_number() OVER (PARTITION BY date_trunc('milliseconds',
        LEAST(COALESCE(created_at, $1::timestamptz), $1::timestamptz) AT TIME ZONE 'UTC') ORDER BY id) - 1)::bigint AS ordinal
      FROM ${name}`, [ceiling]);
    for (const row of expected) expect(decode(row.uid).ordinal).toBe(BigInt(row.ordinal));
    const { rows: before } = await client.query(`SELECT id FROM ${name} ORDER BY
      date_trunc('milliseconds', LEAST(COALESCE(created_at, $1::timestamptz), $1::timestamptz) AT TIME ZONE 'UTC'), id`, [ceiling]);
    expect(await orderByUuid(name)).toEqual(before.map(row => String(row.id)));
  });
});

describe('the migration file under the program rules', () => {
  let name, pool;
  function identifier(value) {
    if (!/^cf_schema_[a-f0-9]{32}$/.test(value)) throw new Error('unowned_fixture_identifier');
    return `"${value}"`;
  }
  beforeAll(async () => {
    const runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 2 });
    await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
  });
  afterAll(async () => {
    await pool?.end();
    // Only the generated, validated fixture database created above is removed.
    if (name) await getPool().query(`DROP DATABASE IF EXISTS ${identifier(name)} WITH (FORCE)`);
  });

  test('the runner applies it as an additive program file under the per-file bound', async () => {
    const fileSystem = {
      existsSync: () => true,
      readdirSync: () => [MIGRATION],
      readFileSync: file => {
        if (String(file).split(/[\\/]/).at(-1) !== MIGRATION) throw new Error('fixture_migration_missing');
        return MIGRATION_SQL;
      },
    };
    const events = [];
    const database = {
      query: (text, params) => pool.query(text, params),
      withTransaction: async callback => {
        const connection = await pool.connect();
        try {
          await connection.query('BEGIN');
          const result = await callback(connection);
          await connection.query('COMMIT');
          return result;
        } catch (error) {
          await connection.query('ROLLBACK');
          throw error;
        } finally {
          connection.release();
        }
      },
    };
    const result = await createMigrationRunner({ dbClient: database, fileSystem,
      onEvent: (step, details) => events.push({ step, ...details }) }).run();
    expect(result).toMatchObject({ applied: 1, total: 1 });
    const committed = events.find(event => event.step === 'migration_committed');
    expect(committed).toMatchObject({ migration: MIGRATION, migrationClass: 'additive', overBudget: false });
    const { rows } = await pool.query(`SELECT public.classifarr_backfill_uuidv7(timestamptz '2026-12-11Z', 0, '\\x000000000000')::text AS u`);
    expect(canonicalDatabaseUuidV7(rows[0].u)).toBe(rows[0].u);
  });
});

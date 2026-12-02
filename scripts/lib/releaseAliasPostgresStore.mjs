/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { releaseAliasClaim } from './releaseAliasAdmission.mjs';
import { initialReleaseAliasDispatchRecord, isReleaseAliasDispatchDrained } from './releaseAliasDispatchJournal.mjs';

const table = 'release_alias_custody.dispatch_claim';
const columns = 'owner_id AS "ownerId", target, operation_id AS "operationId", source_revision AS "sourceRevision", digest';
const claimValues = ({ ownerId, target, operationId, sourceRevision, digest }) =>
  [ownerId, target, operationId, sourceRevision, digest];

/** Dedicated qualification schema. Apply only with a separate store administrator. */
export const releaseAliasPostgresSchema = `
CREATE SCHEMA release_alias_custody;
CREATE TABLE ${table} (
  owner_id uuid PRIMARY KEY,
  target text COLLATE "C" NOT NULL,
  operation_id text COLLATE "C" NOT NULL UNIQUE,
  source_revision text COLLATE "C" NOT NULL,
  digest text COLLATE "C" NOT NULL,
  journal text COLLATE "C" NOT NULL CHECK (octet_length(journal) BETWEEN 1 AND 4096),
  result_hash text COLLATE "C" CHECK (result_hash ~ '^sha256:[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX dispatch_claim_active_target ON ${table} (target) WHERE result_hash IS NULL;
`;

/** Run as a schema administrator authorized to create roles. Provision logins separately. */
export const releaseAliasPostgresGrants = `
CREATE ROLE release_alias_writer NOLOGIN;
CREATE ROLE release_alias_observer NOLOGIN;
REVOKE ALL ON SCHEMA release_alias_custody FROM PUBLIC;
REVOKE ALL ON TABLE ${table} FROM PUBLIC;
GRANT USAGE ON SCHEMA release_alias_custody TO release_alias_writer, release_alias_observer;
GRANT SELECT ON TABLE ${table} TO release_alias_writer, release_alias_observer;
GRANT INSERT (owner_id, target, operation_id, source_revision, digest, journal),
  UPDATE (journal, result_hash) ON TABLE ${table} TO release_alias_writer;
`;

/** Trusted, fixed endpoint pools with bounded connection and read deadlines. */
export function createReleaseAliasPostgresStore(pool, { standby } = {}) {
  requireReceipt(typeof pool?.connect === 'function' && typeof pool.query === 'function',
    'An authoritative PostgreSQL pool is required.');
  const replicated = standby !== undefined;
  requireReceipt(!replicated || (standby !== pool && typeof standby?.query === 'function'),
    'A separate PostgreSQL standby pool is required.');
  const commitMode = replicated ? 'remote_apply' : 'on';

  async function write(sql, values) {
    if (replicated) {
      const probe = await standby.query('SELECT pg_is_in_recovery() AS standby');
      requireReceipt(probe.rows[0]?.standby === true, 'A PostgreSQL standby is required for alias writes.');
    }
    const client = await pool.connect();
    let committed = false;
    let commitNotice = false;
    const notice = () => { commitNotice = true; };
    try {
      await client.query(`BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL synchronous_commit = '${commitMode}';
        SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '5s'; SET LOCAL client_min_messages = 'warning'`);
      const result = await client.query(sql, values);
      if (replicated) client.on('notice', notice);
      const commit = await client.query('COMMIT');
      requireReceipt(commit.command === 'COMMIT' && !commitNotice, 'Alias store commit was not confirmed.');
      committed = true;
      return result.rowCount === 1;
    } finally {
      if (replicated) client.removeListener('notice', notice);
      // A discarded connection rolls back any open transaction. Never reuse an uncertain session.
      client.release(!committed);
    }
  }

  async function readRow(ownerId) {
    const rowQuery = `SELECT ${columns}, journal, result_hash AS "resultHash" FROM ${table} WHERE owner_id = $1`;
    if (!replicated) return (await pool.query(rowQuery, [ownerId])).rows[0] ?? null;

    const query = `SELECT pg_is_in_recovery() AS "inRecovery", claim.* FROM (SELECT 1) AS probe
      LEFT JOIN LATERAL (${rowQuery}) AS claim ON true`;
    const [primary, replica] = await Promise.all([pool.query(query, [ownerId]), standby.query(query, [ownerId])]);
    const { inRecovery: primaryRole, ...row } = primary.rows[0];
    const { inRecovery: standbyRole, ...observed } = replica.rows[0];
    requireReceipt(primaryRole === false && standbyRole === true && isDeepStrictEqual(row, observed),
      'Exact PostgreSQL standby readback is required.');
    return row.ownerId === null ? null : row;
  }

  return {
    async enroll(binding) {
      const claim = releaseAliasClaim(binding, randomUUID());
      const journal = initialReleaseAliasDispatchRecord(binding, claim.ownerId);
      requireReceipt(await write(`INSERT INTO ${table} (owner_id, target, operation_id, source_revision, digest, journal)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [...claimValues(claim), journal]),
      'Release alias is held or the operation was already recorded.');
      requireReceipt(isDeepStrictEqual(await readRow(claim.ownerId), { ...claim, journal, resultHash: null }),
        'Release alias enrollment was not confirmed.');
      return claim;
    },
    journal: {
      async read(ownerId) { return (await readRow(ownerId))?.journal ?? null; },
      async compareAndSet(ownerId, before, after) {
        const changed = await write(`UPDATE ${table} SET journal = $3 WHERE owner_id = $1 AND journal = $2 AND result_hash IS NULL`,
          [ownerId, before, after]);
        if (replicated && changed) requireReceipt((await readRow(ownerId))?.journal === after,
          'Exact PostgreSQL standby readback is required.');
        return changed;
      },
    },
    async settle(claim, resultHash) {
      requireReceipt(typeof resultHash === 'string' && resultHash.length === 71 && /^sha256:[a-f0-9]{64}$/u.test(resultHash),
        'Expected the exact verified result hash.');
      const row = await readRow(claim.ownerId);
      requireReceipt(row && isDeepStrictEqual(row, { ...claim, journal: row.journal, resultHash: row.resultHash })
        && isReleaseAliasDispatchDrained(row.journal, claim), 'Exact fenced and drained alias claim is required.');
      if (row.resultHash === resultHash) return;
      requireReceipt(row.resultHash === null, 'Release alias settlement was not confirmed.');
      try {
        await write(`UPDATE ${table} SET result_hash = $7 WHERE owner_id = $1 AND target = $2 AND operation_id = $3
          AND source_revision = $4 AND digest = $5 AND journal = $6 AND result_hash IS NULL`,
        [...claimValues(claim), row.journal, resultHash]);
      } catch { /* Terminal state can only be confirmed by exact readback. */ }
      requireReceipt(isDeepStrictEqual(await readRow(claim.ownerId), { ...row, resultHash }),
        'Release alias settlement was not confirmed.');
    },
  };
}

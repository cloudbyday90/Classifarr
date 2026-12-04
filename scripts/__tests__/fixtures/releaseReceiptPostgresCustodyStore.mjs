/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { receiptPhases, releaseReceiptMaxEnvelopeBytes, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { hasConfirmedCustodyResult, qualifyCustodyScope } from './releaseReceiptCustodyIdentity.mjs';
import { custodyInventoryLimit, planPostgresCustodyImport } from './releaseReceiptPostgresCustodyInventory.mjs';
import { custodyOperation, custodyReceipt, custodyScope, legacyClaims, legacyWriterFenced } from './releaseReceiptPostgresCustodySchema.mjs';

async function write(primary, standby, apply) {
  const role = await standby.query('SELECT pg_is_in_recovery() AS standby');
  requireReceipt(role.rows[0]?.standby === true, 'A distinct standby is required for custody writes.');
  const client = await primary.connect();
  let confirmed = false;
  let commitWarning = false;
  const notice = () => { commitWarning = true; };
  try {
    await client.query(`BEGIN ISOLATION LEVEL READ COMMITTED;
      SET LOCAL synchronous_commit = 'remote_apply'; SET LOCAL lock_timeout = '3s';
      SET LOCAL statement_timeout = '5s'; SET LOCAL client_min_messages = 'warning'`);
    const { rows } = await client.query('SELECT pg_is_in_recovery() AS standby');
    requireReceipt(rows[0].standby === false, 'An authoritative primary is required for custody writes.');
    const result = await apply(client);
    client.on('notice', notice);
    const commit = await client.query('COMMIT');
    requireReceipt(commit.command === 'COMMIT' && !commitWarning, 'Custody commit was not confirmed.');
    confirmed = true;
    return result;
  } finally {
    client.removeListener('notice', notice);
    client.release(!confirmed);
  }
}

export async function readPostgresCustody(connection, target, id = null) {
  const { rows } = await connection.query(`SELECT pg_is_in_recovery() AS standby, ${legacyWriterFenced} AS fenced,
    s.pins, s.blocked, op.version, op.operation_id AS "operationId", op.attempt_id AS "attemptId",
    op.owner_id AS "ownerId", op.state,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('phase', r.phase, 'hash', r.hash, 'hex', encode(r.envelope, 'hex'))
      ORDER BY array_position(ARRAY['intent', 'write_started', 'result']::text[], r.phase))
      FROM ${custodyReceipt} r WHERE r.id = op.id), '[]'::jsonb) AS receipts
    FROM (SELECT 1) AS probe LEFT JOIN ${custodyScope} s ON s.target = $1
    LEFT JOIN ${custodyOperation} op ON op.id = $2 AND op.target = s.target`, [target, id]);
  return rows[0];
}

function storedPrefix(chain, records) {
  return records.map((bytes, index) => ({ phase: receiptPhases[index], hash: chain.hashes[index], hex: bytes.toString('hex') }));
}

async function saveRecord(client, chain, phase, envelope) {
  await client.query(`INSERT INTO ${custodyReceipt} VALUES ($1, $2, $3, $4)`,
    [chain.custodyId, receiptPhases[phase], chain.hashes[phase], envelope]);
}

async function saveOperation(client, scope, chain, owner, state) {
  await client.query(`INSERT INTO ${custodyOperation} VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [chain.custodyId, scope.legacyTarget, chain.version, chain.operationId, chain.attemptId, owner, state]);
}

/** Disposable PostgreSQL rehearsal. All registry effects are test callbacks. */
export function createPostgresCustodyFixture(primary, standby, enrollments) {
  requireReceipt(primary !== standby && enrollments.length === 2, 'Expected separate endpoints and two enrolled targets.');
  const scopes = new Map(enrollments.map(enrollment => {
    const scope = qualifyCustodyScope(enrollment);
    return [scope.legacyTarget, scope];
  }));
  requireReceipt(scopes.size === 2, 'Expected two distinct enrolled targets.');

  async function requireReadback(scope, blocked, { chain, ownerId, state, records } = {}) {
    const expected = { fenced: true, pins: scope.pins, blocked, version: chain?.version ?? null,
      operationId: chain?.operationId ?? null, attemptId: chain?.attemptId ?? null, ownerId: ownerId ?? null,
      state: state ?? null, receipts: chain ? storedPrefix(chain, records) : [] };
    const [current, replica] = await Promise.all([primary, standby].map(connection =>
      readPostgresCustody(connection, scope.legacyTarget, chain?.custodyId)));
    requireReceipt(isDeepStrictEqual(current, { ...expected, standby: false }) &&
      isDeepStrictEqual(replica, { ...expected, standby: true }), 'Exact PostgreSQL custody readback is required.');
  }

  async function migrate(inventory) {
    const plan = await write(primary, standby, async client => {
      await client.query(`LOCK TABLE ${legacyClaims}, ${custodyScope} IN SHARE ROW EXCLUSIVE MODE`);
      const { rows: [legacy] } = await client.query(`SELECT NOT rolcanlogin AS paused,
        NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = 'alias_writer') AS disconnected,
        current_setting('max_prepared_transactions') = '0' AS no_prepared
        FROM pg_roles WHERE rolname = 'alias_writer'`);
      requireReceipt(legacy?.paused && legacy.disconnected && legacy.no_prepared,
        'The legacy writer must be paused with no remaining database sessions.');
      requireReceipt((await client.query(`SELECT 1 FROM ${custodyScope} LIMIT 1`)).rowCount === 0,
        'Custody cutover was already recorded.');
      await client.query('REVOKE release_alias_writer FROM alias_writer');
      requireReceipt((await client.query(`SELECT ${legacyWriterFenced} AS fenced`)).rows[0].fenced,
        'Legacy write privileges remain.');
      const { rows } = await client.query(`SELECT owner_id AS "ownerId", target, operation_id AS "operationId",
        source_revision AS "sourceRevision", digest, journal, result_hash AS "resultHash"
        FROM ${legacyClaims} LIMIT $1`, [custodyInventoryLimit + 1]);
      const plan = planPostgresCustodyImport(scopes, rows, inventory);
      for (const [target, scope] of scopes) {
        await client.query(`INSERT INTO ${custodyScope} VALUES ($1, $2, $3)`, [target, scope.pins, plan.blocked.has(target)]);
      }
      for (const operation of plan.imports) {
        const { target, chain, ownerId, state, records } = operation;
        await saveOperation(client, scopes.get(target), chain, ownerId, state);
        for (const [index, envelope] of records.entries()) await saveRecord(client, chain, index, envelope);
      }
      return plan;
    });
    for (const [target, scope] of scopes) await requireReadback(scope, plan.blocked.has(target));
    for (const operation of plan.imports) await requireReadback(scopes.get(operation.target), false, operation);
    return [...scopes.keys()].map(target => ({ target, blocked: plan.blocked.has(target) }));
  }

  async function rehearse({ target, intent, started, trust, effect }) {
    const scope = scopes.get(target);
    requireReceipt(scope, 'Expected an enrolled target.');
    const prefix = [intent, started].map(copyEnvelope);
    const chain = scope.verify(prefix, trust);
    const ownerId = randomUUID();
    const decision = await write(primary, standby, async client => {
      // All current contenders take this target lock. The legacy writer is fenced by its role.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [target]);
      const saved = await readPostgresCustody(client, target, chain.custodyId);
      if (!saved.fenced || saved.pins !== scope.pins || saved.blocked !== false) return { status: 'scope_held' };
      if (saved.state !== null) {
        const length = saved.state === 'held' ? 1 : 2;
        const same = saved.version === chain.version && saved.operationId === chain.operationId &&
          saved.attemptId === chain.attemptId &&
          isDeepStrictEqual(saved.receipts.slice(0, length), storedPrefix(chain, prefix.slice(0, length)));
        if (!same) return { status: 'conflict' };
        const retained = saved.receipts.map(record => Buffer.from(record.hex, 'hex'));
        const verified = scope.verify(retained, trust);
        requireReceipt(isDeepStrictEqual(saved.receipts, storedPrefix(verified, retained)) &&
          (saved.state !== 'settled' || hasConfirmedCustodyResult(verified)), 'Stored custody evidence did not verify.');
        return { status: saved.state, snapshot: saved };
      }
      const occupied = await client.query(`SELECT 1 FROM ${custodyOperation} WHERE target = $1 AND state IN ('held', 'started')`, [target]);
      if (occupied.rowCount !== 0) return { status: 'target_held' };
      await saveOperation(client, scope, chain, ownerId, 'held');
      await saveRecord(client, chain, 0, prefix[0]);
      return { status: 'admitted' };
    });
    if (decision.snapshot) {
      const replica = await readPostgresCustody(standby, target, chain.custodyId);
      requireReceipt(isDeepStrictEqual(replica, { ...decision.snapshot, standby: true }),
        'Exact PostgreSQL custody readback is required.');
    }
    if (decision.status !== 'admitted') return decision.status;
    await requireReadback(scope, false, { chain, ownerId, state: 'held', records: prefix.slice(0, 1) });

    async function advance(from, to, evidence, records) {
      await write(primary, standby, async client => {
        const saved = await readPostgresCustody(client, target, chain.custodyId);
        requireReceipt(saved.fenced && saved.pins === scope.pins && saved.blocked === false,
          'PostgreSQL custody scope is held.');
        const updated = await client.query(`UPDATE ${custodyOperation} SET state = $3
          WHERE id = $1 AND owner_id = $2 AND state = $4`, [chain.custodyId, ownerId, to, from]);
        requireReceipt(updated.rowCount === 1, 'Custody transition did not own the operation.');
        await saveRecord(client, evidence, records.length - 1, records.at(-1));
      });
      await requireReadback(scope, false, { chain: evidence, ownerId, state: to, records });
    }

    await advance('held', 'started', chain, prefix);
    const records = [...prefix, copyEnvelope(await effect())];
    const completion = scope.verify(records, trust);
    const terminal = hasConfirmedCustodyResult(completion) ? 'settled' : 'started';
    await advance('started', terminal, completion, records);
    return terminal;
  }

  return { migrate, rehearse };
}

function copyEnvelope(record) {
  requireReceipt(Buffer.isBuffer(record) && record.length <= releaseReceiptMaxEnvelopeBytes,
    'Expected a bounded receipt envelope.');
  return Buffer.from(record);
}

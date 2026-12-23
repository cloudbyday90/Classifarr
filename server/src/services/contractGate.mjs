/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTRACT_PRECONDITION_SQLSTATE, parseContractPreconditionMessage } from '../config/migrationClass.mjs';
import { UUID_RECONCILE_REGISTRY } from './uuidReconcile/registry.mjs';
import { domainReconcileState, readUpgradeWork, reopenDomainReconcileWork } from './uuidReconcile/status.mjs';
import { attestationFromWorkRow } from './preContractDump/attestation.mjs';
import { computeLedgerDigest, readPreContractEvidence } from './preContractDump/manifest.mjs';
import { dumpHoldReason } from './preContractDump/reasons.mjs';
import { createPreContractStorage, resolvePreContractDumpRoot } from './preContractDump/storage.mjs';
import { readPreContractDumpWork } from './preContractDump/workRow.mjs';
import {
  CONTRACT_GATE_MAX_ATTEMPTS, CONTRACT_GATE_RETRY_BACKOFF_MS, contractGateRetryAt, lockContractGate,
  lockContractGateForApply, markContractGateApplied, normalizeContractGate, recordContractGateFailure,
  saveContractGateHold, startContractGateAttempt,
} from './contractGateRecord.mjs';

/**
 * The contract gate. A gated migration file (class `contract` or `tighten`) is applied only
 * when every requirement its header implies holds (`effectiveMigrationRequires`):
 *
 * - `reconcile:<domain>`: every enrolment of the domain is complete and verified, and no
 *   administrator paused any of it;
 * - `dump`: a verified pre-contract backup for exactly this file and the current ledger,
 *   made within the freshness window, is on disk (its manifest), or the administrator's
 *   attestation for the same identity is saved; the backup's work row alone never counts;
 * - the saved gate record does not hold it: not cancelled by an administrator, not waiting
 *   for Retry after the third failed attempt, and not inside the wait before an automatic
 *   retry.
 *
 * The runner calls `admit` in a short transaction right before the file's own transaction,
 * `lockForApply` and `markApplied` inside it, and `recordFailure` after it rolled back. The
 * upgrade hold assessment uses `contractGateReasons` with the same inputs, so the page and
 * the runner agree on why an update waits.
 */

/** The backup directory the upgrade maintenance process uses, whatever environment the runner was given. */
export const readPreContractEvidenceFromDisk = options => readPreContractEvidence({
  storage: createPreContractStorage({ root: resolvePreContractDumpRoot(process.env) }), ...options });

/** Thrown inside the file's transaction when the record changed after the gate passed. */
export class ContractGateChangedError extends Error {
  constructor(reasonId) {
    super('contract_gate_changed');
    this.name = 'ContractGateChangedError';
    this.reasonId = reasonId;
  }
}

/**
 * The hold reason the saved record alone produces, or null. Cancelled: an administrator must
 * confirm (Retry). Failed three times: waits for Retry. A failed precondition holds until its
 * domains are reconciled again; any other failed attempt holds until its retry wait has passed
 * by the database clock (`dbNow`).
 */
export function contractGateRecordHold(record, { dbNow, domainsReconciled, backoffMs = CONTRACT_GATE_RETRY_BACKOFF_MS }) {
  const gate = normalizeContractGate(record);
  if (!gate) return null;
  if (gate.status === 'cancelled') return 'operator_confirmation_required';
  if (gate.status !== 'failed') return null;
  if (gate.attempts >= CONTRACT_GATE_MAX_ATTEMPTS) return gate.reasonId;
  if (gate.reasonId === 'contract_precondition_failed') return domainsReconciled ? null : gate.reasonId;
  const retryAt = Date.parse(contractGateRetryAt(record, backoffMs) ?? '');
  const now = dbNow instanceof Date ? dbNow.getTime() : Date.parse(dbNow ?? '');
  return Number.isNaN(retryAt) || Number.isNaN(now) || now < retryAt ? gate.reasonId : null;
}

/**
 * Every reason a gated file is held, in a fixed order: reconcile (paused, incomplete), the
 * backup, then the saved record. Empty means the file may be applied now.
 * `dump` is `{ evidenceStatus, row }` when the file requires a backup, else null.
 */
export function contractGateReasons({ requires, registry = UUID_RECONCILE_REGISTRY, work = [], dump = null, record = null,
  dbNow, backoffMs }) {
  const reasons = [];
  const states = requires.filter(gate => gate.startsWith('reconcile:'))
    .map(gate => domainReconcileState(work, registry, gate.slice('reconcile:'.length)));
  if (states.includes('paused')) reasons.push('reconcile_paused');
  if (states.includes('incomplete')) reasons.push('reconcile_incomplete');
  if (requires.includes('dump')) {
    const reason = dumpHoldReason({ evidenceStatus: dump?.evidenceStatus ?? 'none', row: dump?.row ?? null });
    if (reason) reasons.push(reason);
  }
  const recordReason = contractGateRecordHold(record, { dbNow, backoffMs,
    domainsReconciled: states.every(state => state === 'reconciled') });
  if (recordReason) reasons.push(recordReason);
  return [...new Set(reasons)];
}

const CONNECTION_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE']);

function sqlstateOf(error) {
  for (let current = error, depth = 0; current && depth < 8; current = current.cause, depth += 1) {
    let code;
    try { code = current.code; } catch { code = undefined; }
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return { code, error: current };
    if (typeof code === 'string' && CONNECTION_CODES.has(code)) return { code: null, error: current, connection: true };
  }
  return { code: null, error: null };
}

/**
 * Maps a failed attempt of a gated file to a hold. SQLSTATE CF001 from the file's own
 * precondition block is `contract_precondition_failed` with the reference id, check and count
 * read by the strict message grammar (an unreadable message keeps only the SQLSTATE). Every
 * other failure (time limits, lock waits, a lost connection, an unexpected SQL error) is
 * `contract_attempt_failed` with a fixed failure kind; the transaction rolled back, so the
 * schema is unchanged.
 */
export function classifyContractFailure(error) {
  const { code, error: source, connection } = sqlstateOf(error);
  if (code === CONTRACT_PRECONDITION_SQLSTATE) {
    let message;
    try { message = source.message; } catch { message = undefined; }
    const parsed = parseContractPreconditionMessage(message);
    return Object.freeze({ reasonId: 'contract_precondition_failed', failure: 'precondition', sqlstate: code,
      referenceId: parsed?.referenceId ?? null, check: parsed?.check ?? null, count: parsed?.count ?? null });
  }
  let failure = 'sql_error';
  if (code === '25P04' || code === '57014') failure = 'timeout';
  else if (code === '55P03') failure = 'lock_timeout';
  else if (code === '40P01' || code === '40001') failure = 'database_busy';
  else if (connection || (code && (code.startsWith('08') || ['57P01', '57P02', '57P03'].includes(code)))) failure = 'connection_lost';
  else if (!code) {
    let message;
    try { message = String(error?.message ?? ''); } catch { message = ''; }
    if (/connection|terminated|not queryable/i.test(message)) failure = 'connection_lost';
  }
  return Object.freeze({ reasonId: 'contract_attempt_failed', failure, sqlstate: code });
}

/**
 * The runner's gate. Options are for tests and the rehearsal harness: the reconcile
 * registry, the evidence reader (the backup directory by default), the clock used for
 * evidence freshness, and the retry waits.
 */
export function createContractGate({ registry = UUID_RECONCILE_REGISTRY, readEvidence = readPreContractEvidenceFromDisk,
  now = () => new Date(), backoffMs = CONTRACT_GATE_RETRY_BACKOFF_MS } = {}) {
  /**
   * Inside one short transaction on the runner's connection, right before the file's own:
   * reads the ledger, creates and locks the record, reads the reconcile work and the backup
   * row, checks the backup evidence itself, and either saves why the file is held or counts
   * a new attempt. Resolves `{ proceed: false, reasons }` or `{ proceed: true, revision, attempts }`.
   */
  async function admit(client, { filename, gates }) {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    const table = await client.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present, now() AS db_now");
    // Every release that ships a gated file packages the work table before it; a schema without it is a packaging defect.
    if (table.rows[0]?.present !== true) throw new Error('contract_gate_work_table_missing');
    const dbNow = table.rows[0].db_now;
    const ledger = (await client.query('SELECT filename FROM public.schema_migrations')).rows.map(row => row.filename);
    const record = await lockContractGate(client, { workKey: filename, domain: gates.header.domain });
    const work = gates.reconcileDomains.length ? await readUpgradeWork({ database: client, registry }) : [];
    let dump = null;
    if (gates.dump) {
      const identity = { heldBefore: filename, ledgerDigest: computeLedgerDigest(ledger), ledgerCount: ledger.length };
      const saved = await readPreContractDumpWork(client, filename);
      // A backup row saved for another ledger explains nothing about this one.
      const row = saved?.ledgerDigest === identity.ledgerDigest ? saved : null;
      const evidence = await readEvidence({ identity, attestation: attestationFromWorkRow(row), now: now() });
      dump = { evidenceStatus: evidence.status, row };
    }
    const reasons = contractGateReasons({ requires: gates.requires, registry, work, dump, record, dbNow, backoffMs });
    if (reasons.length) {
      await saveContractGateHold(client, { record, reasonId: reasons[0] });
      return { proceed: false, reasons };
    }
    const started = await startContractGateAttempt(client, filename);
    return { proceed: true, revision: started.revision, attempts: started.attempts };
  }

  /** Inside the file's transaction, before its SQL: the record must still be this attempt. */
  async function lockForApply(client, { filename, revision }) {
    const record = await lockContractGateForApply(client, filename);
    if (record?.status === 'running' && record.revision === revision) return;
    throw new ContractGateChangedError(record?.status === 'cancelled' ? 'operator_confirmation_required' : 'contract_attempt_failed');
  }

  /** Inside the file's transaction, after its ledger row: the record is complete in the same commit. */
  async function markApplied(client, { filename, revision }) {
    if (!(await markContractGateApplied(client, { workKey: filename, revision }))) throw new ContractGateChangedError('contract_attempt_failed');
  }

  /**
   * After the file's transaction rolled back, in a short transaction of its own: saves the
   * failed attempt and, for a failed precondition, re-opens the reconcile work of the file's
   * domains (and of the domain the named reference belongs to) so the reconciler checks again.
   */
  async function recordFailure(client, { filename, gates, revision, failure }) {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await recordContractGateFailure(client, { workKey: filename, revision, reasonId: failure.reasonId, failure });
    if (failure.reasonId !== 'contract_precondition_failed') return { reopened: 0 };
    const domains = new Set(gates.reconcileDomains);
    const named = registry.find(enrolment => enrolment.referenceId === failure.referenceId);
    if (named) domains.add(named.domain);
    return { reopened: await reopenDomainReconcileWork({ database: client, registry, domains: [...domains] }) };
  }

  return Object.freeze({ admit, lockForApply, markApplied, recordFailure });
}

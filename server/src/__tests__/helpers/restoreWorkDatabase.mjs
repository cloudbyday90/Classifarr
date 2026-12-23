/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// In-memory stand-in for the few statements the pre-update backup restore issues against
// schema_upgrade_work and schema_migrations. Unknown SQL throws, so a new statement is noticed.

const RESTORE_COLUMNS = ['work_key', 'status', 'reason_id', 'attempts', 'revision', 'resume_after', 'started_at', 'updated_at',
  'completed_at'];

export function createRestoreWorkDatabase({ ledger = [], appliedAt = {}, rows = [], failWrites = false } = {}) {
  const work = new Map(rows.map(row => [`${row.work_kind}|${row.work_key}`, { ...row }]));
  const state = { ledger: [...ledger], appliedAt: { ...appliedAt }, failWrites, statements: [], clock: 0 };
  const stamp = () => new Date(Date.UTC(2026, 11, 13, 12, 0, state.clock++)).toISOString();
  const restoreRows = () => [...work.values()].filter(row => row.work_kind === 'pre_contract_restore')
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.work_key.localeCompare(a.work_key)));
  const pick = row => Object.fromEntries(RESTORE_COLUMNS.map(column => [column, row[column] ?? null]));
  const writable = () => { if (state.failWrites) throw Object.assign(new Error('write refused'), { code: '57014' }); };

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    state.statements.push(text);
    if (/^SET LOCAL/.test(text) || text.startsWith('SELECT pg_advisory_xact_lock(') || /^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (text.includes("to_regclass('public.schema_upgrade_work')")) return { rows: [{ present: true }] };
    if (text.includes("to_regclass('public.schema_migrations')")) return { rows: [{ ledger: 'schema_migrations' }] };
    if (text.startsWith('SELECT filename FROM public.schema_migrations ORDER BY filename')) {
      return { rows: [...state.ledger].sort().map(filename => ({ filename })) };
    }
    if (text.startsWith('SELECT filename, applied_at FROM public.schema_migrations')) {
      return { rows: params[0].filter(name => state.appliedAt[name]).map(filename => ({ filename, applied_at: new Date(state.appliedAt[filename]) })) };
    }
    if (text.includes("WHERE work_kind = 'pre_contract_restore' AND status IN")) {
      return { rows: restoreRows().filter(row => ['pending', 'running', 'failed'].includes(row.status)).slice(0, 1).map(pick) };
    }
    if (text.includes("WHERE work_kind = 'pre_contract_restore' ORDER BY")) return { rows: restoreRows().slice(0, 20).map(pick) };
    if (text.includes("WHERE work_kind = 'pre_contract_restore' AND work_key = $1 FOR UPDATE")) {
      const row = work.get(`pre_contract_restore|${params[0]}`);
      return { rows: row ? [pick(row)] : [] };
    }
    if (text.includes("work_key <> $1 AND status IN ('pending', 'running', 'failed')")) {
      return { rows: restoreRows().filter(row => row.work_key !== params[0] && ['pending', 'running', 'failed'].includes(row.status)).map(() => ({ '?column?': 1 })) };
    }
    if (text.startsWith('INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, status, reason_id, attempts, resume_after, revision, started_at)')) {
      writable();
      const key = `pre_contract_restore|${params[0]}`;
      if (work.has(key)) return { rows: [] };
      const now = stamp();
      const row = { work_kind: 'pre_contract_restore', work_key: params[0], domain: 'upgrade_restore', status: params[1], reason_id: params[2],
        attempts: params[3], resume_after: JSON.parse(params[4]), revision: 1, started_at: params[5] ? now : null, updated_at: now,
        completed_at: null };
      work.set(key, row);
      return { rows: [pick(row)] };
    }
    if (text.startsWith('UPDATE public.schema_upgrade_work SET status = $2')) {
      writable();
      const row = work.get(`pre_contract_restore|${params[0]}`);
      const now = stamp();
      Object.assign(row, { status: params[1], reason_id: params[2], attempts: params[3], resume_after: JSON.parse(params[4]),
        revision: row.revision + 1, updated_at: now, started_at: params[5] ? now : row.started_at,
        completed_at: params[1] === 'complete' ? now : null });
      return { rows: [pick(row)] };
    }
    throw new Error(`unexpected SQL in restore work fake: ${text.slice(0, 120)}`);
  }

  return {
    state,
    work,
    query,
    withTransaction: async fn => fn({ query }),
    row: key => work.get(`pre_contract_restore|${key}`) ?? null,
  };
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The one per-file time budget for UUID-program migrations. The runner applies it
// and scripts/check-migrations.mjs lints against it. No imports: the lint runs in
// CI before server dependencies are installed.

/**
 * Production hard limits, in milliseconds, set with SET LOCAL inside each
 * in-regime file's transaction before its SQL. transaction_timeout bounds the
 * whole file; statement_timeout replaces the inherited session value (10 min in
 * maintenance, the 30 s pool default in process) so both paths agree.
 */
export const MIGRATION_TIME_BUDGET = Object.freeze({
  lock_timeout: 5_000,
  statement_timeout: 90_000,
  transaction_timeout: 90_000,
});

/**
 * Rehearsal budget per file on the 10x copy. The rehearsal harness fails above
 * it; production only reports a file that takes longer.
 */
export const MIGRATION_REHEARSAL_BUDGET_MS = 30_000;

/**
 * Returns a frozen budget. Callers (tests, the rehearsal harness) may lower any
 * limit, never raise or disable one.
 */
export function resolveMigrationTimeBudget(overrides = {}) {
  const budget = { ...MIGRATION_TIME_BUDGET };
  for (const [setting, value] of Object.entries(overrides ?? {})) {
    if (!Object.hasOwn(MIGRATION_TIME_BUDGET, setting)) throw new TypeError('migration_time_budget_setting_unknown');
    if (!Number.isSafeInteger(value) || value <= 0 || value > MIGRATION_TIME_BUDGET[setting]) {
      throw new TypeError('migration_time_budget_out_of_range');
    }
    budget[setting] = value;
  }
  return Object.freeze(budget);
}

/** One statement string; values are validated integers, never caller text. */
export function migrationSessionLimitsSql(budget) {
  const resolved = resolveMigrationTimeBudget(budget);
  return Object.keys(MIGRATION_TIME_BUDGET)
    .map(setting => `SET LOCAL ${setting} = '${resolved[setting]}ms'`)
    .join('; ');
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readReplayReport } from './libraryContentsReplayReport.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from './libraryContentsScore.mjs';

const MEDIA_TYPES = Object.freeze(['movie', 'tv']);
/** A running test saves something several times a minute. After this long without a sign, it was interrupted. */
const SILENT_MS = 300_000;

export const READ_SELF_CHECK_STATUS_SQL = `
  SELECT media_type, status, status_at, reason_code, formula_version, library_ids, report, evaluated_at, checked_at, heartbeat_at, next_check_at,
    (progress->>'next')::integer AS tested, (progress->>'total')::integer AS total
  FROM library_contents_self_checks
`;

function describeState(row, { libraryIds, report, now }) {
  const as = (status, reason = null) => ({ status, reason });
  if (libraryIds.length === 0) return as('not_possible', 'no_libraries');
  if (!row) return as('never_run');
  if (row.status === 'running') return now - row.heartbeat_at > SILENT_MS ? as('waiting', 'interrupted') : as('running');
  if (['complete', 'not_possible'].includes(row.status)) {
    if (row.formula_version !== LIBRARY_CONTENTS_SCORE_VERSION) return as('waiting', 'formula_changed');
    if (String(row.library_ids) !== String(libraryIds)) return as('waiting', 'libraries_changed');
    if (row.status === 'complete' && !report) return as('failed', 'report_not_readable');
  }
  return as(row.status, row.reason_code);
}

/** A report counts only for the formula and the libraries it was made with. */
function projectStatus(mediaType, row, libraries, now) {
  const libraryIds = libraries.map(({ id }) => id);
  const fits = row?.formula_version === LIBRARY_CONTENTS_SCORE_VERSION && String(row.library_ids) === String(libraryIds);
  const report = fits ? readReplayReport(row.report) : null;
  return {
    mediaType, ...describeState(row, { libraryIds, report, now }),
    since: row?.status_at ?? null, nextCheckAt: row?.next_check_at ?? null,
    progress: row?.total ? { tested: row.tested, total: row.total } : null,
    libraries,
    testedAt: report ? row.evaluated_at : null, confirmedAt: report ? row.checked_at : null, report,
  };
}

/** What the last test showed, for each media type. It reads what was saved and never starts a test. */
export async function readSelfCheckStatus(database, { signal = new AbortController().signal } = {}) {
  return database.withTransaction(async (client) => {
    await client.query("SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'");
    const { rows: [{ now }] } = await client.query('SELECT now() AS now');
    const { rows: libraries } = await client.query(
      'SELECT id, name, media_type FROM libraries WHERE is_active = true AND media_type = ANY($1::text[]) ORDER BY id', [MEDIA_TYPES]);
    const { rows } = await client.query(READ_SELF_CHECK_STATUS_SQL);
    return { version: 'library_contents_self_check_status.v1', checkedAt: now,
      mediaTypes: MEDIA_TYPES.map(mediaType => projectStatus(mediaType, rows.find(row => row.media_type === mediaType),
        libraries.filter(library => library.media_type === mediaType).map(({ id, name }) => ({ id, name })), now)) };
  }, { signal, readOnly: true, timeoutMs: 5000, isolationLevel: 'repeatable_read' });
}

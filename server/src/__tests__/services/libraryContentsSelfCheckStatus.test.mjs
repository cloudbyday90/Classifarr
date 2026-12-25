/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, describe, expect, test } from '@jest/globals';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from '../../services/libraryContentsScore.mjs';
import { READ_SELF_CHECK_STATUS_SQL, readSelfCheckStatus } from '../../services/libraryContentsSelfCheckStatus.mjs';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { finishReplay, toReplayInput } from '../fixtures/libraryContentsReplayInput.mjs';

const now = new Date('2027-01-02T12:00:00.000Z');
const before = minutes => new Date(now.getTime() - minutes * 60_000);

describe('readSelfCheckStatus', () => {
  let report;
  beforeAll(async () => { ({ report } = await finishReplay(replayLibraryContents(toReplayInput(GENERATED_SETUPS.twins(1))))); });
  const libraries = [{ id: 1, name: 'First', media_type: 'movie' }, { id: 2, name: 'Second', media_type: 'movie' }];

  async function read(change, held = libraries) {
    const row = change && { media_type: 'movie', status: 'complete', status_at: before(60), reason_code: null, formula_version: LIBRARY_CONTENTS_SCORE_VERSION,
      library_ids: [1, 2], report, evaluated_at: before(90), checked_at: before(60), heartbeat_at: null, next_check_at: before(-60), tested: null, total: null, ...change };
    const client = { async query(sql) {
      if (sql === 'SELECT now() AS now') return { rows: [{ now }] };
      if (sql.includes('FROM libraries')) return { rows: held };
      return { rows: sql === READ_SELF_CHECK_STATUS_SQL && row ? [row] : [] };
    } };
    const { mediaTypes } = await readSelfCheckStatus({ withTransaction: callback => callback(client) });
    return mediaTypes[0];
  }

  test('gives the report with the times and the names that the libraries have now', async () => {
    expect(await read({})).toEqual({ mediaType: 'movie', status: 'complete', reason: null, since: before(60), nextCheckAt: before(-60), progress: null,
      libraries: [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }], testedAt: before(90), confirmedAt: before(60), report });
  });

  test.each([
    ['never ran', null, 'never_run', null],
    ['is running', { status: 'running', heartbeat_at: before(1), tested: 250, total: 900 }, 'running', null],
    ['was interrupted', { status: 'running', heartbeat_at: before(6) }, 'waiting', 'interrupted'],
    ['is waiting', { status: 'waiting', reason_code: 'memory_pressure' }, 'waiting', 'memory_pressure'],
    ['failed', { status: 'failed', reason_code: 'deadline' }, 'failed', 'deadline'],
    ['was not possible', { status: 'not_possible', reason_code: 'too_much_content', report: null }, 'not_possible', 'too_much_content'],
    ['was made with another formula', { formula_version: 'older' }, 'waiting', 'formula_changed'],
    ['was made with other libraries', { library_ids: [1, 2, 3] }, 'waiting', 'libraries_changed'],
    ['was made before the libraries changed and is running', { status: 'running', heartbeat_at: before(0), library_ids: [1] }, 'running', null],
    ['left a report that cannot be read', { report: { title: 'PRIVATE' } }, 'failed', 'report_not_readable'],
  ])('a test that %s', async (_, change, status, reason) => {
    const result = await read(change);
    expect(result).toMatchObject({ status, reason });
    const fits = change && !change.formula_version && !change.library_ids && change.report === undefined;
    expect(result.report).toEqual(fits ? report : null);
    expect(result.testedAt === null).toBe(!fits);
    expect(result.progress).toEqual(change?.total ? { tested: 250, total: 900 } : null);
  });

  test('says that there is nothing to test without libraries', async () => {
    expect(await read({}, [])).toMatchObject({ status: 'not_possible', reason: 'no_libraries', libraries: [], report: null });
  });
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { setTimeout as wait } from 'node:timers/promises';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { insertItems, storeInstallation, toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { readContentsCandidates } = await import('../../services/libraryContentsCandidates.mjs');
const { decideFromContents } = await import('../../services/libraryContentsDecision.mjs');
const { createContentsModelSnapshots } = await import('../../services/libraryContentsModelSnapshot.mjs');
const { createContentsScoreWorker } = await import('../../services/libraryContentsScoreWorker.mjs');
const { readContentsRequestRecorder, startContentsRequestScoring } = await import('../../services/libraryContentsRequestRuntime.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');

const SCORES = 'classification_contents_scores';
const SLOW_MS = 1500;
const admission = { tryAcquire: () => ({ allowed: true, release() {} }) };
const held = GENERATED_SETUPS.different_contents(11);
const [requested, placed] = held.titles.splice(0, 2);
let installation, shelf, logger, scoring;

/** The database that only the capture uses. The classification itself keeps the real one. */
const through = query => ({ ...db, query });
const CAPTURES = {
  'on': () => db,
  'refused by the database': () => through(async () => { throw new Error('invented outage'); }),
  'failing at once': () => through(() => { throw new Error('invented outage'); }),
  'slow': () => through(async (...args) => { await wait(SLOW_MS); return db.query(...args); }),
  'never answered': () => through(() => new Promise(() => {})),
};

beforeAll(async () => {
  installation = await storeInstallation(db, held);
  shelf = await createPolicyEngineIntegrationFixture(db, {
    libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'contents-capture', presetKeyPrefix: 'contents_capture',
    presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 } },
    policyValues: { auto_classify_threshold: 70, trust_patterns: false, trust_rag: false, trust_history: false,
      preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
  });
  // Numbers that rows get from here on can be told apart from every other number.
  await db.query(`SELECT setval(format('%I.%I', schemaname, sequencename)::regclass, 8000000 + 4000 * row_number() OVER (ORDER BY sequencename))
    FROM pg_sequences WHERE schemaname = 'public' AND max_value > 9000000`);
});
beforeEach(() => {
  logger = createMockLogger();
  jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await scoring?.stop();
  scoring = null;
  await db.query('DELETE FROM classification_history');
  await db.query('DELETE FROM media_server_items WHERE external_id LIKE $1', [`${placed.key}:%`]);
});

async function readEveryTable() {
  const { rows: tables } = await getPool().query(`SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> $1 ORDER BY tablename`, [SCORES]);
  const contents = new Map();
  for (const { name } of tables) {
    const { rows } = await getPool().query(`SELECT to_jsonb(stored)::text AS text FROM ${name} stored`);
    contents.set(name, rows.map(({ text }) => text));
  }
  return contents;
}

/** Every row that is new or different, in every table but the new one. */
function listChanges(before, after) {
  return [...after].flatMap(([table, rows]) => {
    const known = new Set(before.get(table));
    return rows.filter(row => !known.has(row)).map(row => `${table} ${row}`);
  });
}

/** Only what differs between any two runs of the same request: the time, the names in its trace, and the numbers that its rows got. */
const withoutMoment = text => text
  .replaceAll(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)?/g, 'TIME')
  .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')
  .replaceAll(/"(trace_id|traceparent|(?:root_|parent_)?span_id)": ?"[0-9a-f-]+"/g, '"$1":"TRACE"')
  .replaceAll(/"(duration_ms|processing_time_ms)": ?[0-9.]+/g, '"$1":"TIME"')
  .replaceAll(/(?<![0-9.])8\d{6}(?![0-9.])/g, 'ROW');

async function classify(body) {
  const before = await readEveryTable();
  const started = performance.now();
  const result = await classificationService.classify(structuredClone(body));
  const tookMs = performance.now() - started;
  const changes = listChanges(before, await readEveryTable()).map(withoutMoment).sort();
  return { id: result.classification_id, tookMs, result, outcome: { returned: withoutMoment(JSON.stringify(result)), changes,
    sentTo: classificationService.routeToArr.mock.calls.map(([, library]) => library.id) } };
}

async function forget() {
  classificationService.routeToArr.mockClear();
  await db.query('DELETE FROM classification_history');
}

const noted = async (id) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { rows: [row] } = await db.query(`SELECT * FROM ${SCORES} WHERE classification_id = $1`, [id]);
    if (row) return row;
    await wait(50);
  }
  return null;
};

const SCENARIOS = [
  { name: 'placed automatically', describeBody: () => ({ ...toRequestBody(requested), keywords: ['invented marker'] }),
    method: 'policy_auto', row: { status: 'pending' } },
  { name: 'put to the operator', describeBody: () => toRequestBody(requested), method: 'policy_engine', row: { status: 'pending' } },
  { name: 'already in a library', describeBody: () => toRequestBody(placed), method: 'existing_media',
    row: { status: 'not_applicable', reason_code: 'known_title' },
    prepare: () => insertItems(db, [{ title: placed, libraryId: installation.libraryIds[0] }]) },
  { name: 'classified although its evaluation failed', describeBody: () => toRequestBody(requested), method: expect.any(String),
    row: { status: 'failed', reason_code: 'candidates_unknown' },
    prepare: () => jest.spyOn(policyEngine, 'evaluateItem').mockRejectedValue(new Error('invented evaluation failure')) },
];

test.each(SCENARIOS)('a request that is $name has the same outcome whatever happens to the capture', async ({ describeBody, method, row, prepare }) => {
  await prepare?.();
  const body = describeBody();
  const { outcome: first } = await classify(body);
  await forget();
  const { outcome: expected, result } = await classify(body);
  expect(expected).toEqual(first);
  expect(result.method).toEqual(method);
  expect(expected.changes.some(change => change.startsWith('classification_history '))).toBe(true);
  await forget();

  for (const [name, openDatabase] of Object.entries(CAPTURES)) {
    scoring = startContentsRequestScoring({ database: openDatabase(), logger });
    const { id, tookMs, outcome } = await classify(body);
    expect({ name, outcome }).toEqual({ name, outcome: expected });
    if (name === 'on') expect(await noted(id)).toMatchObject(row);
    if (name === 'slow') {
      expect(tookMs).toBeLessThan(SLOW_MS);
      expect(await noted(id)).toMatchObject(row);
    }
    if (name === 'refused by the database' || name === 'failing at once') expect(logger.warn).toHaveBeenCalledTimes(1);
    logger.warn.mockClear();
    await scoring.stop();
    await forget();
  }
  expect((await db.query(`SELECT count(*)::integer AS count FROM ${SCORES}`)).rows).toEqual([{ count: 0 }]);
});

test('a request is classified as before when the new table is missing', async () => {
  const body = toRequestBody(requested);
  const { outcome: expected } = await classify(body);
  await forget();
  await db.query(`ALTER TABLE ${SCORES} RENAME TO contents_scores_away`);
  try {
    scoring = startContentsRequestScoring({ database: db, logger });
    // The renamed table is read like any other here, and stays empty.
    expect((await classify(body)).outcome).toEqual(expected);
    await wait(100);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  } finally {
    await db.query(`ALTER TABLE contents_scores_away RENAME TO ${SCORES}`);
    await forget();
  }
});

test('the record names the decision and the candidates, and scoring it changes nothing else', async () => {
  scoring = startContentsRequestScoring({ database: db, logger });
  const { id, result } = await classify({ ...toRequestBody(requested), keywords: ['invented marker'] });
  expect(result.method).toBe('policy_auto');
  const { request } = await noted(id);
  expect(request).toMatchObject({ excluded: [], failed: [],
    decision: { method: 'policy_auto', libraryId: shelf.libraryId, leaderLibraryId: shelf.libraryId, confidence: result.confidence } });
  expect(request.candidates.map(({ libraryId }) => libraryId).sort()).toEqual([...installation.libraryIds, shelf.libraryId].sort());

  const before = await readEveryTable();
  await createContentsScoreWorker({ database: db, logger, admission }).run();
  expect(listChanges(before, await readEveryTable())).toEqual([]);
  expect(await noted(id)).toMatchObject({ status: expect.stringMatching(/^(scored|too_little_evidence)$/), attempts: 1 });
  expect(logger.warn).not.toHaveBeenCalled();
  await forget();
});

test('a request as it is really classified gets the same score at its decision as in the background', async () => {
  scoring = startContentsRequestScoring({ database: db, logger });
  const recording = jest.spyOn(readContentsRequestRecorder(), 'record');
  const { id } = await classify(toRequestBody(requested));
  const [[{ metadata, result }]] = recording.mock.calls;
  await noted(id);
  await createContentsScoreWorker({ database: db, logger, admission }).run();
  const saved = await noted(id);

  await db.query("UPDATE libraries SET contents_placement_enabled_at = now(), contents_placement_confirmed_version = 'invented'");
  const { candidates, excluded } = readContentsCandidates(result, metadata);
  const states = new Map(candidates.map(({ libraryId }) => [libraryId, { state: 'in_use', onlyOfItsKind: false, verifiedLevel: null }]));
  const snapshots = createContentsModelSnapshots({ database: db, logger, admission, readStates: async () => states });
  try {
    for (let attempt = 0; attempt < 400 && !snapshots.take('movie'); attempt++) await wait(25);
    const decided = await decideFromContents({ request: { mediaType: 'movie', metadata }, candidates, excluded, states, thresholds: new Map(),
      snapshot: snapshots.take('movie') }, { database: db, logger });
    expect(decided.unavailable).toBeNull();
    expect(JSON.parse(JSON.stringify(decided.result))).toEqual(saved.result);
    expect(decided.inventoryRevision).toBe(saved.inventory_revision);
  } finally {
    await snapshots.stop();
    await db.query('UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL');
  }
});
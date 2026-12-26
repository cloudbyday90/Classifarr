/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, expect, jest, test } from '@jest/globals';
import { INVENTORY_DESCRIPTION_PAGE_ITEMS, readInventoryDescriptionCorpusRows } from '../../services/inventoryDescriptionCorpus.mjs';
import { createInventoryDescriptionIsolationRepository } from '../../services/inventoryDescriptionIsolationRepository.mjs';
import { INVENTORY_DESCRIPTION_PROJECTION_VERSION } from '../../services/inventoryDescriptionProjection.mjs';
import { createInventoryDescriptionRefreshRepository, INVENTORY_DESCRIPTION_REFRESH_CORPUS_SQL,
  INVENTORY_DESCRIPTION_REFRESH_PAGE_SQL } from '../../services/inventoryDescriptionRefreshRepository.mjs';
import { createInventoryDescriptionRefreshWorker } from '../../services/inventoryDescriptionRefreshWorker.mjs';
import { createInventoryDescriptionVectorCache } from '../../services/inventoryDescriptionVectorCache.mjs';
import { readLibraryContentsInventory, readLibraryContentsView } from '../../services/libraryContentsInventory.mjs';
import { createSimilarTitlesFinder } from '../../services/libraryContentsSimilarTitles.mjs';
import { createLiveInventoryDescriptionRepository } from '../../services/liveInventoryDescriptionRepository.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS } from '../../services/sourceConflictAuthorityGuard.mjs';
import { createRandom, generateInstallation } from '../fixtures/generatedInstallations.mjs';
import { describeTitle, EMBEDDING_CONFIG, hashDescription, insertVectors, MODEL, storeInstallation } from '../fixtures/libraryContentsDatabase.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

const identity = { ...MODEL, dimensions: 24 };
const NOT_PREPARED = 120;
const db = createIntegrationDatabaseModuleMock(), repository = createInventoryDescriptionRefreshRepository(db);
const cache = createInventoryDescriptionVectorCache(repository);
let installation, described;

/** More than 10,000 films and a few series, stored in no particular order after a page of items that do not count. */
beforeAll(async () => {
  await db.query(`INSERT INTO ai_provider_config(id,rag_enabled,embedding_provider_mode,embedding_ollama_host,embedding_ollama_port,embedding_ollama_model)
    VALUES(1,$1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET rag_enabled=$1,embedding_provider_mode=$2,embedding_ollama_host=$3,embedding_ollama_port=$4,
    embedding_ollama_model=$5`, Object.values(EMBEDDING_CONFIG));
  const { rows: [{ id: notUsed }] } = await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active)
    VALUES ('Invented library', 'not-used', 'movie', false) RETURNING id`);
  await db.query(`INSERT INTO media_server_items (library_id, media_type, tmdb_id, external_id, title, metadata)
    SELECT $1, 'movie', n, 'not-used:'||n, 'Invented', jsonb_build_object('overview', 'Not used '||n) FROM generate_series(1, $2::integer) n`,
  [notUsed, INVENTORY_DESCRIPTION_PAGE_ITEMS + 1]);
  const random = createRandom(41), films = generateInstallation({ seed: 41, titles: 10_500, kinds: 6,
    place: ({ kind }) => (random.chance(0.05) ? [1, 2] : [1 + kind % 2]) });
  const series = generateInstallation({ seed: 42, titles: 300, mediaTypes: ['tv'], place: () => [3] });
  const order = new Map([...films.titles, ...series.titles].map(title => [title, random.next()]));
  installation = await storeInstallation({ query: (sql, values) => (sql.includes('INTO inventory_description_vector_cache') ? null : db.query(sql, values)) },
    { titles: [...order.keys()].sort((a, b) => order.get(a) - order.get(b)), libraryIds: [1, 2, 3] });
  described = installation.titles.filter(({ description }) => description);
  await insertVectors(db, described.slice(NOT_PREPARED));
  // One title twice in a library, a title that only an earlier request described, and an item without a TMDB ID.
  await db.query(`INSERT INTO media_server_items (library_id, media_type, tmdb_id, media_server_id, external_id, title, metadata)
    SELECT library_id, media_type, tmdb_id, media_server_id, external_id||':again', title, metadata||'{"overview":"Another description"}'
    FROM media_server_items WHERE external_id LIKE '%77:%' AND library_id=$1`, [installation.libraryIds[0]]);
  await db.query(`UPDATE media_server_items SET metadata=metadata-'overview' WHERE tmdb_id=33 AND library_id=$1`, [installation.libraryIds[2]]);
  await db.query("INSERT INTO classification_history (tmdb_id, media_type, title, status, metadata) VALUES (33, 'tv', 'Invented', 'failed', $1)",
    [{ overview: 'From an earlier request' }]);
  await db.query(`UPDATE media_server_items SET tmdb_id=NULL WHERE tmdb_id IN (40, 41)`);
}, 120_000);

const readInOneStatement = async () => (await db.query(INVENTORY_DESCRIPTION_REFRESH_CORPUS_SQL, [SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS])).rows;
const readInPages = (watch = read => read) => repository.readTogether(read =>
  readInventoryDescriptionCorpusRows(watch(read), { sql: INVENTORY_DESCRIPTION_REFRESH_PAGE_SQL }));

test('pages give the rows of one statement in its order, and a change in between does not show', async () => {
  const expected = await readInOneStatement();
  expect(expected.length).toBeGreaterThan(2 * INVENTORY_DESCRIPTION_PAGE_ITEMS);
  expect(expected.some(row => row.overview === 'From an earlier request')).toBe(true);
  expect(expected.filter(row => row.tmdb_id === null).length).toBeGreaterThan(2);
  const { rows: [last] } = await db.query('SELECT id, title FROM media_server_items ORDER BY id DESC LIMIT 1');
  let statements = 0;
  const rows = await readInPages(read => async (...args) => {
    const answer = await read(...args);
    if (++statements === 2) await db.query('UPDATE media_server_items SET metadata=metadata||$2, tmdb_id=1 WHERE id=$1', [last.id, { overview: 'Changed meanwhile' }]);
    return answer;
  });
  expect(statements).toBe(8);
  // Not one comparison of everything: its message would hold thousands of rows.
  expect(rows).toHaveLength(expected.length);
  expect(rows.findIndex((row, index) => JSON.stringify(row) !== JSON.stringify(expected[index]))).toBe(-1);
  expect(JSON.stringify(await readInOneStatement())).toContain('Changed meanwhile');
});

test('more than 10,000 descriptions are looked up as one statement would, and retries keep one common order', async () => {
  const hashes = [...(await repository.readCorpus()).texts.keys()], values = [INVENTORY_DESCRIPTION_PROJECTION_VERSION, identity.model, identity.digest, 24];
  expect(hashes.length).toBeGreaterThan(10_000);
  const { rows } = await db.query(`SELECT description_hash FROM inventory_description_vector_cache WHERE description_hash=ANY($1::text[])`, [hashes]);
  const present = await cache.findPresent(identity, hashes);
  expect([...present].sort()).toEqual(rows.map(row => row.description_hash).sort());
  expect(hashes.length - present.size).toBeGreaterThanOrEqual(NOT_PREPARED);

  // Retries a microsecond apart, and several at the same time.
  await db.query(`INSERT INTO inventory_description_retry_journal
      (projection_version,model_name,model_digest,dimensions,description_hash,attempts,failure_code,next_retry_at,last_failed_at,expires_at)
    SELECT $1,$2,$3,$4,hash,1,'batch',now()+((position*7919)%4001-2000)*interval '1 microsecond'-interval '1 minute',now(),now()+interval '1 day'
    FROM unnest($5::text[]) WITH ORDINALITY AS row(hash, position)`, [...values, hashes]);
  const { rows: ordered } = await db.query(`SELECT description_hash FROM inventory_description_retry_journal ORDER BY next_retry_at, description_hash`);
  const journal = createInventoryDescriptionIsolationRepository(repository);
  expect([...(await journal.read(identity, hashes)).keys()]).toEqual(ordered.map(row => row.description_hash));
  await journal.clear(identity, hashes);
  expect((await db.query('SELECT count(*)::integer AS count FROM inventory_description_retry_journal')).rows).toEqual([{ count: 0 }]);
});

test('the refresh prepares what is missing in several runs, and every title can then be compared', async () => {
  const vectors = new Map(described.map(title => [describeTitle(title), title.description])), reports = [];
  let time = 0, batches = 0;
  const worker = createInventoryDescriptionRefreshWorker({ repository, cache, now: () => time, withSessionAdvisoryLock: db.withSessionAdvisoryLock,
    reportProgress: () => {}, createEmbedder: () => ({ ...MODEL, inspect: async () => identity, async embedBatch(texts, { signal }) {
      time += 6000;
      // The first run is cut off by its time limit in its third batch.
      if (++batches === 3) { limit.abort(new DOMException('Time is up', 'TimeoutError')); signal.throwIfAborted(); }
      return texts.map(text => vectors.get(text) ?? vectors.values().next().value);
    } }) });
  const limit = new AbortController(), timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
  do reports.push(await worker.run()); while (reports.at(-1).status === 'warming_cache');
  timeout.mockRestore();
  expect(reports.map(({ status }) => status)).toEqual(['warming_cache', 'warming_cache', 'up_to_date']);
  expect(reports[1].embeddedDescriptions).toBe(64);
  expect(reports[0].embeddedDescriptions).toBe(16);
  for (const [index, { cacheHits, embeddedDescriptions }] of reports.slice(0, 2).entries()) {
    expect(reports[index + 1].cacheHits).toBe(cacheHits + embeddedDescriptions);
  }
  expect(reports[2].eligibleDescriptions).toBeGreaterThan(10_000);

  const readDatabase = callback => db.withTransaction(callback), title = described.find(({ mediaType }) => mediaType === 'movie');
  const inventory = await readLibraryContentsView(db, client => readLibraryContentsInventory(client, { mediaType: 'movie' }));
  const findSimilarTitles = createSimilarTitlesFinder({ inventory, embeddingConfig: EMBEDDING_CONFIG, readDatabase,
    vectorMemory: { recall: () => ({ identity, vector: title.description }) } });
  const found = await findSimilarTitles({ overview: describeTitle(title), sameTitleKeys: [title.key] });
  expect(found).toMatchObject({ status: 'available', reason: null, items: expect.any(Array) });
  expect(found.described).toBeGreaterThan(10_000);
  // Descriptions that contradict another one of the same title are not prepared.
  expect(found.compared).toBe(found.described - 1);
  expect(found.items).toHaveLength(5);

  const [first, second] = await createLiveInventoryDescriptionRepository({ withTransaction: db.withTransaction }).retrieve({ identity, vector: title.description,
    request: { key: title.key, mediaType: 'movie', libraryIds: installation.libraryIds.slice(0, 2), hash: hashDescription(describeTitle(title)) } });
  expect([first, second].map(library => [library.indexed === library.eligible, library.items.length])).toEqual([[true, 3], [true, 3]]);
  expect(first.eligible + second.eligible).toBeGreaterThan(10_000);
}, 60_000);
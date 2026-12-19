import { jest } from '@jest/globals';
import { createNamedMockModule, createMockLogger } from '../helpers/mockFactory.mjs';

const mockDb = {
  query: jest.fn(),
  pool: {
    connect: jest.fn()
  }
};

const mockRecordOutcome = jest.fn().mockResolvedValue({ updated: true });

jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', mockDb));
jest.unstable_mockModule('../../services/classificationOutcomeService.mjs', () => ({
  recordOutcome: mockRecordOutcome,
  classificationOutcomeService: { recordOutcome: mockRecordOutcome }
}));

const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');

describe('ClassificationRetryService', () => {
  let logger;
  let db;
  let client;
  let service;
  let followupService;

  beforeEach(() => {
    mockRecordOutcome.mockClear();
    logger = createMockLogger();
    client = {
      query: jest.fn(),
      release: jest.fn()
    };
    db = {
      query: jest.fn(),
      pool: {
        connect: jest.fn().mockResolvedValue(client)
      }
    };
    db.withTransaction = jest.fn(async (fn) => {
      const conn = await db.pool.connect();
      try {
        await conn.query('BEGIN');
        const result = await fn(conn);
        await conn.query('COMMIT');
        return result;
      } catch (err) {
        try { await conn.query('ROLLBACK'); } catch (_) {}
        throw err;
      } finally {
        conn.release();
      }
    });
    followupService = {
      enqueueMetadataEnrichmentTask: jest.fn()
    };
    service = new ClassificationRetryService({ db, logger, followupService });
    jest.spyOn(service, 'captureRetryLineage').mockResolvedValue(null);
  });

  describe('fresh lineage ownership', () => {
    const inherited = { original_classification_id: 17, media_request_ids: [301], webhook_log_ids: [401] };
    function prepare(metadata, capture) {
      client.query.mockImplementation(async sql => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('FROM classification_history')) return { rows: [{ id: 41, tmdb_id: 889980,
          media_type: 'movie', title: 'Owned lineage', status: 'awaiting_decision', metadata }] };
        if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9901 }] };
        if (sql.includes('INSERT INTO classification_retry_lineage_proofs')) return { rowCount: 1 };
        if (sql.includes('UPDATE classification_history')) return { rowCount: 1, rows: [] };
        throw new Error('Unexpected owned lineage query');
      });
      jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValue(null);
      jest.spyOn(service, 'resolveMediaItemId').mockResolvedValue(7001);
      service.captureRetryLineage.mockResolvedValue(capture);
      jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValue();
      jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValue({ enrichmentQueueRowsRemoved: 0 });
      followupService.enqueueMetadataEnrichmentTask.mockResolvedValue({ metadataEnrichmentQueued: false });
      const buildRetryPayload = jest.fn(service.classificationRetryPayloads.buildRetryPayload);
      service.classificationRetryPayloads = { ...service.classificationRetryPayloads, buildRetryPayload };
      return buildRetryPayload;
    }
    test.each([{ lineage: inherited }, { lineage: [301] }, { lineage: 'legacy' }, { lineage: 17 },
      { lineage: null }, {}])('null capture omits inherited lineage from the task-only copy %#', async row => {
      const metadata = { imdb_id: 'tt889980', posterPath: '/owned.png', ...('lineage' in row ? { retry_lineage: row.lineage } : {}) };
      const before = structuredClone(metadata), build = prepare(metadata, null);
      expect(await service.retrySingle({ classificationId: 41, actor: 'owned' })).toMatchObject({ queued: true });
      const taskMetadata = build.mock.calls[0][1];
      expect(taskMetadata).not.toBe(metadata); expect(taskMetadata).not.toHaveProperty('retry_lineage');
      expect(metadata).toEqual(before);
      const followup = followupService.enqueueMetadataEnrichmentTask.mock.calls[0][0];
      expect(followup.metadata).toBe(metadata); expect(followup.retryPayload).not.toHaveProperty('retry_lineage');
      expect(followup.metadata).toMatchObject({ imdb_id: 'tt889980', posterPath: '/owned.png' });
    });
    test.each([41, '41'].flatMap(id => [false, true].map(array => ({ id, array }))))(
      'fresh capture replaces task lineage without mutating source metadata %#', async ({ id, array }) => {
        const metadata = Object.assign(array ? ['owned array entry'] : {}, { retry_lineage: inherited,
          imdb_id: 'tt889980', posterPath: '/owned.png' });
        const before = structuredClone(metadata);
        const build = prepare(metadata, { requests: [{ id: 302, media_type: null, tmdb_id: null, tvdb_id: null }],
          webhooks: [{ id: 402, media_type: null, tmdb_id: null, tvdb_id: null }] });
        const lineage = { original_classification_id: id, media_request_ids: [302], webhook_log_ids: [402] };
        expect(await service.retrySingle({ classificationId: id, actor: 'owned' })).toMatchObject({ queued: true });
        expect(build.mock.calls[0][1].retry_lineage).toEqual(lineage);
        expect(metadata).toEqual(before); expect(Array.isArray(metadata)).toBe(array);
        const followup = followupService.enqueueMetadataEnrichmentTask.mock.calls[0][0];
        expect(followup.metadata).toBe(metadata); expect(followup.retryPayload.retry_lineage).toEqual(lineage);
        expect(followup.retryPayload).not.toHaveProperty('0');
        expect(service.classificationRetryPayloads.buildMetadataEnrichmentPayload(followup.retryPayload, followup.metadata, 7001))
          .toMatchObject({ imdb_id: 'tt889980', posterPath: '/owned.png', tmdb_id: 889980, itemId: 7001 });
      });
    test('capture rejection does not construct a copy or invoke cleanup, receipt or follow-up', async () => {
      const metadata = { retry_lineage: inherited }, build = prepare(metadata, null), recorder = jest.fn();
      service.captureRetryLineage.mockRejectedValueOnce(new Error('Owned capture refusal'));
      expect(await service.retrySingle({ classificationId: 41, actor: 'owned', retryReceiptRecorder: recorder }))
        .toMatchObject({ failed: true, reasonCode: 'retry_failed' });
      expect(build).not.toHaveBeenCalled(); expect(service.cleanupClassificationArtifacts).not.toHaveBeenCalled();
      expect(recorder).not.toHaveBeenCalled(); expect(followupService.enqueueMetadataEnrichmentTask).not.toHaveBeenCalled();
      expect(metadata.retry_lineage).toBe(inherited); expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    });
  });

  test('normalizeIds validates and de-duplicates ids', () => {
    expect(service.normalizeIds([10, '10', 22, 22])).toEqual({
      error: null,
      ids: [10, 22]
    });
    expect(service.normalizeIds(['nope']).error).toBe('classificationIds must contain positive safe integer numbers or canonical decimal strings from 1 to 9223372036854775807');
  });

  test('retryClassifications throws validation error for invalid batch', async () => {
    await expect(service.retryClassifications({ classificationIds: [] })).rejects.toMatchObject({
      name: 'ValidationError',
      statusCode: 400,
      errorMessage: 'classificationIds must contain at least one id'
    });
  });

  test('retryClassifications aggregates batch results and logs summary', async () => {
    jest.spyOn(service, 'retrySingle')
      .mockResolvedValueOnce({ queued: true, skipped: false, failed: false })
      .mockResolvedValueOnce({ queued: false, skipped: true, failed: false, reasonCode: 'status_ineligible' });

    const result = await service.retryClassifications({
      classificationIds: [101, 102, 101],
      actor: 'admin',
      correlationId: 'corr-123'
    });

    expect(result).toMatchObject({
      correlationId: 'corr-123',
      requested: 2,
      queued: 1,
      skipped: 1,
      failed: 0
    });
    expect(service.retrySingle).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith('Classification retry requested', expect.objectContaining({
      correlationId: 'corr-123',
      actor: 'admin',
      batchSize: 2,
      route: '/api/classification/retry',
      result: 'request_accepted'
    }));
    expect(logger.info).toHaveBeenCalledWith('Classification retry batch completed', expect.objectContaining({
      queued: 1,
      skipped: 1,
      failed: 0,
      route: '/api/classification/retry',
      result: 'batch_completed'
    }));
  });

  test('retryClassifications does not pass learning mutation options to individual retries', async () => {
    const retrySingleSpy = jest.spyOn(service, 'retrySingle')
      .mockResolvedValueOnce({ queued: true, skipped: false, failed: false });

    await service.retryClassifications({
      classificationIds: [103],
      actor: 'admin',
      correlationId: 'corr-default-learning'
    });

    expect(retrySingleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        classificationId: 103,
      })
    );
  });

  test('retrySingle skips when classification is not found', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await service.retrySingle({
      classificationId: 301,
      actor: 'admin',
      correlationId: 'corr-not-found'
    });

    expect(result).toMatchObject({
      classificationId: 301,
      skipped: true,
      reasonCode: 'not_found'
    });
    expect(logger.warn).toHaveBeenCalledWith('Classification retry skipped: not found', expect.objectContaining({
      classificationId: 301,
      route: '/api/classification/retry',
      result: 'skipped',
      reasonCode: 'not_found'
    }));
  });

  test('retrySingle skips when status is ineligible', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 302,
            tmdb_id: 999,
            media_type: 'movie',
            title: 'Complete Item',
            year: 2025,
            status: 'completed',
            metadata: '{}'
          }]
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await service.retrySingle({
      classificationId: 302,
      actor: 'admin',
      correlationId: 'corr-status'
    });

    expect(result).toMatchObject({
      classificationId: 302,
      skipped: true,
      reasonCode: 'status_ineligible'
    });
    expect(logger.warn).toHaveBeenCalledWith('Classification retry skipped: state ineligible', expect.objectContaining({
      classificationId: 302,
      status: 'completed',
      route: '/api/classification/retry',
      result: 'skipped',
      reasonCode: 'status_ineligible'
    }));
  });

  test('retrySingle skips when duplicate pending task exists', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 303,
            tmdb_id: 111,
            media_type: 'movie',
            title: 'Duplicate Item',
            year: 2026,
            status: 'awaiting_decision',
            metadata: '{}'
          }]
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce({ id: 8801, status: 'pending' });

    const result = await service.retrySingle({
      classificationId: 303,
      actor: 'admin',
      correlationId: 'corr-dup'
    });

    expect(result).toMatchObject({
      classificationId: 303,
      skipped: true,
      reasonCode: 'duplicate_pending_task'
    });
    expect(logger.warn).toHaveBeenCalledWith('Classification retry skipped: duplicate pending task', expect.objectContaining({
      classificationId: 303,
      existingTaskId: 8801,
      route: '/api/classification/retry',
      result: 'skipped',
      reasonCode: 'duplicate_pending_task'
    }));
  });

  test('retrySingle runs a server-owned eligibility check against the locked current row', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 309,
            tmdb_id: 222,
            media_type: 'movie',
            title: 'No Longer Historic',
            year: 2026,
            status: 'awaiting_decision',
            metadata: '{"server_only":"value"}',
            policy_question: '{"version":"current"}',
          }],
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const retryEligibilityCheck = jest.fn().mockResolvedValue({
      eligible: false,
      reasonCode: 'historic_route_safety_refresh_not_required',
    });

    const result = await service.retrySingle({
      classificationId: 309,
      actor: 'admin',
      correlationId: 'corr-eligibility',
      retryEligibilityCheck,
    });

    expect(result).toMatchObject({
      classificationId: 309,
      skipped: true,
      reasonCode: 'historic_route_safety_refresh_not_required',
    });
    expect(retryEligibilityCheck).toHaveBeenCalledWith(expect.objectContaining({
      classification: expect.objectContaining({ id: 309, status: 'awaiting_decision' }),
    }));
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO task_queue'), expect.anything());
    expect(logger.warn).toHaveBeenCalledWith('Classification retry skipped: eligibility not met', expect.objectContaining({
      classificationId: 309,
      reasonCode: 'historic_route_safety_refresh_not_required',
    }));
  });

  test('hasPendingClassificationTask falls back to title/year when TMDB lookup misses', async () => {
    client.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 8802, status: 'pending' }] });

    const result = await service.hasPendingClassificationTask(client, {
      tmdbId: 444,
      mediaType: 'movie',
      title: 'Duplicate Item',
      year: '2026'
    });

    expect(result).toEqual({ id: 8802, status: 'pending' });
    expect(client.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("(payload->>'tmdb_id')"),
      [444, 'movie']
    );
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("LOWER(TRIM(COALESCE(payload->>'title'"),
      ['Duplicate Item', '2026', 'movie']
    );
  });

  test.each(['awaiting_decision', 'failed'])('retrySingle queues %s retry with cleanup without purging learning evidence', async (status) => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 304,
            tmdb_id: 555,
            media_type: 'movie',
            title: 'Retry Item',
            year: 2026,
            status,
            method: 'queued_for_retry',
            library_id: null,
            retry_after: null,
            retry_count: 4,
            max_retries: 4,
            metadata: '{}'
          }]
        };
      }
      if (sql.includes('UPDATE classification_history') && sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9901 }] };
      if (sql.includes('INSERT INTO classification_retry_lineage_proofs')) return { rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    });

    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValueOnce(7001);
    service.captureRetryLineage.mockResolvedValueOnce({
      requests: [41, 42].map(id => ({ id, media_type: null, tmdb_id: null, tvdb_id: null })),
      webhooks: [{ id: 88, media_type: null, tmdb_id: null, tvdb_id: null }],
    });
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValueOnce();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValueOnce({
      enrichmentQueueRowsRemoved: 1,
      metadataEnrichmentTasksRemoved: 1,
      enrichmentMetadataReset: true,
      enrichmentCleanupSkipped: null
    });
    followupService.enqueueMetadataEnrichmentTask.mockResolvedValueOnce({
      metadataEnrichmentQueued: true,
      metadataEnrichmentTaskId: 9902,
      metadataEnrichmentReason: 'queued'
    });

    const result = await service.retrySingle({
      classificationId: 304,
      actor: 'admin',
      correlationId: 'corr-success'
    });

    expect(result).toMatchObject({
      classificationId: 304,
      queued: true,
      reasonCode: 'queued',
      taskId: 9901,
      purgedLearning: false,
      enrichmentQueueRowsRemoved: 1,
      metadataEnrichmentTasksRemoved: 1,
      enrichmentMetadataReset: true,
      metadataEnrichmentQueued: true,
      metadataEnrichmentTaskId: 9902,
      metadataEnrichmentReason: 'queued'
    });
    const classificationEnqueueCall = client.query.mock.calls.find(([sql]) =>
      typeof sql === 'string' && sql.includes('INSERT INTO task_queue')
    );
    const classificationPayload = JSON.parse(classificationEnqueueCall[1][1]);
    expect(classificationPayload.retry_count).toBe(0);
    expect(classificationPayload.max_retries).toBe(4);
    expect(classificationPayload.retry_lineage).toEqual({
      original_classification_id: 304,
      media_request_ids: [41, 42],
      webhook_log_ids: [88]
    });
    expect(followupService.enqueueMetadataEnrichmentTask).toHaveBeenCalledWith(expect.objectContaining({
      classificationId: 304,
      mediaItemId: 7001,
      metadataEnrichmentSource: 'manual_retry_followup'
    }));
    expect(mockRecordOutcome).toHaveBeenCalledWith(304, expect.objectContaining({
      type: 'retried',
      source: 'manual_retry',
      actor: 'admin',
      replacement_task_id: 9901,
      purged_learning: false
    }), { client, requireWrite: true });
    expect(logger.info).toHaveBeenCalledWith('Classification retry queued', expect.objectContaining({
      classificationId: 304,
      taskId: 9901,
      metadataEnrichmentTaskId: 9902,
      metadataEnrichmentQueued: true,
      route: '/api/classification/retry',
      result: 'queued',
      reasonCode: 'queued'
    }));
  });

  test('records a controlled receipt inside the retry transaction after task insertion', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return { rows: [{
          id: 401,
          tmdb_id: 701,
          media_type: 'movie',
          title: 'Receipt Item',
          year: 2026,
          status: 'awaiting_decision',
          retry_count: 0,
          max_retries: 5,
          metadata: '{}',
        }] };
      }
      if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9913 }] };
      if (sql.includes('UPDATE classification_history') && sql.includes("status = 'reclassified'")) {
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValueOnce(7003);
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValueOnce();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValueOnce({
      enrichmentQueueRowsRemoved: 0,
      metadataEnrichmentTasksRemoved: 0,
      enrichmentMetadataReset: false,
      enrichmentCleanupSkipped: null,
    });
    followupService.enqueueMetadataEnrichmentTask.mockResolvedValueOnce({
      metadataEnrichmentQueued: false,
      metadataEnrichmentTaskId: null,
      metadataEnrichmentReason: 'not_needed',
    });
    const retryReceiptRecorder = jest.fn().mockResolvedValue();

    const result = await service.retrySingle({
      classificationId: 401,
      actor: 'user:1',
      correlationId: '4b8d027d-8daf-4186-a9f8-89df6f69c95e',
      taskSource: 'historic_route_safety_refresh',
      retryReceiptRecorder,
    });

    expect(result).toMatchObject({ queued: true, taskId: 9913 });
    expect(retryReceiptRecorder).toHaveBeenCalledWith({
      client,
      classificationId: 401,
      retryTaskId: 9913,
      correlationId: '4b8d027d-8daf-4186-a9f8-89df6f69c95e',
      taskSource: 'historic_route_safety_refresh',
    });
    const queueCallIndex = client.query.mock.calls.findIndex(([sql]) =>
      typeof sql === 'string' && sql.includes('INSERT INTO task_queue'),
    );
    const classificationUpdateIndex = client.query.mock.calls.findIndex(([sql]) =>
      typeof sql === 'string' && sql.includes("status = 'reclassified'"),
    );
    expect(queueCallIndex).toBeGreaterThan(-1);
    expect(classificationUpdateIndex).toBeGreaterThan(queueCallIndex);
  });

  test.each([
    ['failed', 3, 'manual_retry', 'ai_analysis', 'status_ineligible'],
    ['failed', 3, 'retry_queue', 'queued_for_retry', 'status_ineligible'],
    ['failed', 3, 'historic_route_safety_refresh', 'queued_for_retry', 'status_ineligible'],
    ['pending_retry', 3, 'retry_queue', 'queued_for_retry', 'retry_budget_exhausted'],
    ['awaiting_decision', 2, 'retry_queue', 'queued_for_retry', 'status_ineligible'],
    ['pending_retry', 0, 'stale_decision_rerun', 'ai_analysis', 'status_ineligible'],
    ['failed', 3, 'stale_decision_rerun', 'queued_for_retry', 'status_ineligible'],
    ['reclassified', 0, 'stale_decision_rerun', 'ai_analysis', 'status_ineligible'],
  ])('blocks unsafe/stale retry %s/%s/%s before cleanup', async (status, retry_count, taskSource, method, reasonCode) => {
    client.query.mockImplementation(async sql => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql.startsWith('SET LOCAL')) return { rows: [] };
      if (sql.includes('FROM classification_history')) return { rows: [{
        id: 800, status, retry_count, max_retries: 3, method, library_id: null, retry_after: null,
      }] };
      throw new Error('Unexpected mutation');
    });
    const cleanup = jest.spyOn(service, 'cleanupClassificationArtifacts');
    const eligibilityOverride = jest.fn().mockResolvedValue({ eligible: true });
    const result = await service.retrySingle({ classificationId: 800, taskSource, retryEligibilityCheck: eligibilityOverride });
    expect(result).toMatchObject({ queued: false, skipped: true, failed: false, reasonCode });
    expect(cleanup).not.toHaveBeenCalled();
    expect(eligibilityOverride).not.toHaveBeenCalled();
    expect(mockRecordOutcome).not.toHaveBeenCalled();
    expect(followupService.enqueueMetadataEnrichmentTask).not.toHaveBeenCalled();
    expect(client.query.mock.calls.filter(([sql]) => sql !== 'BEGIN' && sql !== 'COMMIT'))
      .toHaveLength({ retry_queue: 2, stale_decision_rerun: 4 }[taskSource] ?? 1);
  });

  describe('stale decision re-run source', () => {
    const staleRow = {
      id: 512, tmdb_id: 9512, media_type: 'tv', title: 'Stale Item', year: 2025,
      status: 'awaiting_decision', retry_count: 2, max_retries: 4, retry_recovery_attempts: 1,
      method: 'ai_analysis', library_id: null, retry_after: null,
      pending_identity_key: 'tmdb:tv:9512', metadata: { overview: 'stale' },
    };
    function prepareStale(row = staleRow) {
      client.query.mockImplementation(async sql => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('SET LOCAL')) return { rows: [] };
        if (sql.startsWith('SELECT pending_identity_key')) return { rows: [{ pending_identity_key: row.pending_identity_key }] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('FROM classification_history')) return { rows: [row] };
        if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9950 }] };
        if (sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
      });
      jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValue(null);
      jest.spyOn(service, 'resolveMediaItemId').mockResolvedValue(null);
      jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValue();
      jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValue({ enrichmentQueueRowsRemoved: 0 });
      followupService.enqueueMetadataEnrichmentTask.mockResolvedValue({ metadataEnrichmentQueued: false });
    }
    const sqlCalls = () => client.query.mock.calls.map(([sql]) => sql);

    test('bounds the transaction, locks identity, keeps the budget and records the receipt before the status change', async () => {
      prepareStale();
      const order = [];
      const retryEligibilityCheck = jest.fn(async ({ client: tx, classification }) => {
        order.push('check');
        expect(tx).toBe(client); expect(classification.id).toBe(512);
        return { eligible: true };
      });
      const retryReceiptRecorder = jest.fn(async () => { order.push('receipt'); });
      const result = await service.retrySingle({
        classificationId: 512, actor: 'scheduler', correlationId: 'stale-run',
        taskSource: 'stale_decision_rerun', retryEligibilityCheck, retryReceiptRecorder,
      });
      expect(result).toMatchObject({ queued: true, taskId: 9950 });
      const calls = sqlCalls().filter(sql => sql !== 'BEGIN' && sql !== 'COMMIT');
      expect(calls.slice(0, 2)).toEqual(["SET LOCAL statement_timeout = '10s'", "SET LOCAL lock_timeout = '1s'"]);
      expect(calls[2]).toMatch(/^SELECT pending_identity_key/);
      expect(client.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', ['tmdb:tv:9512']);
      const insert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO task_queue'));
      expect(insert[0]).toContain('source_classification_id');
      const [, [taskType, payloadJson, priority, source, maxAttempts, recoveryAttempts, sourceId]] = insert;
      expect({ taskType, priority, source, maxAttempts, recoveryAttempts, sourceId }).toEqual({
        taskType: 'classification', priority: 2, source: 'stale_decision_rerun', maxAttempts: 5,
        recoveryAttempts: 1, sourceId: 512,
      });
      expect(JSON.parse(payloadJson)).toMatchObject({ retry_count: 2, max_retries: 4 });
      expect(retryReceiptRecorder).toHaveBeenCalledWith(expect.objectContaining({ client, classificationId: 512, retryTaskId: 9950 }));
      const insertIndex = sqlCalls().findIndex(sql => sql.includes('INSERT INTO task_queue'));
      const statusIndex = sqlCalls().findIndex(sql => sql.includes("status = 'reclassified'"));
      expect(statusIndex).toBeGreaterThan(insertIndex);
      expect(order).toEqual(['check', 'receipt']);
      expect(mockRecordOutcome).toHaveBeenCalledWith(512, expect.objectContaining({
        type: 'retried', source: 'stale_decision_rerun', replacement_task_id: 9950,
      }), { client });
    });

    test('requires the caller-owned once-per-item check', async () => {
      prepareStale();
      const result = await service.retrySingle({ classificationId: 512, taskSource: 'stale_decision_rerun' });
      expect(result).toMatchObject({ skipped: true, reasonCode: 'stale_rerun_check_required' });
      expect(sqlCalls().some(sql => sql.includes('INSERT INTO task_queue'))).toBe(false);
      expect(mockRecordOutcome).not.toHaveBeenCalled();
    });

    test('a refused check leaves the row untouched', async () => {
      prepareStale();
      const result = await service.retrySingle({
        classificationId: 512, taskSource: 'stale_decision_rerun',
        retryEligibilityCheck: async () => ({ eligible: false, reasonCode: 'stale_rerun_ineligible' }),
      });
      expect(result).toMatchObject({ skipped: true, reasonCode: 'stale_rerun_ineligible' });
      expect(sqlCalls().some(sql => sql.includes('INSERT INTO task_queue') || sql.includes("status = 'reclassified'"))).toBe(false);
    });

    test('a row whose identity changed before its lock is skipped', async () => {
      prepareStale({ ...staleRow, pending_identity_key: 'tmdb:tv:1' });
      client.query.mockImplementation(async sql => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql.startsWith('SET LOCAL') || sql.includes('pg_advisory')) return { rows: [] };
        if (sql.startsWith('SELECT pending_identity_key')) return { rows: [{ pending_identity_key: 'tmdb:tv:9512' }] };
        if (sql.includes('FROM classification_history')) return { rows: [{ ...staleRow, pending_identity_key: 'tmdb:tv:1' }] };
        throw new Error(`Unexpected query: ${sql}`);
      });
      const result = await service.retrySingle({
        classificationId: 512, taskSource: 'stale_decision_rerun', retryEligibilityCheck: async () => ({ eligible: true }),
      });
      expect(result).toMatchObject({ skipped: true, reasonCode: 'recovery_identity_changed' });
    });
  });

  test('every retry task insert carries its source History row id', async () => {
    client.query.mockImplementation(async sql => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) return { rows: [{
        id: '9007199254740993', tmdb_id: 4, media_type: 'movie', title: 'Big id', status: 'awaiting_decision', metadata: {},
      }] };
      if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9960 }] };
      if (sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    });
    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValue(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValue(null);
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValue();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValue({});
    followupService.enqueueMetadataEnrichmentTask.mockResolvedValue({});
    expect(await service.retrySingle({ classificationId: '9007199254740993', actor: 'admin' })).toMatchObject({ queued: true });
    const insert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO task_queue'));
    expect(insert[1]).toHaveLength(7);
    expect(insert[1][6]).toBe('9007199254740993');
    expect(insert[1].slice(2, 6)).toEqual([2, 'manual_retry', 5, 0]);
  });

  test('retrySingle preserves retry_count for scheduler-sourced (auto) retries', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 305,
            tmdb_id: 556,
            media_type: 'movie',
            title: 'Auto Retry Item',
            year: 2026,
            status: 'pending_retry',
            retry_count: 2,
            max_retries: 4,
            metadata: '{}'
          }]
        };
      }
      if (sql.includes('UPDATE classification_history') && sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9911 }] };
      throw new Error(`Unexpected query: ${sql}`);
    });

    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValueOnce(7002);
    service.captureRetryLineage.mockResolvedValueOnce(null);
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValueOnce();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValueOnce({
      enrichmentQueueRowsRemoved: 0,
      metadataEnrichmentTasksRemoved: 0,
      enrichmentMetadataReset: false,
      enrichmentCleanupSkipped: null
    });
    followupService.enqueueMetadataEnrichmentTask.mockResolvedValueOnce({
      metadataEnrichmentQueued: false,
      metadataEnrichmentTaskId: null,
      metadataEnrichmentReason: 'not_needed'
    });

    const result = await service.retrySingle({
      classificationId: 305,
      actor: 'scheduler',
      correlationId: 'scheduler-retry-305',
      taskSource: 'retry_queue',
      metadataEnrichmentSource: 'retry_queue_followup',
      route: 'scheduler:retry-queue'
    });

    expect(result).toMatchObject({ queued: true, reasonCode: 'queued', taskId: 9911 });
    const classificationEnqueueCall = client.query.mock.calls.find(([sql]) =>
      typeof sql === 'string' && sql.includes('INSERT INTO task_queue')
    );
    const classificationPayload = JSON.parse(classificationEnqueueCall[1][1]);
    expect(classificationPayload.retry_count).toBe(2);
    expect(classificationPayload.max_retries).toBe(4);
  });

  test('retrySingle keeps classification queued when follow-up metadata enqueue fails', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 306,
            tmdb_id: 777,
            media_type: 'movie',
            title: 'Retry With Metadata Enqueue Failure',
            year: 2026,
            status: 'awaiting_decision',
            metadata: '{}'
          }]
        };
      }
      if (sql.includes('UPDATE classification_history') && sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO task_queue')) return { rows: [{ id: 9903 }] };
      throw new Error(`Unexpected query: ${sql}`);
    });

    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValueOnce(7010);
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValueOnce();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValueOnce({
      enrichmentQueueRowsRemoved: 0,
      metadataEnrichmentTasksRemoved: 0,
      enrichmentMetadataReset: true,
      enrichmentCleanupSkipped: null
    });
    followupService.enqueueMetadataEnrichmentTask.mockResolvedValueOnce({
      metadataEnrichmentQueued: false,
      metadataEnrichmentTaskId: null,
      metadataEnrichmentReason: 'enqueue_failed'
    });

    const result = await service.retrySingle({
      classificationId: 306,
      actor: 'admin',
      correlationId: 'corr-metadata-enqueue-failure'
    });

    expect(result).toMatchObject({
      classificationId: 306,
      queued: true,
      reasonCode: 'queued',
      taskId: 9903,
      metadataEnrichmentQueued: false,
      metadataEnrichmentTaskId: null,
      metadataEnrichmentReason: 'enqueue_failed'
    });
    expect(followupService.enqueueMetadataEnrichmentTask).toHaveBeenCalledWith(expect.objectContaining({
      classificationId: 306,
      mediaItemId: 7010
    }));
  });

  test('retrySingle returns failed result and logs error on transaction failure', async () => {
    client.query.mockImplementation(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM classification_history')) {
        return {
          rows: [{
            id: 305,
            tmdb_id: 556,
            media_type: 'movie',
            title: 'Failure Item',
            year: 2026,
            status: 'awaiting_decision',
            metadata: '{}'
          }]
        };
      }
      if (sql.includes('UPDATE classification_history') && sql.includes("status = 'reclassified'")) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO task_queue')) throw new Error('insert failed');
      throw new Error(`Unexpected query: ${sql}`);
    });

    jest.spyOn(service, 'hasPendingClassificationTask').mockResolvedValueOnce(null);
    jest.spyOn(service, 'resolveMediaItemId').mockResolvedValueOnce(7002);
    jest.spyOn(service, 'cleanupClassificationArtifacts').mockResolvedValueOnce();
    jest.spyOn(service, 'cleanupEnrichmentState').mockResolvedValueOnce({
      enrichmentQueueRowsRemoved: 0,
      metadataEnrichmentTasksRemoved: 0,
      enrichmentMetadataReset: false,
      enrichmentCleanupSkipped: null
    });

    const result = await service.retrySingle({
      classificationId: 305,
      actor: 'admin',
      correlationId: 'corr-failure'
    });

    expect(result).toMatchObject({
      classificationId: 305,
      failed: true,
      reasonCode: 'retry_failed',
    });
    expect(result).not.toHaveProperty('error');
    expect(JSON.stringify(result)).not.toContain('insert failed');
    expect(db.query).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith('Classification retry failed', expect.objectContaining({
      classificationId: 305,
      route: '/api/classification/retry',
      result: 'failed',
      reasonCode: 'retry_failed',
    }));
  });

  test('resolveMediaItemId uses source_library_id to disambiguate TMDB matches', async () => {
    client.query.mockResolvedValueOnce({ rows: [{ id: 8101 }] });

    const result = await service.resolveMediaItemId(
      client,
      { source_library_id: 77 },
      { tmdbId: 991, mediaType: 'movie', title: 'Duplicated Title', year: '2025' }
    );

    expect(result).toBe(8101);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('AND library_id = $3'),
      [991, 'movie', 77]
    );
  });

  test('captureRetryLineage collects linked media request and webhook ids', async () => {
    service.captureRetryLineage.mockRestore();
    client.query
      .mockResolvedValueOnce({ rows: [{ id: 51 }, { id: 52 }] })
      .mockResolvedValueOnce({ rows: [{ id: 91 }] });

    const result = await service.captureRetryLineage(client, 777);

    expect(result).toEqual({
      requests: [51, 52].map(id => ({ id, media_type: null, tmdb_id: null, tvdb_id: null })),
      webhooks: [{ id: 91, media_type: null, tmdb_id: null, tvdb_id: null }],
    });
    expect(client.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('FROM media_requests'),
      [777, 257]
    );
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('FROM webhook_log'),
      [777, 257]
    );
  });

  test('resolveMediaItemId uses source_library_id to disambiguate title/year fallback matches', async () => {
    client.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 8102 }] });

    const result = await service.resolveMediaItemId(
      client,
      { source_library_id: 44 },
      { tmdbId: 1234, mediaType: 'movie', title: 'Duplicated Title', year: '2025' }
    );

    expect(result).toBe(8102);
    expect(client.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('AND library_id = $3'),
      [1234, 'movie', 44]
    );
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('AND library_id = $4'),
      ['Duplicated Title', 'movie', '2025', 44]
    );
  });
});

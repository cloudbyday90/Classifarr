/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createMediaSyncSkipReporter } from '../services/mediaSyncSkipReporter.mjs';

const context = { libraryId: 10, mediaServerId: 1, syncStatusId: 100, incremental: false, sourceType: 'plex' };
const summary = { skippedItemCount: 2, reasonCounts: { invalid_source_identity: 2 }, identityIssueCounts: { conflicting_provider_ids: 2 } };
function setup() {
  const query = jest.fn().mockResolvedValue({ rows: [{ should_warn: true }] });
  const logger = { warn: jest.fn() };
  const closer = { close: jest.fn(async () => 1) };
  const recovery = { recovered: jest.fn(async () => {}), failed: jest.fn() };
  return { query, logger, closer, recovery, reporter: createMediaSyncSkipReporter({ query, logger, closer, recovery }) };
}

test('projects fixed counts and owner without forwarding private fields or forum links', async () => {
  const test = setup();
  await test.reporter.report(context, { ...summary, title: 'private', reference: { url: 'http://private' } });
  expect(test.logger.warn).toHaveBeenCalledWith('Library sync skipped source items', {
    libraryId: 10, mediaServerId: 1, ...summary, recovery: expect.any(String),
  }, {});
  expect(JSON.stringify(test.query.mock.calls[0][1])).not.toContain('private');
});
test.each(['emby', 'jellyfin', 'unknown'])('never labels another provider as Plex: %s', async sourceType => {
  const test = setup(); await test.reporter.report({ ...context, sourceType }, summary);
  expect(test.logger.warn.mock.calls[0][1].reference).toBeUndefined();
});
test('suppresses unchanged/superseded results, but persists a clean state without warning', async () => {
  const test = setup(); test.query.mockResolvedValue({ rows: [] });
  await test.reporter.report(context, summary); expect(test.logger.warn).not.toHaveBeenCalled();
  test.query.mockResolvedValue({ rows: [{ should_warn: false }] });
  await test.reporter.report({ ...context, incremental: true }, null);
  expect(test.query.mock.calls[1][1]).toEqual([10, 1, 'incremental', 100, null]);
  expect(test.logger.warn).not.toHaveBeenCalled();
});
test('storage/logger failures do not fail a completed sync; fallback is time limited', async () => {
  const test = setup(); test.query.mockRejectedValue(new Error('private'));
  test.logger.warn.mockRejectedValue(new Error('unavailable'));
  await expect(test.reporter.report(context, summary)).resolves.toBeUndefined();
  expect(test.logger.warn.mock.calls[0][2]).toMatchObject({ dedupeWindowMs: 86400000 });
  test.logger.warn.mockClear(); await test.reporter.report(context, null);
  expect(test.logger.warn).not.toHaveBeenCalled();
});
test.each([undefined, {}, { ...summary, skippedItemCount: 3 }, { ...summary, skippedItemCount: 0 },
  { ...summary, reasonCounts: { invalid_source_identity: -1 } },
  { ...summary, identityIssueCounts: { conflicting_provider_ids: 'secret' } }])('rejects malformed input without clearing state: %j', async input => {
  const test = setup(); await test.reporter.report(context, input);
  expect(test.query).not.toHaveBeenCalled(); expect(test.logger.warn).not.toHaveBeenCalled();
});
test('invalid context cannot reach storage or logs', async () => {
  const test = setup(); await test.reporter.report({ ...context, libraryId: 'secret' }, summary);
  expect(test.query).not.toHaveBeenCalled();
});

const untouched = ({ closer, recovery }) => {
  expect(closer.close).not.toHaveBeenCalled();
  expect(recovery.failed).not.toHaveBeenCalled(); expect(recovery.recovered).not.toHaveBeenCalled();
};
const olderOfLibrary = { level: 'WARN', module: 'mediaSync', message: 'Library sync skipped source items',
  metadataFilter: { libraryId: 10 }, elapsedMs: 0 };

describe('closing earlier warnings of the same library', () => {
  test.each([false, true])('a stored warning replaces the older ones and is not waited for (incremental=%s)', async incremental => {
    const test = setup(); const order = [];
    test.logger.warn.mockImplementation(async () => { order.push('written'); return 'error-id'; });
    test.recovery.failed.mockImplementation(() => { order.push('failed'); });
    test.closer.close.mockImplementation(() => { order.push('close'); return new Promise(() => {}); });
    await test.reporter.report({ ...context, incremental }, summary);
    expect(order).toEqual(['written', 'failed', 'close']);
    expect(test.recovery.failed).toHaveBeenCalledWith('sync:10');
    expect(test.closer.close.mock.calls).toEqual([[{ ...olderOfLibrary, hold: 'always', kind: 'library_sync_replaced',
      proof: 'newer_warning', note: expect.stringContaining('This does not mean the problem is fixed.') }]]);
    expect(test.recovery.recovered).not.toHaveBeenCalled();
    // The filter must find what the warning stored.
    expect(test.logger.warn.mock.calls[0][0]).toBe(olderOfLibrary.message);
    expect(test.logger.warn.mock.calls[0][1]).toMatchObject(olderOfLibrary.metadataFilter);
  });

  test.each([null, undefined])('a warning that was not stored replaces nothing (%s)', async id => {
    const test = setup(); test.logger.warn.mockResolvedValue(id);
    await test.reporter.report(context, summary);
    expect(test.logger.warn).toHaveBeenCalledTimes(1); untouched(test);
  });

  test('a repeated warning that is not written again leaves the open one alone', async () => {
    const test = setup(); test.query.mockResolvedValue({ rows: [{ should_warn: false }] });
    await test.reporter.report(context, summary); untouched(test);
  });

  test('a clean full sync proves the recovery and is not held up by it', async () => {
    const test = setup(); test.query.mockResolvedValue({ rows: [{ should_warn: false }] });
    test.recovery.recovered.mockReturnValue(new Promise(() => {}));
    await test.reporter.report(context, null);
    expect(test.recovery.recovered.mock.calls).toEqual([['sync:10', [{ ...olderOfLibrary, hold: 'never',
      kind: 'library_sync_clean', proof: 'full_sync_skipped_nothing', note: expect.stringContaining('has recovered') }]]]);
    expect(test.closer.close).not.toHaveBeenCalled(); expect(test.recovery.failed).not.toHaveBeenCalled();
  });

  test('a clean incremental sync, an older sync and an unsaved state prove nothing', async () => {
    const incremental = setup(); incremental.query.mockResolvedValue({ rows: [{ should_warn: false }] });
    await incremental.reporter.report({ ...context, incremental: true }, null); untouched(incremental);
    const older = setup(); older.query.mockResolvedValue({ rows: [] });
    await older.reporter.report(context, null); untouched(older);
    const unsaved = setup(); unsaved.query.mockRejectedValue(new Error('unavailable'));
    await unsaved.reporter.report(context, null); untouched(unsaved);
  });

  test('a failed close changes nothing for the sync', async () => {
    const test = setup(); test.logger.warn.mockResolvedValue('error-id');
    test.closer.close.mockRejectedValue(new Error('unavailable'));
    await expect(test.reporter.report(context, summary)).resolves.toBeUndefined();
    expect(test.logger.warn).toHaveBeenCalledTimes(1);
  });
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, beforeEach, describe, test, expect } from '@jest/globals';
import { ReclassificationService } from '../services/reclassificationService.mjs';
import { classificationMoveRevision, moveBlocked } from '../services/reclassificationMoveContract.mjs';
import { givenUpMoveSql, isGivenUpMove, isStoppedMove, stoppedMoveSql, titleChangedBeforeMove } from '../services/reclassificationMoveRepository.mjs';
import { registerReclassificationMoveSchedule } from '../services/reclassificationMoveScheduler.mjs';

let repository, adapter, service, row, operation, database, logger, scan, options;
beforeEach(() => {
  row = { id: 1, library_id: 10, tmdb_id: 123, media_type: 'movie', title: 'Synthetic' };
  const plan = { originalLibraryId: 10, targetLibraryId: 20, mediaType: 'movie',
    oldPath: '/old/item', newPath: '/new/item', classificationRevision: classificationMoveRevision(row) };
  operation = { id: 'operation-1', classification_id: 1, target_library_id: 20, state: 'moving', plan };
  repository = {
    find: jest.fn().mockResolvedValue(null), classification: jest.fn().mockImplementation(async () => row),
    reserve: jest.fn().mockResolvedValue(operation), bind: jest.fn(), attempted: jest.fn(), verified: jest.fn(),
    complete: jest.fn(), prune: jest.fn(), due: jest.fn().mockResolvedValue(operation),
    defer: jest.fn().mockResolvedValue(operation),
    byId: jest.fn().mockImplementation(async () => operation), completeBatchReceipt: jest.fn(),
  };
  adapter = { prepare: jest.fn().mockResolvedValue(plan), moveFiles: jest.fn(), reconcile: jest.fn() };
  options = { signal: new AbortController().signal };
  database = { withSessionAdvisoryLock: jest.fn(async (_key, fn) => { await fn(options); return true; }) };
  logger = { info: jest.fn(), warn: jest.fn() };
  scan = jest.fn().mockResolvedValue({ success: true });
  service = new ReclassificationService({ database, repository, adapter, logger, scan });
});
const execute = () => service.executeReclassification({ classificationId: 1, targetLibraryId: 20 });

const recoverBatch = (extra = {}) => service.recoverBatchItem({ operationId: '00000000-0000-4000-8000-000000000001',
  batchItemId: 7, classificationId: 1, targetLibraryId: 20, ...extra });
test.each([null, '', 'invalid'])('invalid exact receipt %s cannot acquire a lock', async operationId => {
  await expect(recoverBatch({ operationId })).rejects.toMatchObject({ code: 'move_journal_missing' });
  expect(database.withSessionAdvisoryLock).not.toHaveBeenCalled();
});
test.each(['missing', 'classification', 'destination'])('%s exact receipt is not substituted', async mismatch => {
  if (mismatch === 'missing') repository.byId.mockResolvedValue(null);
  if (mismatch === 'classification') operation.classification_id = 999;
  if (mismatch === 'destination') operation.target_library_id = 999;
  await expect(recoverBatch()).rejects.toMatchObject({ code: 'move_journal_missing' });
  expect(repository.bind).not.toHaveBeenCalled();
  expect(adapter.moveFiles).not.toHaveBeenCalled();
});
test('recovery accepts the canonical string for a legacy numeric receipt', async () => {
  operation.state = 'completed';
  expect(await recoverBatch({ classificationId: '1' })).toEqual({ status: 'completed' });
  expect(repository.completeBatchReceipt).toHaveBeenCalledWith(operation);
});

test('recovery refuses adjacent large History IDs before binding a receipt', async () => {
  operation.classification_id = '9007199254740993';
  await expect(recoverBatch({ classificationId: '9007199254740992' })).rejects.toMatchObject({ code: 'move_journal_missing' });
  expect(repository.bind).not.toHaveBeenCalled();
  expect(adapter.reconcile).not.toHaveBeenCalled();
});

test('completed exact receipt repairs item outcome without touching history or files', async () => {
  operation.state = 'completed';
  expect(await recoverBatch()).toEqual({ status: 'completed' });
  expect(repository.completeBatchReceipt).toHaveBeenCalledWith(operation);
  expect(repository.complete).not.toHaveBeenCalled();
  expect(adapter.reconcile).not.toHaveBeenCalled();
});
test('background exact recovery respects attention and due time', async () => {
  operation.state = 'needs_attention';
  await expect(recoverBatch()).rejects.toMatchObject({ code: 'move_recovery_attention' });
  operation.state = 'moving';
  operation.next_attempt_at = new Date(Date.now() + 60000);
  expect(await recoverBatch()).toEqual({ status: 'waiting' });
  expect(adapter.reconcile).not.toHaveBeenCalled();
});
test('explicit retry reconciles a blocked exact receipt without moving files', async () => {
  operation.state = 'needs_attention';
  operation.next_attempt_at = new Date(Date.now() + 60000);
  expect(await recoverBatch({ retry: true })).toEqual({ status: 'completed' });
  expect(adapter.reconcile).toHaveBeenCalled();
  expect(adapter.prepare).not.toHaveBeenCalled();
  expect(adapter.moveFiles).not.toHaveBeenCalled();
});
test.each(['execute', 'recover'])('coordinator lock loss aborts %s despite a healthy move lock', async action => {
  const signal = AbortSignal.abort(new Error('coordinator lost'));
  const call = action === 'execute' ? service.executeReclassification({ classificationId: 1, targetLibraryId: 20, signal })
    : recoverBatch({ signal });
  await expect(call).rejects.toThrow('coordinator lost');
  expect(adapter.prepare).not.toHaveBeenCalled();
  expect(adapter.reconcile).not.toHaveBeenCalled();
});
test('coordinator abort during preparation reaches the final reservation boundary', async () => {
  const owner = new AbortController();
  adapter.prepare.mockImplementation(async () => { owner.abort(new Error('coordinator lost')); return operation.plan; });
  await expect(service.executeReclassification({ classificationId: 1, targetLibraryId: 20, signal: owner.signal }))
    .rejects.toThrow('coordinator lost');
  expect(repository.reserve).not.toHaveBeenCalled();
});

test('new batch moves bind during reservation before file work', async () => {
  await service.executeReclassification({ classificationId: 1, targetLibraryId: 20, batchItemId: 7 });
  expect(repository.reserve).toHaveBeenCalledWith('1', 20, 'user', operation.plan, 7);
  expect(repository.reserve.mock.invocationCallOrder[0]).toBeLessThan(adapter.moveFiles.mock.invocationCallOrder[0]);
});
test('existing moves bind a retry before reconciliation without repeating file work', async () => {
  repository.find.mockResolvedValue(operation);
  await service.executeReclassification({ classificationId: 1, targetLibraryId: 20, batchItemId: 7 });
  expect(repository.bind).toHaveBeenCalledWith(operation, 7);
  expect(repository.bind.mock.invocationCallOrder[0]).toBeLessThan(adapter.reconcile.mock.invocationCallOrder[0]);
  expect(adapter.moveFiles).not.toHaveBeenCalled();
});
test('invalid batch references cannot reserve or move', async () => {
  await expect(service.executeReclassification({ classificationId: 1, targetLibraryId: 20, batchItemId: -1 })).rejects.toThrow();
  expect(repository.reserve).not.toHaveBeenCalled();
});
test('reserves before any file operation, verifies before committing, and scans after commit', async () => {
  await expect(execute()).resolves.toMatchObject({ success: true, details: { newPath: '/new/item' } });
  expect(repository.reserve.mock.invocationCallOrder[0]).toBeLessThan(adapter.moveFiles.mock.invocationCallOrder[0]);
  expect(adapter.reconcile.mock.invocationCallOrder[0]).toBeLessThan(repository.complete.mock.invocationCallOrder[0]);
  expect(repository.complete.mock.invocationCallOrder[0]).toBeLessThan(scan.mock.invocationCallOrder[0]);
});
test.each(['moving', 'files_verified', 'needs_attention'])('retries %s using evidence, never repeats file work', async state => {
  repository.find.mockResolvedValue({ ...operation, state });
  await execute();
  expect(adapter.reconcile).toHaveBeenCalled();
  expect(adapter.moveFiles).not.toHaveBeenCalled();
  expect(adapter.prepare).not.toHaveBeenCalled();
});
test('duplicate completed request returns success without new effects', async () => {
  repository.find.mockResolvedValue({ ...operation, state: 'completed' });
  row = { ...row, library_id: 20, status: 'reclassified' };
  await expect(execute()).resolves.toMatchObject({ success: true });
  expect(adapter.moveFiles).not.toHaveBeenCalled();
  expect(repository.complete).not.toHaveBeenCalled();
});
test('different destination cannot supersede an unfinished operation', async () => {
  repository.find.mockResolvedValue({ ...operation, target_library_id: 30 });
  await expect(execute()).rejects.toMatchObject({ code: 'move_target_conflict' });
  expect(adapter.prepare).not.toHaveBeenCalled();
});
test('database failure after verified movement retains recovery and does not claim rollback', async () => {
  repository.complete.mockRejectedValue(new Error('database unavailable secret'));
  await expect(execute()).rejects.toMatchObject({ code: 'move_dependency_unavailable', status: 503, isOperational: true });
  expect(repository.defer).toHaveBeenCalledWith(operation, 'move_dependency_unavailable', false);
  expect(scan).not.toHaveBeenCalled();
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
});
test.each([['moving', true], ['files_verified', true], ['needs_attention', false], [null, false]])(
  'promises another check only when recovery makes one: %s', async (state, isRepeated) => {
    adapter.reconcile.mockRejectedValue(new Error('offline'));
    repository.defer.mockResolvedValue(state && { ...operation, state });
    const { message } = await execute().catch(error => error);
    expect([message.includes('Scheduled recovery will verify'), message.includes('does not check this move again by itself')]).toEqual([isRepeated, !isRepeated]);
  });
test('crashed file operation retains intent and does not commit a correction', async () => {
  adapter.moveFiles.mockRejectedValue(new Error('interrupted'));
  await expect(execute()).rejects.toMatchObject({ code: 'move_dependency_unavailable' });
  expect(repository.reserve).toHaveBeenCalled();
  expect(repository.complete).not.toHaveBeenCalled();
});
test('ambiguous evidence requires attention with useful instructions', async () => {
  adapter.reconcile.mockRejectedValue(moveBlocked('move_source_remains', 'Inspect both folders; neither was removed.'));
  await expect(execute()).rejects.toThrow('Inspect both folders');
  expect(repository.defer).toHaveBeenCalledWith(operation, 'move_source_remains', true);
  expect(repository.complete).not.toHaveBeenCalled();
});
test('repeated identical warnings are suppressed across instances', async () => {
  operation.reason_code = 'move_dependency_unavailable';
  repository.find.mockResolvedValue(operation);
  adapter.reconcile.mockRejectedValue(new Error('offline'));
  await expect(execute()).rejects.toThrow('Recovery reference: operation-1');
  expect(logger.warn).not.toHaveBeenCalled();
});
test('classification drift blocks remote effects as well as correction persistence', async () => {
  repository.find.mockResolvedValue(operation);
  row.tmdb_id = 456;
  await expect(execute()).rejects.toMatchObject({ code: 'move_classification_changed' });
  expect(adapter.reconcile).not.toHaveBeenCalled();
});
test.each([20, 30])('a stopped move answers a request for library %s without touching anything', async targetLibraryId => {
  repository.find.mockResolvedValue({ ...operation, state: 'needs_attention', reason_code: 'move_classification_changed' });
  await expect(service.executeReclassification({ classificationId: 1, targetLibraryId })).rejects.toMatchObject({
    code: 'move_classification_changed', status: 409, isOperational: true, recordOnly: true,
    message: expect.stringMatching(/^An earlier move of this title stopped .+ without moving\.$/) });
  expect(repository.attempted).not.toHaveBeenCalled();
  expect(repository.defer).not.toHaveBeenCalled();
  expect(adapter.prepare).not.toHaveBeenCalled();
  expect(adapter.reconcile).not.toHaveBeenCalled();
});
test('the check for a stopped move is the same in SQL and never gives NULL there', () => {
  expect(stoppedMoveSql('m')).toBe("(m.state = 'needs_attention' AND m.reason_code IS NOT DISTINCT FROM 'move_classification_changed')");
  expect(isStoppedMove({ state: 'needs_attention', reason_code: 'move_classification_changed' })).toBe(true);
  for (const other of [null, { state: 'moving', reason_code: 'move_classification_changed' }, { state: 'needs_attention', reason_code: null },
    { state: 'needs_attention', reason_code: 'move_files_arrived' }, { state: 'completed', reason_code: null }]) expect(isStoppedMove(other)).toBe(false);
});
describe('giving a move up', () => {
  const MOVE_ID = '00000000-0000-4000-8000-000000000001';
  const observed = { oldFolder: 'present', newFolder: 'unknown', arr: 'old_folder' };
  const saved = { version: 1, at: '2026-03-01T10:00:00+00:00', by: 'first-operator', stateBefore: 'moving', reasonBefore: 'move_dependency_unavailable', observed };
  const givenUp = () => ({ ...operation, state: 'completed', reason_code: 'move_given_up', plan: { ...operation.plan, givenUp: saved } });
  const giveUp = () => service.giveUpMove({ operationId: MOVE_ID, actor: 'operator' });
  beforeEach(() => {
    Object.assign(operation, { id: MOVE_ID, reason_code: 'move_source_remains', corrected_by: 'first-operator' });
    adapter.observe = jest.fn().mockResolvedValue(observed);
    repository.giveUp = jest.fn(async (row, { actor }) => ({ changed: true, row: { ...row, state: 'completed', reason_code: 'move_given_up',
      plan: { ...row.plan, givenUp: { ...saved, by: actor, stateBefore: row.state, reasonBefore: row.reason_code } } } }));
  });

  test.each([['moving', 'move_dependency_unavailable'], ['files_verified', 'move_dependency_unavailable'],
    ['needs_attention', 'move_source_remains'], ['needs_attention', 'move_classification_changed']])(
    'in state %s with %s looks once, saves what it saw and touches nothing', async (state, reason) => {
      Object.assign(operation, { state, reason_code: reason });
      await expect(giveUp()).resolves.toEqual({ status: 'given_up', replayed: false,
        given_up: { at: saved.at, by: 'operator', state_before: state, reason_before: reason, observed } });
      expect(adapter.observe.mock.calls).toEqual([[operation.plan]]);
      expect(repository.giveUp).toHaveBeenCalledWith(operation, { actor: 'operator', observed });
      expect(logger.info).toHaveBeenCalledWith('Reclassification move given up',
        { operationId: MOVE_ID, classificationId: 1, stateBefore: state, reasonBefore: reason, observed });
      expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/\/old|\/new/);
      for (const effect of [adapter.moveFiles, adapter.reconcile, repository.complete, repository.completeBatchReceipt, repository.defer, scan]) {
        expect(effect).not.toHaveBeenCalled();
      }
    });
  test('again gives the first record and does not look a second time', async () => {
    repository.byId.mockResolvedValue(givenUp());
    await expect(giveUp()).resolves.toEqual({ status: 'given_up', replayed: true, given_up: {
      at: saved.at, by: 'first-operator', state_before: 'moving', reason_before: 'move_dependency_unavailable', observed } });
    expect(adapter.observe).not.toHaveBeenCalled();
    expect(repository.giveUp).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });
  test('is refused once the move finished', async () => {
    Object.assign(operation, { state: 'completed', reason_code: null });
    await expect(giveUp()).rejects.toMatchObject({ code: 'move_already_completed' });
    expect(repository.giveUp).not.toHaveBeenCalled();
  });
  test('is refused while no check of it has failed yet', async () => {
    operation.reason_code = null;
    await expect(giveUp()).rejects.toMatchObject({ code: 'move_busy', status: 409 });
    expect(adapter.observe).not.toHaveBeenCalled();
    expect(repository.giveUp).not.toHaveBeenCalled();
  });
  test('waits for no lock, and refuses an unknown or invalid ID', async () => {
    for (const operationId of [undefined, '', 'x', `${MOVE_ID}0`]) {
      await expect(service.giveUpMove({ operationId, actor: 'operator' })).rejects.toMatchObject({ status: 400, code: undefined });
      await expect(service.checkMoveAgain({ operationId })).rejects.toMatchObject({ status: 400, code: undefined });
    }
    expect(database.withSessionAdvisoryLock).not.toHaveBeenCalled();
    repository.byId.mockResolvedValue(null);
    await expect(giveUp()).rejects.toMatchObject({ status: 404 });
    await expect(service.checkMoveAgain({ operationId: MOVE_ID })).rejects.toMatchObject({ status: 404 });
    database.withSessionAdvisoryLock.mockResolvedValue(false);
    await expect(giveUp()).rejects.toMatchObject({ code: 'move_busy', status: 409 });
    expect(repository.giveUp).not.toHaveBeenCalled();
  });

  test('checking again goes on with the saved request, without moving files', async () => {
    const recording = { authorization: { version: 'v1', actorId: 'first-operator', authenticated: true } };
    operation.plan = { ...operation.plan, recording };
    repository.find.mockResolvedValue(operation);
    repository.complete.mockImplementation(async () => { operation = { ...operation, state: 'completed', reason_code: null }; });
    const execute = jest.spyOn(service, 'executeReclassification');
    await expect(service.checkMoveAgain({ operationId: MOVE_ID })).resolves.toEqual({ status: 'completed' });
    expect(execute).toHaveBeenCalledWith({ classificationId: 1, targetLibraryId: 20, correctedBy: 'first-operator', recording, onlyMoveId: MOVE_ID });
    expect(adapter.reconcile).toHaveBeenCalledTimes(1);
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(adapter.moveFiles).not.toHaveBeenCalled();
  });
  test.each([['given_up', () => givenUp()], ['completed', () => ({ ...operation, state: 'completed', reason_code: null })]])(
    'checking a move that is already %s only says so', async (status, ended) => {
      repository.byId.mockResolvedValue(ended());
      await expect(service.checkMoveAgain({ operationId: MOVE_ID })).resolves.toEqual({ status });
      expect(database.withSessionAdvisoryLock).not.toHaveBeenCalled();
    });
  test('a check that comes second to giving up starts no new move', async () => {
    repository.byId.mockResolvedValueOnce(operation).mockResolvedValue(givenUp());
    repository.find.mockResolvedValue(givenUp());
    await expect(service.checkMoveAgain({ operationId: MOVE_ID })).resolves.toEqual({ status: 'given_up' });
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(repository.reserve).not.toHaveBeenCalled();
  });

  test('a batch item never counts a given-up move as moved', async () => {
    operation = givenUp();
    for (const retry of [true, false]) await expect(recoverBatch({ retry })).rejects.toMatchObject({ code: 'move_given_up', message: expect.stringContaining('Skip it.') });
    expect(repository.completeBatchReceipt).not.toHaveBeenCalled();
    expect(adapter.reconcile).not.toHaveBeenCalled();
  });
  test('a repeated request never answers "moved" from a given-up move', async () => {
    repository.find.mockResolvedValue(givenUp());
    row = { ...row, library_id: 20 };
    await expect(execute()).rejects.toThrow('already assigned');
    row = { ...row, library_id: 10 };
    await expect(execute()).resolves.toMatchObject({ success: true });
    expect(repository.reserve).toHaveBeenCalledTimes(1);
  });
  test('the check for a given-up move is the same in SQL and never gives NULL there', () => {
    expect(givenUpMoveSql('m')).toBe("(m.state = 'completed' AND m.reason_code IS NOT DISTINCT FROM 'move_given_up')");
    expect(isGivenUpMove(givenUp())).toBe(true);
    for (const other of [null, { state: 'completed', reason_code: null }, { state: 'needs_attention', reason_code: 'move_given_up' }]) expect(isGivenUpMove(other)).toBe(false);
    expect(isStoppedMove(givenUp())).toBe(false);
  });
});
test('busy lock cannot create or recover a move', async () => {
  database.withSessionAdvisoryLock.mockResolvedValue(false);
  await expect(execute()).rejects.toMatchObject({ code: 'move_busy' });
  await expect(service.recoverDue()).resolves.toEqual({ status: 'busy' });
  expect(repository.find).not.toHaveBeenCalled();
});
test('aborted owner cannot begin a reserved file operation', async () => {
  options.signal = AbortSignal.abort(new Error('lost lease'));
  await expect(execute()).rejects.toThrow('lost lease');
  expect(repository.reserve).not.toHaveBeenCalled();
  expect(adapter.moveFiles).not.toHaveBeenCalled();
});
test('background recovery processes one due operation without file movement', async () => {
  await expect(service.recoverDue()).resolves.toEqual({ status: 'completed' });
  expect(repository.due).toHaveBeenCalledTimes(1);
  expect(repository.prune).toHaveBeenCalledTimes(1);
  expect(adapter.moveFiles).not.toHaveBeenCalled();
});
test('idle recovery and transient deferral return bounded status', async () => {
  repository.due.mockResolvedValueOnce(null);
  await expect(service.recoverDue()).resolves.toEqual({ status: 'idle' });
  adapter.reconcile.mockRejectedValue(new Error('offline'));
  await expect(service.recoverDue()).resolves.toEqual({ status: 'deferred' });
});
test('scan failure cannot turn a committed move into another correction', async () => {
  scan.mockResolvedValue({ success: false });
  await expect(execute()).resolves.toMatchObject({ success: true });
  expect(repository.defer).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Plex scan'), { operationId: operation.id });
});
test.each([0, -1, '1x', null, '01', '9223372036854775808', Number.MAX_SAFE_INTEGER + 1])('invalid ID %s is rejected before lock or effects', async classificationId => {
  await expect(service.executeReclassification({ classificationId, targetLibraryId: 20 })).rejects.toThrow('Valid classification');
  expect(database.withSessionAdvisoryLock).not.toHaveBeenCalled();
});
test('invalid correction actor fails before files can move', async () => {
  await expect(service.executeReclassification({ classificationId: 1, targetLibraryId: 20, correctedBy: 'x'.repeat(101) })).rejects.toThrow('actor');
  expect(adapter.prepare).not.toHaveBeenCalled();
});
test('the journal keeps what completion has to record', async () => {
  const recording = { authorization: { version: 'v1', actorId: 'operator', authenticated: true } };
  await service.executeReclassification({ classificationId: 1, targetLibraryId: 20, correctedBy: 'operator', recording });
  expect(repository.reserve).toHaveBeenCalledWith('1', 20, 'operator', { ...operation.plan, recording }, null);
});
test.each([
  ['a refusal', moveBlocked('move_remote_missing', 'Not found there.'), 'move_remote_missing', 400],
  ['an unreachable Radarr/Sonarr', Object.assign(new Error('connect refused http://secret'), { code: 'ECONNREFUSED' }), 'move_not_started', 409],
  ['an unreadable folder', Object.assign(new Error('EACCES /secret'), { code: 'EACCES' }), 'move_not_started', 409],
])('%s before the reservation starts nothing and may be recorded without moving', async (_name, failure, code, status) => {
  adapter.prepare.mockRejectedValue(failure);
  const error = await execute().catch(caught => caught);
  expect(error).toMatchObject({ code, status, recordOnly: true });
  expect(`${error.message} ${JSON.stringify(logger.warn.mock.calls)}`).not.toContain('secret');
  expect(repository.reserve).not.toHaveBeenCalled();
  expect(repository.complete).not.toHaveBeenCalled();
});
test.each(['busy', 'other destination', 'changed before the reservation', 'blocked after the start'])('%s does not offer to record without moving', async kind => {
  if (kind === 'busy') database.withSessionAdvisoryLock.mockResolvedValue(false);
  if (kind === 'other destination') repository.find.mockResolvedValue({ ...operation, target_library_id: 30 });
  if (kind === 'changed before the reservation') repository.reserve.mockRejectedValue(titleChangedBeforeMove());
  if (kind === 'blocked after the start') adapter.reconcile.mockRejectedValue(moveBlocked('move_source_remains', 'Inspect both folders.'));
  const error = await execute().catch(caught => caught);
  expect(error.code).toMatch(/^move_/);
  expect(error.recordOnly).toBeUndefined();
});
test('a title that changed since the caller checked it is not moved', async () => {
  const call = expectedRevision => service.executeReclassification({ classificationId: 1, targetLibraryId: 20, expectedRevision });
  await expect(call('another revision')).rejects.toMatchObject({ code: 'move_classification_changed' });
  expect(adapter.prepare).not.toHaveBeenCalled();
  await expect(call(classificationMoveRevision(row))).resolves.toMatchObject({ success: true });
});
test('files that arrived before an unfinished move changed anything are planned again under the same reference', async () => {
  repository.find.mockResolvedValue({ ...operation, state: 'needs_attention' });
  repository.replace = jest.fn().mockResolvedValue(operation);
  adapter.reconcile.mockRejectedValueOnce(moveBlocked('move_files_arrived', 'Files arrived.'));
  await expect(execute()).resolves.toMatchObject({ success: true });
  expect(repository.replace).toHaveBeenCalledWith(expect.objectContaining({ id: 'operation-1' }), 'user', operation.plan, null);
  expect(repository.reserve).not.toHaveBeenCalled();
  expect(adapter.moveFiles).toHaveBeenCalledTimes(1);
});
test('recovery never plans a move again on its own', async () => {
  repository.replace = jest.fn();
  adapter.reconcile.mockRejectedValue(moveBlocked('move_files_arrived', 'Files arrived.'));
  await expect(service.recoverDue()).resolves.toEqual({ status: 'deferred' });
  expect(repository.defer).toHaveBeenCalledWith(operation, 'move_files_arrived', true);
  expect(repository.replace).not.toHaveBeenCalled();
  expect(adapter.prepare).not.toHaveBeenCalled();
});
test.each([[true, 'reclassified'], [false, 'verified']])('a repeated request recognises its own result: %s', async (same, status) => {
  row = { ...row, library_id: 20, status, metadata: { classification_details: { outcome_link: { type: 'corrected' } } } };
  const completedRevision = classificationMoveRevision({ ...row, status: 'reclassified' });
  repository.find.mockResolvedValue({ ...operation, state: 'completed', plan: { ...operation.plan, completedRevision } });
  if (same) await expect(execute()).resolves.toMatchObject({ success: true });
  else await expect(execute()).rejects.toThrow('already assigned');
  expect(adapter.prepare).not.toHaveBeenCalled();
});
test('scheduler registers bounded startup and non-overlapping periodic recovery', async () => {
  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
  registerReclassificationMoveSchedule(scheduler, service);
  expect(scheduler.schedule).toHaveBeenCalledWith('reclassification-move-recovery', '*/5 * * * *', expect.any(Function), null, { noOverlap: true });
  expect(scheduler.scheduleInitial).toHaveBeenCalledWith('reclassification-move-recovery', 120_000, expect.any(Function));
  await scheduler.schedule.mock.calls[0][2]();
  expect(repository.due).toHaveBeenCalledTimes(1);
});

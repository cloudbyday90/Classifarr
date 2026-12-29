/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { encodeSupervisorNotice } from '../../utils/supervisorNoticeProtocol.mjs';
import { STOP_NOTE_REASONS } from '../../utils/supervisorStopNote.mjs';
import { createSupervisorReports, receiveSupervisorNotices, startSupervisorReports } from '../../services/supervisorReports.mjs';

const HOUR = 3_600_000;
const stall = { kind: 'recovered', reason: 'database_probe_timeout', startedAt: Date.parse('2027-01-02T03:04:05Z'), durationMs: 7300 };
const MESSAGE = 'Classifarr could not check its database for a while and kept running';
function fixture({ note = null } = {}) {
  let time = 0, id = 0;
  const log = { warn: jest.fn(async () => `id-${++id}`), error: jest.fn(async () => 'id-e') };
  const recovery = { failed: jest.fn(), recovered: jest.fn(async () => {}) };
  const readNote = jest.fn(async () => note), removeNote = jest.fn(async () => {});
  return { log, recovery, readNote, removeNote, advance: ms => { time += ms; },
    reports: createSupervisorReports({ log, recovery, readNote, removeNote, now: () => time }) };
}

test('a finished stall becomes one warning with its time and duration, and then closes itself', async () => {
  const f = fixture();
  await f.reports.notice(stall);
  expect(f.log.warn).toHaveBeenCalledTimes(1);
  expect(f.log.warn.mock.calls[0][0]).toBe(MESSAGE);
  expect(f.log.warn.mock.calls[0][1]).toMatchObject({ since: '2027-01-02T03:04:05.000Z', durationSeconds: 7, stillGoingOn: false,
    cause: 'The storage of the data folder did not answer in time.' });
  // The hour between two looks must not leave this entry open.
  expect(f.recovery.failed.mock.invocationCallOrder[0]).toBeLessThan(f.recovery.recovered.mock.invocationCallOrder[0]);
  expect(f.recovery.recovered.mock.calls[0][1]).toEqual([expect.objectContaining({ level: 'WARN', message: MESSAGE,
    module: 'DatabaseSupervision', hold: 'when_frequent', elapsedMs: 0 })]);
});

test('at most one entry an hour, while every recovery still closes', async () => {
  const f = fixture();
  await f.reports.notice(stall);
  f.advance(HOUR - 1); await f.reports.notice({ ...stall, startedAt: stall.startedAt + HOUR - 1 });
  expect(f.log.warn).toHaveBeenCalledTimes(1);
  expect(f.recovery.recovered).toHaveBeenCalledTimes(2);
  f.advance(1); await f.reports.notice({ ...stall, startedAt: stall.startedAt + HOUR });
  expect(f.log.warn).toHaveBeenCalledTimes(2);
});

test('a stall that goes on is reported, stays open, and is not reported again when it ends', async () => {
  const f = fixture();
  await f.reports.notice({ ...stall, kind: 'ongoing', durationMs: 300_000 });
  expect(f.log.warn.mock.calls[0][1]).toMatchObject({ stillGoingOn: true, durationSeconds: 300 });
  expect(f.recovery.recovered).not.toHaveBeenCalled();
  await f.reports.notice({ ...stall, durationMs: 400_000 });
  expect(f.log.warn).toHaveBeenCalledTimes(1);
  expect(f.recovery.recovered).toHaveBeenCalledTimes(1);
});

test('the closing note says how long the stall took', async () => {
  const f = fixture();
  await f.reports.notice(stall);
  expect(f.recovery.recovered.mock.calls[0][1][0].note).toContain('after 7 seconds');
  await f.reports.notice({ ...stall, startedAt: stall.startedAt + 1, durationMs: 47 * 60_000 });
  expect(f.recovery.recovered.mock.calls[1][1][0].note).toContain('after 47 minutes');
});

test('an outage that starts within the hour is told as soon as the hour is over, and only once', async () => {
  const f = fixture();
  await f.reports.notice(stall);
  const outage = { ...stall, kind: 'ongoing', reason: 'database_probe_read_error', startedAt: stall.startedAt + 600_000 };
  f.advance(600_000);
  for (let minutes = 15; minutes <= 180; minutes += 5) {
    f.advance(300_000);
    await f.reports.notice({ ...outage, durationMs: (minutes - 10) * 60_000 });
  }
  expect(f.log.warn).toHaveBeenCalledTimes(2);
  expect(f.log.warn.mock.calls[1][1]).toMatchObject({ stillGoingOn: true, durationSeconds: 50 * 60 });
  await f.reports.notice({ ...outage, kind: 'recovered', durationMs: 170 * 60_000 });
  expect(f.log.warn).toHaveBeenCalledTimes(2);
  expect(f.recovery.recovered).toHaveBeenCalledTimes(2);
});

test('a working check closes what an earlier start or a failed close left open, and writes nothing', async () => {
  const f = fixture();
  await f.reports.notice({ kind: 'working', reason: 'database_confirmed', startedAt: stall.startedAt, durationMs: 0 });
  expect(f.log.warn).not.toHaveBeenCalled();
  expect(f.recovery.failed).not.toHaveBeenCalled();
  expect(f.recovery.recovered.mock.calls).toEqual([['DatabaseSupervision', [expect.objectContaining({ message: MESSAGE, hold: 'when_frequent' })]]]);
});

test('an entry that could not be saved during the stall is written when it is over', async () => {
  const f = fixture();
  f.log.warn.mockResolvedValueOnce(null);
  await f.reports.notice({ ...stall, kind: 'ongoing' });
  await f.reports.notice(stall);
  expect(f.log.warn).toHaveBeenCalledTimes(2);
});

test('notices are worked off in order, and a failure does not stop the next one', async () => {
  const f = fixture();
  let finish;
  f.log.warn.mockImplementationOnce(() => new Promise((_resolve, reject) => { finish = () => reject(new Error('private details')); }));
  const first = f.reports.notice({ ...stall, kind: 'ongoing' }), second = f.reports.notice(stall);
  await Promise.resolve(); await Promise.resolve();
  expect(f.log.warn).toHaveBeenCalledTimes(1);
  finish(); await first; await second;
  expect(f.log.warn).toHaveBeenCalledTimes(2);
  expect(f.recovery.recovered).toHaveBeenCalledTimes(1);
});

test.each([...STOP_NOTE_REASONS])('the last stop is told once in plain words: %s', async reason => {
  const f = fixture({ note: { reason, stoppedAt: '2027-01-02T03:04:05.000Z' } });
  await f.reports.lastStop();
  expect(f.log.error).toHaveBeenCalledTimes(1);
  expect(f.log.error.mock.calls[0][0]).toMatch(/^Classifarr stopped (?:because|during its start because) /);
  expect(f.log.error.mock.calls[0][0]).not.toMatch(/_/);
  expect(f.log.error.mock.calls[0][1]).toMatchObject({ stoppedAt: '2027-01-02T03:04:05.000Z' });
  expect(f.log.error.mock.calls[0][2]).toEqual({ persistStack: false });
  expect(f.removeNote).toHaveBeenCalledTimes(1);
});

test('the advice fits the reason', async () => {
  const advice = async reason => { const f = fixture({ note: { reason, stoppedAt: '2027-01-02T03:04:05.000Z' } });
    await f.reports.lastStop(); return f.log.error.mock.calls[0][1].advice; };
  expect(await advice('database_process_ended')).toMatch(/postgres\.log/);
  expect(await advice('database_lock_changed')).toMatch(/second container/);
  expect(await advice('application_exit')).not.toMatch(/storage/);
  expect(await advice('database_start_unconfirmed')).toMatch(/storage/);
});

test('a note that cannot be read stays for the next start', async () => {
  const f = fixture();
  f.readNote.mockRejectedValue(Object.assign(new Error('private details'), { code: 'EIO' }));
  await expect(f.reports.lastStop()).resolves.toBeUndefined();
  expect(f.log.error).not.toHaveBeenCalled();
  expect(f.removeNote).not.toHaveBeenCalled();
});

test('the note stays when its entry could not be saved, and an unusable note goes without an entry', async () => {
  const f = fixture({ note: { reason: 'application_exit', stoppedAt: '2027-01-02T03:04:05.000Z' } });
  f.log.error.mockResolvedValue(null);
  await f.reports.lastStop();
  expect(f.removeNote).not.toHaveBeenCalled();
  const none = fixture();
  await none.reports.lastStop();
  expect(none.log.error).not.toHaveBeenCalled();
  expect(none.removeNote).toHaveBeenCalledTimes(1);
});

const channel = () => Object.assign(new EventEmitter(), { destroy: jest.fn(), unref: jest.fn() });
test('frames are read whole, however they arrive', () => {
  const stream = channel(), seen = [];
  receiveSupervisorNotices(stream, notice => seen.push(notice));
  const bytes = Buffer.concat([encodeSupervisorNotice(stall), encodeSupervisorNotice({ ...stall, kind: 'ongoing' })]);
  for (const part of [bytes.subarray(0, 5), bytes.subarray(5, 20), bytes.subarray(20)]) stream.emit('data', part);
  expect(seen).toEqual([stall, { ...stall, kind: 'ongoing' }]);
  expect(stream.unref).toHaveBeenCalled();
  expect(stream.destroy).not.toHaveBeenCalled();
});

test('an unknown frame, an error or the end closes the channel and nothing else', () => {
  for (const act of [stream => stream.emit('data', Buffer.alloc(40, 250)), stream => stream.emit('error', new Error('x')), stream => stream.emit('end')]) {
    const stream = channel(), seen = jest.fn();
    receiveSupervisorNotices(stream, seen);
    act(stream);
    expect(stream.destroy).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
  }
});

test.each([[{}, 'linux', 0], [{ CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL: 'other' }, 'linux', 0],
  [{ CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL: 'stdio-v1' }, 'win32', 0], [{ CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL: 'stdio-v1' }, 'linux', 1]])(
  'environment %j on %s opens %i channels and looks for a note only then', async (environment, platform, count) => {
    const connect = jest.fn(channel), reports = { notice: jest.fn(), lastStop: jest.fn(async () => {}) };
    await startSupervisorReports({ environment, platform, connect, reports });
    expect(connect).toHaveBeenCalledTimes(count);
    expect(reports.lastStop).toHaveBeenCalledTimes(count);
  });

test('a channel that cannot be opened does not hide the last stop', async () => {
  const reports = { notice: jest.fn(), lastStop: jest.fn(async () => {}) };
  await startSupervisorReports({ environment: { CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL: 'stdio-v1' }, platform: 'linux', reports,
    connect: () => { throw new Error('bad descriptor'); } });
  expect(reports.lastStop).toHaveBeenCalledTimes(1);
});

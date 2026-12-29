/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { readProcessIdentity } from '../bootstrap/embeddedDatabaseProcessIdentity.mjs';

const line = ({ name = 'postgres', state = 'S', startedAt = '17249063' } = {}) =>
  `123 (${name}) ${state} 1 123 123 0 -1 4194560 5000 0 10 0 20 30 0 0 20 0 1 0 ${startedAt} 240000000 7000 18446744073709551615 1 1\n`;
const failing = code => () => { throw Object.assign(new Error('private'), { code }); };

test('reads only the fixed entry of the process and returns its start time', () => {
  const read = jest.fn(() => line());
  expect(readProcessIdentity(123, { read })).toEqual({ state: 'running', startedAt: '17249063' });
  expect(read.mock.calls).toEqual([['/proc/123/stat']]);
});

test.each(['postgres) Z 1 (x', 'a b c', '))) (('])('a process name such as %j cannot shift the fields', name => {
  expect(readProcessIdentity(123, { read: () => line({ name }) })).toEqual({ state: 'running', startedAt: '17249063' });
});

test('a process that waits for storage is running', () => {
  expect(readProcessIdentity(123, { read: () => line({ state: 'D' }) }).state).toBe('running');
});

test.each(['Z', 'X', 'x'])('state %s means that the process has ended', state => {
  expect(readProcessIdentity(123, { read: () => line({ state }) })).toEqual({ state: 'gone' });
});

test.each([['ENOENT', 'gone'], ['ESRCH', 'gone'], ['EMFILE', 'unknown'], ['ENFILE', 'unknown'], ['EACCES', 'unknown'], [undefined, 'unknown']])(
  'read error %s is %s', (code, state) => {
    expect(readProcessIdentity(123, { read: failing(code) })).toEqual({ state });
  });

test.each(['', 'nonsense', '123 (postgres) S 1 2 3', line({ startedAt: '-1' }), line({ startedAt: '' })])('unreadable content %j is no answer', text => {
  expect(readProcessIdentity(123, { read: () => text })).toEqual({ state: 'unknown' });
});

const onLinux = process.platform === 'linux' ? test : test.skip;
onLinux('the real entry of this process is running and keeps its start time', () => {
  const first = readProcessIdentity(process.pid);
  expect(first.state).toBe('running');
  expect(readProcessIdentity(process.pid)).toEqual(first);
});

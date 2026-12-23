/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readdirSync, readFileSync } from 'node:fs';
import { test, expect } from '@jest/globals';
import { DRILL_LOCAL_HOUR, drillTimeZone } from '../../../../scripts/lib/drillTimeZone.mjs';

const localTime = (instant, timeZone) => new Intl.DateTimeFormat('en-GB',
  { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);

test.each(Array.from({ length: 24 }, (_, hour) => hour))('a launch at %i:59 UTC starts at 07:59 local time', hour => {
  const instant = Date.UTC(2026, 11, 21, hour, 59, 31);
  expect(localTime(instant, drillTimeZone(instant))).toBe('07:59');
});

test.each([[23, 'Etc/GMT-8'], [0, 'Etc/GMT-7'], [7, 'Etc/UTC'], [19, 'Etc/GMT-12'], [18, 'Etc/GMT+11'], [8, 'Etc/GMT+1']])(
  'uses the inverted fixed-offset name for %i:00 UTC', (hour, expected) => {
    expect(drillTimeZone(Date.UTC(2026, 5, 1, hour))).toBe(expected);
  });

test.each([NaN, undefined, 'soon', Infinity])('rejects an unusable clock %s', now => {
  expect(() => drillTimeZone(now)).toThrow('invalid_drill_clock');
});

const matchesHour = (field, hour) => field.split(',').some(part => {
  const [range, step = '1'] = part.split('/');
  const [from, to = range === '*' ? '23' : from] = (range === '*' ? '0' : range).split('-');
  return hour >= Number(from) && hour <= Number(to) && (hour - Number(from)) % Number(step) === 0;
});

test('no hour-specific application schedule fires within four hours of a drill launch', () => {
  const directory = new URL('../../services/', import.meta.url);
  const schedules = readdirSync(directory).filter(name => name.endsWith('.mjs'))
    .flatMap(name => [...readFileSync(new URL(name, directory), 'utf8').matchAll(/'([\d*,/-]+) ([\d*,/-]+) \* \* [\d*,/-]+'/g)])
    .map(match => ({ expression: match[0], hour: match[2] })).filter(row => row.hour !== '*');
  // Keep the scan honest: these are the schedules the drill must avoid.
  expect(schedules.map(row => row.expression)).toEqual(expect.arrayContaining(["'0 */6 * * *'", "'0 3 * * *'", "'0 4 * * *'"]));
  expect(schedules.some(row => matchesHour(row.hour, 12))).toBe(true);
  // The launch minute can already have passed 07:00, so hours 8 to 11 cover the four-hour window.
  const drillHours = [0, 1, 2, 3, 4].map(offset => DRILL_LOCAL_HOUR + offset);
  expect(schedules.filter(row => drillHours.some(hour => matchesHour(row.hour, hour)))).toEqual([]);
});

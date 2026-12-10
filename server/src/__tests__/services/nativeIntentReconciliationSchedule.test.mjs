/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import {
  NATIVE_INTENT_RECONCILIATION_CRON,
  NATIVE_INTENT_RECONCILIATION_SCHEDULE_INTERVAL_MS,
  NATIVE_INTENT_RECONCILIATION_SCHEDULE_OFFSET_MS,
  getNextNativeIntentReconciliationAttemptAt,
} from '../../services/nativeIntentReconciliationSchedule.mjs';

function cronMinutes(expression) {
  const [minuteField, ...rest] = expression.split(' ');
  expect(rest).toEqual(['*', '*', '*', '*']);
  return minuteField.split(',').map(value => Number.parseInt(value, 10));
}

describe('nativeIntentReconciliationSchedule', () => {
  test('runs every ten minutes offset from the shared five-minute boundary', () => {
    expect(NATIVE_INTENT_RECONCILIATION_CRON).toBe('3,13,23,33,43,53 * * * *');
    expect(NATIVE_INTENT_RECONCILIATION_SCHEDULE_INTERVAL_MS).toBe(10 * 60 * 1000);
    expect(NATIVE_INTENT_RECONCILIATION_SCHEDULE_OFFSET_MS).toBe(3 * 60 * 1000);
    expect(cronMinutes(NATIVE_INTENT_RECONCILIATION_CRON).every(minute => minute % 5 !== 0))
      .toBe(true);
  });

  test.each([
    ['just before minute 3', '2026-07-16T01:02:59.999Z', '2026-07-16T01:03:00.000Z'],
    ['exactly at minute 3', '2026-07-16T01:03:00.000Z', '2026-07-16T01:13:00.000Z'],
    ['just after minute 3', '2026-07-16T01:03:00.001Z', '2026-07-16T01:13:00.000Z'],
    ['on the old ten-minute boundary', '2026-07-16T01:00:00.000Z', '2026-07-16T01:03:00.000Z'],
    ['between scheduled minutes', '2026-07-16T01:47:12.345Z', '2026-07-16T01:53:00.000Z'],
    ['at the last minute of the hour', '2026-07-16T01:53:00.000Z', '2026-07-16T02:03:00.000Z'],
    ['across the hour', '2026-07-16T01:58:30.000Z', '2026-07-16T02:03:00.000Z'],
    ['across the day', '2026-07-16T23:59:59.999Z', '2026-07-17T00:03:00.000Z'],
  ])('returns the next attempt %s', (_label, now, expected) => {
    expect(getNextNativeIntentReconciliationAttemptAt(now)).toBe(expected);
    expect(getNextNativeIntentReconciliationAttemptAt(new Date(now))).toBe(expected);
  });

  test('agrees with the cron minutes for six consecutive instants', () => {
    const allowedMinutes = new Set(cronMinutes(NATIVE_INTENT_RECONCILIATION_CRON));
    const observedMinutes = new Set();
    let cursor = '2026-07-16T01:00:00.000Z';
    let previous = null;

    for (let index = 0; index < 6; index += 1) {
      const next = getNextNativeIntentReconciliationAttemptAt(cursor);
      const nextDate = new Date(next);
      expect(allowedMinutes.has(nextDate.getUTCMinutes())).toBe(true);
      expect(nextDate.getUTCSeconds()).toBe(0);
      expect(nextDate.getUTCMilliseconds()).toBe(0);
      if (previous) {
        expect(nextDate.getTime() - previous.getTime())
          .toBe(NATIVE_INTENT_RECONCILIATION_SCHEDULE_INTERVAL_MS);
      }
      observedMinutes.add(nextDate.getUTCMinutes());
      previous = nextDate;
      cursor = next;
    }

    expect([...observedMinutes].sort((left, right) => left - right))
      .toEqual([...allowedMinutes].sort((left, right) => left - right));
  });
});

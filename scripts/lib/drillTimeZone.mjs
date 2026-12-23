/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Local hour at launch. The next library sync is at 12:00 and daily maintenance starts at 03:00. */
export const DRILL_LOCAL_HOUR = 7;

/**
 * Fixed-offset zone in which a drill launched now starts between 07:00 and 07:59.
 * The real cron schedules stay in force; only their distance from the drill changes.
 * A sync that fires after the synthetic media server is killed would replace the
 * completed ingestion that the crash scenario must recover.
 */
export function drillTimeZone(now) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) throw new TypeError('invalid_drill_clock');
  const ahead = (DRILL_LOCAL_HOUR - date.getUTCHours() + 24) % 24;
  // Etc/GMT names invert the sign: Etc/GMT-7 is seven hours ahead of UTC.
  if (ahead === 0) return 'Etc/UTC';
  return ahead <= 12 ? `Etc/GMT-${ahead}` : `Etc/GMT+${24 - ahead}`;
}

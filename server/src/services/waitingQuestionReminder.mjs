/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Once a day, says how many titles wait for an answer and how long the oldest has waited: one notice in
// the app and, when Discord notifies about waiting titles, one Discord message. Never changes History.
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { needsAttentionStatusSql, waitingSinceSql } from './clarificationPendingQueries.mjs';
import { discordBotService } from './discordBot.mjs';

export const WAITING_REMINDER_TASK = 'waiting-question-reminder';
// Runs often so that the notice goes soon after the last answer, and a late start still reminds that day.
export const WAITING_REMINDER_CRON = '2,17,32,47 * * * *';
const REMINDER_HOUR = 9;

// The day each reminder was last handled. Dismissing a notice deletes its row, so the row cannot tell.
const NOTICE_DAY_KEY = 'waiting_reminder_notice_day';
const DISCORD_DAY_KEY = 'waiting_reminder_discord_day';

const logger = createLogger('WaitingQuestionReminder');

/** The calendar day and hour where Classifarr runs (TZ), not in UTC. */
function localClock(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export function waitingReminderText({ waiting, oldestDays }) {
  const age = oldestDays < 1 ? 'less than a day' : oldestDays === 1 ? '1 day' : `${oldestDays} days`;
  return waiting === 1
    ? `1 title is waiting for your answer. It has waited ${age}.`
    : `${waiting} titles are waiting for your answer. The oldest has waited ${age}.`;
}

/** Counts exactly what the Needs Attention list shows, with the age of its oldest entry in whole days. */
async function readWaiting(client, now) {
  const { rows: [row] } = await client.query(`SELECT COUNT(*)::int AS waiting,
      GREATEST(0, floor(extract(epoch FROM $1::timestamptz - MIN(title.waiting_since)) / 86400))::int AS oldest_days
    FROM (SELECT ${waitingSinceSql('ch')} AS waiting_since
      FROM classification_history ch WHERE ${needsAttentionStatusSql('ch')}) title`, [now]);
  return { waiting: row.waiting, oldestDays: row.oldest_days ?? 0 };
}

/** True for one caller a day, across restarts and processes. */
async function claimDay(client, key, day) {
  const { rows } = await client.query(`INSERT INTO app_settings (key, value) VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP
      WHERE app_settings.value IS DISTINCT FROM EXCLUDED.value
    RETURNING key`, [key, day]);
  return rows.length === 1;
}

const removeNotice = client => client.query(
  "DELETE FROM app_notifications WHERE data->>'reminder' = 'waiting_questions'");

/** Brings the one notice up to date; it is replaced, and unread again, only by the first run of a day. */
function updateNotice(database, { now, day, due }) {
  return database.withTransaction(async client => {
    const state = await readWaiting(client, now);
    const text = waitingReminderText(state);
    const firstToday = due && await claimDay(client, NOTICE_DAY_KEY, day);
    if (state.waiting === 0) {
      await removeNotice(client);
      // Nothing to remind of today. A title that arrives later has its own notification.
      if (firstToday) await claimDay(client, DISCORD_DAY_KEY, day);
    } else if (firstToday) {
      await removeNotice(client);
      await client.query(`INSERT INTO app_notifications (type, title, message, data, created_at)
        VALUES ('warning', 'Titles waiting for your answer', $1, $2::jsonb, NOW())`,
      [text, JSON.stringify({ notificationType: 'awaiting_decision', reminder: 'waiting_questions' })]);
    } else {
      // Keep the numbers right without marking the notice unread or bringing back a dismissed one.
      await client.query(`UPDATE app_notifications SET message = $1
        WHERE data->>'reminder' = 'waiting_questions' AND message <> $1`, [text]);
    }
    return { ...state, text, firstToday };
  });
}

export async function runWaitingReminder({
  database = db, discord = discordBotService, now = new Date(), timeZone = undefined,
} = {}) {
  const { day, hour } = localClock(now, timeZone);
  const due = hour >= REMINDER_HOUR;
  const { waiting, oldestDays, text, firstToday } = await updateNotice(database, { now, day, due });
  if (firstToday) logger.info('Daily reminder of waiting titles', { waiting, oldestDays });
  if (!due || waiting === 0) return;
  await discord.sendWaitingReminder({
    text,
    nonce: `waiting-${day}`,
    claim: () => claimDay(database, DISCORD_DAY_KEY, day),
  });
}

export function registerWaitingReminderSchedule(scheduler, { run = () => runWaitingReminder() } = {}) {
  scheduler.schedule(WAITING_REMINDER_TASK, WAITING_REMINDER_CRON, run, null, { quiet: true });
}

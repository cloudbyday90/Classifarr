/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import cron from 'node-cron';
import { MessagePayload } from 'discord.js';
import { createNamedMockModule } from '../helpers/mockFactory.mjs';

const query = jest.fn();
const warnRuntimeFailure = jest.fn();
jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', { query }));
jest.unstable_mockModule('../../services/discordConfigIntegrityService.mjs', () => ({
  discordConfigIntegrityService: { warnRuntimeFailure },
}));

const { runWaitingReminder, waitingReminderText, registerWaitingReminderSchedule, WAITING_REMINDER_CRON,
  WAITING_REMINDER_TASK } = await import('../../services/waitingQuestionReminder.mjs');
const { discordBotService } = await import('../../services/discordBot.mjs');

/** The four statements of the reminder against plain variables; PostgreSQL runs them in the integration test. */
function createDatabase(state = {}) {
  const database = { waiting: 2, oldestDays: 3, days: new Map(), notices: [], nextId: 1, statements: [], ...state };
  database.query = jest.fn(async (sql, params = []) => {
    database.statements.push(sql);
    if (sql.includes('FROM classification_history')) {
      return { rows: [{ waiting: database.waiting, oldest_days: database.waiting ? database.oldestDays : null }] };
    }
    if (sql.startsWith('INSERT INTO app_settings')) {
      const [key, day] = params;
      if (database.days.get(key) === day) return { rows: [] };
      database.days.set(key, day);
      return { rows: [{ key }] };
    }
    if (sql.startsWith('DELETE FROM app_notifications')) database.notices = [];
    else if (sql.startsWith('INSERT INTO app_notifications')) {
      database.notices.push({ id: database.nextId, message: params[0], data: JSON.parse(params[1]), isRead: false });
      database.nextId += 1;
    } else if (sql.startsWith('UPDATE app_notifications')) {
      database.notices.forEach(notice => { [notice.message] = params; });
    } else throw new Error('unexpected statement');
    return { rows: [] };
  });
  database.withTransaction = fn => fn(database);
  return database;
}

function createDiscord() {
  const sent = [];
  return { sent, sendWaitingReminder: jest.fn(async ({ text, nonce, claim }) => {
    if (await claim()) sent.push({ text, nonce });
  }) };
}

const at = instant => new Date(instant);
const run = (database, discord, instant, timeZone = 'UTC') =>
  runWaitingReminder({ database, discord, now: at(instant), timeZone });

describe('text', () => {
  test.each([
    [1, 0, '1 title is waiting for your answer. It has waited less than a day.'],
    [1, 1, '1 title is waiting for your answer. It has waited 1 day.'],
    [1, 12, '1 title is waiting for your answer. It has waited 12 days.'],
    [2, 0, '2 titles are waiting for your answer. The oldest has waited less than a day.'],
    [31, 1, '31 titles are waiting for your answer. The oldest has waited 1 day.'],
    [31, 40, '31 titles are waiting for your answer. The oldest has waited 40 days.'],
  ])('%i waiting, %i days', (waiting, oldestDays, text) => {
    expect(waitingReminderText({ waiting, oldestDays })).toBe(text);
  });
});

describe('once a day', () => {
  let database;
  let discord;
  beforeEach(() => { database = createDatabase(); discord = createDiscord(); });

  test('every further run of the day leaves one notice and one message', async () => {
    for (const time of ['09:02', '09:17', '14:32', '23:47']) await run(database, discord, `2026-12-25T${time}:00Z`);
    expect(database.notices).toEqual([{ id: 1, isRead: false,
      message: '2 titles are waiting for your answer. The oldest has waited 3 days.',
      data: { notificationType: 'awaiting_decision', reminder: 'waiting_questions' } }]);
    expect(discord.sent).toEqual([{ nonce: 'waiting-2026-12-25', text: database.notices[0].message }]);

    await run(database, discord, '2026-12-26T09:02:00Z');
    expect(database.notices).toEqual([expect.objectContaining({ id: 2 })]);
    expect(discord.sent).toHaveLength(2);
  });

  test('nothing is announced before nine, and a start later in the day still reminds', async () => {
    await run(database, discord, '2026-12-25T00:02:00Z');
    await run(database, discord, '2026-12-25T08:59:59Z');
    expect(database.notices).toEqual([]);
    expect(discord.sent).toEqual([]);
    await run(database, discord, '2026-12-25T21:17:00Z');
    expect(database.notices).toHaveLength(1);
    expect(discord.sent).toHaveLength(1);
  });

  test('a notice that was read stays read and a dismissed one stays away until the next day', async () => {
    await run(database, discord, '2026-12-25T09:02:00Z');
    database.notices[0].isRead = true;
    database.waiting = 1;
    await run(database, discord, '2026-12-25T09:17:00Z');
    expect(database.notices).toEqual([expect.objectContaining({ id: 1, isRead: true,
      message: '1 title is waiting for your answer. It has waited 3 days.' })]);

    database.notices = [];
    await run(database, discord, '2026-12-25T12:02:00Z');
    expect(database.notices).toEqual([]);
    expect(discord.sent).toHaveLength(1);
    await run(database, discord, '2026-12-26T09:02:00Z');
    expect(database.notices).toEqual([expect.objectContaining({ isRead: false })]);
  });

  test('the notice goes at any hour once nothing waits', async () => {
    await run(database, discord, '2026-12-25T09:02:00Z');
    database.waiting = 0;
    await run(database, discord, '2026-12-26T01:17:00Z');
    expect(database.notices).toEqual([]);
    expect(discord.sent).toHaveLength(1);
  });

  test('a title that arrives after a morning without questions is not announced twice that day', async () => {
    database.waiting = 0;
    await run(database, discord, '2026-12-25T09:02:00Z');
    Object.assign(database, { waiting: 1, oldestDays: 0 });
    await run(database, discord, '2026-12-25T14:02:00Z');
    expect(database.notices).toEqual([]);
    expect(discord.sent).toEqual([]);
    await run(database, discord, '2026-12-26T09:02:00Z');
    expect(database.notices).toHaveLength(1);
    expect(discord.sent).toHaveLength(1);
  });

  test.each([
    // UTC is already on the 26th while it is still the evening of the 25th, and the other way round.
    ['America/New_York', '2026-12-25T14:02:00Z', '2026-12-26T02:32:00Z', '2026-12-26T14:02:00Z', '2026-12-25'],
    ['Pacific/Auckland', '2026-12-24T20:02:00Z', '2026-12-25T10:32:00Z', '2026-12-25T20:02:00Z', '2026-12-25'],
  ])('the day is the one of %s, not of UTC', async (timeZone, nine, sameDay, nextNine, day) => {
    await run(database, discord, new Date(at(nine).getTime() - 180_000).toISOString(), timeZone);
    expect(discord.sent).toEqual([]);
    await run(database, discord, nine, timeZone);
    await run(database, discord, sameDay, timeZone);
    expect(discord.sent.map(({ nonce }) => nonce)).toEqual([`waiting-${day}`]);
    await run(database, discord, nextNine, timeZone);
    expect(discord.sent).toHaveLength(2);
  });

  test('writes only its own notice and its own days, and only reads History', async () => {
    await run(database, discord, '2026-12-25T09:02:00Z');
    await run(database, discord, '2026-12-25T09:17:00Z');
    const writes = database.statements.filter(sql => /\b(?:INSERT|UPDATE|DELETE)\b/.test(sql));
    expect(writes).not.toHaveLength(0);
    for (const sql of writes) expect(sql).toMatch(/^(?:INSERT INTO|UPDATE|DELETE FROM) app_(?:notifications|settings)\b/);
  });
});

test('is scheduled through the shared scheduler, quietly, with a valid schedule', () => {
  const scheduler = { schedule: jest.fn() };
  const reminder = jest.fn();
  registerWaitingReminderSchedule(scheduler, { run: reminder });
  expect(scheduler.schedule).toHaveBeenCalledWith(WAITING_REMINDER_TASK, WAITING_REMINDER_CRON,
    reminder, null, { quiet: true });
  expect(cron.validate(WAITING_REMINDER_CRON)).toBe(true);
});

describe('Discord message', () => {
  const request = claim => ({ text: '2 titles are waiting for your answer.', nonce: 'waiting-2026-12-25', claim });
  let channel;
  let claim;
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [{ enabled: true, notify_on_pending_items: true }] });
    warnRuntimeFailure.mockReset();
    claim = jest.fn().mockResolvedValue(true);
    channel = { send: jest.fn().mockResolvedValue({ id: '1' }) };
    Object.assign(discordBotService, { isInitialized: true, channelId: 'channel',
      client: { channels: { fetch: jest.fn().mockResolvedValue(channel) } } });
  });

  test('sends one plain message that mentions nobody', async () => {
    await expect(discordBotService.sendWaitingReminder(request(claim))).resolves.toEqual({ sent: true });
    expect(channel.send).toHaveBeenCalledTimes(1);
    const [payload] = channel.send.mock.calls[0];
    // The SDK itself accepts the payload, including the length of the nonce.
    const target = { client: { options: {} } };
    expect(MessagePayload.create(target, payload).resolveBody().body).toMatchObject({
      content: '2 titles are waiting for your answer.', allowed_mentions: { parse: [] },
      nonce: 'waiting-2026-12-25', enforce_nonce: true,
    });
    expect(payload.nonce.length).toBeLessThanOrEqual(25);
  });

  test.each([
    ['Discord is not configured', []],
    ['waiting titles are not notified', [{ enabled: true, notify_on_pending_items: false }]],
  ])('sends nothing and leaves the day open when %s', async (_name, rows) => {
    query.mockResolvedValue({ rows });
    await expect(discordBotService.sendWaitingReminder(request(claim))).resolves.toMatchObject({ reason: 'disabled' });
    expect(query.mock.calls[0][0]).toContain('AND enabled = true');
    expect(claim).not.toHaveBeenCalled();
    expect(channel.send).not.toHaveBeenCalled();
  });

  test('leaves the day open while the bot is not connected', async () => {
    discordBotService.isInitialized = false;
    await expect(discordBotService.sendWaitingReminder(request(claim))).resolves.toMatchObject({ reason: 'not_initialized' });
    expect(claim).not.toHaveBeenCalled();
    expect(warnRuntimeFailure).not.toHaveBeenCalled();
  });

  test('takes the day before contacting Discord', async () => {
    claim.mockResolvedValue(false);
    await expect(discordBotService.sendWaitingReminder(request(claim))).resolves.toMatchObject({ reason: 'already_handled' });
    expect(discordBotService.client.channels.fetch).not.toHaveBeenCalled();
    // A claim that cannot be saved must not be followed by a message.
    claim.mockRejectedValue(new Error('database unavailable'));
    await expect(discordBotService.sendWaitingReminder(request(claim))).rejects.toThrow('database unavailable');
    expect(channel.send).not.toHaveBeenCalled();
  });

  test.each([
    ['the send is refused', () => channel.send.mockRejectedValue(new Error('Missing Permissions'))],
    ['the channel is gone', () => discordBotService.client.channels.fetch.mockResolvedValue(null)],
    ['the channel cannot be read', () => discordBotService.client.channels.fetch.mockRejectedValue(new Error('Unknown Channel'))],
  ])('reports one warning and does not try again when %s', async (_name, arrange) => {
    arrange();
    await expect(discordBotService.sendWaitingReminder(request(claim))).resolves.toEqual({ sent: false, reason: 'send_failed' });
    expect(claim).toHaveBeenCalledTimes(1);
    expect(channel.send.mock.calls.length).toBeLessThanOrEqual(1);
    expect(warnRuntimeFailure).toHaveBeenCalledWith(expect.objectContaining({ category: 'waiting_reminder_send_failed' }));
  });
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp, getPool } from './setup.mjs';

const { runWaitingReminder } = await import('../../services/waitingQuestionReminder.mjs');
const { discordBotService } = await import('../../services/discordBot.mjs');
const { createNotificationsRouter } = await import('../../routes/notificationsRouteShared.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');

const database = createIntegrationDatabaseModuleMock();
const pass = (_req, _res, next) => next();
const app = createIntegrationTestApp({ basePath: '/api/notifications',
  router: createNotificationsRouter({ express, db: database, authenticateTokenOrApiKey: pass, requireReadWrite: pass }) });

const HOUR_MS = 3_600_000;
const NINE = new Date('2026-12-25T09:02:00Z');
const later = (hours, from = NINE) => new Date(from.getTime() + hours * HOUR_MS);
const run = (now, options = {}) => runWaitingReminder({ database, now, timeZone: 'UTC', ...options });
let send;

async function addTitle({ status = 'awaiting_decision', waitedHours = 1, client = getPool() } = {}) {
  const { rows: [{ id }] } = await client.query(`INSERT INTO classification_history
      (title, media_type, status, clarification_status, created_at)
    VALUES ('Synthetic title', 'movie', $1, 'pending', $2::timestamptz AT TIME ZONE current_setting('TimeZone'))
    RETURNING id`, [status, later(-waitedHours)]);
  return id;
}

const readNotices = async () => (await getPool().query(`SELECT id, type, message, is_read FROM app_notifications
  WHERE data->>'reminder' = 'waiting_questions' ORDER BY id`)).rows;
const setStatus = (id, status) => getPool().query('UPDATE classification_history SET status = $2 WHERE id = $1', [id, status]);
const connectDiscord = () => Object.assign(discordBotService, { isInitialized: true, channelId: '222222222222222222',
  client: { channels: { fetch: async () => ({ send }) } } });

beforeEach(async () => {
  for (const table of ['app_notifications', 'classification_history', 'notification_config']) {
    await getPool().query(`DELETE FROM ${table}`);
  }
  await getPool().query("DELETE FROM app_settings WHERE key LIKE 'waiting_reminder_%'");
  await getPool().query(`INSERT INTO notification_config (type, enabled, bot_token, channel_id)
    VALUES ('discord', true, 'synthetic-token', '222222222222222222')`);
  send = jest.fn().mockResolvedValue({ id: '333333333333333333' });
  connectDiscord();
});

test('counts what the Needs Attention list shows, and changes nothing about the titles', async () => {
  await addTitle({ waitedHours: 24 * 4 + 23 });
  await addTitle({ waitedHours: 2 });
  await addTitle({ status: 'pending_retry', waitedHours: 24 * 5 + 1 });
  for (const status of ['routed', 'verified', 'reclassified', 'failed']) await addTitle({ status, waitedHours: 24 * 90 });
  const snapshot = async () => (await getPool().query(`SELECT (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id)
    FROM classification_history h) AS history, (SELECT count(*)::int FROM task_queue) AS tasks`)).rows[0];
  const before = await snapshot();

  await run(NINE);

  const list = await clarificationService.getPendingClassifications();
  const oldest = Math.min(...list.map(row => row.waiting_since.getTime()));
  const text = `${list.length} titles are waiting for your answer. The oldest has waited ${Math.floor((NINE - oldest) / (24 * HOUR_MS))} days.`;
  expect(list).toHaveLength(3);
  expect(oldest).toBe(later(-(24 * 5 + 1)).getTime());
  expect(await readNotices()).toEqual([{ id: expect.any(Number), type: 'warning', message: text, is_read: false }]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: text, nonce: 'waiting-2026-12-25' }));
  expect(await snapshot()).toEqual(before);

  const { body: { data: [notice] } } = await request(app).get('/api/notifications');
  expect(notice).toMatchObject({ type: 'awaiting_decision', message: text, targetPath: '/',
    targetAnchor: 'needs-attention', dismissible: true });
});

test('runs at the same moment give one notice and one message', async () => {
  await addTitle();
  await Promise.all(Array.from({ length: 6 }, () => run(NINE)));
  expect(await readNotices()).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});

test('the notice follows the answers of the day, goes with the last one and comes back the next day', async () => {
  const ids = [await addTitle({ waitedHours: 30 }), await addTitle()];
  await run(NINE);
  const [first] = await readNotices();
  await request(app).post(`/api/notifications/${first.id}/read`).expect(200);

  await setStatus(ids[0], 'routed');
  await run(later(1));
  expect(await readNotices()).toEqual([{ ...first, is_read: true,
    message: '1 title is waiting for your answer. It has waited less than a day.' }]);

  await run(later(24));
  const [second, ...rest] = await readNotices();
  expect(rest).toEqual([]);
  expect(second).toMatchObject({ is_read: false, message: '1 title is waiting for your answer. It has waited 1 day.' });
  expect(second.id).not.toBe(first.id);
  expect(send).toHaveBeenCalledTimes(2);

  await setStatus(ids[1], 'routed');
  await run(later(25));
  expect(await readNotices()).toEqual([]);
  expect(send).toHaveBeenCalledTimes(2);
});

test.each(['dismiss', 'clear-all'])('a notice removed with %s stays away that day, with no second message', async action => {
  await addTitle();
  await run(NINE);
  const [{ id }] = await readNotices();
  await request(app).post(action === 'dismiss' ? `/api/notifications/${id}/dismiss` : '/api/notifications/clear-all').expect(200);
  await run(later(1));
  await run(later(14));
  expect(await readNotices()).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
  await run(later(24));
  expect(await readNotices()).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(2);
});

test('a failed send is not repeated that day and never costs the notice', async () => {
  await addTitle();
  send.mockRejectedValue(new Error('synthetic refusal'));
  for (const hours of [0, 1, 2, 14]) await run(later(hours));
  expect(send).toHaveBeenCalledTimes(1);
  expect(await readNotices()).toHaveLength(1);
  await run(later(24));
  expect(send).toHaveBeenCalledTimes(2);
});

test('sends nothing while Discord is off, and once the bot is connected later that day sends one message', async () => {
  await addTitle();
  const update = set => getPool().query(`UPDATE notification_config SET ${set}`);
  await update('enabled = false');
  await run(NINE);
  await update('enabled = true, notify_on_pending_items = false');
  await run(later(1));
  await update('notify_on_pending_items = true');
  Object.assign(discordBotService, { isInitialized: false, client: null });
  await run(later(2));
  expect(send).not.toHaveBeenCalled();
  expect(await readNotices()).toHaveLength(1);

  connectDiscord();
  await run(later(3));
  await run(later(4));
  expect(send).toHaveBeenCalledTimes(1);
});

test('a failed save announces nothing and leaves the day to the next run', async () => {
  await addTitle();
  const failing = { ...database, withTransaction: fn => database.withTransaction(async client => {
    await fn(client);
    throw new Error('synthetic commit failure');
  }) };
  await expect(run(NINE, { database: failing })).rejects.toThrow('synthetic commit failure');
  expect(await readNotices()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  await run(later(1));
  expect(await readNotices()).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(['UTC', 'Pacific/Auckland', 'America/New_York'])('the age is right when the database session runs in %s', async zone => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
    await addTitle({ client, waitedHours: 24 * 3 + 1 });
    const inZone = { query: (...args) => client.query(...args), withTransaction: fn => fn(client) };
    await run(NINE, { database: inZone });
    const { rows } = await client.query("SELECT message FROM app_notifications WHERE data->>'reminder' IS NOT NULL");
    expect(rows).toEqual([{ message: '1 title is waiting for your answer. It has waited 3 days.' }]);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

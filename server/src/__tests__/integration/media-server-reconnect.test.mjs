/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import express from 'express';
import request from 'supertest';
import { afterEach, expect, test } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';
import { createEmbyAuthRouter } from '../../routes/embyAuthRouteShared.mjs';
import { createJellyfinAuthRouter } from '../../routes/jellyfinAuthRouteShared.mjs';

const db = createIntegrationDatabaseModuleMock();
const authenticateToken = (_req, _res, next) => next();
const apps = {
  emby: createIntegrationTestApp({ basePath: '/api/emby', router: createEmbyAuthRouter({ express, embyAuth: {}, db, authenticateToken }) }),
  jellyfin: createIntegrationTestApp({ basePath: '/api/jellyfin', router: createJellyfinAuthRouter({ express, jellyfinAuth: {}, db, authenticateToken }) }),
};
const connect = (type, token, serverUrl = 'http://media.example:8096') => request(apps[type]).post(`/api/${type}/save`)
  .send({ serverUrl, token, serverName: `Invented ${token}` });

afterEach(async () => {
  await db.query('DELETE FROM libraries');
  await db.query('DELETE FROM media_server');
});

test.each(['emby', 'jellyfin'])('connecting to the same %s server again replaces its key and keeps its libraries', async type => {
  const first = await connect(type, 'old-key');
  expect(first.status).toBe(200);
  const { id } = first.body.server;
  await db.query("INSERT INTO libraries (media_server_id, external_id, name, media_type) VALUES ($1, 'films', 'Invented films', 'movie')", [id]);

  const second = await connect(type, 'new-key');

  expect(second.status).toBe(200);
  expect(second.body.server).toMatchObject({ id, name: 'Invented new-key', is_active: true });
  expect(JSON.stringify(second.body)).not.toContain('"new-key"');
  expect((await db.query('SELECT id, api_key, is_active FROM media_server')).rows).toEqual([{ id, api_key: 'new-key', is_active: true }]);
  expect((await db.query('SELECT media_server_id FROM libraries')).rows).toEqual([{ media_server_id: id }]);
});

test.each(['emby', 'jellyfin'])('connecting to another %s server makes that one the active server', async type => {
  await connect(type, 'first');
  expect((await connect(type, 'second', 'http://other.example:8096')).status).toBe(200);
  expect((await db.query('SELECT api_key, is_active FROM media_server ORDER BY id')).rows)
    .toEqual([{ api_key: 'first', is_active: false }, { api_key: 'second', is_active: true }]);
});

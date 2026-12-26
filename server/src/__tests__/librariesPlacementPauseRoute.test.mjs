/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { registerPlacementPauseRoutes } from '../routes/librariesRoutePlacementPause.mjs';

function createClient(pauses, user = { id: 1, role: 'admin', type: 'access' }) {
  const db = { withTransaction: jest.fn(), query: jest.fn(async (sql, values) => (values
    ? { rows: pauses[values[0]] ? [pauses[values[0]]] : [] }
    : { rows: [{ id: 2, name: 'Invented A', media_type: 'movie' }, { id: 3, name: 'Invented B', media_type: 'movie' },
      { id: 4, name: 'Invented C', media_type: 'tv' }, { id: 5, name: 'Invented D', media_type: 'tv' }] })) };
  const app = express(), router = express.Router();
  app.use((req, _res, next) => { req.user = user; if (!user) req.apiKey = { id: 1 }; next(); });
  registerPlacementPauseRoutes(router, { db });
  router.get('/:id', (_req, res) => res.status(418).end());
  app.use('/api/libraries', router);
  app.use(errorHandler);
  return { client: request(app), db };
}

test('lists the libraries that had automatic placements, for anyone who may read libraries', async () => {
  const resumedAt = new Date('2026-01-01T00:00:00Z');
  const pauses = { 2: { corrected: 3, placements: 20, resumed_at: null }, 3: { corrected: 0, placements: 0, resumed_at: null },
    4: { corrected: 0, placements: 0, resumed_at: resumedAt } };
  for (const user of [undefined, null, { id: 2, role: 'user', type: 'access' }]) {
    const { client } = createClient(pauses, user);
    const { body, headers } = await client.get('/api/libraries/placement-pauses').expect(200);
    expect(headers['cache-control']).toBe('no-store');
    expect(body).toEqual({ version: 'placement_pauses.v1', limit: { corrected: 2, of: 20 }, libraries: [
      { library_id: 2, library_name: 'Invented A', media_type: 'movie', paused: true, corrected: 3, placements: 20, resumed_at: null },
      { library_id: 4, library_name: 'Invented C', media_type: 'tv', paused: false, corrected: 0, placements: 0, resumed_at: resumedAt.toISOString() }] });
  }
});

test.each(['0', '01', '1.5', 'shelf', '2147483648'])('refuses the library ID %s before anything is read', async (id) => {
  const { client, db } = createClient({});
  await client.post(`/api/libraries/${id}/placement-pause/resume`).expect(400);
  expect(db.withTransaction).not.toHaveBeenCalled();
  expect(db.query).not.toHaveBeenCalled();
});

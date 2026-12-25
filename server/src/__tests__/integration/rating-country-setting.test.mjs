/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { createMetadataProviderSettingsHandlers } = await import('../../routes/helpers/metadataProviderSettingsHandlers.mjs');
const { tmdbService } = await import('../../services/tmdb.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const handlers = createMetadataProviderSettingsHandlers({ db });
const app = express();
app.use(express.json());
app.get('/tmdb', handlers.getTmdbConfig);
app.put('/tmdb', handlers.updateTmdbConfig);
app.use(errorHandler);
const http = request(app);

const storedCountry = async () =>
  (await db.query("SELECT value FROM settings WHERE key = 'rating_country'")).rows.map(({ value }) => value);

beforeEach(async () => {
  await db.query("DELETE FROM settings WHERE key = 'rating_country'");
  await db.query('TRUNCATE inventory_credential_wakeups, tmdb_config RESTART IDENTITY');
});

describe('the country age ratings are read from', () => {
  test('is the United States until one is chosen, and needs no stored row', async () => {
    const { body } = await http.get('/tmdb').expect(200);

    expect(body.rating_country).toBe('US');
    expect(body.rating_countries).toEqual(expect.arrayContaining(['US', 'DE', 'JP']));
    expect(await storedCountry()).toEqual([]);
    expect(await tmdbService.getRatingCountry()).toBe('US');
  });

  test('is saved with the TMDB settings, can be changed, and is used for the next request', async () => {
    await http.put('/tmdb').send({ api_key: 'invented-key', rating_country: 'DE' }).expect(200);
    expect(await tmdbService.getRatingCountry()).toBe('DE');

    const { body } = await http.put('/tmdb').send({ rating_country: 'JP' }).expect(200);
    expect(body.rating_country).toBe('JP');
    expect(await storedCountry()).toEqual(['JP']);

    await http.put('/tmdb').send({ language: 'fr-FR' }).expect(200);
    expect(await storedCountry()).toEqual(['JP']);
  });

  test('is not changed by a refused value, and nothing else in that request is saved', async () => {
    await http.put('/tmdb').send({ api_key: 'invented-key', rating_country: 'DE' }).expect(200);
    await http.put('/tmdb').send({ language: 'fr-FR', rating_country: 'Atlantis' }).expect(400);

    expect(await storedCountry()).toEqual(['DE']);
    expect((await http.get('/tmdb').expect(200)).body.language).not.toBe('fr-FR');
  });
});

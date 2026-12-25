/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import express from 'express';
import request from 'supertest';

import { errorHandler } from '../middleware/errorHandler.mjs';
import { registerPolicyGenreCheckRoutes } from '../routes/policiesRouteGenreChecks.mjs';

function createApp() {
  const app = express();
  const router = express.Router();
  app.use(express.json());
  registerPolicyGenreCheckRoutes(router);
  app.use('/api/policies', router);
  app.use(errorHandler);
  return app;
}

const check = body => request(createApp()).post('/api/policies/genre-checks').send(body);

describe('policy genre checks route', () => {
  test('says which genre names a kind of title can be checked against', async () => {
    const response = await check({
      media_type: 'tv',
      genres: ['Comédie', 'Horror', 'Fantasy', 'Cosy evenings'],
    }).expect(200);

    expect(response.body).toEqual({
      mediaType: 'tv',
      checks: [
        { genre: 'Comédie', statusId: 'checkable', widerGenre: null },
        { genre: 'Horror', statusId: 'not_available_for_media_type', widerGenre: null },
        { genre: 'Fantasy', statusId: 'wider_genre_only', widerGenre: 'Sci-Fi & Fantasy' },
        { genre: 'Cosy evenings', statusId: 'not_recognized', widerGenre: null },
      ],
    });
  });

  test('answers for the media type that was asked about', async () => {
    const response = await check({ media_type: 'movie', genres: ['Horror', 'Kids'] }).expect(200);

    expect(response.body.checks.map(({ statusId }) => statusId))
      .toEqual(['checkable', 'not_available_for_media_type']);
  });

  test.each([
    ['no body', undefined],
    ['an unsupported media type', { media_type: 'music', genres: ['Comedy'] }],
    ['no genre list', { media_type: 'tv' }],
    ['an empty genre list', { media_type: 'tv', genres: [] }],
    ['too many genres', { media_type: 'tv', genres: Array.from({ length: 101 }, (_, index) => `Genre ${index}`) }],
    ['a blank genre', { media_type: 'tv', genres: [' '] }],
    ['a genre that is not text', { media_type: 'tv', genres: [{ name: 'Comedy' }] }],
    ['an overlong genre', { media_type: 'tv', genres: ['x'.repeat(121)] }],
  ])('rejects %s', async (_label, body) => {
    await check(body).expect(400);
  });
});

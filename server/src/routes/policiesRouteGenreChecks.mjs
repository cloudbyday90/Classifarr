/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { asyncHandler } from '../utils/asyncHandler.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { sendData } from '../utils/responseHelpers.mjs';
import { describeGenreCheck } from '../utils/tmdbGenres.mjs';

const MEDIA_TYPES = new Set(['movie', 'tv']);
const MAX_GENRES = 100;
const MAX_GENRE_LENGTH = 120;

function isGenreName(value) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_GENRE_LENGTH;
}

function requireGenreCheckRequest(body) {
  const { media_type: mediaType, genres } = body ?? {};
  if (!MEDIA_TYPES.has(mediaType)) {
    throw new ValidationError('media_type must be movie or tv');
  }
  if (!Array.isArray(genres) || genres.length === 0 || genres.length > MAX_GENRES || !genres.every(isGenreName)) {
    throw new ValidationError(`genres must list 1 to ${MAX_GENRES} genre names of at most ${MAX_GENRE_LENGTH} characters`);
  }
  return { mediaType, genres };
}

/** Lets the policy editor point out genre rules that no title of this kind can answer. */
export function registerPolicyGenreCheckRoutes(router) {
  router.post('/genre-checks', asyncHandler(async (req, res) => {
    const { mediaType, genres } = requireGenreCheckRequest(req.body);
    return sendData(res, { mediaType, checks: genres.map(genre => describeGenreCheck(genre, mediaType)) });
  }));
}

/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import * as db from '../config/database.mjs';
import { readMetadataProviderConfig } from './metadataProviderConfigStore.mjs';
import { createLogger } from '../utils/logger.mjs';
import { tmdbService } from './tmdb.mjs';
import { ClassificationMetadataFailure } from './classificationMetadataFailure.mjs';
import { mightBeAnime } from './classificationMetadataServiceShared.mjs';
import { captureOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import { noteFailedRatingLookup } from '../utils/ratingLookupFailures.mjs';
import { carryGenreIds, tmdbGenreIds } from '../utils/tmdbGenres.mjs';
import {
  buildWebSearchResult,
} from './classificationMetadataWebSearchShared.mjs';
import {
  buildAnimeRequest,
  buildContentAdvisoryRequest,
  buildImdbLookupRequest,
} from './webSearchEnrichmentRequests.mjs';
import { webSearchEnrichmentService as defaultWebSearchEnrichmentService } from './webSearchEnrichmentService.mjs';

const logger = createLogger('classificationMetadata');

async function enrichWithTMDBImpl(tmdbId, mediaType) {
  let detailsRequest = true;
  try {
    let details;
    if (mediaType === 'movie') {
      details = await tmdbService.getMovieDetails(tmdbId);
    } else {
      details = await tmdbService.getTVDetails(tmdbId);
    }

    detailsRequest = false;
    const { certification, country: certificationCountry, failed: ratingLookupFailed } = await tmdbService.getCertification(tmdbId, mediaType);
    const director_name = mediaType === 'movie'
      ? (details.credits?.crew?.find((crewMember) => crewMember.job === 'Director')?.name || null)
      : (details.created_by?.[0]?.name || null);

    const metadata = {
      tmdb_id: tmdbId,
      media_type: mediaType,
      title: details.title || details.name,
      original_title: details.original_title || details.original_name,
      year: details.release_date?.substring(0, 4) || details.first_air_date?.substring(0, 4),
      overview: details.overview,
      genres: details.genres?.map((genre) => genre.name) || [],
      ...carryGenreIds({ genre_ids: tmdbGenreIds(details) }),
      keywords: details.keywords?.keywords?.map((keyword) => keyword.name) || details.keywords?.results?.map((keyword) => keyword.name) || [],
      certification,
      ...(certificationCountry ? { certification_country: certificationCountry } : {}),
      rating: details.vote_average,
      popularity: details.popularity,
      original_language: details.original_language,
      poster_path: details.poster_path,
      backdrop_path: details.backdrop_path,
      belongs_to_collection: details.belongs_to_collection || null,
      ...captureOrganizationMetadata({ production_companies: details.production_companies ?? [] }),
      cast: Array.isArray(details.credits?.cast) ? details.credits.cast.slice(0, 10) : [],
      director_name,
    };
    return ratingLookupFailed ? noteFailedRatingLookup(metadata) : metadata;
  } catch (error) {
    throw new ClassificationMetadataFailure(error, detailsRequest, { tmdbId, mediaType });
  }
}

export async function enrichWithTMDB(...args) {
  return enrichWithTMDBImpl(...args);
}

export async function getTavilyConfig() {
  return readMetadataProviderConfig(db, 'tavily', { activeOnly: true });
}

async function searchEnrichment(webSearchEnrichmentService, request, stage) {
  try {
    const result = await webSearchEnrichmentService.search(request, {
      cacheMetadata: {
        classificationEnrichment: stage,
      },
    });
    return result.response;
  } catch (error) {
    logger.warn('Web search classification enrichment request failed', {
      stage,
      code: error.code || null,
      error: error.message,
    });
    return null;
  }
}

export async function enrichWithWebSearch(metadata, {
  webSearchEnrichmentService = defaultWebSearchEnrichmentService,
} = {}) {
  if (!await webSearchEnrichmentService.hasAvailableProvider()) {
    return null;
  }

  const imdbResults = await searchEnrichment(
    webSearchEnrichmentService,
    buildImdbLookupRequest(metadata),
    'imdb'
  );
  const advisoryResults = await searchEnrichment(
    webSearchEnrichmentService,
    buildContentAdvisoryRequest(metadata),
    'content_advisory'
  );

  if (!imdbResults && !advisoryResults && !mightBeAnime(metadata)) {
    return null;
  }

  if (mightBeAnime(metadata)) {
    const animeResults = await searchEnrichment(
      webSearchEnrichmentService,
      buildAnimeRequest(metadata),
      'anime'
    );
    if (!imdbResults && !advisoryResults && !animeResults) {
      return null;
    }
    return buildWebSearchResult({ imdbResults, advisoryResults, animeResults });
  }

  return buildWebSearchResult({ imdbResults, advisoryResults });
}

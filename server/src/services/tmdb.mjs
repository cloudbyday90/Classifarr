/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import { httpGet } from '../utils/httpClient.mjs';
import { ServiceUnavailableError } from '../utils/appError.mjs';
import * as db from '../config/database.mjs';
import { readMetadataProviderConfig } from './metadataProviderConfigStore.mjs';
import { DEFAULT_RATING_COUNTRY } from '../utils/ageRatings.mjs';
import { createLogger } from '../utils/logger.mjs';
import { rateLimiters } from '../utils/rateLimiter.mjs';
import { readRatingCountry } from './ratingCountrySetting.mjs';
import { wrapTmdbDetailsFailure } from './tmdbObservationFailure.mjs';
import { findTmdbIdentityByExternalId, getTmdbIdentityDetails, searchTmdbIdentityCandidates } from './tmdbIdentitySearch.mjs';
import { getTmdbIdentityAlternativeTitles } from './tmdbIdentityAlternativeTitles.mjs';
import { getTmdbIdentitySeasonDetails } from './tmdbEpisodeCatalog.mjs';
import {
    classifyHealthError,
    mapSearchResults,
    handleTmdbProviderFailure,
    selectTmdbCertification,
} from './tmdbHelpers.mjs';

const logger = createLogger('tmdb');

class TMDBService {
  constructor(deps = {}) {
    this.baseUrl = 'https://api.themoviedb.org/3';
    this.rateLimiters = deps.rateLimiters || rateLimiters;
  }

  async executeRateLimited(fn, options = {}) {
    return this.rateLimiters.tmdb.execute(fn, options);
  }

  async getApiKey() {
    const config = await readMetadataProviderConfig(db, 'tmdb', { activeOnly: true });
    return config ? config.api_key : process.env.TMDB_API_KEY;
  }

  async testConnection(apiKey = null) {
    try {
      const key = apiKey || await this.getApiKey();
      if (!key) {
        return { success: false, error: 'No API key provided' };
      }

      const response = await httpGet(`${this.baseUrl}/configuration`, {
        params: { api_key: key },
        timeout: 5000,
      });

      return {
        success: true,
        message: 'Connection successful',
        data: response.data
      };
    } catch (error) {
      return {
        success: false,
        error: error.response?.data?.status_message || error.message
      };
    }
  }

  async checkHealth(apiKey = null) {
    try {
      const key = apiKey || await this.getApiKey();
      if (!key) {
        return {
          healthy: false,
          ssl_error: false,
          api_reachable: false,
          message: 'TMDB API key not configured'
        };
      }

      const response = await httpGet(`${this.baseUrl}/configuration`, {
        params: { api_key: key },
        timeout: 10000,
      });

      if (response.status === 200) {
        return {
          healthy: true,
          ssl_error: false,
          api_reachable: true,
          message: 'TMDB API is healthy'
        };
      }

      return {
        healthy: false,
        ssl_error: false,
        api_reachable: true,
        message: 'Unexpected API response'
      };
    } catch (error) {
      return classifyHealthError(error);
    }
  }

  async findByExternalId(externalId, source) {
    try {
      const apiKey = await this.getApiKey();
      if (!apiKey) {
        return { movie_results: [], tv_results: [] };
      }

      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/find/${externalId}`, {
          params: {
            api_key: apiKey,
            external_source: source
          },
          timeout: 10000,
        })
      );

      return response.data;
    } catch (error) {
      handleTmdbProviderFailure(error, {
        category: 'external_id_lookup_failed',
        messageSuffix: 'find by external ID failed; returning empty result set',
        idMetadata: { source, externalId },
        dedupeFields: [source],
      });
      return { movie_results: [], tv_results: [] };
    }
  }

  async findIdentityByExternalId(externalId, source, options = {}) {
    return findTmdbIdentityByExternalId(externalId, source, {
      baseUrl: this.baseUrl, httpGet,
      getApiKey: () => this.getApiKey(),
      executeRateLimited: (fn, requestOptions) => this.executeRateLimited(fn, requestOptions),
    }, options);
  }

  async getMovieDetails(tmdbId) {
    try {
      const apiKey = await this.getApiKey();
      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/movie/${tmdbId}`, {
          params: {
            api_key: apiKey,
            append_to_response: 'keywords,releases,credits',
          },
          timeout: 10000,
        })
      );
      return response.data;
    } catch (error) {
      throw wrapTmdbDetailsFailure(error);
    }
  }

  async getTVDetails(tmdbId) {
    try {
      const apiKey = await this.getApiKey();
      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/tv/${tmdbId}`, {
          params: {
            api_key: apiKey,
            append_to_response: 'keywords,content_ratings,credits',
          },
          timeout: 10000,
        })
      );
      return response.data;
    } catch (error) {
      throw wrapTmdbDetailsFailure(error);
    }
  }

  async getExternalIds(tmdbId, mediaType) {
    try {
      const apiKey = await this.getApiKey();
      if (!apiKey) {
        return {};
      }

      const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/${endpoint}/${tmdbId}/external_ids`, {
          params: { api_key: apiKey },
          timeout: 10000,
        })
      );
      return response.data;
    } catch (error) {
      handleTmdbProviderFailure(error, {
        category: 'external_ids_fetch_failed',
        messageSuffix: 'external IDs fetch failed; returning empty identifier set',
        idMetadata: { tmdbId, mediaType },
        dedupeFields: [mediaType],
      });
      return {};
    }
  }

  async getKeywords(tmdbId, mediaType) {
    try {
      const apiKey = await this.getApiKey();
      const endpoint = mediaType === 'movie' ? 'movie' : 'tv';
      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/${endpoint}/${tmdbId}/keywords`, {
          params: { api_key: apiKey },
        })
      );
      return response.data;
    } catch (error) {
      throw new Error(`Failed to fetch keywords: ${error.message}`);
    }
  }

  /** An unreadable setting must not cost the title its rating. */
  async getRatingCountry() {
    try {
      return await readRatingCountry(db);
    } catch (error) {
      logger.warn('Rating country could not be read; using the default', { error: error.message });
      return DEFAULT_RATING_COUNTRY;
    }
  }

  /** The age rating and the country it belongs to. Without a rating: NR and no country; `failed` when TMDB did not answer. */
  async getCertification(tmdbId, mediaType) {
    try {
      const apiKey = await this.getApiKey();
      const preferredCountry = await this.getRatingCountry();
      if (mediaType === 'movie') {
        const response = await this.executeRateLimited(() =>
          httpGet(`${this.baseUrl}/movie/${tmdbId}/releases`, {
            params: { api_key: apiKey },
          })
        );
        return selectTmdbCertification(response.data.countries, 'certification', preferredCountry);
      } else {
        const response = await this.executeRateLimited(() =>
          httpGet(`${this.baseUrl}/tv/${tmdbId}/content_ratings`, {
            params: { api_key: apiKey },
          })
        );
        return selectTmdbCertification(response.data.results, 'rating', preferredCountry);
      }
    } catch (error) {
      handleTmdbProviderFailure(error, {
        category: 'certification_fetch_failed',
        messageSuffix: 'certification fetch failed; using NR fallback',
        idMetadata: { tmdbId, mediaType },
        dedupeFields: [mediaType],
      });
      return { certification: 'NR', country: null, failed: true };
    }
  }

  async searchIdentityCandidates(title, mediaType, year) {
    return searchTmdbIdentityCandidates(title, mediaType, year, {
      baseUrl: this.baseUrl, httpGet,
      getApiKey: () => this.getApiKey(),
      executeRateLimited: (fn) => this.executeRateLimited(fn),
    });
  }

  async getIdentitySeasonDetails(id, seasonNumber, options = {}) {
    return getTmdbIdentitySeasonDetails(id, seasonNumber, {
      baseUrl: this.baseUrl, httpGet,
      getApiKey: () => this.getApiKey(),
      executeRateLimited: (fn, requestOptions) => this.executeRateLimited(fn, requestOptions),
    }, options);
  }

  async getIdentityDetails(id, mediaType, options = {}) {
    return getTmdbIdentityDetails(id, mediaType, {
      baseUrl: this.baseUrl, httpGet,
      getApiKey: () => this.getApiKey(),
      executeRateLimited: (fn, requestOptions) => this.executeRateLimited(fn, requestOptions),
    }, options);
  }

  async getIdentityAlternativeTitles(id, mediaType, options = {}) {
    return getTmdbIdentityAlternativeTitles(id, mediaType, {
      baseUrl: this.baseUrl, httpGet,
      getApiKey: () => this.getApiKey(),
      executeRateLimited: (fn, requestOptions) => this.executeRateLimited(fn, requestOptions),
    }, options);
  }

  async search(query, mediaType = 'multi') {
    try {
      const apiKey = await this.getApiKey();
      if (!apiKey) {
        throw new ServiceUnavailableError('TMDB API key not configured');
      }

      const endpoint = mediaType === 'multi' ? 'search/multi'
        : mediaType === 'movie' ? 'search/movie'
          : 'search/tv';

      const response = await this.executeRateLimited(() =>
        httpGet(`${this.baseUrl}/${endpoint}`, {
          params: {
            api_key: apiKey,
            query: query,
            page: 1,
            include_adult: false,
          },
          timeout: 10000,
        })
      );

      return mapSearchResults(response.data.results, mediaType);
    } catch (error) {
      throw new Error(`TMDB search failed: ${error.message}`);
    }
  }
}

export const tmdbService = new TMDBService();

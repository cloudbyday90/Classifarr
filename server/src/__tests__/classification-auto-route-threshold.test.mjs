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

import { jest } from '@jest/globals';
import {
  createLoggerModuleMock,
  createNamedMockModule,
  createServiceStubs,
} from './helpers/mockFactory.mjs';

const mockDb = { query: jest.fn() };
const mockTmdb = createServiceStubs();
const mockOllama = createServiceStubs();
const mockRadarr = createServiceStubs();
const mockSonarr = createServiceStubs();
const mockDiscordBot = createServiceStubs(['sendConfidenceBasedNotification'], {
  isInitialized: false,
});
const mockClarificationService = createServiceStubs(['isRequireAllConfirmationsEnabled']);

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../services/tmdb.mjs', () => createNamedMockModule('tmdbService', mockTmdb));

jest.unstable_mockModule('../services/ollama.mjs', () => createNamedMockModule('ollamaService', mockOllama));

jest.unstable_mockModule('../services/radarr.mjs', () => createNamedMockModule('radarrService', mockRadarr));

jest.unstable_mockModule('../services/sonarr.mjs', () => createNamedMockModule('sonarrService', mockSonarr));

jest.unstable_mockModule('../services/discordBot.mjs', () => createNamedMockModule('discordBotService', mockDiscordBot));

jest.unstable_mockModule('../services/clarificationService.mjs', () => createNamedMockModule('clarificationService', mockClarificationService));

// The database here answers nothing, and a pause that cannot be read holds every title.
jest.unstable_mockModule('../services/automaticPlacementPause.mjs', () => ({ isPlacementPaused: jest.fn(async () => false) }));

jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

const { classificationService } = await import('../services/classification.mjs');
const clarificationService = mockClarificationService;

/** The threshold of the library's policy and the one in Settings, as they are saved when the title is decided on. */
const saveThresholds = (policy, settings) => mockDb.query.mockImplementation(async sql => (sql.includes('policy_auto_classify_threshold')
  ? { rows: [{ library_id: 1, auto_classify_threshold: policy, prompt_threshold: 60, setting_value: settings }] }
  : { rows: [] }));

describe('ClassificationService auto-routing thresholds', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    saveThresholds(85, '85');
    clarificationService.isRequireAllConfirmationsEnabled.mockReset();
    clarificationService.isRequireAllConfirmationsEnabled.mockResolvedValue(
      false,
    );
  });

  test('should auto-route when confidence meets policy auto_classify_threshold (not hardcoded 90)', async () => {
    const library = { id: 1, name: 'Movies', arr_type: 'radarr' };

    jest
      .spyOn(classificationService, 'runDecisionTree')
      .mockResolvedValue({
        library,
        confidence: 88,
        method: 'signal_calculation',
        policyResult: {
          ranked: [
            {
              library_id: 1,
              auto_classify_threshold: 85,
              prompt_threshold: 60,
            },
          ],
        },
      });

    jest.spyOn(classificationService, 'logClassification').mockResolvedValue(1);

    const routeSpy = jest
      .spyOn(classificationService, 'routeToArr')
      .mockResolvedValue();

    await classificationService.classify({
      media_type: 'movie',
      tmdb_id: 123,
      title: 'Test Movie',
      overview: 'x',
      genres: ['Drama'],
    });

    expect(routeSpy).toHaveBeenCalledTimes(1);
  });

  test('should auto-route via mapping resolver when legacy arr_type is absent', async () => {
    const library = { id: 1, name: 'Movies' };

    jest
      .spyOn(classificationService, 'runDecisionTree')
      .mockResolvedValue({
        library,
        confidence: 88,
        method: 'signal_calculation',
        policyResult: {
          ranked: [
            {
              library_id: 1,
              auto_classify_threshold: 85,
              prompt_threshold: 60,
            },
          ],
        },
      });

    jest.spyOn(classificationService, 'logClassification').mockResolvedValue(1);

    const routeSpy = jest
      .spyOn(classificationService, 'routeToArr')
      .mockResolvedValue({ attempted: true, routed: true });

    await classificationService.classify({
      media_type: 'movie',
      tmdb_id: 123,
      title: 'Mapped Movie',
      overview: 'x',
      genres: ['Drama'],
    });

    expect(routeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Mapped Movie' }),
      library
    );
  });

  test('should not auto-route when confidence is below policy auto_classify_threshold', async () => {
    const library = { id: 1, name: 'Movies', arr_type: 'radarr' };

    jest
      .spyOn(classificationService, 'runDecisionTree')
      .mockResolvedValue({
        library,
        confidence: 84,
        method: 'signal_calculation',
        policyResult: {
          ranked: [
            {
              library_id: 1,
              auto_classify_threshold: 85,
              prompt_threshold: 60,
            },
          ],
        },
      });

    jest.spyOn(classificationService, 'logClassification').mockResolvedValue(1);

    const routeSpy = jest
      .spyOn(classificationService, 'routeToArr')
      .mockResolvedValue();

    await classificationService.classify({
      media_type: 'movie',
      tmdb_id: 123,
      title: 'Test Movie',
      overview: 'x',
      genres: ['Drama'],
    });

    expect(routeSpy).not.toHaveBeenCalled();
  });

  test('should not auto-route when all classifications require confirmation', async () => {
    clarificationService.isRequireAllConfirmationsEnabled.mockResolvedValueOnce(true);
    const library = { id: 1, name: 'Movies' };

    jest
      .spyOn(classificationService, 'runDecisionTree')
      .mockResolvedValue({
        library,
        confidence: 95,
        method: 'signal_calculation',
        policyResult: {
          ranked: [
            {
              library_id: 1,
              auto_classify_threshold: 85,
              prompt_threshold: 60,
            },
          ],
        },
      });

    jest.spyOn(classificationService, 'logClassification').mockResolvedValue(1);

    const routeSpy = jest
      .spyOn(classificationService, 'routeToArr')
      .mockResolvedValue({ attempted: true, routed: true });

    await classificationService.classify({
      media_type: 'movie',
      tmdb_id: 123,
      title: 'Confirm First',
      overview: 'x',
      genres: ['Drama'],
    });

    expect(routeSpy).not.toHaveBeenCalled();
  });

  test('should normalize policy auto thresholds above 95 before auto-routing', async () => {
    saveThresholds(100, '85');
    const library = { id: 1, name: 'Movies', arr_type: 'radarr' };

    jest
      .spyOn(classificationService, 'runDecisionTree')
      .mockResolvedValue({
        library,
        confidence: 95,
        method: 'signal_calculation',
        policyResult: {
          ranked: [
            {
              library_id: 1,
              auto_classify_threshold: 100,
              prompt_threshold: 60,
            },
          ],
        },
      });

    jest.spyOn(classificationService, 'logClassification').mockResolvedValue(1);

    const routeSpy = jest
      .spyOn(classificationService, 'routeToArr')
      .mockResolvedValue();

    await classificationService.classify({
      media_type: 'movie',
      tmdb_id: 123,
      title: 'Threshold Clamp',
      overview: 'x',
      genres: ['Drama'],
    });

    expect(routeSpy).toHaveBeenCalledTimes(1);
  });

  describe('routeClassificationResult database persistence', () => {
    test('updates status and metadata when successfully routed', async () => {
      const metadata = { title: 'Test' };
      const result = {
        library: { id: 1 },
        confidence: 95,
        method: 'policy_auto',
        policyResult: {
          action: 'auto_classify',
          library: { library_id: 1 },
        },
      };

      jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });

      await classificationService.routeClassificationResult(42, metadata, result, false);

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE classification_history'),
        ['routed', null, 'routed', '42', 1, null]
      );
      expect(mockDb.query.mock.lastCall[0]).toContain("'{classification_details}'");
    });

    test('updates metadata with skip reason when skipped', async () => {
      const metadata = { title: 'Test' };
      const result = { library: { id: 1 }, confidence: 80, method: 'signal_calculation' };


      await classificationService.routeClassificationResult(42, metadata, result, false);

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE classification_history'),
        ['threshold_not_met', null, null, '42']
      );
    });

    test('updates metadata with failure reason when routing fails', async () => {
      const metadata = { title: 'Test' };
      const result = {
        library: { id: 1 },
        confidence: 95,
        method: 'policy_auto',
        policyResult: {
          action: 'auto_classify',
          library: { library_id: 1 },
        },
      };

      jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: false, reason: 'missing_arr_id', error: 'API Error' });

      await classificationService.routeClassificationResult(42, metadata, result, false);

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE classification_history'),
        ['missing_arr_id', 'API Error', null, '42']
      );
    });
  });
});

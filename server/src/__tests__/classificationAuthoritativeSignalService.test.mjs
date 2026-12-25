/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { jest } from '@jest/globals';
import { createMockLogger, createMockModule, createNamedMockModule, createServiceStubs } from './helpers/mockFactory.mjs';

const mediaSyncLibraryStateService = createServiceStubs(['findExistingMedia']);

const contentTypeAnalyzer = createServiceStubs(['analyze']);

const classificationEvidenceService = createServiceStubs(['findExactMatch', 'collectRelatedEvidence']);

const classificationLearnedCorrectionsService = createServiceStubs(['checkLearnedCorrections']);

const logger = createMockLogger();

const loggerModule = {
  createLogger: jest.fn(() => logger),
};

jest.unstable_mockModule('../services/mediaSyncLibraryStateService.mjs', () => createNamedMockModule('mediaSyncLibraryStateService', mediaSyncLibraryStateService));
jest.unstable_mockModule('../services/contentTypeAnalyzer.mjs', () => createNamedMockModule('contentTypeAnalyzer', contentTypeAnalyzer));
jest.unstable_mockModule('../services/classificationEvidenceService.mjs', () => createNamedMockModule('classificationEvidenceService', classificationEvidenceService));
jest.unstable_mockModule('../services/classificationLearnedCorrectionsService.mjs', () => createNamedMockModule('classificationLearnedCorrectionsService', classificationLearnedCorrectionsService));
jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule(loggerModule));

const { ClassificationAuthoritativeSignalService } = await import('../services/classificationAuthoritativeSignalService.mjs');
const { hasRememberedPlacementReceipt } = await import('../services/rememberedPlacementReceipt.mjs');

const libraries = [
  { id: 1, name: 'Movies' },
  { id: 2, name: 'Shows' },
];

const rememberedTitle = (libraryId, overrides = {}) => ({
  matched: true, scope: 'item_exact', provenance: 'human_confirmed', libraryId, confidence: 100, ...overrides,
});

function makeService() {
  return new ClassificationAuthoritativeSignalService({
    mediaSyncLibraryStateService,
    contentTypeAnalyzer,
    classificationEvidenceService,
    classificationLearnedCorrectionsService,
    logger,
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  mediaSyncLibraryStateService.findExistingMedia.mockResolvedValue(null);
  contentTypeAnalyzer.analyze.mockResolvedValue({ analyzed: false, bestMatch: null });
  classificationEvidenceService.findExactMatch.mockResolvedValue(null);
  classificationEvidenceService.collectRelatedEvidence.mockResolvedValue([]);
  classificationLearnedCorrectionsService.checkLearnedCorrections.mockResolvedValue(null);
});

describe('ClassificationAuthoritativeSignalService.evaluate', () => {
  test('returns source_library result immediately when metadata already has an active source library', async () => {
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie', source_library_id: 1 };

    const result = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.result.method).toBe('source_library');
    expect(result.result.library).toEqual(libraries[0]);
    expect(classificationLearnedCorrectionsService.checkLearnedCorrections).not.toHaveBeenCalled();
  });

  test('returns manual_correction result when a learned correction matches an active library', async () => {
    classificationLearnedCorrectionsService.checkLearnedCorrections.mockResolvedValue({
      corrected_library_id: 2,
      corrected_by: 'user',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };

    const result = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.result.method).toBe('manual_correction');
    expect(result.result.library).toEqual(libraries[1]);
    expect(mediaSyncLibraryStateService.findExistingMedia).not.toHaveBeenCalled();
  });

  test('returns existing_media result when media sync finds a prior item', async () => {
    mediaSyncLibraryStateService.findExistingMedia.mockResolvedValue({
      library_id: 1,
      library_name: 'Movies',
    });
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };

    const result = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.result.method).toBe('existing_media');
    expect(result.result.library).toEqual(libraries[0]);
    expect(contentTypeAnalyzer.analyze).not.toHaveBeenCalled();
  });

  test.each([
    ['a category', { analyzed: true, status: 'detected', detections: [{ type: 'anime', strength: 'strong', evidence: [{ kind: 'keyword', value: 'anime' }] }] }],
    ['nothing found', { analyzed: true, status: 'none', detections: [], bestMatch: null }],
  ])('saves %s and the available evidence with the request, and logs neither text nor a percentage', async (_what, analysis) => {
    contentTypeAnalyzer.analyze.mockResolvedValue(analysis);
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie', genre_ids: [16], original_language: 'ja' };
    await makeService().evaluate({ metadata, mediaType: 'movie', libraries });
    expect(metadata.contentAnalysis).toEqual({ ...analysis,
      evidenceAvailable: { genre_ids: true, keywords: false, original_language: true, certificate_band: false } });
    expect(logger.info).toHaveBeenCalledWith('Content categories evaluated',
      { status: analysis.status, types: analysis.detections.map(({ type }) => type) });
  });

  test('saves a failure as a failure and keeps no trace of a switched-off evaluation', async () => {
    const failure = { analyzed: false, status: 'error', error: 'synthetic failure' };
    for (const [analysis, expected] of [[failure, failure], [{ analyzed: false, status: 'disabled' }, undefined]]) {
      contentTypeAnalyzer.analyze.mockResolvedValue(analysis);
      const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };
      await makeService().evaluate({ metadata, mediaType: 'movie', libraries });
      expect(metadata.contentAnalysis).toEqual(expected);
    }
  });

  test('returns exact_match when exact evidence exists', async () => {
    classificationEvidenceService.findExactMatch.mockResolvedValue(rememberedTitle(2));
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };

    const result = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.result.method).toBe('exact_match');
    expect(result.result.library).toEqual(libraries[1]);
  });

  test.each(['exact_match', 'manual_correction'])('proves where a remembered %s placement came from', async method => {
    if (method === 'exact_match') classificationEvidenceService.findExactMatch.mockResolvedValue(rememberedTitle(2));
    else classificationLearnedCorrectionsService.checkLearnedCorrections.mockResolvedValue({ corrected_library_id: 2, corrected_by: 'operator' });
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };

    const { result } = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result).toMatchObject({ method, library: libraries[1] });
    expect(hasRememberedPlacementReceipt(result, { metadata })).toBe(true);
    expect(hasRememberedPlacementReceipt({ ...result }, { metadata })).toBe(true);
  });

  test.each(['source_library', 'existing_media'])('does not treat %s as a placement to send', async method => {
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie', ...(method === 'source_library' ? { source_library_id: 1 } : {}) };
    mediaSyncLibraryStateService.findExistingMedia.mockResolvedValue({ library_id: 1, library_name: 'Movies' });

    const { result } = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.method).toBe(method);
    expect(hasRememberedPlacementReceipt(result, { metadata })).toBe(false);
  });

  test.each([
    ['an inactive or deleted library', rememberedTitle(99)],
    ['a deleted library whose reference was cleared', rememberedTitle(null)],
    ['a match no operator confirmed', rememberedTitle(2, { provenance: 'mined' })],
    ['a match for a wider scope than this title', rememberedTitle(2, { scope: 'genre' })],
    ['a match without any origin', { libraryId: 2, confidence: 100 }],
  ])('scores normally when memory points at %s', async (_name, memory) => {
    const relatedEvidence = [{ scope: 'genre', libraryId: 1, confidence: 72 }];
    classificationEvidenceService.findExactMatch.mockResolvedValue(memory);
    classificationEvidenceService.collectRelatedEvidence.mockResolvedValue(relatedEvidence);

    const outcome = await makeService().evaluate({
      metadata: { title: 'Example', tmdb_id: 101, media_type: 'movie' }, mediaType: 'movie', libraries,
    });

    expect(outcome).toEqual({ result: null, relatedEvidence });
  });

  test('does not repeat a correction that media sync wrote on its own', async () => {
    classificationLearnedCorrectionsService.checkLearnedCorrections.mockResolvedValue({
      corrected_library_id: 2, corrected_by: 'plex_reconciliation',
    });

    const outcome = await makeService().evaluate({
      metadata: { title: 'Example', tmdb_id: 101, media_type: 'movie' }, mediaType: 'movie', libraries,
    });

    expect(outcome.result).toBeNull();
  });
  test('returns related evidence when no authoritative result exists', async () => {
    const relatedEvidence = [
      { scope: 'genre', libraryId: 1, confidence: 72 },
      { scope: 'studio', libraryId: 2, confidence: 55 },
    ];
    classificationEvidenceService.collectRelatedEvidence.mockResolvedValue(relatedEvidence);
    const metadata = { title: 'Example', tmdb_id: 101, media_type: 'movie' };

    const result = await makeService().evaluate({ metadata, mediaType: 'movie', libraries });

    expect(result.result).toBeNull();
    expect(result.relatedEvidence).toEqual(relatedEvidence);
    expect(classificationEvidenceService.collectRelatedEvidence).toHaveBeenCalledWith({ metadata });
  });
});

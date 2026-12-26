/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const DETECTION = [
  'services/contentCategoryDefinitions.mjs', 'services/contentCategoryDetector.mjs', 'services/contentCategoryRecord.mjs',
  'services/contentTypeAnalyzer.mjs',
];
const CONSUMERS = [
  'services/contentCategoryReport.mjs', 'services/contentCategorySettings.mjs', 'services/contentCategoryText.mjs',
  'services/mediaSyncItemPersistence.mjs', 'services/queueTaskProcessorEnrichment.mjs', 'services/classificationMetadataServiceShared.mjs',
  'services/classificationAuthoritativeSignalShared.mjs', 'services/aiPromptBuilderFormatters.mjs', 'services/classificationAiService.mjs',
  'services/discordTieredEmbedBuilder.mjs', 'services/shared/libraryRuleEvaluation.mjs', 'services/policyShortlistReplayRuntime.mjs',
  'services/mediaPatternAnalyzer.mjs', 'routes/librariesRouteRules.mjs', 'routes/helpers/generalSettingsHandlers.mjs',
];
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const TEXT_SEARCH = /\b(?:title|overview|summary|keyword|text\w*)\b[^;\n]{0,40}\.(?:includes|indexOf|match|search)\(|\b(?:title|overview)\)?\s+I?LIKE\s/gi;

describe('content categories in the source', () => {
  test('the check itself finds the kinds of text search it looks for', () => {
    for (const search of ["title.includes('x')", "metadata.overview.toLowerCase().includes(term)", "LOWER(title) LIKE '%x%'"]) {
      expect({ search, found: search.match(TEXT_SEARCH)?.length }).toEqual({ search, found: 1 });
    }
  });

  test.each(DETECTION)('%s knows nothing about a library and searches no text by itself', file => {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(code).not.toMatch(/librar/i);
    expect(code.match(TEXT_SEARCH)).toBeNull();
  });

  test.each(['services/classificationMetadataServiceShared.mjs'])('%s finds categories and events with the shared matcher only', file => {
    expect(read(file).match(TEXT_SEARCH)).toBeNull();
  });

  test('no code writes the old log or its point score', () => {
    for (const file of [...DETECTION, ...CONSUMERS, 'services/classificationPersistenceService.mjs']) {
      expect(read(file)).not.toMatch(/content_analysis_log|checkPattern|shouldOverrideGenre|overridesGenre|allMatches/);
    }
  });
});
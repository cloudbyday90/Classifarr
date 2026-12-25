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
  'services/mediaPatternAnalyzer.mjs', 'routes/librariesRouteRules.mjs', 'routes/librariesRouteRuleSuggestBasic.mjs',
  'routes/librariesRouteRuleSuggestSmart.mjs', 'routes/helpers/generalSettingsHandlers.mjs',
];
// Library-name guesses in rule suggestions stay until a later part of the plan replaces them; no new one may appear.
const KEPT_NAME_GUESSES = {
  'routes/librariesRouteRuleSuggestBasic.mjs': ["libraryName.includes('anime')"],
  'routes/librariesRouteRuleSuggestSmart.mjs': ["libraryLower.includes('anime')"],
};
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const LITERAL = String.raw`['"\x60/]`;
const NAME_GUESS = new RegExp([
  String.raw`\blibrary\w*(?:(?:\?)?\.name)?(?:\.toLowerCase\(\))?\.(?:includes|startsWith|endsWith|match|search)\(${LITERAL}[^)]*\)`,
  String.raw`\blibrary(?:\w*[nN]ame|\??\.name)\s*[=!]==?\s*${LITERAL}\w[^;\n]*`,
  String.raw`/\.test\(\s*library[^)]*\)`,
  String.raw`\b(?:l|lib|library|libraries)\.name\s+I?LIKE\s+'[^']*'`,
].join('|'), 'g');
const TEXT_SEARCH = /\b(?:title|overview|summary|keyword|text\w*)\b[^;\n]{0,40}\.(?:includes|indexOf|match|search)\(|\b(?:title|overview)\)?\s+I?LIKE\s/gi;

describe('content categories in the source', () => {
  test('the check itself finds the kinds of guess it looks for', () => {
    for (const guess of ["libraryName.includes('x')", "library.name === 'x'", "library.name.toLowerCase().includes('x')",
      '/x/.test(library.name)', "l.name ILIKE '%x%'", "libraryLower.includes('x')"]) {
      expect({ guess, found: guess.match(NAME_GUESS)?.length }).toEqual({ guess, found: 1 });
    }
    for (const search of ["title.includes('x')", "metadata.overview.toLowerCase().includes(term)", "LOWER(title) LIKE '%x%'"]) {
      expect({ search, found: search.match(TEXT_SEARCH)?.length }).toEqual({ search, found: 1 });
    }
  });

  test.each([...DETECTION, ...CONSUMERS])('%s compares no library name with a fixed text', file => {
    expect(read(file).match(NAME_GUESS) ?? []).toEqual(KEPT_NAME_GUESSES[file] ?? []);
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
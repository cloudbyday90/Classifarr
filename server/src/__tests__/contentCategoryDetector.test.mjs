/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import { CONTENT_CATEGORY_DEFINITIONS } from '../services/contentCategoryDefinitions.mjs';
import { detectContentCategories } from '../services/contentCategoryDetector.mjs';
import { matchText, normalizeText } from '../utils/evidenceTextMatch.mjs';
import { PLAIN_FIXTURES, STRONG_RULE_FIXTURES, SUPPORTING_RULE_FIXTURES } from './fixtures/contentCategoryFixtures.mjs';

const TYPES = ['standup', 'concert', 'kdrama', 'anime', 'adultAnimation', 'halloween', 'holiday', 'realityTV', 'documentary'];
const RANK = { supporting: 1, strong: 2 };
const ALL_ITEMS = [...STRONG_RULE_FIXTURES, ...SUPPORTING_RULE_FIXTURES].map(({ item }) => item).concat(PLAIN_FIXTURES);

const strengths = metadata => Object.fromEntries(
  detectContentCategories(metadata).detections.map(({ type, strength }) => [type, strength]));
const strongTypes = metadata => Object.entries(strengths(metadata))
  .filter(([, strength]) => strength === 'strong').map(([type]) => type).sort();
const evidenceOf = (metadata, type) => (detectContentCategories(metadata).detections
  .find(detection => detection.type === type)?.evidence ?? []).map(({ kind, value }) => `${kind}: ${value}`);
const rulesOf = definition => [...definition.strong, ...definition.supporting];
const termsOf = (definition, ...fields) => rulesOf(definition).flatMap(rule => fields.flatMap(field => rule[field] ?? []));

describe('identifiers', () => {
  test('the nine categories, their order and their suggested labels are fixed', () => {
    expect(CONTENT_CATEGORY_DEFINITIONS.map(({ type, suggestedLabels }) => [type, suggestedLabels])).toEqual([
      ['standup', ['standup', 'comedy']], ['concert', ['concert', 'music']], ['kdrama', ['kdrama', 'korean']],
      ['anime', ['anime', 'animation']], ['adultAnimation', ['adult_animation', 'animation']],
      ['halloween', ['halloween']], ['holiday', ['holiday']], ['realityTV', ['reality', 'reality_competition']],
      ['documentary', ['documentary']],
    ]);
  });

  test('a result has the agreed shape', () => {
    expect(detectContentCategories({ genre_ids: [99], keywords: ['stand-up comedy'] })).toEqual({
      status: 'detected', definitionsVersion: 1,
      detections: [
        { type: 'standup', strength: 'strong', evidence: [{ kind: 'keyword', value: 'stand-up comedy' }], suggestedLabels: ['standup', 'comedy'] },
        { type: 'documentary', strength: 'strong', evidence: [{ kind: 'genre', value: 'documentary' }], suggestedLabels: ['documentary'] },
      ],
      bestMatch: { type: 'standup', strength: 'strong', confidence: 90, reasoning: ['keyword: stand-up comedy'], suggestedLabels: ['standup', 'comedy'] },
    });
    expect(detectContentCategories({})).toEqual({ status: 'none', detections: [], bestMatch: null, definitionsVersion: 1 });
    expect(detectContentCategories({ keywords: ['holiday'] }).bestMatch).toMatchObject({ strength: 'supporting', confidence: 60 });
  });
});

describe('reachability', () => {
  test.each(STRONG_RULE_FIXTURES)('$type is strong through: $rule', ({ type, item, evidence }) => {
    expect(strengths(item)[type]).toBe('strong');
    expect(evidenceOf(item, type)).toContain(evidence);
  });

  test('the fixtures cover every strong rule of every category once', () => {
    for (const definition of CONTENT_CATEGORY_DEFINITIONS) {
      expect(STRONG_RULE_FIXTURES.filter(({ type }) => type === definition.type)).toHaveLength(definition.strong.length);
    }
  });

  test.each(SUPPORTING_RULE_FIXTURES)('$type is supporting through $evidence', ({ type, item, evidence }) => {
    expect(strengths(item)[type]).toBe('supporting');
    expect(evidenceOf(item, type)).toContain(evidence);
  });

  test('every category is strong from catalogue data alone', () => {
    const catalogueOnly = STRONG_RULE_FIXTURES.filter(({ catalogue }) => catalogue)
      .map(({ type, item }) => ({ type, item: { ...item, title: '', overview: '', genres: undefined } }));
    for (const { type, item } of catalogueOnly) expect(strongTypes(item)).toContain(type);
    expect(new Set(catalogueOnly.map(({ type }) => type))).toEqual(new Set(TYPES));
  });

  test.each(PLAIN_FIXTURES.map(item => [item.overview, item]))('nothing is found in: %s', (_overview, item) => {
    expect(detectContentCategories(item).status).toBe('none');
  });
});

describe('independence from language and country', () => {
  const REPLACEMENTS = [
    ['arbitrary Latin text', 'Qwrt Zxcv'], ['Cyrillic', 'Невыдуманные истории'],
    ['Japanese', '架空の物語'], ['Arabic', 'قصة مخترعة'],
  ];
  test.each(REPLACEMENTS)('names, title and overview in %s do not change what catalogue data proves', (_script, text) => {
    for (const { item } of STRONG_RULE_FIXTURES.filter(({ catalogue }) => catalogue)) {
      expect(strongTypes({ ...item, title: text, overview: `${text}. ${text}.`, genres: [text, `${text} 2`] })).toEqual(strongTypes(item));
    }
  });

  test('an unrecognised certificate or genre name never adds a category', () => {
    const named = [
      ...ALL_ITEMS,
      { original_language: 'ko', media_type: 'tv', genres: ['Animation'] },
      { genres: ['Animation'], certification: 'G', keywords: ['adult animation'] },
      { genres: ['Documentary'], keywords: ['mockumentary'] },
      { genres: ['Reality', 'Comedy'], overview: 'A stand-up special.', media_type: 'tv' },
    ];
    for (const item of named) {
      const before = Object.keys(strengths(item));
      const certificate = { ...item, certification: 'Q-77' };
      // A readable child certificate is a reason against adult animation, so losing it may show that one category.
      const allowed = item.certification === 'G' ? [...before, 'adultAnimation'] : before;
      for (const type of Object.keys(strengths(certificate))) expect(allowed).toContain(type);
      if (!item.genre_ids && item.genres) {
        for (const type of Object.keys(strengths({ ...item, genres: item.genres.map((_, index) => `Zxcv ${index}`) }))) {
          expect(before).toContain(type);
        }
      }
    }
  });

  test('equivalent certificates give identical results, in every spelling', () => {
    const detect = (certification, certification_country) =>
      detectContentCategories({ genre_ids: [16], certification, certification_country });
    const mature = detect('TV-MA', 'US');
    expect(mature.detections.map(({ type }) => type)).toEqual(['adultAnimation']);
    for (const spelling of [['16', 'DE'], ['18', 'DE'], ['18', 'GB'], ['de/16'], ['DE-16'], ['FSK 16'], ['gb/18'], ['GB-18'], ['TV-MA'], ['R', 'US']]) {
      expect(detect(...spelling)).toEqual(mature);
    }
    for (const spelling of [['TV-Y', 'US'], ['0', 'DE'], ['U', 'GB'], ['de/6'], ['DE-6']]) {
      const item = { genre_ids: [16], keywords: ['adult animation'], certification: spelling[0], certification_country: spelling[1] };
      expect(detectContentCategories(item).status).toBe('none');
    }
    expect(detectContentCategories({ genre_ids: [16], content_rating: 'TV-MA' })).toEqual(mature);
  });
});

describe('vetoes read catalogue data only', () => {
  const kdrama = { original_language: 'ko', media_type: 'tv' };

  test('Korean drama is a series and not animation, reality, documentary, news or talk', () => {
    expect(strengths({ ...kdrama, media_type: 'movie', keywords: ['korean drama'] })).toEqual({});
    for (const id of [16, 10764, 99, 10763, 10767]) expect(strengths({ ...kdrama, genre_ids: [id] })).not.toHaveProperty('kdrama');
    expect(strengths({ ...kdrama, genres: ['Animation'] })).toEqual({ kdrama: 'strong' });
  });

  test('a film is not reality TV; a missing media type proves nothing', () => {
    expect(strengths({ genre_ids: [10764], media_type: 'movie' })).toEqual({});
    expect(strengths({ genre_ids: [10764] })).toEqual({ realityTV: 'strong' });
  });

  test('a fictional documentary is one only when its genre says so', () => {
    for (const name of ['mockumentary', 'fake documentary', 'pseudo-documentary', 'faux documentary', 'fictional documentary']) {
      expect(strengths({ keywords: [name], overview: 'A documentary crew arrives.' })).toEqual({});
      expect(strengths({ keywords: [name], genre_ids: [99] })).toEqual({ documentary: 'strong' });
    }
  });
});

describe('worked examples', () => {
  test.each([
    ['Japanese animated film', { genres: ['Animation', 'Fantasy'], original_language: 'ja' }, { anime: 'strong' }],
    ['stand-up with only a comedy genre', { genres: ['Comedy'], keywords: ['stand-up comedy'], overview: 'A comic performs a new hour.' }, { standup: 'strong' }],
    ['ordinary words around category terms', { genres: ['Documentary'], overview: "A devoted father takes a detour through the mechanic's hometown." }, { documentary: 'strong' }],
    ['holiday title and keywords', { title: 'A Christmas Wish', keywords: ['christmas', 'holiday', 'santa claus'] }, { holiday: 'strong' }],
    ['two categories at once', { genres: ['Animation', 'Comedy'], certification: 'TV-MA', original_language: 'ja', keywords: ['anime'], media_type: 'tv' },
      { anime: 'strong', adultAnimation: 'strong' }],
    ['Korean series', { genres: ['Drama', 'Romance'], original_language: 'ko', media_type: 'tv' }, { kdrama: 'strong' }],
    ['Korean film', { genres: ['Thriller'], original_language: 'ko', media_type: 'movie' }, {}],
    ['text only', { overview: 'The contestants return for another season', media_type: 'tv' }, { realityTV: 'supporting' }],
  ])('%s', (_name, item, expected) => {
    expect(strengths(item)).toEqual(expected);
  });

  test('the first category in the fixed order is the best match, and strong comes before supporting', () => {
    expect(detectContentCategories({ genres: ['Animation'], certification: 'TV-MA', original_language: 'ja' }).bestMatch.type).toBe('anime');
    expect(detectContentCategories({ genre_ids: [99], overview: 'A standup talks about Halloween.' }).detections
      .map(({ type, strength }) => [type, strength]))
      .toEqual([['documentary', 'strong'], ['standup', 'supporting'], ['halloween', 'supporting']]);
  });
});

describe('text is matched in whole terms', () => {

  test('no definition term is found inside a longer word, plural and possessive forms are', () => {
    for (const definition of CONTENT_CATEGORY_DEFINITIONS) {
      for (const term of termsOf(definition, 'text', 'title', 'keywords', 'keywordsContaining')) {
        const word = normalizeText(term);
        expect([term, matchText(`x${word} ${word}x`, term)]).toEqual([term, false]);
        for (const form of [word, `${word}s`, `${word}'s`, `the ${word}, again`]) expect([form, matchText(form, term)]).toEqual([form, true]);
      }
    }
    const text = normalizeText('detour tourist tournament devoted mechanic mechanical competent disconcerting concertina christmastime noelle '
      + 'santander mangalore animegao outstanding holidaymaker');
    for (const definition of CONTENT_CATEGORY_DEFINITIONS) {
      for (const term of termsOf(definition, 'text', 'title')) expect([term, matchText(text, term)]).toEqual([term, false]);
    }
  });

  test('evidence never carries the text of the item', () => {
    const values = new Set(CONTENT_CATEGORY_DEFINITIONS.flatMap(definition =>
      termsOf(definition, 'text', 'title', 'keywords', 'keywordsContaining', 'keywordsEnding', 'genreName')));
    for (const item of ALL_ITEMS) {
      for (const { evidence } of detectContentCategories(item).detections) {
        for (const { kind, value } of evidence) {
          if (['keyword', 'title', 'text'].includes(kind)) expect(values).toContain(value);
          else expect(value).toMatch(/^(ja\+animation|ko\+tv|animation\+mature|animation|reality|documentary|anime|game show)$/);
        }
      }
    }
  });
});

describe('more evidence never weakens a result', () => {
  const additions = [...new Set(CONTENT_CATEGORY_DEFINITIONS.flatMap(definition =>
    termsOf(definition, 'text', 'title', 'keywords', 'keywordsContaining')))]
    .flatMap(term => [
      { what: `keyword ${term}`, term, add: item => ({ ...item, keywords: [...(item.keywords ?? []), term] }) },
      { what: `text ${term}`, term, add: item => ({ ...item, overview: `${item.overview} ${term}` }) },
      { what: `title ${term}`, term, add: item => ({ ...item, title: `${item.title} ${term}` }) },
    ])
    .concat([16, 35, 99, 10402, 10763, 10764, 10767].map(id => (
      { what: `genre ${id}`, id, add: item => ({ ...item, genre_ids: [...(item.genre_ids ?? []), id] }) })));
  const vetoedBy = ({ id }) => ([16, 10764, 99, 10763, 10767].includes(id) ? ['kdrama'] : []);

  test('across every fixture, term and genre, except through the listed vetoes', () => {
    let checks = 0;
    for (const item of ALL_ITEMS) {
      const before = strengths(item);
      for (const addition of additions) {
        const after = strengths(addition.add(item));
        for (const [type, strength] of Object.entries(before)) {
          if (vetoedBy(addition).includes(type)) continue;
          checks++;
          if (!(RANK[after[type]] >= RANK[strength])) throw new Error(`${addition.what} weakened ${type}`);
        }
      }
    }
    expect(checks).toBeGreaterThan(5000);
  });

  test('the vetoes are exactly these', () => {
    expect(CONTENT_CATEGORY_DEFINITIONS.filter(({ veto }) => veto.length > 0).map(({ type, veto }) => [type, veto])).toEqual([
      ['kdrama', [{ mediaType: 'movie' }, { genre: [16, 10764, 99, 10763, 10767] }]],
      ['adultAnimation', [{ certificateBand: 'child' }]],
      ['realityTV', [{ mediaType: 'movie' }]],
      ['documentary', [{ withoutGenre: 99,
        keywords: ['mockumentary', 'fake documentary', 'pseudo-documentary', 'faux documentary', 'fictional documentary'] }]],
    ]);
  });
});

describe('the result depends on nothing else', () => {
  test('the order of keywords, genres and definitions does not matter', () => {
    const item = { title: 'A Christmas Wish', overview: 'A stand-up comedy special about Halloween.', media_type: 'tv',
      keywords: ['holiday special', 'christmas', 'anime', 'stand-up comedy', 'game show'],
      genres: ['Comedy', 'Animation', 'Documentary'], genre_ids: [35, 16, 99], original_language: 'ja', certification: 'TV-MA' };
    const expected = detectContentCategories(item);
    expect(expected.detections.length).toBeGreaterThan(5);
    const reversed = { ...item, keywords: [...item.keywords].reverse(), genres: [...item.genres].reverse(), genre_ids: [...item.genre_ids].reverse() };
    expect(detectContentCategories(reversed)).toEqual(expected);
    expect(detectContentCategories(item, { definitions: [...CONTENT_CATEGORY_DEFINITIONS].reverse() })).toEqual(expected);
    expect(detectContentCategories(structuredClone(item))).toEqual(expected);
  });

  test('the detector and its definitions import no database, logger or library data', () => {
    for (const file of ['contentCategoryDetector.mjs', 'contentCategoryDefinitions.mjs']) {
      const source = readFileSync(new URL(`../services/${file}`, import.meta.url), 'utf8');
      const imports = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
      for (const path of imports) expect(path).toMatch(/^(\.\.\/utils\/(evidenceTextMatch|tmdbGenres|ageRatings)|\.\/contentCategoryDefinitions)\.mjs$/);
      expect(source).not.toMatch(/library|Date\.now|new Date|process\.env/i);
    }
    expect(detectContentCategories).toHaveLength(1);
  });
});

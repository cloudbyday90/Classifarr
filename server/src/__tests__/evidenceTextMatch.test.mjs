/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { describe, expect, it } from '@jest/globals';
import {
  catalogueKeywordContaining,
  catalogueKeywordEnding,
  matchCatalogueKeyword,
  matchText,
  matchWholeValue,
  normalizeKeywordSet,
  normalizeText,
} from '../utils/evidenceTextMatch.mjs';

const matches = (text, term) => matchText(normalizeText(text), term);

const SPACED_TERMS = [
  'anime', 'manga', 'korean drama', 'k-drama', 'kdrama', 'stand-up comedy', 'stand-up special', 'stand-up comedian',
  'standup comedy', 'comedy special', 'stand-up', 'standup', 'concert film', 'in concert', 'concert tour',
  'world tour', 'concert', 'live performance', 'music festival', 'christmas', 'xmas', 'santa claus', 'santa',
  'hanukkah', 'noel', 'holiday season', 'halloween', 'trick or treat', 'documentary', 'docuseries',
  'reality series', 'reality show', 'reality competition', 'contestant', 'game show', 'adult animation',
  'adult cartoon', 'animated sitcom', 'tour', 'vote', 'mecha', 'compete',
];

describe('normalizeText', () => {
  it.each([
    ['The Comedian\u2019s Tour', "the comedian's tour"],
    ['\u2018Quoted\u2019', "'quoted'"],
    ['stand\u2010up', 'stand-up'],
    ['stand\u2011up', 'stand-up'],
    ['stand\u2013up', 'stand-up'],
    ['stand\u2015up', 'stand-up'],
    ['\uFF21\uFF4E\uFF49\uFF4D\uFF45', 'anime'],
    ['cafe\u0301', 'caf\u00E9'],
    [2049, '2049'],
    [null, ''],
    [undefined, ''],
    ['', ''],
  ])('normalizes %p to %p', (value, expected) => {
    expect(normalizeText(value)).toBe(expected);
  });
});

describe('matchText', () => {
  it.each([
    ['A long detour through the hills', 'tour'],
    ['A tourist enters a tournament', 'tour'],
    ['A devoted father', 'vote'],
    ["The mechanic's hometown", 'mecha'],
    ['Mechanical parts', 'mecha'],
    ['A competent team', 'compete'],
    ['The christmastime market', 'christmas'],
    ['anime\u0301', 'anime'],
    ['tour2', 'tour'],
    ['2tour', 'tour'],
    ['\u{10428}tour', 'tour'],
    ['tour\u{10428}', 'tour'],
    ['\u043F\u0440\u0438\u043A\u043E\u043D\u0446\u0435\u0440\u0442', '\u043A\u043E\u043D\u0446\u0435\u0440\u0442'],
  ])('does not find a term inside a longer word: %p / %p', (text, term) => {
    expect(matches(text, term)).toBe(false);
  });

  it.each([
    ['Two world tours in one year', 'tour'],
    ['The last holidays', 'holiday'],
    ['Several buses', 'bus'],
    ["The comedian's tour", 'comedian'],
    ['The comedian\u2019s tour', 'comedian'],
    ["The comedians' tour", 'comedian'],
    ['An evening of caf\u00E9-concert songs', 'concert'],
    ['(Concert)', 'concert'],
    ['Concert', 'concert'],
    ['A detour, then a tour', 'tour'],
    ['STAND\u2011UP comedy', 'stand-up comedy'],
    ['\u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u043A\u043E\u043D\u0446\u0435\u0440\u0442', '\u043A\u043E\u043D\u0446\u0435\u0440\u0442'],
    ['\uD55C\uAD6D \uB4DC\uB77C\uB9C8 \uBAA8\uC74C', '\uB4DC\uB77C\uB9C8'],
  ])('finds the term, its plural and its possessive: %p / %p', (text, term) => {
    expect(matches(text, term)).toBe(true);
  });

  it('matches scripts written without word spacing as substrings', () => {
    expect(matches('\u3053\u308C\u306F\u65E5\u672C\u306E\u30A2\u30CB\u30E1\u4F5C\u54C1\u3067\u3059', '\u30A2\u30CB\u30E1')).toBe(true);
    expect(matches('\u65E5\u672C\u52A8\u753B\u7247', '\u52A8\u753B')).toBe(true);
    expect(matches('\u0E14\u0E39\u0E04\u0E2D\u0E19\u0E40\u0E2A\u0E34\u0E23\u0E4C\u0E15\u0E2A\u0E14', '\u0E04\u0E2D\u0E19\u0E40\u0E2A\u0E34\u0E23\u0E4C\u0E15')).toBe(true);
    expect(matches('\u3053\u308C\u306F\u6620\u753B\u3067\u3059', '\u30A2\u30CB\u30E1')).toBe(false);
  });

  it('normalizes the term like the text', () => {
    expect(matches('a stand-up special', 'Stand\u2011Up')).toBe(true);
    expect(matches('a stand-up special', '  special ')).toBe(true);
  });

  it('treats characters with a meaning in regular expressions as text', () => {
    expect(matches('live (again)', '(again)')).toBe(true);
    expect(matches('live again', 'ag.in')).toBe(false);
    expect(matches('a+ list', 'a+')).toBe(true);
  });

  it.each([
    ['anything', ''],
    ['anything', '   '],
    ['anything', null],
    ['anything', undefined],
    ['', 'tour'],
    [null, 'tour'],
    [undefined, 'tour'],
  ])('never matches an empty term or empty text: %p / %p', (text, term) => {
    expect(matchText(text, term)).toBe(false);
  });

  it.each(SPACED_TERMS)('keeps %p a whole term', term => {
    for (const longer of [`x${term}`, `${term}xyz`, `\u00E9${term}`, `${term}ing`, `9${term}`, `${term}9`]) {
      expect({ longer, matched: matches(`before ${longer} after`, term) }).toEqual({ longer, matched: false });
    }
    for (const form of [term, `${term}s`, `${term}'s`, `${term}\u2019s`, `"${term}"`, `${term}, and`]) {
      expect({ form, matched: matches(`before ${form} after`, term) }).toEqual({ form, matched: true });
    }
  });

  it('does not find any listed term in ordinary words that contain one', () => {
    const words = 'detour contour tourist tourism tournament entourage devoted pivoted mechanic mechanical mechanism '
      + 'competent competence disconcerting concertina santander christmastime';
    expect(SPACED_TERMS.filter(term => matches(words, term))).toEqual([]);
  });
});

describe('catalogue keywords', () => {
  const keywords = normalizeKeywordSet([
    { id: 1, name: 'Christmas Romance' }, 'christmastime', ' Stand\u2011Up Comedy ', null, 7,
  ]);

  it('normalizes every supported list shape', () => {
    expect([...keywords]).toEqual(['christmas romance', 'christmastime', 'stand-up comedy']);
    expect([...normalizeKeywordSet('["Anime"]')]).toEqual(['anime']);
    expect(normalizeKeywordSet(null).size).toBe(0);
    expect(normalizeKeywordSet('not json').size).toBe(0);
  });

  it('matches an exact keyword only', () => {
    expect(matchCatalogueKeyword(keywords, 'stand-up comedy')).toBe(true);
    expect(matchCatalogueKeyword(keywords, 'Christmas Romance')).toBe(true);
    expect(matchCatalogueKeyword(keywords, 'christmas')).toBe(false);
    expect(matchCatalogueKeyword(keywords, 'stand-up')).toBe(false);
    expect(matchCatalogueKeyword(keywords, '')).toBe(false);
  });

  it('finds a word inside a keyword but not inside a longer word', () => {
    expect(catalogueKeywordContaining(keywords, 'christmas')).toBe(true);
    expect(catalogueKeywordContaining(normalizeKeywordSet(['christmastime']), 'christmas')).toBe(false);
    expect(catalogueKeywordContaining(keywords, 'romance')).toBe(true);
    expect(catalogueKeywordContaining(keywords, '')).toBe(false);
    expect(catalogueKeywordContaining(new Set(), 'christmas')).toBe(false);
  });

  it('finds the last word of a longer keyword', () => {
    const ending = (keyword, word) => catalogueKeywordEnding(normalizeKeywordSet([keyword]), word);
    expect(ending('Baking Competition', 'competition')).toBe(true);
    expect(ending('competition', 'competition')).toBe(false);
    expect(ending('competition judge', 'competition')).toBe(false);
    expect(ending('noncompetition', 'competition')).toBe(false);
    expect(ending('baking competition', '')).toBe(false);
  });
});

describe('matchWholeValue', () => {
  it.each([
    ['ja', 'ja', true],
    [' JA ', 'ja', true],
    ['TV', 'tv', true],
    ['jav', 'ja', false],
    ['ja-jp', 'ja', false],
    [null, 'ja', false],
    ['', '', false],
    [undefined, undefined, false],
  ])('compares %p with %p as a whole', (value, expected, result) => {
    expect(matchWholeValue(value, expected)).toBe(result);
  });
});

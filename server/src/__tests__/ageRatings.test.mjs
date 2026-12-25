/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import {
  AGE_BAND_IDS,
  RATING_COMPARISON_IDS,
  US_MOVIE_RATINGS,
  US_TV_RATINGS,
  certificateAgeBand,
  compareRatingToLimit,
  listRatingCountries,
  matchRatingList,
  normalizeRatingCountry,
  readAgeRating,
} from '../utils/ageRatings.mjs';

const { CHILD, GENERAL, TEEN, MATURE, UNKNOWN } = AGE_BAND_IDS;
const { MATCH, NONE, WITHIN, ABOVE, UNKNOWN: UNDECIDED } = RATING_COMPARISON_IDS;
const rated = (certification, certification_country = null) => ({ certification, certification_country });

describe('certificateAgeBand', () => {
  test.each([
    ['G', 'US', CHILD], ['PG', 'US', GENERAL], ['PG-13', 'US', TEEN], ['R', 'US', MATURE], ['NC-17', 'US', MATURE],
    ['TV-Y', 'US', CHILD], ['TV-Y7', 'US', CHILD], ['TV-Y7-FV', 'US', CHILD], ['TV-G', 'US', CHILD],
    ['TV-PG', 'US', GENERAL], ['TV-14', 'US', TEEN], ['TV-MA', 'US', MATURE],
    ['U', 'GB', CHILD], ['PG', 'GB', GENERAL], ['12A', 'GB', TEEN], ['15', 'GB', TEEN], ['18', 'GB', MATURE], ['R18', 'GB', MATURE],
    ['0', 'DE', CHILD], ['6', 'DE', CHILD], ['12', 'DE', TEEN], ['16', 'DE', MATURE], ['18', 'DE', MATURE],
    ['TP', 'FR', CHILD], ['10', 'FR', GENERAL], ['-12', 'FR', TEEN], ['16', 'FR', MATURE],
    ['AL', 'NL', CHILD], ['9', 'NL', GENERAL], ['14', 'NL', TEEN],
    ['M', 'AU', TEEN], ['MA 15+', 'AU', TEEN], ['R 18+', 'AU', MATURE], ['M', 'NZ', MATURE], ['RP13', 'NZ', TEEN],
    ['14A', 'CA', TEEN], ['18A', 'CA', MATURE], ['13+', 'CA', TEEN],
    ['Btl', 'SE', CHILD], ['Från 11 år', 'SE', GENERAL], ['A', 'DK', CHILD], ['11', 'DK', GENERAL], ['K-16', 'FI', MATURE],
    ['VM14', 'IT', TEEN], ['T', 'IT', CHILD], ['M/12', 'PT', TEEN], ['Públicos', 'PT', CHILD], ['TP', 'ES', CHILD],
    ['L', 'BR', CHILD], ['14', 'BR', TEEN], ['B-15', 'MX', TEEN], ['+13', 'AR', TEEN],
    ['A', 'IN', MATURE], ['U/A 13+', 'IN', TEEN], ['UA', 'IN', TEEN], ['PG12', 'JP', TEEN], ['R18+', 'JP', MATURE],
    ['19', 'KR', MATURE], ['All', 'KR', CHILD], ['NC16', 'SG', MATURE], ['16+', 'RU', MATURE],
  ])('%s in %s is %s', (certification, country, band) => {
    expect(certificateAgeBand(certification, country)).toBe(band);
  });

  test.each([
    ['de/16', MATURE], ['DE-16', MATURE], ['gb/15', TEEN], ['UK/12A', TEEN], ['us/PG-13', TEEN], ['US-R', MATURE],
    ['AU/M', TEEN], ['nz/M', MATURE], ['FSK 12', TEEN], ['FSK-6', CHILD], ['fsk16', MATURE],
  ])('reads the country from the spelling %s', (certification, band) => {
    expect(certificateAgeBand(certification)).toBe(band);
    expect(certificateAgeBand(certification, 'US')).toBe(band);
  });

  test.each([
    // The same letters mean different ages in different countries.
    ['M'], ['A'], ['C'], ['B'],
    // Not a rating, or not one this table knows.
    ['NR'], ['Unrated'], ['Not Rated'], ['N/A'], [''], [null], [undefined], [{}], ['999'], ['Approved'], ['XYZ'], ['de/PG-13'],
  ])('%p without a country is unknown', (certification) => {
    expect(certificateAgeBand(certification)).toBe(UNKNOWN);
  });

  test('a rating the named country does not use is unknown', () => {
    expect(certificateAgeBand('TV-MA', 'DE')).toBe(UNKNOWN);
    expect(certificateAgeBand('IIB', 'HK')).toBe(UNKNOWN);
    expect(certificateAgeBand('PG', 'ZZ')).toBe(GENERAL);
  });

  test('reads US ratings and plain ages when no country is recorded', () => {
    expect(readAgeRating('R')).toMatchObject({ country: 'US', age: 17, band: MATURE });
    expect(readAgeRating('16')).toMatchObject({ country: null, age: 16, band: MATURE });
    expect(readAgeRating('12A')).toMatchObject({ age: 12, band: TEEN });
  });
});

describe('rating countries', () => {
  test('lists each supported country once, including the United States', () => {
    const countries = listRatingCountries();
    expect(countries).toEqual([...new Set(countries)].sort());
    expect(countries).toEqual(expect.arrayContaining(['AU', 'DE', 'FR', 'GB', 'JP', 'US']));
  });

  test('accepts only a supported country', () => {
    expect(normalizeRatingCountry(' de ')).toBe('DE');
    expect(normalizeRatingCountry('UK')).toBe('GB');
    for (const value of ['ZZ', 'DEU', '', null, 5]) expect(normalizeRatingCountry(value)).toBeNull();
  });
});

describe('compareRatingToLimit', () => {
  test('uses the published order inside one US system', () => {
    for (const ratings of [US_MOVIE_RATINGS, US_TV_RATINGS]) {
      ratings.forEach((rating, index) => ratings.forEach((limit, limitIndex) => {
        expect(compareRatingToLimit(rated(rating), limit)).toBe(index <= limitIndex ? WITHIN : ABOVE);
      }));
    }
  });

  test.each([
    ['12', 'DE', 'PG-13', WITHIN], ['16', 'DE', 'PG-13', ABOVE], ['16', 'DE', 'R', WITHIN], ['0', 'DE', 'G', WITHIN],
    ['15', 'GB', 'PG-13', UNDECIDED], ['18', 'DE', 'R', UNDECIDED], ['6', 'DE', 'G', UNDECIDED],
    ['18', 'DE', 'TV-MA', WITHIN], ['19', 'KR', 'NC-17', WITHIN], ['16', 'DE', 'TV-14', ABOVE], ['12', 'DE', 'TV-PG', ABOVE],
    ['TV-14', 'US', 'PG-13', UNDECIDED], ['TV-MA', 'US', 'PG-13', ABOVE], ['TV-PG', 'US', 'PG', WITHIN],
    ['16', 'DE', 'FSK 12', ABOVE], ['12', 'DE', '12', WITHIN], ['M', 'AU', 'M', WITHIN], ['MA15+', 'AU', 'M', WITHIN],
  ])('%s (%s) against a limit of %s is %s', (certification, country, limit, expected) => {
    expect(compareRatingToLimit(rated(certification, country), limit)).toBe(expected);
  });

  test('an unreadable rating or limit is undecided', () => {
    expect(compareRatingToLimit(rated('NR'), 'PG-13')).toBe(UNDECIDED);
    expect(compareRatingToLimit({}, 'PG-13')).toBe(UNDECIDED);
    expect(compareRatingToLimit(rated('PG'), 'UNRATED')).toBe(UNDECIDED);
  });
});

describe('matchRatingList', () => {
  const family = ['G', 'PG', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG'];

  test('an exact entry matches in any spelling case', () => {
    expect(matchRatingList(rated('pg'), family)).toBe(MATCH);
    expect(matchRatingList(rated('M', 'AU'), ['M'])).toBe(MATCH);
    expect(matchRatingList(rated('NR'), ['NR'])).toBe(MATCH);
    expect(matchRatingList(rated('Not Rated'), ['NR'])).toBe(MATCH);
  });

  test('a rating above everything a family list names is not a match', () => {
    expect(matchRatingList(rated('R'), family)).toBe(NONE);
    expect(matchRatingList(rated('TV-MA'), family)).toBe(NONE);
    expect(matchRatingList(rated('R'), [...family, 'NR'])).toBe(NONE);
  });

  test.each([
    ['0', 'DE', MATCH], ['6', 'DE', MATCH], ['12', 'DE', NONE], ['16', 'DE', NONE], ['U', 'GB', MATCH], ['PG', 'GB', MATCH],
  ])('%s (%s) against a US family list is %s', (certification, country, expected) => {
    expect(matchRatingList(rated(certification, country), family)).toBe(expected);
  });

  test('a rating that falls between two listed systems is undecided', () => {
    expect(matchRatingList(rated('15', 'GB'), ['PG-13'])).toBe(UNDECIDED);
    expect(matchRatingList(rated('18', 'DE'), ['NC-17'])).toBe(UNDECIDED);
    expect(matchRatingList(rated('18', 'DE'), ['R', 'NC-17'])).toBe(MATCH);
  });

  test('compares national lists by age', () => {
    expect(matchRatingList(rated('16', 'DE'), ['FSK 16', 'FSK 18'])).toBe(MATCH);
    expect(matchRatingList(rated('12', 'DE'), ['FSK 16', 'FSK 18'])).toBe(NONE);
  });

  describe('a list that mixes rating systems', () => {
    const orders = list => list.length < 2 ? [list]
      : list.flatMap((entry, index) => orders(list.toSpliced(index, 1)).map(rest => [entry, ...rest]));

    test.each([
      // An entry on the item's own scale that differs says nothing about the other entries.
      ['18', 'DE', ['R', 'NC-17', '16'], MATCH], ['16', 'DE', ['R', 'NC-17', '18'], MATCH],
      ['12', 'DE', ['R', 'NC-17', '16'], NONE], ['15', 'GB', ['R', 'NC-17', '18'], UNDECIDED],
      ['R', 'US', ['NC-17', '17'], MATCH], ['R', 'US', ['PG', '16'], UNDECIDED],
      ['TV-MA', 'US', ['TV-PG', '18'], UNDECIDED],
      // A rating from another country is weighed against both US systems.
      ['18', 'DE', ['PG-13', 'TV-MA'], MATCH], ['18', 'DE', ['TV-14', 'NC-17'], UNDECIDED],
      // The same letters in another country's system are not the US rating.
      ['6', 'DE', ['G', 'GB/PG'], UNDECIDED],
      // An entry that cannot be read leaves the answer open, unless another entry matches.
      ['R', 'US', ['PG', 'mystery rating'], UNDECIDED], ['18', 'DE', ['16', 'mystery rating'], UNDECIDED],
      ['18', 'DE', ['R', 'NC-17', 'mystery rating'], MATCH],
    ])('%s (%s) against %j is %s in any order', (certification, country, list, expected) => {
      for (const entries of orders(list)) expect(matchRatingList(rated(certification, country), entries)).toBe(expected);
    });

    test.each([
      // The list names the title's own US system, so that system alone speaks for both US systems.
      ['R', ['PG', 'TV-MA'], NONE], ['R', ['NC-17', 'TV-MA'], NONE], ['R', ['PG-13', 'TV-14', '12'], NONE],
      ['NC-17', ['R', 'TV-MA'], NONE], ['PG-13', ['R', 'NC-17', 'TV-MA'], NONE],
      ['PG-13', ['R', 'NC-17', 'TV-14', 'TV-MA'], NONE],
      ['TV-14', ['R', 'TV-MA'], NONE], ['TV-14', ['R', 'NC-17', 'TV-MA'], NONE],
      ['TV-MA', ['TV-14', 'R'], NONE], ['TV-MA', ['PG-13', 'R', 'TV-14'], NONE], ['TV-MA', ['TV-14', 'PG-13', '12'], NONE],
      ['TV-Y7', ['PG', 'TV-PG'], NONE], ['TV-Y7', ['PG', 'PG-13', 'TV-PG', 'TV-14'], NONE],
      // Every other kind of entry is still weighed.
      ['R', ['PG', 'TV-MA', '17'], MATCH], ['R', ['PG', 'TV-MA', '16'], UNDECIDED],
      ['R', ['PG', 'TV-MA', 'GB/18'], UNDECIDED], ['TV-MA', ['TV-14', 'R', 'mystery rating'], UNDECIDED],
      // A list that names only the other US system is weighed by age.
      ['TV-MA', ['R', 'NC-17'], MATCH], ['TV-MA', ['NC-17'], NONE], ['TV-MA', ['PG', 'PG-13'], NONE],
      ['R', ['TV-MA'], MATCH], ['R', ['TV-14', 'TV-PG'], NONE],
    ])('a US title rated %s against %j is %s in any order', (certification, list, expected) => {
      for (const entries of orders(list)) expect(matchRatingList(rated(certification), entries)).toBe(expected);
    });

    test('answers what its single-system parts answer together, less the US system a US title does not use', () => {
      const parts = [
        [[], ['R'], ['PG', 'PG-13'], ['R', 'NC-17']], [[], ['TV-MA'], ['TV-G', 'TV-PG'], ['TV-14', 'TV-MA']],
        [[], ['16'], ['0', '6'], ['12', '18']],
      ];
      const items = [...US_MOVIE_RATINGS, ...US_TV_RATINGS].map(rating => rated(rating, 'US'))
        .concat(['0', '6', '12', '16', '18'].map(rating => rated(rating, 'DE')), rated('15', 'GB'), rated('PG', 'GB'));
      const together = answers => [MATCH, UNDECIDED].find(answer => answers.includes(answer)) ?? NONE;

      // The one exception: once a list names a US title's own system, the other US system does not count.
      const counted = (item, films, series) => {
        if (films.length && US_MOVIE_RATINGS.includes(item.certification) && item.certification_country === 'US') return [films];
        if (series.length && US_TV_RATINGS.includes(item.certification)) return [series];
        return [films, series];
      };

      for (const item of items) for (const films of parts[0]) for (const series of parts[1]) for (const ages of parts[2]) {
        expect([item, films, series, ages, matchRatingList(item, [...films, ...series, ...ages])]).toEqual([item, films, series, ages,
          together([...counted(item, films, series), ages].map(list => matchRatingList(item, list)))]);
      }
    });
  });

  test('a list names exactly its ratings, not the ones above them', () => {
    expect(matchRatingList(rated('18', 'DE'), ['16'])).toBe(NONE);
    expect(matchRatingList(rated('12', 'DE'), ['16'])).toBe(NONE);
    expect(matchRatingList(rated('NC-17'), ['R'])).toBe(NONE);
    expect(matchRatingList(rated('R'), ['PG', 'PG-13'])).toBe(NONE);
  });

  test('an unreadable rating is undecided unless listed', () => {
    expect(matchRatingList(rated('NR'), family)).toBe(UNDECIDED);
    expect(matchRatingList({}, family)).toBe(UNDECIDED);
    expect(matchRatingList(rated('16', 'DE'), ['mystery rating'])).toBe(UNDECIDED);
  });
});

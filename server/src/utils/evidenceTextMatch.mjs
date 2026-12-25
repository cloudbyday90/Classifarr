/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { normalizeMetadataListLower } from './metadataNormalization.mjs';

const TYPOGRAPHIC_APOSTROPHES = /[\u2018\u2019\u201B\u02BC]/g;
const UNICODE_DASHES = /[\u2010-\u2015]/g;
const ENDS_IN_WORD = /[\p{L}\p{N}\p{M}]$/u;
const WORD_ENDS_HERE = /^(?:'s|s|es)?(?![\p{L}\p{N}\p{M}])/u;
// These scripts put no spaces between words, so a word boundary cannot be observed.
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** One spelling per text: Unicode compatibility form, lower case, plain apostrophes and hyphens. */
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(TYPOGRAPHIC_APOSTROPHES, "'")
    .replace(UNICODE_DASHES, '-');
}

/**
 * Whole-term match in text that went through normalizeText.
 * `tour` matches "world tours" and "the tour's end", never "detour" or "tourist".
 */
export function matchText(normalizedText, term) {
  const text = String(normalizedText ?? '');
  const wanted = normalizeText(term).trim();
  if (!wanted) return false;
  if (UNSPACED_SCRIPT.test(wanted)) return text.includes(wanted);

  for (let start = text.indexOf(wanted); start !== -1; start = text.indexOf(wanted, start + 1)) {
    const end = start + wanted.length;
    // Two code units hold any neighbouring character; the longest accepted ending adds two more.
    if (!ENDS_IN_WORD.test(text.slice(Math.max(0, start - 2), start))
        && WORD_ENDS_HERE.test(text.slice(end, end + 4))) return true;
  }
  return false;
}

/** Catalogue keywords in the form the two keyword matchers expect. */
export function normalizeKeywordSet(keywords) {
  return new Set(normalizeMetadataListLower(keywords).map(normalizeText));
}

/** The item carries exactly this catalogue keyword. */
export function matchCatalogueKeyword(keywordSet, term) {
  const wanted = normalizeText(term).trim();
  return wanted !== '' && keywordSet.has(wanted);
}

/** Some catalogue keyword contains the word: `christmas` is in "christmas romance", not in "christmastime". */
export function catalogueKeywordContaining(keywordSet, word) {
  for (const keyword of keywordSet) {
    if (matchText(keyword, word)) return true;
  }
  return false;
}

/** Some catalogue keyword of several words ends in this one: `competition` is in "baking competition". */
export function catalogueKeywordEnding(keywordSet, word) {
  const ending = normalizeText(word).trim();
  if (!ending) return false;
  for (const keyword of keywordSet) {
    if (keyword.endsWith(` ${ending}`)) return true;
  }
  return false;
}

/** Languages and media types are codes: equal as a whole or not at all. */
export function matchWholeValue(value, expected) {
  const wanted = normalizeText(expected).trim();
  return wanted !== '' && normalizeText(value).trim() === wanted;
}

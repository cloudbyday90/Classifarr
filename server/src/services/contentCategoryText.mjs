/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const CATEGORY_NAMES = Object.freeze({
  standup: 'stand-up',
  concert: 'concert',
  kdrama: 'Korean drama',
  anime: 'anime',
  adultAnimation: 'adult animation',
  halloween: 'Halloween',
  holiday: 'holiday',
  realityTV: 'reality TV',
  documentary: 'documentary',
});

const EVIDENCE_NAMES = Object.freeze({
  keyword: 'catalogue keyword',
  genre: 'genre',
  title: 'title',
  text: 'title or overview',
  'language+genre': 'language and genre',
  'language+media_type': 'language and media type',
  'genre+certification': 'genre and age rating',
});

/** A category that has no name here keeps its own. */
export function nameContentCategory(type) {
  return Object.hasOwn(CATEGORY_NAMES, type) ? CATEGORY_NAMES[type] : String(type);
}

/**
 * `stand-up (strong: catalogue keyword), documentary (strong: genre)`. The first evidence is the deciding one.
 * Results saved by the earlier detector carry no strength; they are left out because nothing can be said about them.
 */
export function describeContentCategories(detections) {
  return (Array.isArray(detections) ? detections : [])
    .filter(({ type, strength, evidence }) => CATEGORY_NAMES[type] && strength && evidence?.length > 0)
    .map(({ type, strength, evidence }) => `${CATEGORY_NAMES[type]} (${strength}: ${EVIDENCE_NAMES[evidence[0].kind]})`)
    .join(', ');
}

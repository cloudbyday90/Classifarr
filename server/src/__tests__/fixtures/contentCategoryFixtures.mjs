/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const ANIMATION = 16;
const COMEDY = 35;
const DOCUMENTARY = 99;
const MUSIC = 10402;
const REALITY = 10764;

const item = (fields = {}) => ({ title: 'An Invented Title', overview: 'Two neighbours repair a lighthouse.', ...fields });
const keyword = name => item({ keywords: [name] });

/**
 * One invented item per strong rule. `catalogue` marks the rules that need no genre name, title or overview,
 * so they work on any installation, whatever its language.
 */
export const STRONG_RULE_FIXTURES = Object.freeze([
  { type: 'standup', rule: 'keyword', catalogue: true, evidence: 'keyword: stand-up comedy', item: keyword('stand-up comedy') },
  { type: 'standup', rule: 'comedy genre with text', evidence: 'text: hour of stand-up',
    item: item({ genre_ids: [COMEDY], overview: 'A new hour of stand-up from an invented comic.' }) },
  { type: 'concert', rule: 'keyword', catalogue: true, evidence: 'keyword: concert film', item: keyword('concert film') },
  { type: 'concert', rule: 'music genre with text', evidence: 'text: world tour',
    item: item({ genre_ids: [MUSIC], overview: 'The band ends its world tour at home.' }) },
  { type: 'kdrama', rule: 'language and media type', catalogue: true, evidence: 'language+media_type: ko+tv',
    item: item({ original_language: 'ko', media_type: 'tv' }) },
  { type: 'kdrama', rule: 'keyword', catalogue: true, evidence: 'keyword: k-drama', item: keyword('k-drama') },
  { type: 'anime', rule: 'keyword', catalogue: true, evidence: 'keyword: anime', item: keyword('anime') },
  { type: 'anime', rule: 'language and animation genre', catalogue: true, evidence: 'language+genre: ja+animation',
    item: item({ original_language: 'ja', genre_ids: [ANIMATION] }) },
  { type: 'anime', rule: 'animation genre with a source keyword', catalogue: true, evidence: 'keyword: based on manga',
    item: item({ genre_ids: [ANIMATION], keywords: ['based on manga'] }) },
  { type: 'anime', rule: 'media-server genre', evidence: 'genre: anime', item: item({ genres: ['Anime'] }) },
  { type: 'adultAnimation', rule: 'keyword', catalogue: true, evidence: 'keyword: adult animation', item: keyword('adult animation') },
  { type: 'adultAnimation', rule: 'animation genre with a mature certificate', catalogue: true,
    evidence: 'genre+certification: animation+mature', item: item({ genre_ids: [ANIMATION], certification: 'TV-MA' }) },
  { type: 'halloween', rule: 'keyword containing the word', catalogue: true, evidence: 'keyword: halloween', item: keyword('halloween party') },
  { type: 'halloween', rule: 'title', evidence: 'title: halloween', item: item({ title: 'The Halloween Lighthouse' }) },
  { type: 'holiday', rule: 'keyword containing the word', catalogue: true, evidence: 'keyword: christmas', item: keyword('christmas romance') },
  { type: 'holiday', rule: 'keyword', catalogue: true, evidence: 'keyword: hanukkah', item: keyword('hanukkah') },
  { type: 'holiday', rule: 'title', evidence: 'title: noel', item: item({ title: 'Noel at the Lighthouse' }) },
  { type: 'realityTV', rule: 'genre', catalogue: true, evidence: 'genre: reality', item: item({ genre_ids: [REALITY], media_type: 'tv' }) },
  { type: 'realityTV', rule: 'media-server genre', evidence: 'genre: game show', item: item({ genres: ['Game Show'] }) },
  { type: 'realityTV', rule: 'keyword', catalogue: true, evidence: 'keyword: dating show', item: keyword('dating show') },
  { type: 'documentary', rule: 'genre', catalogue: true, evidence: 'genre: documentary', item: item({ genre_ids: [DOCUMENTARY] }) },
]);

/** One invented item per supporting rule. */
export const SUPPORTING_RULE_FIXTURES = Object.freeze([
  { type: 'standup', evidence: 'text: standup', item: item({ overview: 'A standup looks for work.' }) },
  { type: 'concert', evidence: 'text: music festival',
    item: item({ genre_ids: [MUSIC], overview: 'Friends travel to a music festival.' }) },
  { type: 'kdrama', evidence: 'text: korean drama', item: item({ overview: 'A fan of Korean dramas moves abroad.' }) },
  { type: 'anime', evidence: 'text: manga', item: item({ genre_ids: [ANIMATION], overview: 'A manga artist loses a pen.' }) },
  { type: 'adultAnimation', evidence: 'text: animated sitcom',
    item: item({ genre_ids: [ANIMATION], overview: 'An animated sitcom about a lighthouse.' }) },
  { type: 'halloween', evidence: 'text: trick or treat', item: item({ overview: 'Two children trick or treat alone.' }) },
  { type: 'holiday', evidence: 'text: santa', item: item({ overview: 'A lost child meets Santa.' }) },
  { type: 'holiday', evidence: 'keyword: holiday', item: keyword('holiday') },
  { type: 'realityTV', evidence: 'keyword: competition', item: keyword('baking competition') },
  { type: 'realityTV', evidence: 'text: contestant', item: item({ overview: 'The contestants return for another season.', media_type: 'tv' }) },
  { type: 'documentary', evidence: 'keyword: documentary', item: keyword('nature documentary') },
  { type: 'documentary', evidence: 'text: docuseries', item: item({ overview: 'A docuseries about lighthouses.' }) },
]);

/** Ordinary items that belong to no category, with words that contain the category terms. */
export const PLAIN_FIXTURES = Object.freeze([
  item({ genre_ids: [18], keywords: ['family'], original_language: 'en', certification: 'PG' }),
  item({ genre_ids: [COMEDY], overview: 'A devoted mechanic takes a detour to a tournament.', keywords: ['tourist'], media_type: 'movie' }),
  item({ genre_ids: [ANIMATION], original_language: 'en', certification: 'G', media_type: 'movie' }),
  item({ genres: ['Krimi', 'Unlisted genre name'], original_language: 'de', certification: 'FSK 12', media_type: 'tv' }),
]);

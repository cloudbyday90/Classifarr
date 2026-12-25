/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Raise this when a rule or a term changes what an item is reported as. */
export const CONTENT_CATEGORY_DEFINITIONS_VERSION = 1;

const ANIMATION = 16;
const COMEDY = 35;
const DOCUMENTARY = 99;
const MUSIC = 10402;
const NEWS = 10763;
const REALITY = 10764;
const TALK = 10767;

/**
 * What each category is, as data. The list order is the order of the best match: narrow before broad.
 *
 * One `strong` rule is enough. A category with only `supporting` rules is reported at the lower strength.
 * A `veto` rule removes the category and reads catalogue data only, never a translated genre name or free text.
 * All conditions of one rule must hold:
 *   genre              one of these TMDB genre IDs (withoutGenre: not this one)
 *   genreName          a media-server genre that TMDB does not have
 *   keywords           exactly this catalogue keyword (keywordsContaining: as a word in it, keywordsEnding: as its last word)
 *   title / text       a whole term in the title / in the title or the overview
 *   language, mediaType, certificateBand
 */
export const CONTENT_CATEGORY_DEFINITIONS = Object.freeze([
  {
    type: 'standup',
    suggestedLabels: ['standup', 'comedy'],
    veto: [],
    strong: [
      { keywords: ['stand-up comedy', 'stand-up comedian', 'stand-up', 'standup comedy', 'stand up comedy', 'comedy special'] },
      { genre: [COMEDY], text: ['stand-up comedy', 'stand-up special', 'stand-up comedian', 'standup comedy',
        'standup special', 'comedy special', 'stand-up set', 'hour of stand-up'] },
    ],
    supporting: [{ text: ['stand-up', 'standup', 'comedy special'] }],
  },
  {
    type: 'concert',
    suggestedLabels: ['concert', 'music'],
    veto: [],
    strong: [
      { keywords: ['concert', 'concert film', 'live concert', 'rock concert', 'concert tour'] },
      { genre: [MUSIC], text: ['concert film', 'in concert', 'live in concert', 'concert tour', 'world tour'] },
    ],
    supporting: [{ genre: [MUSIC, DOCUMENTARY], text: ['concert', 'live performance', 'music festival'] }],
  },
  {
    type: 'kdrama',
    suggestedLabels: ['kdrama', 'korean'],
    veto: [{ mediaType: 'movie' }, { genre: [ANIMATION, REALITY, DOCUMENTARY, NEWS, TALK] }],
    strong: [
      { language: 'ko', mediaType: 'tv' },
      { keywords: ['korean drama', 'k-drama', 'kdrama'] },
    ],
    supporting: [{ text: ['korean drama', 'k-drama', 'kdrama'] }],
  },
  {
    type: 'anime',
    suggestedLabels: ['anime', 'animation'],
    veto: [],
    strong: [
      { keywords: ['anime'] },
      { language: 'ja', genre: [ANIMATION] },
      { genre: [ANIMATION], keywords: ['based on manga', 'based on anime', 'shounen', 'shoujo', 'seinen', 'josei', 'isekai'] },
      { genreName: ['anime'] },
    ],
    supporting: [{ genre: [ANIMATION], text: ['anime', 'manga'] }],
  },
  {
    type: 'adultAnimation',
    suggestedLabels: ['adult_animation', 'animation'],
    veto: [{ certificateBand: 'child' }],
    strong: [
      { keywords: ['adult animation', 'adult cartoon'] },
      { genre: [ANIMATION], certificateBand: 'mature' },
    ],
    supporting: [{ genre: [ANIMATION], text: ['adult animation', 'adult cartoon', 'animated sitcom', 'adult animated'] }],
  },
  {
    type: 'halloween',
    suggestedLabels: ['halloween'],
    veto: [],
    strong: [{ keywordsContaining: ['halloween'] }, { title: ['halloween'] }],
    supporting: [{ text: ['halloween', 'trick or treat', 'trick-or-treat'] }],
  },
  {
    type: 'holiday',
    suggestedLabels: ['holiday'],
    veto: [],
    strong: [
      { keywordsContaining: ['christmas'] },
      { keywords: ['xmas', 'santa claus', 'christmastime', 'christmastide', 'hanukkah',
        'holiday season', 'holiday special', 'holiday romance'] },
      { title: ['christmas', 'xmas', 'santa claus', 'hanukkah', 'noel'] },
    ],
    supporting: [
      { text: ['christmas', 'xmas', 'santa claus', 'santa', 'hanukkah', 'holiday season'] },
      { keywords: ['holiday'] },
    ],
  },
  {
    type: 'realityTV',
    suggestedLabels: ['reality', 'reality_competition'],
    veto: [{ mediaType: 'movie' }],
    strong: [
      { genre: [REALITY] },
      { genreName: ['game show'] },
      { keywords: ['reality tv', 'reality show', 'reality competition', 'reality television', 'game show', 'dating show'] },
    ],
    supporting: [
      { keywordsEnding: ['competition'] },
      { text: ['reality series', 'reality show', 'reality competition', 'contestant', 'game show'] },
    ],
  },
  {
    type: 'documentary',
    suggestedLabels: ['documentary'],
    veto: [{ withoutGenre: DOCUMENTARY,
      keywords: ['mockumentary', 'fake documentary', 'pseudo-documentary', 'faux documentary', 'fictional documentary'] }],
    strong: [{ genre: [DOCUMENTARY] }],
    supporting: [
      { keywordsContaining: ['documentary'] },
      { text: ['documentary', 'docuseries', 'docu-series'] },
    ],
  },
]);

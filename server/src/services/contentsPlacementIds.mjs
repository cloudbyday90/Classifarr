/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Placements into a library whose operator turned on placement from contents. No score of the policy engine places these. */
export const CONTENTS_PLACEMENT_METHOD_IDS = Object.freeze({
  LIBRARY_CONTENTS: 'library_contents',
  ONLY_POSSIBLE_LIBRARY: 'only_possible_library',
  LIBRARY_TIE_RULE: 'library_tie_rule',
});

/** Why each of them is placed without asking, as saved with the title in History. */
export const CONTENTS_PLACEMENT_REASONS = Object.freeze({
  [CONTENTS_PLACEMENT_METHOD_IDS.LIBRARY_CONTENTS]: 'contents_strong_match',
  [CONTENTS_PLACEMENT_METHOD_IDS.ONLY_POSSIBLE_LIBRARY]: 'only_possible_library',
  [CONTENTS_PLACEMENT_METHOD_IDS.LIBRARY_TIE_RULE]: 'library_tie_rule',
});

export const isContentsPlacementMethod = method => Object.hasOwn(CONTENTS_PLACEMENT_REASONS, method ?? '');

/** What the switch for placement from contents changed about a decision. */
export const CONTENTS_DECISION_ACTION_IDS = Object.freeze({
  /** Nothing: what current scoring decided stands, a placement as well as a question. */
  KEEP_POLICY: 'keep_policy',
  PLACE: 'place_from_contents',
  ASK: 'ask',
});

/** What a decision rests on. With the action it tells afterwards why a title was placed or asked. */
export const CONTENTS_DECISION_BASIS_IDS = Object.freeze({
  /** Something stops the title whatever the libraries hold. */
  EXISTING_STOP: 'existing_stop',
  KNOWN_TITLE: 'known_title',
  /** No library of this kind is switched on. */
  SWITCHED_OFF: 'switched_off',
  ONLY_POSSIBLE_LIBRARY: 'only_possible_library',
  ONLY_OTHER_AVOIDS: 'only_other_library_avoids',
  /** The operator's rule for two libraries that the contents do not tell apart: it chose one of them, or could not. */
  TIE_RULE: 'tie_rule',
  BOTH_AGREE: 'both_agree',
  SOURCES_DISAGREE: 'sources_disagree',
  /** Only a rule of the operator, which points to another library, speaks against the library that the contents point to. */
  DECLARED_ELSEWHERE: 'declared_elsewhere',
  CONTENTS_STRONG: 'contents_strong',
  CONTENTS_WEAK: 'contents_weak',
  CONTENTS_UNAVAILABLE: 'contents_unavailable',
  CONTENTS_NOT_COMPARED: 'contents_not_compared',
  THRESHOLD_UNKNOWN: 'threshold_unknown',
  /** Nobody knows whether placement from contents is in use for the library. */
  SWITCH_UNKNOWN: 'switch_unknown',
});

/** What a title waits for, where the reason of its question alone does not say it. */
export const CONTENTS_DECISION_DETAIL_IDS = Object.freeze({
  CONTENTS_NOT_CHECKED: 'contents_not_checked',
  THRESHOLD_UNKNOWN: 'threshold_unknown',
  NO_TVDB_ID: 'no_tvdb_id',
  RULE_NOT_CHECKED: 'rule_not_checked',
  /** The operator's rule for the only other library avoids the title. */
  ONLY_OTHER_AVOIDS: 'only_other_library_avoids',
  /** Current scoring would place the title in a library whose own rule avoids it. */
  CHOSEN_AVOIDS: 'chosen_library_avoids',
  /** A rule for two libraries goes by the quality of the request, and the request does not say it. */
  QUALITY_UNKNOWN: 'quality_unknown',
  /** The library that a rule for two libraries chooses can't take the title. */
  RULED_LIBRARY_EXCLUDED: 'ruled_library_excluded',
  /** Nobody could read the operator's rules for two libraries. */
  TIE_RULES_NOT_READ: 'tie_rules_not_read',
});

/** What the rules of a library say about a title that the policies were never asked about, because it is known. */
export const LIBRARY_RULES_ANSWER_IDS = Object.freeze({
  ALLOWED: 'allowed',
  /** A hard limit or an avoid rule keeps the title out. */
  EXCLUDED: 'excluded',
  /** One of the rules could not be checked for this title. */
  NOT_CHECKED: 'not_checked',
});

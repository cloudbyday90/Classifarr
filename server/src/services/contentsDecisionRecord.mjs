/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_DECISION_ACTION_IDS, CONTENTS_DECISION_BASIS_IDS, CONTENTS_DECISION_DETAIL_IDS } from './contentsPlacementIds.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';
import { CONTENTS_DECISION_STATUS_IDS, CONTENTS_UNAVAILABLE_IDS } from './libraryContentsDecision.mjs';
import { QUESTION_REASON_IDS } from './placementQuestionReason.mjs';

const CONTENTS_DECISION_VERSION = 1;
/** Nothing was compared: no library that may take the title was in use, or the answer did not depend on it. */
const NOT_RUN = 'not_run';

const oneOf = (...lists) => new Set(lists.flatMap(list => Object.values(list)));
const FIELDS = Object.freeze({
  action: oneOf(CONTENTS_DECISION_ACTION_IDS), basis: oneOf(CONTENTS_DECISION_BASIS_IDS), reason: oneOf(QUESTION_REASON_IDS),
  detail: oneOf(CONTENTS_DECISION_DETAIL_IDS), contents: oneOf(CONTENTS_DECISION_STATUS_IDS, [NOT_RUN]), unavailable: oneOf(CONTENTS_UNAVAILABLE_IDS),
});
const REQUIRED = ['action', 'basis', 'contents'];
const LIBRARY_FIELDS = ['libraryId', 'policyLibraryId', 'contentsLibraryId', 'otherLibraryId'];
const SHARE_FIELDS = ['policyScore', 'share', 'neededShare'];

const readShare = value => (typeof value === 'number' && value >= 0 && value <= 100 ? value : null);

/**
 * What the switch for placement from contents did with one title, as saved with it in
 * `classification_details.contents_decision`: library IDs, scores and fixed words, never a title or a name.
 *
 * @param {object} decided from combinePlacementDecision
 * @param {object} found
 * @param {{ libraryId: number | null, score: number | null }} found.policy what current scoring leads with
 * @param {object | null} found.contents the answer of decideFromContents
 * @param {number | null} found.neededShare the share that the leader of the contents score needed, or the library that a
 *   rule for two libraries placed the title in
 */
export function buildContentsDecisionRecord({ action, basis, libraryId, otherLibraryId, confidence, reason, detail }, { policy, contents, neededShare }) {
  // Such a rule goes by what both libraries hold together.
  const isByRule = action === CONTENTS_DECISION_ACTION_IDS.PLACE && basis === CONTENTS_DECISION_BASIS_IDS.TIE_RULE;
  return {
    version: CONTENTS_DECISION_VERSION, action, basis,
    // The accepted reason of a placement is saved with its routing already.
    reason: action === CONTENTS_DECISION_ACTION_IDS.ASK ? reason : null, detail,
    libraryId, otherLibraryId, policyLibraryId: policy.libraryId, policyScore: readShare(policy.score),
    contents: contents?.status ?? NOT_RUN, unavailable: contents?.unavailable ?? null,
    contentsLibraryId: contents?.libraryId ?? null, share: contents?.libraryId ? readShare(isByRule ? confidence : contents.score) : null,
    neededShare: contents?.libraryId ? readShare(neededShare) : null,
  };
}

/** The saved record, or null when there is none or it cannot be read as one of this version. */
export function readContentsDecisionRecord(classificationDetails) {
  const saved = classificationDetails?.contents_decision;
  if (saved?.version !== CONTENTS_DECISION_VERSION) return null;
  if (REQUIRED.some(field => !FIELDS[field].has(saved[field]))) return null;
  return {
    ...Object.fromEntries(Object.entries(FIELDS).map(([field, known]) => [field, known.has(saved[field]) ? saved[field] : null])),
    ...Object.fromEntries(LIBRARY_FIELDS.map(field => [field, parseCanonicalDatabaseInt32Id(saved[field])])),
    ...Object.fromEntries(SHARE_FIELDS.map(field => [field, readShare(saved[field])])),
  };
}

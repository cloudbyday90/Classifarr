/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readContentsCandidates, readUncheckedLibraries } from '../../services/libraryContentsCandidates.mjs';
import { findPairWeaknesses, sumPairShare } from '../../services/libraryContentsReplayCounts.mjs';

/*
 * The decision table for placement from library contents, written down a second time and in another form than in the
 * code: from what would happen without any switch, and from the answer of the comparison. Rows have the numbers of the table.
 */

/** Rows beside the table: a title that is known, one that something stops, and one with nothing to choose between. */
export const OTHER_ROWS = Object.freeze({ KNOWN: 'known title', STOPPED: 'stopped', ONLY_POSSIBLE: 'only possible library', ONLY_OTHER_AVOIDS: 'only other library avoids it' });

/** What an operator's rule for two libraries with the same contents does, before the table counts. */
export const TIE_ROWS = Object.freeze({ PLACED: 'rule for two libraries', ELSEWHERE: 'rule, but a third library was chosen', KNOWN: 'rule for 4K, known title' });

const KNOWN_METHODS = new Set(['existing_media', 'manual_correction', 'exact_match']);
/** Current scoring chose a library, and the title is held for a reason that has nothing to do with its score. */
const HOLDS_AFTER_CHOICE = new Set(['hard_limit_unreadable', 'library_paused']);

const isKnown = ({ method, policyResult }) => KNOWN_METHODS.has(method) || policyResult?.method === 'authoritative_source_library';
const isWithoutTvdbId = metadata => metadata.media_type === 'tv' && !metadata.tvdb_id;

/** Something about the title itself speaks against every automatic placement, beside how certain the scoring is. */
function isStopped({ result, unchecked }) {
  const [leader] = result.policyResult?.ranked ?? [];
  return Boolean(result.needs_retry || result.provider_recovery) || (leader?.score > 0 && unchecked.includes(leader.library_id));
}

/** The rules for two libraries that the last test could not tell apart, each with the library it names for a request of this quality. */
function readActiveRules({ rules, report, quality }) {
  const isAlike = (a, b) => (report?.pairs ?? []).some(({ libraryIds, separable }) => !separable && libraryIds.includes(a) && libraryIds.includes(b));
  return rules.filter(({ first_library_id: a, second_library_id: b }) => isAlike(a, b))
    .map(({ first_library_id: first, second_library_id: second, rule, chosen_library_id: chosen }) => {
      const isByQuality = rule === 'by_request_quality', other = chosen === first ? second : first;
      return { pair: [first, second], isByQuality, for4k: chosen, other, ruled: !isByQuality || quality === '4k' ? chosen : { standard: other }[quality] ?? null };
    });
}

/** A request for 4K follows a rule for the quality also when the title is known, if the library for 4K does not hold it. */
function expectKnown({ result, metadata, isOn, ties: { quality, holderIds }, rules }) {
  if (quality !== '4k' || !KNOWN_METHODS.has(result.method)) return null;
  const knownIds = result.method === 'existing_media' ? holderIds : [result.library.id];
  const wanted = [...new Set(rules.filter(({ isByQuality, other }) => isByQuality && knownIds.includes(other)).map(({ for4k }) => for4k))];
  if (wanted.length !== 1 || holderIds.includes(wanted[0]) || !isOn(wanted[0])) return null;
  return { row: TIE_ROWS.KNOWN, placed: isWithoutTvdbId(metadata) ? null : wanted[0] };
}

/**
 * Where a title goes with placement from contents turned on for some libraries.
 *
 * @param {object} decided
 * @param {{ result: object, metadata: object }} decided.scored the title after current scoring
 * @param {{ placed: number | null, reason: string }} decided.off what happens to it without any switch
 * @param {object | null} decided.contents the answer of the comparison, null when there was none
 * @param {number[]} decided.libraryIds the active libraries of its kind
 * @param {(id: number) => boolean} decided.isOn whether an administrator turned the library on
 * @param {(id: number) => boolean} decided.isInUse the same, and its test passes
 * @param {object} decided.ties the operator's `rules` for two libraries as they are saved, the `report` of the last test,
 *   the `quality` that the request names, `holderIds` of the libraries that hold the title, and `neededOf` for the share
 *   that a library needs
 * @returns {{ row: number | string, placed: number | null }} `placed` is null for a title that is asked
 */
export function expectPlacement({ scored: { result, metadata }, off, contents, libraryIds, isOn, isInUse, ties }) {
  const asToday = row => ({ row, placed: off.placed }), asked = row => ({ row, placed: null }), rules = readActiveRules(ties);
  if (isKnown(result)) return expectKnown({ result, metadata, isOn, ties, rules }) ?? asToday(OTHER_ROWS.KNOWN);
  const { candidates = [], excluded = [] } = readContentsCandidates(result, metadata), unchecked = readUncheckedLibraries(result, metadata);
  const isCandidate = id => candidates.some(({ libraryId }) => libraryId === id);
  const isLeftOut = (id, reason) => excluded.some(entry => entry.libraryId === id && entry.reason === reason);
  const chosen = off.placed ?? (HOLDS_AFTER_CHOICE.has(off.reason) ? result.library.id : null);
  if (chosen === null && isStopped({ result, unchecked })) return asToday(OTHER_ROWS.STOPPED);

  /** It could not be moved back, a rule could not be checked, or a library that was left out could be the better one. */
  const place = (row, id) => {
    const behind = (contents?.result?.unreadable ?? []).filter(({ standing }) => standing === 'behind').map(({ libraryId }) => libraryId);
    const isHeld = unchecked.includes(id) || isWithoutTvdbId(metadata) ||
      excluded.some(({ libraryId, reason }) => reason === 'hard_limit_unknown' && !behind.includes(libraryId));
    return isHeld ? asked(row) : { row, placed: id };
  };
  /** By its own share, unless a rule sends the title to a library that holds the same and was left out for it. */
  const placeByShare = (row, id) => (rules.some(({ pair, ruled }) => pair.includes(id) && ruled !== id) ? asked(row) : place(row, id));

  const possible = libraryIds.filter(id => !isLeftOut(id, 'hard_limit')), free = possible.filter(isCandidate);
  const isClear = possible.every(id => isCandidate(id) || isLeftOut(id, 'hard_limit_unknown') || isLeftOut(id, 'avoid_rule'));
  if (isClear && free.length === 1) {
    const [only] = free, others = possible.filter(id => id !== only);
    if (others.length === 0 && isOn(only) && chosen === null) return place(OTHER_ROWS.ONLY_POSSIBLE, only);
    if (others.length === 0 && isOn(only) && chosen === only) return asToday(OTHER_ROWS.ONLY_POSSIBLE);
    if (others.length === 1 && isLeftOut(others[0], 'avoid_rule') && (chosen === null ? isOn(only) : isInUse(chosen))) return asked(OTHER_ROWS.ONLY_OTHER_AVOIDS);
  }

  // Two libraries with a rule lead, and together they are far enough ahead of the others.
  const leading = (contents?.result?.candidates ?? []).slice(0, 2).map(({ libraryId }) => libraryId);
  const rule = rules.find(({ pair }) => leading.length === 2 && leading.every(id => pair.includes(id)) && pair.some(isOn));
  if (rule && findPairWeaknesses(contents.result).length === 0) {
    const { pair, ruled } = rule, receives = id => isInUse(id) && sumPairShare(contents.result) >= ties.neededOf(id);
    if (chosen !== null && !pair.includes(chosen)) {
      if ((ruled === null ? pair : [ruled]).some(receives)) return asked(TIE_ROWS.ELSEWHERE);
    } else if (ruled !== null && isCandidate(ruled) && receives(ruled) && !candidates.some(({ libraryId, declared }) =>
      (libraryId === ruled && declared === 'conflict') || (declared === 'match' && !pair.includes(libraryId)))) return place(TIE_ROWS.PLACED, ruled);
  }

  const { status = 'not_run', libraryId: leader = null, reasons = [] } = contents ?? {}, isStrong = status === 'strong';
  if (chosen === null) {
    if (!isStrong) return asToday(13);
    return isInUse(leader) ? placeByShare(11, leader) : asToday(12);
  }
  if (status === 'unavailable' || status === 'not_run') return isInUse(chosen) ? asked(9) : asToday(10);
  const isEitherInUse = isInUse(chosen) || isInUse(leader);
  if (isStrong && leader === chosen) return isInUse(chosen) ? placeByShare(1, chosen) : asToday(2);
  if (isStrong) return isEitherInUse ? asked(3) : asToday(4);
  const isDeclared = candidates.some(({ libraryId, declared }) => libraryId === chosen && declared === 'match');
  if (leader !== chosen && isDeclared && String(reasons) === 'declared_elsewhere') return isEitherInUse ? asked(5) : asToday(6);
  return isInUse(chosen) ? asked(7) : asToday(8);
}

/** Why a title is asked, by the question that it shows, or by what stopped it. */
export const readAskedReason = ({ reason, result }) => (result.contents_decision?.action === 'ask' ? result.contents_decision.reason : reason);

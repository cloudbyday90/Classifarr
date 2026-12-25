/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { evaluatePresetSignals } from './policyEngineSignalScoring.mjs';
import { normalizeCombinationMode } from './policyEngineUtils.mjs';
import { evaluateNativePurposePositiveRule } from './nativePurposePositiveSemantics.mjs';
import { isUncheckableGenreRule } from './policyGenreRules.mjs';

/** Neither for nor against: only a higher score is evidence. */
const NEUTRAL_SCORE = 50;

export function scoreNativeIntentRule(rule = {}, item = {}) {
  if (!rule?.signal_type) return 0;
  if (isUncheckableGenreRule(rule, item)) return NEUTRAL_SCORE;
  const purpose = evaluateNativePurposePositiveRule(rule, item);
  if (purpose) return purpose.score;
  const values = rule.values && typeof rule.values === 'object' && !Array.isArray(rule.values) ? rule.values : {};
  return evaluatePresetSignals({
    [rule.signal_type]: { ...values,
      ...(rule.constraint_mode ? { constraint_mode: rule.constraint_mode } : {}),
      ...(rule.semantics ? { semantics: rule.semantics } : {}) },
  }, item);
}

function weighRules(rules, item) {
  return (Array.isArray(rules) ? rules : []).map(rule => {
    const weight = Number(rule?.values?.weight);
    return { score: scoreNativeIntentRule(rule, item), weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
      uncheckable: isUncheckableGenreRule(rule, item) };
  });
}

/** Existing combination math shared by admission and declared contribution. */
function combineScores(scores, combinationMode, canFail = () => true) {
  if (!scores.length) return 0;
  const mode = normalizeCombinationMode(combinationMode);
  if (mode === 'best_match') return Math.max(...scores.map(entry => entry.score));
  if (mode === 'average') return scores.reduce((total, entry) => total + entry.score, 0) / scores.length;
  if (mode === 'require_all' && scores.some(entry => entry.score <= NEUTRAL_SCORE && canFail(entry))) return 0;
  const totalWeight = scores.reduce((total, entry) => total + entry.weight, 0);
  return totalWeight > 0 ? scores.reduce((total, entry) => total + entry.score * entry.weight, 0) / totalWeight : 0;
}

export function scoreNativeIntentRules(rules, item, combinationMode) {
  return combineScores(weighRules(rules, item), combinationMode);
}

/**
 * Purpose rules also decide whether a library is considered. A rule this kind
 * of title can never answer counts as neutral like any other missing evidence,
 * but must not rule the library out: the other rules decide. When the library
 * is only considered because of that, `restsOnUncheckedRule` keeps the title
 * from being placed there without an operator.
 */
export function scoreNativePurposeRules(rules, item, combinationMode) {
  const scores = weighRules(rules, item);
  const score = combineScores(scores, combinationMode, entry => !entry.uncheckable);
  const admitted = scores.length > 0 && (score > NEUTRAL_SCORE || scores.every(entry => entry.uncheckable));
  return { score, admitted, restsOnUncheckedRule: admitted && combineScores(scores, combinationMode) <= NEUTRAL_SCORE };
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getPolicyDecisionCandidateScore } from '../utils/policyDecisionAuthority.mjs';
import { parseFiniteThreshold } from '../utils/policyThresholds.mjs';

/** The "Auto-Classify Threshold" of Settings, as it is saved now. Throws for anything that is not 1 to 100. */
async function readSavedThreshold(database) {
  const { rows: [setting] } = await database.query(
    "SELECT setting_value FROM confidence_settings WHERE setting_key = 'policy_auto_classify_threshold'");
  const threshold = parseFiniteThreshold(setting?.setting_value);
  if (threshold === null || threshold < 1 || threshold > 100) {
    throw new Error('The saved threshold for automatic placement is missing or is not a percentage');
  }
  return threshold;
}

/**
 * Whether a title is certain enough for its policy and for the threshold saved in Settings. A second look at a title
 * keeps the higher confidence of both looks, which can be the one for another library, so the score of the chosen
 * library itself counts when it is lower. Throws when a threshold is unknown, because then nobody can tell.
 *
 * @param {{ query: Function }} database
 * @param {{ result: object, policyThreshold: number | null }} placement
 */
export async function reachesAutomaticThresholds(database, { result, policyThreshold }) {
  if (typeof policyThreshold !== 'number') throw new Error('The policy of the chosen library has no threshold for automatic placement');
  const savedThreshold = await readSavedThreshold(database);
  const confidence = Math.min(result.confidence, getPolicyDecisionCandidateScore(result.policyResult, result.library) ?? 100);
  return confidence >= Math.max(policyThreshold, savedThreshold);
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { LIBRARY_RULES_ANSWER_IDS } from './contentsPlacementIds.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS, createContentsEvaluationCollector, readContentsCandidates, readUncheckedLibraries } from './libraryContentsCandidates.mjs';
import { policyEngine } from './policyEngine.mjs';
import { policyExclusionService } from './policyExclusionService.mjs';

const KEPT_OUT = new Set([EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT, EXCLUDED_LIBRARY_REASON_IDS.AVOID_RULE]);

/**
 * Reads the rules of one library like for any other title, so that a known title gets the same answer. A library
 * without a policy has no rule that could keep a title out. Throws when the policies can't be read.
 *
 * @param {object} metadata the title
 * @param {number} libraryId
 * @returns {Promise<string>} one of LIBRARY_RULES_ANSWER_IDS
 */
export async function checkLibraryRules(metadata, libraryId, { engine = policyEngine, exclusions = policyExclusionService } = {}) {
  const policies = (await engine.getActivePolicies()).filter(policy => policy.library_id === libraryId);
  const collector = createContentsEvaluationCollector(metadata);
  for (const policy of policies) collector.record(policy, await engine.evaluatePolicy(policy, metadata));
  const policyResult = collector.attachTo({
    ...exclusions.detectPolicyConstraintConflicts(policies, [], metadata),
    languageConflicts: exclusions.detectLanguageConflicts(policies, [], (metadata.original_language || '').toLowerCase()).languageConflicts,
  });
  const { excluded } = readContentsCandidates({ policyResult });
  if (excluded.some(({ reason }) => KEPT_OUT.has(reason))) return LIBRARY_RULES_ANSWER_IDS.EXCLUDED;
  return excluded.length > 0 || readUncheckedLibraries({ policyResult }).length > 0 ? LIBRARY_RULES_ANSWER_IDS.NOT_CHECKED : LIBRARY_RULES_ANSWER_IDS.ALLOWED;
}

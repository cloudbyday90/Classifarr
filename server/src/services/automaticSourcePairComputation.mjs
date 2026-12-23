/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { describeInventorySnapshotDigests } from './inventoryDescriptionSnapshotDigests.mjs';
import { updateInventoryVectorFingerprint } from './inventoryVectorFingerprint.mjs';
import { evaluateSourceDescriptionPair } from './sourceDescriptionPairedEvaluation.mjs';
import { freezeAutomaticSourcePairCohort, AUTOMATIC_SOURCE_PAIR_OPTIONS } from './automaticSourcePairCohort.mjs';
import { projectAutomaticSourcePairReport, readAutomaticSourcePairReport } from './automaticSourcePairReport.mjs';
import { adjudicationBatchDigest } from './cachedAdjudicationContract.mjs';

/** Private input stays within this fixed computation; only bounded aggregate output escapes. */
export function computeAutomaticSourcePair(snapshot, state, { evaluate = evaluateSourceDescriptionPair } = {}) {
  const started = performance.now();
  const { source, identity } = snapshot.inputs;
  const frozen = freezeAutomaticSourcePairCohort(source, state, snapshot.observedAt);
  const fingerprint = fingerprintAutomaticSourcePairInputs(snapshot, frozen);
  const unchanged = frozen.reason === 'reused' && state?.status === 'complete' && state.input_fingerprint === fingerprint &&
    readAutomaticSourcePairReport(state.report) !== null && (!source.policies ||
      (state.report.version === 'automatic_source_pair.v3' && state.report.policyReplay?.version === 'automatic_policy_replay.v2'));
  const report = unchanged ? state.report : projectAutomaticSourcePairReport(
    evaluate(source, identity, AUTOMATIC_SOURCE_PAIR_OPTIONS, { fixedSampleKeys: frozen.fixedSampleKeys }),
    frozen.reason, Math.ceil(performance.now() - started));
  return { fingerprint, report, unchanged, cohort: frozen.cohort, cohortCreatedAt: frozen.cohortCreatedAt };
}

/**
 * Logical evidence identity; Map transport order is not evidence drift. Vectors are hashed as exact
 * numbers rather than JSON text: this also runs on the main thread, where the text form took most of a second.
 */
export function fingerprintAutomaticSourcePairInputs(snapshot, frozen) {
  const { source, identity, configuration } = snapshot.inputs;
  const hash = createHash('sha256').update(JSON.stringify({ revision: 'automatic_source_pair.v3:cached_adjudication_v3:history_v3:fold_purpose_v1:vector_float64_v1',
    identity, configuration, cohort: frozen.cohort, cohortCreatedAt: frozen.cohortCreatedAt,
    adjudicationConfig: source.adjudicationConfig, adjudicationBatch: adjudicationBatchDigest(source.adjudicationBatch),
    adjudicationSelectionOffset: source.adjudicationSelectionOffset ?? 0,
    policies: source.policies, policySourceRevisions: source.policySourceRevisionRows,
    snapshot: describeInventorySnapshotDigests(source, new Map()), vectors: source.vectors.size }));
  updateInventoryVectorFingerprint(hash, source.vectors, identity.dimensions);
  for (const row of source.rows) hash.update(JSON.stringify(row)).update('\n');
  for (const row of source.operatorFeedbackRows) hash.update(JSON.stringify(row)).update('\n');
  return hash.digest('hex');
}

/** Stable survey/history scope: response backfill and cursor movement are not evidence drift. */
export function fingerprintSourcePairEvidence(snapshot, frozen) {
  return fingerprintAutomaticSourcePairInputs({ ...snapshot, inputs: { ...snapshot.inputs,
    source: { ...snapshot.inputs.source, adjudicationBatch: null, adjudicationSelectionOffset: 0 } } }, frozen);
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { normalizeDatabaseBigintId } from '../../services/databaseIntegerValues.mjs';
import { REBUILD_CAPTURE_REASON } from '../../services/policyRollbackSnapshotRebuildProvenance.mjs';

/*
 * Rows of a library rebuild, as the earlier rebuild writer stored them. Nothing in the app writes them any more,
 * but backup restore, snapshot retention and the lifecycle reports still read them.
 */

const first = ({ rows }) => rows[0];
const id = value => normalizeDatabaseBigintId(value);

function acceptedFingerprints(transition) {
  return {
    transitionFingerprint: transition.transitionFingerprint.fingerprint,
    proposalFingerprint: transition.proposalFingerprint.fingerprint,
    rollbackPlanFingerprint: transition.rollbackPlanFingerprint.fingerprint,
  };
}

/** The rollback snapshot, its creation event and the execution gate that joins them. */
export function insertLibraryRebuildCapture(db, { policyId, intentId, args: { transition, now } }) {
  const { acceptance, policyContext: { libraryId }, replayProtection: { idempotencyKey } } = transition;
  const { snapshot: plan } = transition.rollbackWindowPlan;
  const fingerprints = acceptedFingerprints(transition);
  const { transitionFingerprint, proposalFingerprint, rollbackPlanFingerprint } = fingerprints;

  return db.withTransaction(async client => {
    const run = first(await client.query(`SELECT id, verifier_fingerprint FROM policy_migration_verification_runs
      WHERE policy_id = $1 AND acceptance_transition_fingerprint = $2`, [policyId, transitionFingerprint]));
    const snapshotId = id(first(await client.query(`INSERT INTO policy_intent_rollback_snapshots
      (intent_id, policy_id, snapshot_version, snapshot_payload, payload_redacted, restore_path, expires_at)
      VALUES ($1, $2, $3, $4::jsonb, FALSE, $5, $6) RETURNING id`,
    [intentId, policyId, plan.snapshotVersion, JSON.stringify({
      policy_id: policyId, library_id: libraryId, captured_at: now.toISOString(),
      restore_sections: plan.payloadSections.map(({ sectionId }) => sectionId),
      legacy_policy: {}, presets: [], routing_target: null,
      acceptance: {
        transition_fingerprint: transitionFingerprint, proposal_fingerprint: proposalFingerprint,
        rollback_plan_fingerprint: rollbackPlanFingerprint, actor_source_id: acceptance.actorSourceId,
        actor_reference: acceptance.actorReference, accepted_at: acceptance.acceptedAt,
      },
    }), plan.restorePath, plan.expiresAt])).id);
    const migrationEventId = id(first(await client.query(`INSERT INTO policy_intent_migration_events
      (intent_id, policy_id, event_type, actor_type, source_version, target_version, reason_code, metadata)
      VALUES ($1, $2, 'rollback_snapshot_created', 'operator', $3, $3, $4, $5::jsonb) RETURNING id`,
    [intentId, policyId, plan.snapshotVersion, REBUILD_CAPTURE_REASON, JSON.stringify({
      ...fingerprints, idempotencyKey, snapshotId, originalIntentId: id(intentId),
      verificationRunId: id(run.id), verificationRunFingerprint: run.verifier_fingerprint,
      actorSourceId: acceptance.actorSourceId, actorReference: acceptance.actorReference,
    })])).id);
    const gateId = id(first(await client.query(`INSERT INTO policy_library_rebuild_execution_gates
      (policy_id, intent_id, library_id, state, idempotency_key, transition_fingerprint, proposal_fingerprint,
       rollback_plan_fingerprint, verification_run_id, verification_run_fingerprint, actor_source_id, actor_reference,
       acceptance_expires_at, rollback_snapshot_id, migration_event_id, created_at, updated_at)
      VALUES ($1, $2, $3, 'snapshot_persisted', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15) RETURNING id`,
    [policyId, intentId, libraryId, idempotencyKey, transitionFingerprint, proposalFingerprint, rollbackPlanFingerprint,
      run.id, run.verifier_fingerprint, acceptance.actorSourceId, acceptance.actorReference, acceptance.expiresAt,
      snapshotId, migrationEventId, now.toISOString()])).id);
    return { intentId: id(intentId), verificationRunId: id(run.id), snapshotId, migrationEventId, gateId };
  });
}

/** The intent that replaced the captured one, its event, and the completed execution gate. */
export function insertLibraryRebuildReplacement(db, { policyId, intentId, args: { transition, now } }, capture) {
  const { policyContext: { libraryId } } = transition;

  return db.withTransaction(async client => {
    const previous = first(await client.query(`UPDATE policy_intents SET active = FALSE WHERE id = $1
      RETURNING schema_version, intent_version`, [intentId]));
    const replacementIntentId = id(first(await client.query(`INSERT INTO policy_intents
      (policy_id, library_id, schema_version, intent_version, active, source, inference_state, validation_status, accepted_at)
      VALUES ($1, $2, $3, $4, TRUE, 'native_intent', 'inferred', 'valid', $5) RETURNING id`,
    [policyId, libraryId, previous.schema_version, previous.intent_version + 1, now.toISOString()])).id);
    await client.query('UPDATE policy_intents SET replaced_by_intent_id = $1 WHERE id = $2', [replacementIntentId, intentId]);
    await client.query(`INSERT INTO policy_intent_rules (intent_id, collection, intent_role, signal_type, operator,
        values, constraint_mode, semantics, source, inference_state)
      VALUES ($1, 'purpose', 'purpose', 'studios', 'require_any', '{"require_any":["Example Studio"]}'::jsonb,
        'advisory', 'identity', 'library_rebuild', 'inferred')`, [replacementIntentId]);
    const run = first(await client.query('SELECT verifier_fingerprint FROM policy_migration_verification_runs WHERE id = $1',
      [capture.verificationRunId]));
    const replacementEventId = id(first(await client.query(`INSERT INTO policy_intent_migration_events
      (intent_id, policy_id, event_type, actor_type, source_version, target_version, reason_code, metadata)
      VALUES ($1, $2, 'library_rebuild_replacement_applied', 'operator', $3, $4, 'library_rebuild_replacement_applied', $5::jsonb)
      RETURNING id`,
    [replacementIntentId, policyId, previous.intent_version, previous.intent_version + 1, JSON.stringify({
      ...acceptedFingerprints(transition), executionGateId: capture.gateId, originalIntentId: id(intentId),
      replacementIntentId, rollbackSnapshotId: capture.snapshotId,
      verificationRunId: capture.verificationRunId, verificationRunFingerprint: run.verifier_fingerprint,
    })])).id);
    await client.query(`UPDATE policy_library_rebuild_execution_gates SET state = 'replacement_applied',
      replacement_intent_id = $2, replacement_event_id = $3, replacement_applied_at = $4, updated_at = $4 WHERE id = $1`,
    [capture.gateId, replacementIntentId, replacementEventId, now.toISOString()]);
    return { gateId: capture.gateId, replacementIntentId, replacementEventId };
  });
}

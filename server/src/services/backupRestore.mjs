import { createLogger } from '../utils/logger.mjs';
import { learningPatternEvidenceAdapter } from './learningPatternEvidenceAdapter.mjs';
import { classificationEvidenceRepository } from './classificationEvidenceRepository.mjs';
import { validateBackupRestoreReferences } from './backupRestoreReferences.mjs';
import { resetEvidenceGapAuditForRestore } from './evidenceGapAuditRestore.mjs';
import { resetPurposeEvaluationForRestore } from './purposeEvaluationRestore.mjs';
import { resetLibraryContentsForRestore } from './libraryContentsRestore.mjs';
import { resetFeedbackReviewReferences } from './feedbackReviewMaintenance.mjs';
import { restoreLibraryArrMappings } from './backupRestoreDestinations.mjs';
import {
  resetNativeIntentReconciliationSchedulingState,
} from './nativeIntentReconciliationLifecyclePersistence.mjs';
import {
  resetHeldOutSemanticStudyLifecycleStateForRestore,
} from './heldOutSemanticStudyLifecycleRestoreReset.mjs';
import {
  resetPolicyCandidateCorrectionPolicyChangeReviewHistorySummaryForRestore,
} from './policyCandidateCorrectionPolicyChangeReviewHistorySummaryPersistence.mjs';
import {
  restoreConfidenceSettings,
  restoreMediaServers,
  restoreRadarrConfigs,
  restoreSonarrConfigs,
  restoreLibraries,
  restoreLibraryPolicies,
  restoreLibraryCustomRules,
  restoreLabelPresets,
  restoreScheduledTasks,
  restoreAutoLearnedPreferences,
  restoreLearningPatterns,
  restoreClassificationEvidence,
  restoreNativePolicyIntentStorage,
  restorePathMappings,
  restoreOllamaConfig,
  restoreTmdbConfig,
  restoreOmdbConfig,
  restoreWebhookConfig,
  restoreSettings,
  restoreLibraryLabels,
  restoreLibraryTieRules
} from './backupRestoreTables.mjs';

const logger = createLogger('BackupRestore');

/** An outcome-linked decision cannot remain after its operational observation. */
export async function clearPolicyChangeDecisionRecordForRestore(client) {
  await client.query('DELETE FROM policy_candidate_correction_policy_change_decision_records');
}

/** The aggregate review signal is operational and must restart after restore. */
export async function clearPolicyChangeReviewHistorySummaryForRestore(client) {
  await resetPolicyCandidateCorrectionPolicyChangeReviewHistorySummaryForRestore({ client });
}

/** An operational outcome baseline cannot survive any configuration restore. */
export async function clearPolicyChangeOutcomeObservationForRestore(client) {
  await clearPolicyChangeReviewHistorySummaryForRestore(client);
  await clearPolicyChangeDecisionRecordForRestore(client);
  await client.query('DELETE FROM policy_candidate_correction_policy_change_outcome_observations');
}

export async function clearExistingConfig(client) {
  // Refresh outbox rows describe runtime work rather than portable policy
  // configuration. Replace restore starts from a clean operational queue.
  await client.query('DELETE FROM policy_profile_refresh_outbox');
  await client.query('DELETE FROM profile_refresh_worker_progress');
  await client.query('DELETE FROM policy_native_profile_refresh_circuits');
  // Runtime identity admissions are not user configuration. Their append-only
  // guard permits deletion only while a replace restore explicitly opts in.
  await client.query(
    "SELECT set_config('classifarr.policy_identity_evidence_admission_maintenance', 'replace_restore', true)"
  );
  await client.query('DELETE FROM policy_identity_evidence_admissions');
  // Runtime idempotency receipts must not survive a replace restore. The
  // database guard permits this one transaction-local maintenance action only.
  await client.query(
    "SELECT set_config('classifarr.policy_authorized_outcome_receipt_maintenance', 'replace_restore', true)"
  );
  await client.query('DELETE FROM policy_authorized_outcome_source_event_receipts');
  // Native intent change receipts are operational retry state, not portable
  // configuration. Clear them before their referenced intent/event rows only
  // through the transaction-local append-only maintenance permit.
  await client.query(
    "SELECT set_config('classifarr.policy_native_intent_change_receipt_maintenance', 'replace_restore', true)"
  );
  // A policy-change outcome observation is a short-lived operational baseline.
  // It is neither portable configuration nor valid after replacing policy
  // state, so clear it before its internal receipt reference is discarded.
  await clearPolicyChangeOutcomeObservationForRestore(client);
  await client.query('DELETE FROM policy_native_intent_change_receipts');
  // Capability receipts are actor-scoped operational history and are not
  // portable backup configuration. Clear them only through their database
  // append-only maintenance permit during this replacement transaction.
  await client.query(
    "SELECT set_config('classifarr.verification_capability_receipt_maintenance', 'replace_restore', true)"
  );
  await client.query('DELETE FROM candidate_bound_verification_capability_receipts');
  await client.query(
    "SELECT set_config('classifarr.policy_migration_verification_run_maintenance', 'replace_restore', true)"
  );
  await client.query('DELETE FROM policy_native_intent_reconciliation_states');
  await client.query('DELETE FROM policy_native_intent_reconciliation_outcomes');
  await client.query('DELETE FROM policy_native_intent_reconciliation_runs');
  await client.query('DELETE FROM policy_native_intent_reconciliation_holds');
  await client.query('DELETE FROM policy_observed_evidence_provenance_snapshots');
  await client.query('DELETE FROM policy_initial_intent_establishments');
  await client.query('DELETE FROM policy_intent_validation_status');
  await client.query('DELETE FROM policy_library_rebuild_execution_gates');
  await client.query('DELETE FROM policy_migration_verification_runs');
  await client.query('DELETE FROM policy_intent_rollback_snapshots');
  await client.query('DELETE FROM policy_intent_migration_events');
  await client.query('DELETE FROM policy_intent_template_applications');
  await client.query('DELETE FROM policy_intent_routing_targets');
  await client.query('DELETE FROM policy_intent_rules');
  await client.query('DELETE FROM policy_intents');
  await client.query('DELETE FROM library_custom_rules');
  await client.query('DELETE FROM library_labels');
  await client.query('DELETE FROM library_policies');
  await client.query('DELETE FROM auto_learned_preferences');
  await learningPatternEvidenceAdapter.purgeAll({ client });
  await classificationEvidenceRepository.purgeAll({ client });
  await client.query('DELETE FROM scheduled_tasks');
  await client.query('DELETE FROM path_mappings');
  await client.query('DELETE FROM label_presets');
  await client.query('DELETE FROM library_arr_mappings');
  await client.query('DELETE FROM library_tie_rules');
  // Successful classification history is not part of a configuration backup.
  // Retain completed AND routed destinations: deleting a routed library otherwise
  // silently nulls its historical identity through the foreign key.
  await client.query(
    `DELETE FROM libraries
     WHERE id > 0
       AND NOT EXISTS (
         SELECT 1
         FROM classification_history
         WHERE classification_history.library_id = libraries.id
           AND classification_history.status IN ('completed', 'routed')
       )`
  );
  // History-retained libraries must not reference connections being removed.
  // Restored libraries receive their new links later in this same transaction.
  await client.query('UPDATE libraries SET arr_type = NULL, arr_id = NULL WHERE arr_id IS NOT NULL');
  await client.query('DELETE FROM radarr_config');
  await client.query('DELETE FROM sonarr_config');
  // Deleting a media server cascades to its libraries, so apply the same
  // history-integrity protection to their parent records.
  await client.query(
    `DELETE FROM media_server
     WHERE NOT EXISTS (
       SELECT 1
       FROM libraries
       JOIN classification_history
         ON classification_history.library_id = libraries.id
       WHERE libraries.media_server_id = media_server.id
         AND classification_history.status IN ('completed', 'routed')
     )`
  );
  logger.info('Cleared existing configuration');
}

export async function restoreAllTables(client, backupData, mode, { createSystemApiKey = null } = {}) {
  // Validate the portable reference graph before any reset or configuration write.
  validateBackupRestoreReferences(backupData?.data);
  await resetEvidenceGapAuditForRestore(client);
  await resetPurposeEvaluationForRestore(client);
  await resetLibraryContentsForRestore(client);
  // Restored configuration must not retain a pre-restore finalization claim.
  await client.query('UPDATE adjudication_capture_budget SET finalization_attempt_id=NULL WHERE singleton=true');
  await resetFeedbackReviewReferences(client);
  // The lifecycle audit state is a derived aggregate cursor, rather than
  // portable configuration. Reset it in the same transaction as every restore
  // so the passive re-audit observes the restored durable evidence.
  await resetHeldOutSemanticStudyLifecycleStateForRestore({ client });

  if (mode === 'replace') {
    await clearExistingConfig(client);
  } else {
    // Any restore may change the configuration being observed. The aggregate
    // baseline is therefore invalid even when a merge retains existing rows.
    await clearPolicyChangeOutcomeObservationForRestore(client);
  }

  await restoreConfidenceSettings(client, backupData.data.confidenceSettings);
  const serverIdMap = await restoreMediaServers(client, backupData.data.mediaServers);
  const arrIdMaps = {
    radarr: await restoreRadarrConfigs(client, backupData.data.radarrConfigs, serverIdMap),
    sonarr: await restoreSonarrConfigs(client, backupData.data.sonarrConfigs, serverIdMap),
  };

  const libraryIdMap = await restoreLibraries(client, backupData.data.libraries, serverIdMap, arrIdMaps);
  await restoreLibraryArrMappings(client, backupData.data.libraryArrMappings, libraryIdMap, arrIdMaps);

  const policyIdMap = await restoreLibraryPolicies(client, backupData.data.libraryPolicies, libraryIdMap);
  const nativePolicyIntentStats = await restoreNativePolicyIntentStorage(
    client,
    {
      policyIntents: backupData.data.policyIntents,
      policyIntentRules: backupData.data.policyIntentRules,
      policyIntentRoutingTargets: backupData.data.policyIntentRoutingTargets,
      policyIntentTemplateApplications: backupData.data.policyIntentTemplateApplications,
      policyIntentMigrationEvents: backupData.data.policyIntentMigrationEvents,
      policyIntentRollbackSnapshots: backupData.data.policyIntentRollbackSnapshots,
      policyIntentValidationStatus: backupData.data.policyIntentValidationStatus,
      policyInitialIntentEstablishments:
        backupData.data.policyInitialIntentEstablishments,
      policyObservedEvidenceProvenanceSnapshots:
        backupData.data.policyObservedEvidenceProvenanceSnapshots,
      policyNativeIntentReconciliationRuns:
        backupData.data.policyNativeIntentReconciliationRuns,
      policyNativeIntentReconciliationOutcomes:
        backupData.data.policyNativeIntentReconciliationOutcomes,
      policyNativeIntentReconciliationStates:
        backupData.data.policyNativeIntentReconciliationStates,
      policyNativeIntentReconciliationHolds:
        backupData.data.policyNativeIntentReconciliationHolds,
    },
    { policyIdMap, libraryIdMap, arrIdMaps }
  );
  const reconciliationSchedulingStatesDiscarded =
    await resetNativeIntentReconciliationSchedulingState({ client });
  await restoreLibraryCustomRules(client, backupData.data.libraryCustomRules, libraryIdMap);
  const labelIdMap = await restoreLabelPresets(client, backupData.data.labelPresets);
  await restoreScheduledTasks(client, backupData.data.scheduledTasks, libraryIdMap);
  await restoreAutoLearnedPreferences(client, backupData.data.autoLearnedPreferences, libraryIdMap, policyIdMap);
  await restoreLearningPatterns(client, backupData.data.learningPatterns, libraryIdMap);
  await restoreClassificationEvidence(client, backupData.data.classificationEvidence, libraryIdMap);
  await restorePathMappings(client, backupData.data.pathMappings);
  await restoreOllamaConfig(client, backupData.data.ollamaConfig);
  await restoreTmdbConfig(client, backupData.data.tmdbConfig);
  await restoreOmdbConfig(client, backupData.data.omdbConfig);
  await restoreWebhookConfig(client, backupData.data.webhookConfig);
  await restoreSettings(client, backupData.data.settings);
  await restoreLibraryLabels(client, backupData.data.libraryLabels, libraryIdMap, labelIdMap);
  await restoreLibraryTieRules(client, backupData.data.libraryTieRules, libraryIdMap);

  let newApiKey = null;
  if (createSystemApiKey) {
    // Only the HTTP composition supplies a key factory; headless code has no secret-store dependency.
    const { key, keyHash: apiKeyHash, prefix: apiKeyPrefix } = createSystemApiKey();
    newApiKey = key;
    await client.query(
      `INSERT INTO api_keys (name, key_hash, key_prefix, permissions, is_active)
       VALUES ($1, $2, $3, $4, $5)`,
      ['Restored System API Key', apiKeyHash, apiKeyPrefix, 'admin', true]
    );
  }

  return {
    newApiKey,
    stats: {
      librariesRestored: backupData.data.libraries?.length || 0,
      policiesRestored: backupData.data.libraryPolicies?.length || 0,
      policyIntentsRestored: nativePolicyIntentStats.intentsRestored,
      policyIntentRulesRestored: nativePolicyIntentStats.intentRulesRestored,
      policyIntentRoutingTargetsRestored: nativePolicyIntentStats.routingTargetsRestored,
      policyIntentTemplateApplicationsRestored: nativePolicyIntentStats.templateApplicationsRestored,
      policyIntentMigrationEventsRestored: nativePolicyIntentStats.migrationEventsRestored,
      policyIntentRollbackSnapshotsRestored: nativePolicyIntentStats.rollbackSnapshotsRestored,
      policyIntentValidationStatusRestored: nativePolicyIntentStats.validationStatusesRestored,
      policyInitialIntentEstablishmentsRestored:
        nativePolicyIntentStats.initialIntentEstablishmentsRestored,
      policyObservedEvidenceProvenanceSnapshotsRestored:
        nativePolicyIntentStats.observedEvidenceProvenanceSnapshotsRestored,
      policyNativeIntentReconciliationRunsRestored:
        nativePolicyIntentStats.reconciliationRunsRestored,
      policyNativeIntentReconciliationOutcomesRestored:
        nativePolicyIntentStats.reconciliationOutcomesRestored,
      policyNativeIntentReconciliationStatesRestored:
        nativePolicyIntentStats.reconciliationStatesRestored,
      policyNativeIntentReconciliationStatesDiscarded:
        nativePolicyIntentStats.reconciliationStatesDiscarded +
        reconciliationSchedulingStatesDiscarded,
      policyNativeIntentReconciliationHoldsRestored:
        nativePolicyIntentStats.reconciliationHoldsRestored,
      policyNativeIntentReconciliationHoldsRehydrated:
        nativePolicyIntentStats.reconciliationHoldsRehydrated,
      rulesRestored: backupData.data.libraryCustomRules?.length || 0,
      patternsRestored: backupData.data.learningPatterns?.length || 0,
      classificationEvidenceRestored: backupData.data.classificationEvidence?.length || 0
    }
  };
}

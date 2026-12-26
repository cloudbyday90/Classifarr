<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors
  
  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <Modal
    v-model="isOpen"
    :title="modalTitle"
    :restore-focus="restoreFocusAfterClose"
    class="max-w-6xl"
  >
    <div class="space-y-6">
      <PolicyNativeCreateHandoff
        v-if="nativeCreateHandoff"
        ref="nativeCreateHandoffRef"
        :handoff="nativeCreateHandoff"
        @done="defer"
      />

      <template v-else>
        <div id="policy-builder-library-context">
          <PolicyBuilderLibraryContext
            :library="currentLibrary"
            :profile="libraryProfile"
            :genre-summary="libraryProfileGenreSummary"
            :freshness="libraryProfileFreshness"
            :loading="libraryProfileLoading"
            :show-freshness="!experienceMode.isNativeView"
          />
        </div>

        <PolicyGenreCheckNotice
          :checks="genreChecks"
          :failed="genreChecksFailed"
          :media-type="currentLibrary?.media_type || ''"
        />

        <PolicyNativePolicySummary
          v-if="experienceMode.isNativeView"
          :policy="policy"
          :purpose-change-command="nativePurposeChangeCommand"
          :readiness-summary="nativeReadinessSummary"
          :loading="nativeReadinessLoading"
          :error="nativeReadinessError"
        />

        <PolicyAutomaticThresholdSetting
          v-if="experienceMode.isNativeView"
          class="rounded-lg border border-gray-700 p-4"
          :policy-id="Number(policy?.id)"
          :library-name="currentLibrary?.name || 'this library'"
          :threshold="nativeThreshold"
          :may-change="isAdministrator"
          :reload="reloadAfterThresholdChange"
        />
        <PolicyAutomaticThresholdField
          v-else-if="experienceMode.isLegacyEdit"
          v-model="form.auto_classify_threshold"
          :saved="savedAutomaticThreshold"
          :problem="automaticThresholdProblem"
        />

        <PolicyNativeIntentPurposeChangeSurface
          v-if="experienceMode.isNativeView"
          ref="purposeChangeSurface"
          :policy-id="Number(policy?.id)"
          :library-name="currentLibrary?.name || ''"
          @authority-refreshed="refreshNativePurposeAuthority"
        />

        <PolicyNativePolicyRecoveryNotice v-else-if="experienceMode.isNativeRecovery" />

        <PolicyBuilderWorkflowShell
          v-if="experienceMode.isNativeCreate"
          :workflow-read="operatorWorkflowRead"
          :workflow-presentation="operatorWorkflowPresentation"
          :loading="operatorWorkflowLoading"
          :saving="saving"
          :error="operatorWorkflowError"
          :accepted-signals="acceptedIntentSignals"
          :constraint-draft-commands="constraintDraftCommands"
          :selection-enabled="experienceMode.isNativeCreate"
          :active-empty-state-action-id="activeEmptyStateActionId"
          :empty-state-action-feedback="emptyStateActionFeedback"
          :custom-entry-busy="customIntentSignalValidationLoading"
          :custom-entry-error="customIntentSignalValidationError"
          :custom-entry-message="customIntentSignalValidationMessage"
          @draft-command-plan="applyIntentSignalCommandPlan"
          @constraint-draft-command-plan="applyConstraintDraftCommandPlan"
          @clear-constraint-draft="resetConstraintDraft"
          @validate-custom-signal="validateActiveCustomIntentSignal"
          @empty-state-action="handleEmptyStateAction"
        />

        <PolicyCompatibilityMaintenanceSurface
          v-else-if="experienceMode.isLegacyEdit"
          :preset-migration-notice="presetMigrationNotice"
          :selected-presets="selectedPresets"
          :all-presets="allPresets"
          :intent-draft="intentDraft"
          :profile-purpose-suggestion="compatibilityPurposeSuggestion"
          :profile-purpose-suggestion-feedback="compatibilityPurposeSuggestionFeedback"
          :available-genres="availableGenres"
          :available-genre-options="availableGenreOptions"
          :available-ratings="availableRatings"
          :purpose-coverage-preflight="purposeCoveragePreflight"
          :purpose-coverage-preflight-loading="purposeCoveragePreflightLoading"
          :purpose-coverage-preflight-error="purposeCoveragePreflightError"
          :purpose-coverage-preflight-available="purposeCoveragePreflightAvailable"
          :cohort-simulation="cohortSimulation"
          :cohort-simulation-loading="cohortSimulationLoading"
          :cohort-simulation-error="cohortSimulationError"
          :cohort-simulation-available="cohortSimulationAvailable"
          :destination-competition-preview="destinationCompetitionPreview"
          :destination-competition-preview-loading="destinationCompetitionPreviewLoading"
          :destination-competition-preview-error="destinationCompetitionPreviewError"
          :destination-competition-preview-available="destinationCompetitionPreviewAvailable"
          @dismiss-migration-notice="dismissPresetMigrationNotice"
          @draft-add-signal="addIntentSignal"
          @draft-remove-signal-value="removeIntentSignalValue"
          @draft-set-signal-config="setIntentSignalConfig"
          @draft-clear-signal-config="clearIntentSignalConfig"
          @apply-profile-purpose-suggestion="applyCompatibilityProfilePurposeSuggestion"
          @preflight-purpose-coverage="preflightPurposeCoverage"
          @simulate-policy-cohort="simulatePolicyCohort"
          @preview-destination-competition="previewDestinationCompetition"
        />
      </template>
    </div>

    <template
      v-if="!nativeCreateHandoff && !experienceMode.isNativeView && !experienceMode.isNativeRecovery"
      #footer
    >
      <PolicyBuilderFooterActions
        :boundary="saveBoundary"
        :saving="saving"
        :save-feedback="saveFeedback"
        @defer="defer"
        @save="save"
      />
    </template>
  </Modal>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, toRef, watch } from 'vue'
import { isNavigationFailure, useRouter } from 'vue-router'
import Modal from '@/components/common/Modal.vue'
import { getPolicy } from '@/api/policiesApi'
import PolicyAutomaticThresholdField from '@/components/policies/PolicyAutomaticThresholdField.vue'
import PolicyAutomaticThresholdSetting from '@/components/policies/PolicyAutomaticThresholdSetting.vue'
import PolicyCompatibilityMaintenanceSurface from '@/components/policies/PolicyCompatibilityMaintenanceSurface.vue'
import PolicyBuilderFooterActions from '@/components/policies/PolicyBuilderFooterActions.vue'
import PolicyBuilderWorkflowShell from '@/components/policies/PolicyBuilderWorkflowShell.vue'
import PolicyGenreCheckNotice from '@/components/policies/PolicyGenreCheckNotice.vue'
import PolicyNativeCreateHandoff from '@/components/policies/PolicyNativeCreateHandoff.vue'
import PolicyNativePolicyRecoveryNotice from '@/components/policies/PolicyNativePolicyRecoveryNotice.vue'
import PolicyNativeIntentPurposeChangeSurface from '@/components/policies/PolicyNativeIntentPurposeChangeSurface.vue'
import PolicyNativePolicySummary from '@/components/policies/PolicyNativePolicySummary.vue'
import PolicyBuilderLibraryContext from '@/components/policies/PolicyBuilderLibraryContext.vue'
import { useAdministrator } from '@/composables/useAdministrator'
import { usePolicyBuilderReferenceData } from '@/composables/usePolicyBuilderReferenceData'
import { usePolicyBuilderState } from '@/composables/usePolicyBuilderState'
import { usePolicyOperatorWorkflow } from '@/composables/usePolicyOperatorWorkflow'
import { usePolicyNativeReadinessSummary } from '@/composables/usePolicyNativeReadinessSummary'
import { usePolicyIntentSignalDraft } from '@/composables/usePolicyIntentSignalDraft'
import { usePolicyIntentConstraintDraft } from '@/composables/usePolicyIntentConstraintDraft'
import { usePolicyGenreChecks } from '@/composables/usePolicyGenreChecks'
import { usePolicyNativeCreateAction } from '@/composables/usePolicyNativeCreateAction'
import { usePolicyNativeCreateHandoff } from '@/composables/usePolicyNativeCreateHandoff'
import { usePolicyPurposeCoveragePreflight } from '@/composables/usePolicyPurposeCoveragePreflight'
import { usePolicyCohortSimulation } from '@/composables/usePolicyCohortSimulation'
import { usePolicyDestinationCompetitionPreview } from '@/composables/usePolicyDestinationCompetitionPreview'
import { buildPolicyBuilderSaveBoundary } from '@/utils/policyBuilderActionBoundary'
import { buildPolicyBuilderExperienceMode } from '@/utils/policyBuilderExperienceMode'
import { clonePolicyIntentDraftForWrite } from '@/utils/policyIntentWritePreflight'
import {
  listAcceptedSignalGenres,
  listPolicyDraftGenres,
  listStoredIntentGenres,
} from '@/utils/policyGenreNames'
import { buildNativePolicyCreatePayload } from '@/utils/policyNativeCreatePayload'
import {
  POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS,
  POLICY_AUTHORING_ACTION_IDS,
  buildPolicyAuthoringActionFailureFeedback,
  buildPolicyAuthoringActionFeedback,
} from '@/utils/policyAuthoringActionFeedback'
import {
  clearRouteFocusHandoff,
  requestRouteFocusHandoff,
} from '@/utils/routeFocusHandoff'

const props = defineProps({
  modelValue: {
    type: Boolean,
    required: true,
  },
  policy: {
    type: Object,
    default: null,
  },
  libraryId: {
    type: Number,
    default: null,
  },
  submitPolicy: {
    type: Function,
    default: null,
  },
  compatibilityPurposeSuggestion: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits({
  'update:modelValue': value => typeof value === 'boolean',
  save: payload => Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload),
  'native-policy-created': policyId => Number.isInteger(policyId) && policyId > 0,
  close: () => true,
})

const router = useRouter()
const compatibilitySaving = ref(false)
const compatibilitySaveFeedback = ref(null)
const nativeCreateHandoffRef = ref(null)
const activeEmptyStateActionId = ref('')
const emptyStateActionFeedback = ref(null)
const restoreFocusAfterClose = ref(true)
const nativePurposeChangeCommand = ref(null)
const compatibilityPurposeSuggestionFeedback = ref('')

const isOpen = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val)
})

const modalTitle = computed(() => {
  if (nativeCreateHandoff.value) return 'Policy created'

  const libraryName = currentLibrary.value?.name || 'New'
  return `${libraryName} Policy`
})

const referenceData = usePolicyBuilderReferenceData()
const {
  libraries,
  allPresets,
  libraryProfile,
  libraryProfileLoading,
  presetMigrationNotice,
  availableRatings,
  availableGenres,
  availableGenreOptions,
  libraryProfileGenreSummary,
  libraryProfileFreshness,
  loadInitialData,
  loadLibraryContext,
  dismissPresetMigrationNotice,
  watchLibraryProfile,
} = referenceData

const {
  form,
  selectedPresets,
  intentDraft,
  currentLibrary,
  savedAutomaticThreshold,
  automaticThresholdProblem,
  addIntentSignal,
  removeIntentSignalValue,
  setIntentSignalConfig,
  clearIntentSignalConfig,
  applyProfilePurposeSuggestion,
  buildSavePayload,
} = usePolicyBuilderState({
  policy: toRef(props, 'policy'),
  libraryId: toRef(props, 'libraryId'),
  libraries,
})

const experienceMode = computed(() => buildPolicyBuilderExperienceMode(props.policy))
const isAdministrator = useAdministrator(() => experienceMode.value.isNativeView)
const purposeChangeSurface = ref(null)
const nativeThreshold = ref(null)

const {
  workflowRead: operatorWorkflowRead,
  workflowPresentation: operatorWorkflowPresentation,
  loading: operatorWorkflowLoading,
  error: operatorWorkflowError,
  watchWorkflow: watchOperatorWorkflow,
  customIntentSignalValidationLoading,
  customIntentSignalValidationError,
  customIntentSignalValidationMessage,
  validateCustomIntentSignal,
} = usePolicyOperatorWorkflow()

const {
  readinessSummary: nativeReadinessSummary,
  loading: nativeReadinessLoading,
  error: nativeReadinessError,
  loadSummary: loadNativeReadinessSummary,
  watchSummary: watchNativeReadinessSummary,
} = usePolicyNativeReadinessSummary()

const constraintValueEligibility = computed(() => (
  operatorWorkflowRead.value?.constraintValueEligibility || null
))

const {
  acceptedSignals: acceptedIntentSignals,
  nativeIntentEstablishment,
  applyCommandPlan: applyIntentSignalCommandPlan,
} = usePolicyIntentSignalDraft({
  libraryId: computed(() => form.value.library_id),
})

const policyGenres = computed(() => {
  if (experienceMode.value.isLegacyEdit) {
    return listPolicyDraftGenres({
      selectedPresets: selectedPresets.value,
      intentDraft: intentDraft.value,
      allPresets: allPresets.value,
    })
  }
  if (experienceMode.value.isNativeCreate) return listAcceptedSignalGenres(acceptedIntentSignals.value)
  return experienceMode.value.isNativeView
    ? listStoredIntentGenres(props.policy, nativePurposeChangeCommand.value)
    : []
})

const {
  checks: genreChecks,
  failed: genreChecksFailed,
} = usePolicyGenreChecks({
  genres: policyGenres,
  mediaType: computed(() => currentLibrary.value?.media_type),
})

const {
  constraintDraftCommands,
  applyCommandPlan: applyConstraintDraftCommandPlan,
  reset: resetConstraintDraft,
} = usePolicyIntentConstraintDraft({
  libraryId: computed(() => form.value.library_id),
  constraintValueEligibility,
})

const {
  handoff: nativeCreateHandoff,
  establishHandoff: establishNativeCreateHandoff,
} = usePolicyNativeCreateHandoff()

const nativeCreateAction = usePolicyNativeCreateAction()

const {
  preflight: purposeCoveragePreflight,
  isLoading: purposeCoveragePreflightLoading,
  errorMessage: purposeCoveragePreflightError,
  reset: resetPurposeCoveragePreflight,
  runPreflight: runPurposeCoveragePreflight,
} = usePolicyPurposeCoveragePreflight()

const {
  simulation: cohortSimulation,
  isLoading: cohortSimulationLoading,
  errorMessage: cohortSimulationError,
  reset: resetCohortSimulation,
  runSimulation: runPolicyCohortSimulation,
} = usePolicyCohortSimulation()

const {
  preview: destinationCompetitionPreview,
  isLoading: destinationCompetitionPreviewLoading,
  errorMessage: destinationCompetitionPreviewError,
  reset: resetDestinationCompetitionPreview,
  runPreview: runDestinationCompetitionPreview,
} = usePolicyDestinationCompetitionPreview()

const saving = computed(() => (
  experienceMode.value.isNativeCreate
    ? nativeCreateAction.pending.value
    : compatibilitySaving.value
))

const saveFeedback = computed(() => (
  experienceMode.value.isNativeCreate
    ? nativeCreateAction.feedback.value
    : compatibilitySaveFeedback.value
))

const saveBoundary = computed(() => {
  const boundary = buildPolicyBuilderSaveBoundary({
    form: form.value,
    hasExistingPolicy: experienceMode.value.isLegacyEdit,
    nativeIntentEstablishment: nativeIntentEstablishment.value,
  })
  return boundary.canSave && automaticThresholdProblem.value
    ? { ...boundary, canSave: false, disabledReason: `Place without asking from: ${automaticThresholdProblem.value}` }
    : boundary
})

const purposeCoveragePreflightAvailable = computed(() => (
  experienceMode.value.isLegacyEdit
  && Number.isInteger(Number(props.policy?.id))
  && Number(props.policy.id) > 0
))

const cohortSimulationAvailable = computed(() => purposeCoveragePreflightAvailable.value)
const destinationCompetitionPreviewAvailable = computed(() => cohortSimulationAvailable.value)

onMounted(() => {
  if (experienceMode.value.isLegacyEdit) {
    return loadInitialData()
  }

  return loadLibraryContext()
})

watchLibraryProfile(computed(() => form.value.library_id))
watchOperatorWorkflow(computed(() => (
  experienceMode.value.isNativeCreate ? form.value.library_id : null
)))
watchNativeReadinessSummary(computed(() => (
  experienceMode.value.isNativeView ? props.policy?.id : null
)))

watch(() => props.policy?.id, () => {
  // The authoritative purpose projection belongs to one persisted policy only.
  nativePurposeChangeCommand.value = null
  compatibilityPurposeSuggestionFeedback.value = ''
})

watch(() => props.policy, policy => {
  nativeThreshold.value = policy?.automatic_threshold ?? null
}, { immediate: true })

watch(() => props.compatibilityPurposeSuggestion, () => {
  compatibilityPurposeSuggestionFeedback.value = ''
})

watch(() => props.modelValue, isOpen => {
  if (isOpen) restoreFocusAfterClose.value = true
})

watch(intentDraft, () => {
  resetPurposeCoveragePreflight()
  resetCohortSimulation()
  resetDestinationCompetitionPreview()
}, { deep: true })

const applyCompatibilityProfilePurposeSuggestion = async () => {
  const rules = props.compatibilityPurposeSuggestion?.suggestion?.rules
  const applied = await applyProfilePurposeSuggestion(rules)
  compatibilityPurposeSuggestionFeedback.value = applied
    ? 'The suggested rule was added to this unsaved draft. Review it below, then save the policy when it reflects the intended destination.'
    : 'Classifarr could not add this suggestion to the current draft. Review the policy context and add the rule manually.'
}

const handleEmptyStateAction = async (emptyState) => {
  if (!experienceMode.value.isNativeCreate) return

  const actionId = emptyState?.nextAction?.actionId
  if (!actionId || activeEmptyStateActionId.value) return

  emptyStateActionFeedback.value = null
  if (actionId !== 'map_routing_destination') {
    emptyStateActionFeedback.value = buildPolicyAuthoringActionFeedback({
      actionId: POLICY_AUTHORING_ACTION_IDS.OPEN_LIBRARY_MAPPING,
      statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.UNAVAILABLE,
      message: 'This library action is unavailable. Review the current library setup from the policies page.',
    })
    return
  }

  const libraryId = Number(form.value.library_id)
  if (!Number.isInteger(libraryId) || libraryId <= 0) {
    emptyStateActionFeedback.value = buildPolicyAuthoringActionFeedback({
      actionId: POLICY_AUTHORING_ACTION_IDS.OPEN_LIBRARY_MAPPING,
      statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.UNAVAILABLE,
      message: 'Library mapping is unavailable until a valid destination library is selected.',
    })
    return
  }

  activeEmptyStateActionId.value = actionId
  try {
    requestRouteFocusHandoff({
      routeName: 'LibraryDetail',
      targetId: 'library-arr-mapping',
      fallbackTargetId: 'library-detail-title',
    })
    const navigationFailure = await router.push({
      name: 'LibraryDetail',
      params: { id: libraryId },
    })
    const routeName = router.currentRoute?.value?.name
    if (isNavigationFailure(navigationFailure) || (routeName && routeName !== 'LibraryDetail')) {
      clearRouteFocusHandoff('LibraryDetail')
      emptyStateActionFeedback.value = buildPolicyAuthoringActionFeedback({
        actionId: POLICY_AUTHORING_ACTION_IDS.OPEN_LIBRARY_MAPPING,
        statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.RETRYABLE_ERROR,
        message: 'Classifarr could not open the library mapping. Try again.',
      })
      return
    }

    restoreFocusAfterClose.value = false
    isOpen.value = false
  } catch {
    clearRouteFocusHandoff('LibraryDetail')
    emptyStateActionFeedback.value = buildPolicyAuthoringActionFeedback({
      actionId: POLICY_AUTHORING_ACTION_IDS.OPEN_LIBRARY_MAPPING,
      statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.RETRYABLE_ERROR,
      message: 'Classifarr could not open the library mapping. Try again.',
    })
  } finally {
    activeEmptyStateActionId.value = ''
  }
}

const validateActiveCustomIntentSignal = async (payload) => {
  if (!experienceMode.value.isNativeCreate) return false

  await validateCustomIntentSignal(form.value.library_id, payload)
}

const preflightPurposeCoverage = async () => {
  if (!purposeCoveragePreflightAvailable.value || purposeCoveragePreflightLoading.value) return

  const draft = clonePolicyIntentDraftForWrite(intentDraft.value)
  if (!draft) {
    resetPurposeCoveragePreflight()
    return
  }

  await runPurposeCoveragePreflight({
    policyId: Number(props.policy.id),
    draft,
  })
}

const simulatePolicyCohort = async () => {
  if (!cohortSimulationAvailable.value || cohortSimulationLoading.value) return

  const draft = clonePolicyIntentDraftForWrite(intentDraft.value)
  if (!draft) {
    resetCohortSimulation()
    return
  }

  await runPolicyCohortSimulation({
    policyId: Number(props.policy.id),
    draft,
  })
}

const previewDestinationCompetition = async () => {
  if (!destinationCompetitionPreviewAvailable.value || destinationCompetitionPreviewLoading.value) return

  const draft = clonePolicyIntentDraftForWrite(intentDraft.value)
  if (!draft) {
    resetDestinationCompetitionPreview()
    return
  }

  await runDestinationCompetitionPreview({
    policyId: Number(props.policy.id),
    draft,
  })
}

/** Every change of a stored purpose gives it a new revision, which the next change must name, whatever it changes. */
const loadNativeThreshold = async () => {
  try {
    nativeThreshold.value = (await getPolicy(props.policy?.id)).automatic_threshold ?? null
  } catch { nativeThreshold.value = null }
}

const reloadAfterThresholdChange = async () => {
  await Promise.all([loadNativeThreshold(), purposeChangeSurface.value?.refresh()])
}

const refreshNativePurposeAuthority = async (purposeChangeRead = null) => {
  if (!experienceMode.value.isNativeView) return
  nativePurposeChangeCommand.value = purposeChangeRead?.changeCommand || null
  await Promise.all([loadNativeReadinessSummary(props.policy?.id), loadNativeThreshold()])
}

const defer = () => {
  emit('close')
}

const save = async () => {
  if (experienceMode.value.isNativeRecovery || !saveBoundary.value.canSave || saving.value) return

  const policyData = experienceMode.value.isNativeCreate
    ? buildNativePolicyCreatePayload({
      formValue: form.value,
      currentLibrary: currentLibrary.value,
      nativeIntentEstablishment: nativeIntentEstablishment.value,
    })
    : buildSavePayload()

  if (experienceMode.value.isNativeCreate) {
    nativeCreateAction.reset()

    if (selectedPresets.value.length > 0) {
      nativeCreateAction.setFeedback(buildPolicyAuthoringActionFeedback({
        actionId: POLICY_AUTHORING_ACTION_IDS.CREATE_NATIVE_POLICY,
        statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.REJECTED,
        message: 'Remove starter templates before creating a native intent policy from observed library values.',
      }))
      return
    }

    if (!policyData) {
      nativeCreateAction.setFeedback(buildPolicyAuthoringActionFeedback({
        actionId: POLICY_AUTHORING_ACTION_IDS.CREATE_NATIVE_POLICY,
        statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.REJECTED,
        message: 'Classifarr could not prepare this policy request. Review the selected destination values and try again.',
      }))
      return
    }

    const result = await nativeCreateAction.create(policyData)
    if (!result.accepted) return

    if (await establishNativeCreateHandoff(result.response)) {
      emit('native-policy-created', nativeCreateHandoff.value?.policy?.id)
      await nextTick()
      nativeCreateHandoffRef.value?.focus()
      return
    }

    nativeCreateAction.setFeedback(buildPolicyAuthoringActionFeedback({
      actionId: POLICY_AUTHORING_ACTION_IDS.CREATE_NATIVE_POLICY,
      statusId: POLICY_AUTHORING_ACTION_FEEDBACK_STATUS_IDS.RETRYABLE_ERROR,
      message: 'Classifarr could not confirm the policy result. Try again to safely check the saved result.',
    }))
    return
  }

  compatibilitySaveFeedback.value = null
  compatibilitySaving.value = true

  try {
    if (props.submitPolicy) {
      await props.submitPolicy(policyData)
    } else {
      emit('save', policyData)
    }
  } catch (error) {
    compatibilitySaveFeedback.value = buildPolicyAuthoringActionFailureFeedback({
      actionId: POLICY_AUTHORING_ACTION_IDS.SAVE_COMPATIBILITY_POLICY,
      error,
    })
  } finally {
    compatibilitySaving.value = false
  }
}
</script>

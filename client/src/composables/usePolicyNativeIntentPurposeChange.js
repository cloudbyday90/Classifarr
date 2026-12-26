/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { computed, ref, unref, watch } from 'vue'
import {
  applyPolicyNativeIntentPurposeChange,
  getPolicyNativeIntentChangeRecentReceipt,
  getPolicyNativeIntentPurposeChange,
  preflightPolicyNativeIntentPurposeChange,
} from '@/api/policiesApi'
import {
  buildNativeIntentPurposeChangeCommand,
  cloneNativeIntentPurposeChangeRules,
} from '@/utils/policyNativeIntentPurposeChange'
import {
  createNativeIntentChangeIdempotencyKey,
} from '@/utils/policyNativeIntentChangeIdempotency'
import {
  normalizeNativeIntentPurposeProvenance,
} from '@/utils/policyNativeIntentPurposeProvenance'

const PURPOSE_CHANGE_READ_VERSION = 'policy.native_intent_purpose_change_read.v2'
const PURPOSE_CHANGE_READ_STATUS = 'native_intent_purpose_change_available'
const PURPOSE_CHANGE_STALE_CODES = new Set([
  'POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION',
  'POLICY_NATIVE_INTENT_CHANGE_PURPOSE_PREFLIGHT_STALE_REVISION',
])
const PURPOSE_CHANGE_IDEMPOTENCY_IN_PROGRESS_CODE =
  'POLICY_NATIVE_INTENT_CHANGE_IDEMPOTENCY_KEY_IN_PROGRESS'
const PURPOSE_CHANGE_IDEMPOTENCY_REUSED_CODE =
  'POLICY_NATIVE_INTENT_CHANGE_IDEMPOTENCY_KEY_REUSED'
const RECENT_RECEIPT_DISCOVERY_VERSION =
  'policy.native_intent_change_recent_receipt_discovery.v1'
const RECENT_RECEIPT_DISCOVERY_COMPLETE =
  'native_intent_change_recent_receipt_discovery_complete'

function normalizePositiveInteger(value) {
  const numericValue = Number(value)
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : null
}

function responseData(response) {
  return response?.data && typeof response.data === 'object' ? response.data : null
}

function isPurposeChangeRead(value, policyId) {
  if (
    !value ||
    typeof value !== 'object' ||
    value.version !== PURPOSE_CHANGE_READ_VERSION ||
    value.statusId !== PURPOSE_CHANGE_READ_STATUS ||
    normalizePositiveInteger(value.policyId) !== policyId ||
    !normalizePositiveInteger(value.revision) ||
    value.authority?.source !== 'server_owned_native_intent' ||
    value.authority?.purposeChangeAllowed !== true ||
    value.authority?.browserAuthorityAccepted !== false ||
    value.compatibilityDataExposed !== false ||
    value.aiDataExposed !== false ||
    value.routingDataExposed !== false ||
    value.learningDataExposed !== false
  ) {
    return false
  }

  return cloneNativeIntentPurposeChangeRules(value.changeCommand) !== null &&
    normalizeNativeIntentPurposeProvenance(value.purposeProvenance) !== null
}

function getErrorStatus(error) {
  return Number(error?.response?.status) || null
}

function getErrorCode(error) {
  return typeof error?.response?.data?.code === 'string'
    ? error.response.data.code
    : ''
}

function isStaleRevisionError(error) {
  return PURPOSE_CHANGE_STALE_CODES.has(getErrorCode(error))
}

function isAppliedPurposeChange(value) {
  return value?.statusId === 'applied' &&
    value?.change?.applied === true &&
    normalizePositiveInteger(value?.change?.newIntentVersion)
}

function isRecentReceiptDiscovery(value, policyId) {
  const recentChange = value?.recentChange
  if (
    !value ||
    typeof value !== 'object' ||
    value.version !== RECENT_RECEIPT_DISCOVERY_VERSION ||
    value.statusId !== RECENT_RECEIPT_DISCOVERY_COMPLETE ||
    value.mode !== 'read_only' ||
    normalizePositiveInteger(value.policyId) !== policyId ||
    value.scope?.actorBound !== true ||
    value.scope?.policyBound !== true ||
    value.scope?.browserAuthorityAccepted !== false ||
    value.scope?.mutationAuthorized !== false ||
    value.idempotencyKeyExposed !== false ||
    value.commandFingerprintExposed !== false ||
    value.commandValuesExposed !== false ||
    value.receiptHistoryExposed !== false ||
    value.receiptIdentifierExposed !== false ||
    value.receiptTimestampExposed !== false ||
    value.rawPolicyDataExposed !== false ||
    value.compatibilityDataExposed !== false ||
    value.aiDataExposed !== false ||
    value.routingDataExposed !== false ||
    value.learningDataExposed !== false ||
    value.sideEffects?.providerAccessed !== false ||
    value.sideEffects?.policyStorageMutated !== false ||
    value.sideEffects?.routingAffected !== false ||
    value.sideEffects?.learningAffected !== false ||
    value.sideEffects?.databaseWritten !== false
  ) {
    return false
  }

  return recentChange === null || (
    recentChange &&
    recentChange.resultStatusId === 'applied' &&
    normalizePositiveInteger(recentChange.sourceIntentVersion) &&
    normalizePositiveInteger(recentChange.targetIntentVersion) >
      normalizePositiveInteger(recentChange.sourceIntentVersion)
  )
}

function getRecentReceiptNotice(value) {
  const targetRevision = normalizePositiveInteger(value?.recentChange?.targetIntentVersion)
  if (!targetRevision) return ''

  return `A recent native change from this account was confirmed at revision ${targetRevision}. Current authority is shown above.`
}

export function usePolicyNativeIntentPurposeChange({
  loadPurposeChangeRequest = getPolicyNativeIntentPurposeChange,
  loadRecentReceiptRequest = getPolicyNativeIntentChangeRecentReceipt,
  preflightPurposeChangeRequest = preflightPolicyNativeIntentPurposeChange,
  applyPurposeChangeRequest = applyPolicyNativeIntentPurposeChange,
  createIdempotencyKey = createNativeIntentChangeIdempotencyKey,
} = {}) {
  const read = ref(null)
  const draftRules = ref([])
  const loading = ref(false)
  const accessDenied = ref(false)
  const readError = ref('')
  const editing = ref(false)
  const preflight = ref(null)
  const preflightLoading = ref(false)
  const preflightError = ref('')
  const applying = ref(false)
  const applyError = ref('')
  const feedback = ref('')
  const applyAttempt = ref(null)
  const recentReceipt = ref(null)
  let activeRequestId = 0

  const currentCommand = computed(() => buildNativeIntentPurposeChangeCommand(draftRules.value))
  const currentRevision = computed(() => normalizePositiveInteger(read.value?.revision))
  const available = computed(() => isPurposeChangeRead(read.value, normalizePositiveInteger(read.value?.policyId)))
  const purposeProvenance = computed(() => normalizeNativeIntentPurposeProvenance(read.value?.purposeProvenance))
  const recentReceiptNotice = computed(() => getRecentReceiptNotice(recentReceipt.value))

  const clearPreflight = () => {
    preflight.value = null
    preflightError.value = ''
  }

  const clearApplyAttempt = () => {
    applyAttempt.value = null
  }

  const buildApplyAttemptFingerprint = (policyId, revision, command) => JSON.stringify({
    policyId,
    revision,
    command,
  })

  const resetDraft = () => {
    clearApplyAttempt()
    draftRules.value = cloneNativeIntentPurposeChangeRules(read.value?.changeCommand) || []
    clearPreflight()
    applyError.value = ''
    feedback.value = ''
  }

  const clear = () => {
    activeRequestId += 1
    read.value = null
    draftRules.value = []
    loading.value = false
    accessDenied.value = false
    readError.value = ''
    editing.value = false
    clearPreflight()
    applying.value = false
    applyError.value = ''
    feedback.value = ''
    clearApplyAttempt()
    recentReceipt.value = null
  }

  const loadRecentReceipt = async (policyId, requestId) => {
    recentReceipt.value = null
    try {
      const result = await loadRecentReceiptRequest(policyId)
      if (requestId !== activeRequestId) return false
      if (isRecentReceiptDiscovery(result, policyId)) {
        recentReceipt.value = result
      }
      return true
    } catch {
      return false
    }
  }

  const load = async (policyIdValue, { discoverRecentReceipt = true } = {}) => {
    const policyId = normalizePositiveInteger(policyIdValue)
    if (!policyId) {
      clear()
      return false
    }

    const requestId = activeRequestId + 1
    activeRequestId = requestId
    loading.value = true
    accessDenied.value = false
    readError.value = ''

    try {
      const result = await loadPurposeChangeRequest(policyId)
      if (requestId !== activeRequestId) return false

      if (!isPurposeChangeRead(result, policyId)) {
        read.value = null
        draftRules.value = []
        readError.value = 'Classifarr could not load the current native purpose change.'
        return false
      }

      read.value = result
      draftRules.value = cloneNativeIntentPurposeChangeRules(result.changeCommand) || []
      clearPreflight()
      if (discoverRecentReceipt) {
        await loadRecentReceipt(policyId, requestId)
      } else {
        recentReceipt.value = null
      }
      return true
    } catch (error) {
      if (requestId !== activeRequestId) return false

      if (getErrorStatus(error) === 403) {
        accessDenied.value = true
        read.value = null
        draftRules.value = []
        return false
      }

      read.value = null
      draftRules.value = []
      readError.value = 'Classifarr could not load the current native purpose change.'
      return false
    } finally {
      if (requestId === activeRequestId) loading.value = false
    }
  }

  /**
   * For a change of the same policy that was made beside this one, such as another threshold: takes over its revision,
   * which the next change here must name, and keeps what is being edited. When the purpose is another one too, or this
   * cannot be read, nothing is taken over, and the server refuses the next change from here.
   */
  const refresh = async (policyIdValue) => {
    const policyId = normalizePositiveInteger(policyIdValue)
    if (!editing.value) return load(policyId, { discoverRecentReceipt: false })
    const requestId = activeRequestId
    try {
      const result = await loadPurposeChangeRequest(policyId)
      const isSamePurpose = isPurposeChangeRead(result, policyId) &&
        JSON.stringify(result.changeCommand) === JSON.stringify(read.value?.changeCommand)
      if (requestId !== activeRequestId || !isSamePurpose) return false

      read.value = result
      clearPreflight()
      return true
    } catch { return false }
  }

  const startEditing = () => {
    if (!available.value || applying.value) return false
    resetDraft()
    editing.value = true
    return true
  }

  const cancelEditing = () => {
    if (applying.value) return false
    resetDraft()
    editing.value = false
    return true
  }

  const runPreflight = async (policyIdValue) => {
    const policyId = normalizePositiveInteger(policyIdValue)
    const command = currentCommand.value
    const revision = currentRevision.value
    if (!policyId || !command || !revision || preflightLoading.value || applying.value) {
      preflight.value = null
      preflightError.value = 'Add at least one complete purpose rule before reviewing coverage.'
      return false
    }

    preflightLoading.value = true
    preflight.value = null
    preflightError.value = ''
    applyError.value = ''
    feedback.value = ''
    try {
      const response = await preflightPurposeChangeRequest(policyId, revision, command)
      const result = responseData(response)
      if (
        result?.advisory !== true ||
        result?.commandId !== 'update_purpose' ||
        Number(result?.expectedRevision) !== revision ||
        Number(result?.currentRevision) !== revision
      ) {
        preflightError.value = 'Classifarr could not verify purpose coverage for the current revision.'
        return false
      }

      preflight.value = result
      return true
    } catch (error) {
      if (isStaleRevisionError(error)) {
        await load(policyId)
        editing.value = true
        preflightError.value = 'The policy revision changed. Current purpose was reloaded; review it before continuing.'
        return false
      }

      preflightError.value = 'Classifarr could not review purpose coverage. Try again without changing the policy.'
      return false
    } finally {
      preflightLoading.value = false
    }
  }

  const apply = async (policyIdValue) => {
    const policyId = normalizePositiveInteger(policyIdValue)
    const command = currentCommand.value
    const revision = currentRevision.value
    if (!policyId || !command || !revision || applying.value || preflightLoading.value) {
      applyError.value = 'Add at least one complete purpose rule before applying this change.'
      return false
    }

    applying.value = true
    applyError.value = ''
    feedback.value = ''
    try {
      const declarationRequired = purposeProvenance.value?.declarationRequired === true
      const attemptFingerprint = buildApplyAttemptFingerprint(policyId, revision, command)
      const idempotencyKey = applyAttempt.value?.fingerprint === attemptFingerprint
        ? applyAttempt.value.idempotencyKey
        : createIdempotencyKey()
      applyAttempt.value = { fingerprint: attemptFingerprint, idempotencyKey }
      const response = await applyPurposeChangeRequest(policyId, revision, command, { idempotencyKey })
      const result = responseData(response)
      if (!isAppliedPurposeChange(result)) {
        applyError.value = 'Classifarr could not confirm the native purpose change. Reload the current policy before retrying.'
        return false
      }

      clearApplyAttempt()

      const refreshed = await load(policyId, { discoverRecentReceipt: false })
      if (!refreshed) {
        applyError.value = 'The purpose change was applied, but Classifarr could not reload the current authority.'
        return false
      }

      editing.value = false
      feedback.value = result.change.replayed === true
        ? 'The earlier declared-purpose change was confirmed. Classifarr loaded the committed native revision.'
        : declarationRequired
          ? 'Reviewed purpose recorded as a native declaration. Classifarr loaded the new revision; passive lifecycle re-audit will reassess aggregate eligibility.'
          : 'Declared purpose updated. Classifarr loaded the new native revision.'
      return true
    } catch (error) {
      if (getErrorCode(error) === 'POLICY_PURPOSE_DECLARATION_UNSUPPORTED') {
        applyError.value = 'Edit purpose rules to use requires any, requires every, includes or prefers with a matching term list. Use avoid rules for exclusions.'
        return false
      }
      if (isStaleRevisionError(error)) {
        clearApplyAttempt()
        await load(policyId)
        editing.value = true
        applyError.value = 'The policy revision changed. Current purpose was reloaded; review it before applying a new change.'
        return false
      }

      if (getErrorCode(error) === PURPOSE_CHANGE_IDEMPOTENCY_REUSED_CODE) {
        clearApplyAttempt()
        applyError.value = 'This purpose change request no longer matches its original retry key. Reload the current policy before starting a new change.'
        return false
      }

      if (getErrorCode(error) === PURPOSE_CHANGE_IDEMPOTENCY_IN_PROGRESS_CODE) {
        applyError.value = 'The same purpose change is still being committed. Retry without changing the draft to resume safely.'
        return false
      }

      applyError.value = 'Classifarr could not confirm the purpose change outcome. Retry without changing the draft to resume safely.'
      return false
    } finally {
      applying.value = false
    }
  }

  watch(draftRules, () => {
    const command = currentCommand.value
    const attemptFingerprint = command
      ? buildApplyAttemptFingerprint(
        normalizePositiveInteger(read.value?.policyId),
        currentRevision.value,
        command,
      )
      : null
    if (applyAttempt.value?.fingerprint !== attemptFingerprint) {
      clearApplyAttempt()
    }
    clearPreflight()
    applyError.value = ''
    feedback.value = ''
  }, { deep: true })

  const watchPurposeChange = policyIdSource => watch(
    () => unref(policyIdSource),
    load,
    { immediate: true },
  )

  return {
    read,
    draftRules,
    loading,
    accessDenied,
    readError,
    editing,
    preflight,
    preflightLoading,
    preflightError,
    applying,
    applyError,
    feedback,
    recentReceipt,
    recentReceiptNotice,
    currentCommand,
    currentRevision,
    available,
    purposeProvenance,
    clearPreflight,
    resetDraft,
    clear,
    loadRecentReceipt,
    load,
    refresh,
    startEditing,
    cancelEditing,
    runPreflight,
    apply,
    watchPurposeChange,
  }
}

export {
  isAppliedPurposeChange,
  isPurposeChangeRead,
  isRecentReceiptDiscovery,
}

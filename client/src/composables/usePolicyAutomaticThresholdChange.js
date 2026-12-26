/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ref } from 'vue'
import { changePolicyAutomaticThreshold, updatePolicy } from '@/api/policiesApi'
import { createNativeIntentChangeIdempotencyKey } from '@/utils/policyNativeIntentChangeIdempotency'

const HTTP_BAD_REQUEST = 400, HTTP_FORBIDDEN = 403, HTTP_NOT_FOUND = 404, HTTP_CONFLICT = 409
const STILL_SAVING = 'POLICY_NATIVE_INTENT_CHANGE_IDEMPOTENCY_KEY_IN_PROGRESS'

/** What went wrong, and whether the policy is not the one any more that the operator saw. */
function describeFailure(error) {
  const status = error?.response?.status
  if (status === HTTP_NOT_FOUND || (status === HTTP_CONFLICT && error.response.data?.code !== STILL_SAVING)) {
    return { changedElsewhere: true, problem: 'This policy was changed in the meantime, so your change was not saved. This is its value now.' }
  }
  if (status === HTTP_FORBIDDEN) return { problem: 'Only an administrator can change this value.' }
  if (status === HTTP_BAD_REQUEST) return { problem: 'Classifarr did not accept this value. Reload the page and try again.' }
  return { problem: 'Classifarr could not confirm that the value was saved. Try again: it is not saved twice.' }
}

/** Changing from which score a policy's library is placed without asking, each kind of policy in its own way. */
export function usePolicyAutomaticThresholdChange() {
  const saving = ref(false)
  let attempt = { change: '', idempotencyKey: '' }

  /** The same change sent again must have the same key: its first answer may have been lost after it was saved. */
  function keyFor(change) {
    if (attempt.change !== change) attempt = { change, idempotencyKey: createNativeIntentChangeIdempotencyKey() }
    return attempt.idempotencyKey
  }

  /**
   * @param {{ policyId: number, revision: number | null, value: number }} change `revision` as the server gave it
   * @returns {Promise<{ problem?: string, changedElsewhere?: boolean }>} without `problem` when it was saved
   */
  async function save({ policyId, revision, value }) {
    saving.value = true
    try {
      if (revision === null) await updatePolicy(policyId, { auto_classify_threshold: value })
      else await changePolicyAutomaticThreshold(policyId, revision, value, { idempotencyKey: keyFor(`${policyId}/${revision}/${value}`) })
      return {}
    } catch (error) {
      return describeFailure(error)
    } finally {
      saving.value = false
    }
  }

  return { saving, save }
}

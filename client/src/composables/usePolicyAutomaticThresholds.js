/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ref } from 'vue'
import { getPolicies } from '@/api/policiesApi'

/** From which score each library is placed without asking, by library, as the server says it. */
export function usePolicyAutomaticThresholds() {
  /** @type {import('vue').Ref<Map<number, { policyId: number, threshold: import('@/utils/policyAutomaticThreshold').PolicyAutomaticThreshold | null }>>} */
  const thresholds = ref(new Map())
  const failed = ref(false)
  let turn = 0

  /** Values that could not be read again are taken away: they may have changed since. */
  async function load() {
    const own = ++turn
    let policies = null
    try {
      policies = await getPolicies()
    } catch { /* shown as failed below */ }
    if (own !== turn) return
    failed.value = !Array.isArray(policies)
    thresholds.value = new Map((failed.value ? [] : policies)
      .map(policy => [policy.library_id, { policyId: policy.id, threshold: policy.automatic_threshold ?? null }]))
  }

  return { thresholds, failed, load }
}

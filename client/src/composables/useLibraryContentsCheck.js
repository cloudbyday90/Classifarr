/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, ref, unref, watch } from 'vue'
import api from '@/api'
import { useSWR } from '@/composables/useSWR'
import { isTestPending, readLibraryContentsCheck } from '@/utils/libraryContentsCheck'

/** Not every account may read it, and an older server does not have it. Then there is nothing to show. */
const NOT_OFFERED = [401, 403, 404]

/**
 * The saved result of testing scoring from library contents. Reading it never starts a test.
 *
 * @param {object} [options]
 * @param {import('vue').Ref<boolean> | boolean} [options.paused] keep showing what is there
 * @param {boolean} [options.keepRefreshing] for a page that is left open; otherwise it is read again only while a test is on its way
 */
export function useLibraryContentsCheck({ paused = false, keepRefreshing = false } = {}) {
  const available = ref(typeof api.getLibraryContentsCheck === 'function'), check = ref(null)
  const { data, error, isLoading, refresh } = useSWR('library-contents-check', async () => {
    if (!available.value) return null
    try {
      const result = readLibraryContentsCheck(await api.getLibraryContentsCheck())
      if (!result) throw new Error('Invalid library contents results')
      return result
    } catch (failure) {
      if (NOT_OFFERED.includes(failure?.response?.status)) { available.value = false; return null }
      // eslint-disable-next-line preserve-caught-error -- Transport errors may carry private response bodies.
      throw new Error('Library contents results are unavailable')
    }
  }, {
    // A failed request is already repeated three times on the way here, and the server allows only a few of them.
    autoRetry: false, persist: false,
    pollInterval: () => available.value && (keepRefreshing || isTestPending(data.value)) ? 300_000 : null,
  })
  watch([data, () => unref(paused)], ([value, isPaused]) => { if (!value || !isPaused) check.value = value }, { immediate: true })
  return { available, check, isLoading, refresh, failed: computed(() => Boolean(error.value)) }
}

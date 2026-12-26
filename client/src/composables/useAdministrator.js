/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ref, watch } from 'vue'
import { getUserProfile } from '@/api/userApi'

/**
 * Whether the account may change what others only see. When that can't be read, the server decides.
 *
 * @param {() => boolean} [isNeeded] the account is read, once, when this is true for the first time
 */
export function useAdministrator(isNeeded = () => true) {
  const isAdministrator = ref(false)
  let isRead = false

  watch(isNeeded, async (needed) => {
    if (!needed || isRead) return
    isRead = true
    try {
      isAdministrator.value = (await getUserProfile()).role === 'admin'
    } catch { isAdministrator.value = true }
  }, { immediate: true })

  return isAdministrator
}

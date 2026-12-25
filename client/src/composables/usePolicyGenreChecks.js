/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { ref, unref, watch } from 'vue'
import { checkPolicyGenres } from '@/api/policiesApi'

const CHECKED_MEDIA_TYPES = new Set(['movie', 'tv'])

/** Asks the server which genre names in a policy can be checked for the library's media type. */
export function usePolicyGenreChecks({ genres, mediaType, checkRequest = checkPolicyGenres }) {
  const checks = ref([])
  const failed = ref(false)
  let activeRequestId = 0

  const load = async () => {
    const requestId = ++activeRequestId
    const names = unref(genres)
    const type = unref(mediaType)
    checks.value = []
    failed.value = false
    if (names.length === 0 || !CHECKED_MEDIA_TYPES.has(type)) return

    try {
      const answer = (await checkRequest(type, names))?.data?.checks
      if (requestId !== activeRequestId) return
      if (Array.isArray(answer)) checks.value = answer
      else failed.value = true
    } catch {
      if (requestId === activeRequestId) failed.value = true
    }
  }

  watch(() => JSON.stringify([unref(mediaType), unref(genres)]), load, { immediate: true })

  return { checks, failed }
}

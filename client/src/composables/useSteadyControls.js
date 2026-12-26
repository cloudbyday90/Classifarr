/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { watch } from 'vue'

const CONTROLS_IN_USE = 'button:hover, select:hover, summary:hover, input:hover'

function scrollAreaOf(element) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return document.scrollingElement
}

/** The page header covers what was scrolled out of the list's own scroll area. */
function isOnScreen(element) {
  const area = scrollAreaOf(element), { top, bottom, height } = element.getBoundingClientRect()
  const seen = !area || area === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : area.getBoundingClientRect()
  return height > 0 && bottom > Math.max(0, seen.top) && top < Math.min(window.innerHeight, seen.bottom)
}

/** What the operator is using: the focused control, the one under the pointer, or the first choice that can be seen. */
function findElementInUse(container, choices) {
  if (!container) return null
  const focused = container.contains(document.activeElement) ? document.activeElement : null
  return [focused, container.querySelector(CONTROLS_IN_USE), ...container.querySelectorAll(choices)]
    .find(element => element && isOnScreen(element)) ?? null
}

/**
 * Keeps what the operator is using at the same place on the screen when a list is read again and the texts in it get
 * longer or shorter. A press must never hit another button because a text arrived in between.
 *
 * @param {import('vue').Ref<HTMLElement | null>} container the list
 * @param {() => unknown} source what the list is drawn from
 * @param {string} choices selects the controls that matter when none is in use, as on a touch screen
 */
export function useSteadyControls(container, source, choices) {
  let before = null
  watch(source, () => {
    const element = findElementInUse(container.value, choices)
    before = element && { element, top: element.getBoundingClientRect().top }
  }, { flush: 'pre' })
  watch(source, () => {
    const moved = before?.element.isConnected ? before.element.getBoundingClientRect().top - before.top : 0
    if (moved) scrollAreaOf(before.element)?.scrollBy({ top: moved, behavior: 'instant' })
    before = null
  }, { flush: 'post' })
}

<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div class="model-check">
    <button
      type="button"
      :aria-disabled="checking"
      @click="check"
    >
      {{ checking ? 'Checking the AI model…' : 'Check AI model' }}
    </button>
    <p>Reads the details of the configured model from your AI server. It does not start AI work or change settings.</p>
    <p
      role="status"
      aria-live="polite"
    >
      {{ message }}
      <template v-if="result">
        Checked: <time :datetime="result.checkedAt">{{ new Date(result.checkedAt).toLocaleString() }}</time>.
      </template>
    </p>
  </div>
</template>

<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { checkEvaluationModel } from '@/api/evaluationHistoryApi'
import { evaluationModelCheckText, readEvaluationModelCheck } from '@/utils/evaluationModelCheck'

const checking = ref(false), message = ref(''), result = ref(null)
const request = new AbortController()
onBeforeUnmount(() => request.abort())
async function check() {
  if (checking.value) return
  checking.value = true; message.value = ''; result.value = null
  try {
    const answer = readEvaluationModelCheck((await checkEvaluationModel(request.signal)).data)
    if (request.signal.aborted) return
    if (!answer) throw new Error('invalid_model_check')
    result.value = answer; message.value = evaluationModelCheckText[answer.status]
  } catch (error) {
    if (request.signal.aborted) return
    message.value = error.response?.status === 429
      ? 'You have checked several times in a row. Wait a minute, then try again.'
      : 'The check did not finish. Try again.'
  } finally { if (!request.signal.aborted) checking.value = false }
}
</script>

<style scoped>
.model-check { margin-top: .75rem; }
p, button { margin-top: .5rem; }
button { color: inherit; background: var(--bg-secondary, #1f2937); border: 1px solid #64748b; padding: .5rem; border-radius: .3rem; }
button[aria-disabled="true"] { opacity: .6; cursor: wait; }
button:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
</style>

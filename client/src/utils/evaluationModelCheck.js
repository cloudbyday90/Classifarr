/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** What an administrator can do about each result. The server sends only the status and the time. */
export const evaluationModelCheckText = Object.freeze({
  ready: 'The AI model is suitable for background evaluation. This check did not start or enable anything.',
  model_missing: 'The AI server does not list the model from your settings. Check the model name and the server address in the AI settings, or install the model on that server.',
  model_ambiguous: 'The AI server lists this model more than once, so Classifarr cannot tell which one to use. Ollama 0.40.1 does this after it converts a model; version 0.40.2 fixes it. Do not delete any models. Check again after the update.',
  remote_model: 'This model runs in the cloud. Background evaluation needs a model that is installed on your own AI server.',
  model_identity_invalid: 'The AI server did not say which exact version of the model it has. If a proxy sits in front of the server, check that it passes all details on.',
  model_capability_invalid: 'This model is not suitable. It must be able to write text and must support a context of at least 8,192 tokens.',
  unsupported_provider: 'Background evaluation works only with a local Ollama server. Your normal AI provider is not affected.',
  unsupported_endpoint: 'Background evaluation cannot use the saved address of the AI server. Check it in the AI settings.',
  invalid_model_name: 'Background evaluation cannot use the saved model name. Check it in the AI settings.',
  provider_unavailable: 'The AI server did not answer correctly. Check that it is running, then try again.',
  inspection_timeout: 'The AI server took too long to answer. It may be busy. Try again later.',
  cancelled: 'The check was cancelled.',
  inspection_unavailable: 'The model could not be checked. Look at Settings → Logs. If the problem stays, open a GitHub issue without passwords or keys.',
})

export function readEvaluationModelCheck(value) {
  if (!Object.hasOwn(evaluationModelCheckText, value?.status ?? '') || typeof value.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.checkedAt))) return null
  return { status: value.status, checkedAt: value.checkedAt }
}

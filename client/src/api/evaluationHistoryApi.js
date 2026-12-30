/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getDataRequest, apiClient } from './core'

/** v4 activity may include inventory readiness; this GET never starts capture or replay. */
export function getEvaluationHistory() {
  return getDataRequest('/stats/evaluation-history')
}

export function getEvidenceGapAudit() {
  return getDataRequest('/stats/evidence-gap-audit')
}

export function getPurposeEvaluation() {
  return getDataRequest('/stats/purpose-evaluation')
}

/** The saved result of testing scoring from library contents, for administrators; this GET never starts a test. */
export function getLibraryContentsCheck() {
  return getDataRequest('/stats/library-contents')
}

export function getEvaluationWorkload() {
  return getDataRequest('/stats/evaluation-workload')
}

export function updateEvaluationWorkload(configuration) {
  return apiClient.put('/stats/evaluation-workload', configuration)
}

/** Reads the details of the configured model; the server never generates text or writes data for this. */
export function checkEvaluationModel(signal) {
  return apiClient.post('/stats/evaluation-workload/model-check', {}, { skipAutomaticRetry: true, timeout: 30_000, signal })
}

export default { getEvaluationHistory, getEvidenceGapAudit, getPurposeEvaluation, getLibraryContentsCheck, getEvaluationWorkload, updateEvaluationWorkload, checkEvaluationModel }

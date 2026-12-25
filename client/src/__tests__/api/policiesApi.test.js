/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetDataRequest = vi.fn()
const mockPost = vi.fn()
const mockPut = vi.fn()
const mockDelete = vi.fn()

vi.mock('../../api/core', () => ({
  getDataRequest: (...args) => mockGetDataRequest(...args),
  apiClient: {
    post: (...args) => mockPost(...args),
    put: (...args) => mockPut(...args),
    delete: (...args) => mockDelete(...args),
  },
}))

import {
  getPolicy,
  getPolicies,
  getPolicyOperatorWorkflow,
  getPolicyAuthoringLifecycle,
  preparePolicyAuthoringProposal,
  admitPolicyAuthoringProposal,
  getPolicyNativeReadinessSummary,
  getPolicyNativeIntentPurposeChange,
  getPolicyNativeIntentConfirmedOutcomePurposeSuggestion,
  getPolicyNativeIntentChangeRecentReceipt,
  preflightPolicyNativeIntentPurposeChange,
  applyPolicyNativeIntentPurposeChange,
  validatePolicyOperatorWorkflowCustomIntentSignal,
  createPolicy,
  updatePolicy,
  deletePolicy,
  getNativeIntentReconciliationStatus,
  getNativeIntentReconciliationRemediationInventory,
  getPolicyPurposeCoverageReview,
  getPolicyPurposeProposalBatch,
  applyPolicyPurposeProposalBatch,
  getPolicyPurposeHealth,
  getHeldOutSemanticStudyReadiness,
  getPolicyNativeIntentReconciliationPurposeSuggestion,
  getPolicyScopedEvidenceDigest,
  checkPolicyGenres,
  preflightPolicyPurposeCoverage,
  simulatePolicyCohort,
  previewPolicyDestinationCompetition,
} from '../../api/policiesApi'

describe('policiesApi', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('getPolicy calls getDataRequest with id', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ id: 1, name: 'Test' })
    await getPolicy(1)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/1')
  })

  it('asks the server which genres a media type can be checked against', async () => {
    await checkPolicyGenres('tv', ['Horror', 'Sci-Fi & Fantasy'])

    expect(mockPost).toHaveBeenCalledWith('/policies/genre-checks', {
      media_type: 'tv',
      genres: ['Horror', 'Sci-Fi & Fantasy'],
    })
  })

  it('getPolicies calls getDataRequest with /policies', async () => {
    mockGetDataRequest.mockResolvedValueOnce([])
    await getPolicies()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies')
  })

  it('getPolicyOperatorWorkflow calls the read-only library workflow endpoint', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'ready' })

    await getPolicyOperatorWorkflow(7)

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/operator-workflow/libraries/7')
  })

  it('getPolicyAuthoringLifecycle calls the server-owned lifecycle endpoint', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'eligible_to_prepare_proposal' })

    await getPolicyAuthoringLifecycle(7)

    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/policies/operator-workflow/libraries/7/authoring-lifecycle'
    )
  })

  it('prepares an empty server-owned proposal request for the selected library', async () => {
    mockPost.mockResolvedValueOnce({ data: { statusId: 'proposal_prepared' } })

    await preparePolicyAuthoringProposal(7)

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/operator-workflow/libraries/7/proposals',
      {}
    )
  })

  it('admits once with typed adjustments and an idempotency key, leaving recovery to the caller', async () => {
    mockPost.mockResolvedValueOnce({ data: { statusId: 'proposal_admission_created' } })

    await admitPolicyAuthoringProposal(
      7,
      'proposal_reference_123456789012345678',
      'a'.repeat(64),
      {
        idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
        adjustmentCommands: [
          { commandId: 'set_purpose_genres', values: ['Animation'] },
          { commandId: 'set_helpful_studios', values: ['Studio Example'] },
        ],
      }
    )

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/operator-workflow/libraries/7/proposals/proposal_reference_123456789012345678/admission',
      {
        proposal_revision: 'a'.repeat(64),
        adjustment_commands: [
          { command_id: 'set_purpose_genres', values: ['Animation'] },
          { command_id: 'set_helpful_studios', values: ['Studio Example'] },
        ],
      },
      {
        skipAutomaticRetry: true,
        headers: {
          'Idempotency-Key': '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"',
        },
      }
    )
  })

  it('does not post adjustment commands outside the narrow proposal contract', async () => {
    expect(() => admitPolicyAuthoringProposal(
      7,
      'proposal_reference_123456789012345678',
      'a'.repeat(64),
      { adjustmentCommands: [{ commandId: 'set_hard_limit', values: ['PG-13'] }] }
    )).toThrow('adjustment commands are invalid')

    expect(mockPost).not.toHaveBeenCalled()
  })

  it('getPolicyNativeReadinessSummary calls the read-only stored-native readiness endpoint', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'native_policy_readiness_available' })

    await getPolicyNativeReadinessSummary(7)

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/7/native-intent/readiness-summary')
  })

  it('uses bounded native purpose-change and recent-status endpoints with a stable idempotency key', async () => {
    const command = {
      command_id: 'update_purpose',
      values: [{ signal_type: 'genres', operator: 'require_any', values: { require_any: ['Animation'] } }],
    }
    mockGetDataRequest
      .mockResolvedValueOnce({ revision: 3 })
      .mockResolvedValueOnce({ recentChange: null })
    mockPost.mockResolvedValueOnce({ data: { advisory: true } })
    mockPost.mockResolvedValueOnce({ data: { statusId: 'applied' } })

    await getPolicyNativeIntentPurposeChange(7)
    await getPolicyNativeIntentConfirmedOutcomePurposeSuggestion(7)
    await getPolicyNativeIntentChangeRecentReceipt(7)
    await preflightPolicyNativeIntentPurposeChange(7, 3, command)
    await applyPolicyNativeIntentPurposeChange(7, 3, command, {
      idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    })

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/7/native-intent/purpose-change')
    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/policies/7/native-intent/confirmed-outcome-purpose-suggestion'
    )
    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/policies/7/native-intent/change-receipts/recent'
    )
    expect(mockPost).toHaveBeenNthCalledWith(1,
      '/policies/7/native-intent/changes/purpose-coverage/preflight',
      { expected_revision: 3, change_command: command }
    )
    expect(mockPost).toHaveBeenNthCalledWith(2,
      '/policies/7/native-intent/changes',
      { expected_revision: 3, change_commands: [command] },
      { headers: { 'Idempotency-Key': '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"' } }
    )
  })

  it('validatePolicyOperatorWorkflowCustomIntentSignal posts only the explicit custom-entry payload', async () => {
    const payload = {
      signalType: 'studios',
      value: 'Studio Ghibli',
      explanation: 'This library is intended for films from this studio.',
    }
    mockPost.mockResolvedValueOnce({ data: { version: 'policy.operator_workflow_read.v4' } })

    await validatePolicyOperatorWorkflowCustomIntentSignal(7, payload)

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/operator-workflow/libraries/7/intent-signals/custom',
      payload
    )
  })

  it('createPolicy calls POST with data', async () => {
    const data = { name: 'New Policy', library_id: 1 }
    mockPost.mockResolvedValueOnce({ data: { id: 2 } })
    await createPolicy(data)
    expect(mockPost).toHaveBeenCalledWith('/policies', data)
  })

  it('createPolicy forwards a caller-stable idempotency key for native creation', async () => {
    const data = {
      library_id: 1,
      name: 'Native Policy',
      native_intent_establishment: { declared_intent: { purpose: [] } },
    }
    mockPost.mockResolvedValueOnce({ data: { id: 2 } })

    await createPolicy(data, {
      idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    })

    expect(mockPost).toHaveBeenCalledWith('/policies', data, {
      headers: {
        'Idempotency-Key': '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"',
      },
    })
  })

  it('updatePolicy calls PUT with id and data', async () => {
    const data = { name: 'Updated' }
    mockPut.mockResolvedValueOnce({ data: {} })
    await updatePolicy(5, data)
    expect(mockPut).toHaveBeenCalledWith('/policies/5', data)
  })

  it('deletePolicy calls DELETE with id', async () => {
    mockDelete.mockResolvedValueOnce({ data: {} })
    await deletePolicy(3)
    expect(mockDelete).toHaveBeenCalledWith('/policies/3')
  })

  it('getNativeIntentReconciliationStatus calls the read-only status endpoint', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'ready' })

    await getNativeIntentReconciliationStatus()

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/native-intent-reconciliation/status')
  })

  it('gets the administrator remediation inventory from its bounded endpoint', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ entries: [] })

    await getNativeIntentReconciliationRemediationInventory()

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/native-intent-reconciliation/remediation')
  })

  it('posts only the explicit validated-draft envelope for purpose coverage preflight', async () => {
    const draft = { schema_version: 1, presets: [] }
    mockPost.mockResolvedValueOnce({ data: { advisory: true } })

    await preflightPolicyPurposeCoverage(17, draft)

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/17/native-intent/purpose-coverage/preflight',
      { policy_intent_draft: draft }
    )
  })

  it('posts only the explicit validated-draft envelope for cohort simulation', async () => {
    const draft = { schema_version: 1, presets: [] }
    mockPost.mockResolvedValueOnce({ data: { advisory: true } })

    await simulatePolicyCohort(17, draft)

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/17/native-intent/cohort-simulation',
      { policy_intent_draft: draft }
    )
  })

  it('posts only the explicit validated-draft envelope for destination competition preview', async () => {
    const draft = { schema_version: 1, presets: [] }
    mockPost.mockResolvedValueOnce({ data: { advisory: true } })

    await previewPolicyDestinationCompetition(17, draft)

    expect(mockPost).toHaveBeenCalledWith(
      '/policies/17/native-intent/destination-competition-preview',
      { policy_intent_draft: draft }
    )
  })

  it('gets the read-only policy purpose coverage review', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ entries: [] })

    await getPolicyPurposeCoverageReview()

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/native-intent-reconciliation/purpose-coverage')
  })

  it('gets and applies only the opaque complete purpose proposal batch', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'ready_for_apply' })
    mockPost.mockResolvedValueOnce({ data: { statusId: 'applied' } })

    await getPolicyPurposeProposalBatch()
    await applyPolicyPurposeProposalBatch(
      `sha256:${'a'.repeat(64)}`,
      [7, 9],
      { idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777' }
    )

    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/policies/native-intent-reconciliation/purpose-proposals'
    )
    expect(mockPost).toHaveBeenCalledWith(
      '/policies/native-intent-reconciliation/purpose-proposals/apply',
      {
        proposal_fingerprint: `sha256:${'a'.repeat(64)}`,
        candidate_policy_ids: [7, 9],
      },
      { headers: { 'Idempotency-Key': '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"' } }
    )
  })

  it('gets the administrator-only aggregate purpose-health snapshot', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'ready' })

    await getPolicyPurposeHealth()

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/native-intent-reconciliation/purpose-health')
  })

  it('gets the aggregate-only held-out semantic study readiness', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'normal_lifecycle_receipt_required' })

    await getHeldOutSemanticStudyReadiness()

    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/policies/native-intent-reconciliation/held-out-study-readiness'
    )
  })

  it('gets one policy-scoped, read-only reconciliation purpose suggestion', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ available: true })

    await getPolicyNativeIntentReconciliationPurposeSuggestion(17)

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/17/native-intent-reconciliation/purpose-suggestion')
  })

  it('gets a selected-policy read-only evidence digest', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ statusId: 'available' })

    await getPolicyScopedEvidenceDigest(17)

    expect(mockGetDataRequest).toHaveBeenCalledWith('/policies/17/evidence-digest')
  })
})

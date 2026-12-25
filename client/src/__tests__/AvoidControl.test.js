/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AvoidControl from '@/components/policies/AvoidControl.vue'

function constraintDecisionModel(overrides = {}) {
  return {
    version: 'policy.constraint_decision_model.v1',
    authority: {
      displayProjection: true,
      automationDecision: false,
      policyPersistence: false,
      routingExecution: false,
      runtimeDecision: false,
      clientCanInferConstraintMeaning: false,
    },
    controls: [
      {
        controlId: 'hard_limit',
        intentId: 'blocking_constraint',
        label: 'Hard limit',
        questionId: 'what_should_not_go_here',
        description: 'Blocks items that violate this destination boundary.',
        draftCommandId: 'set_hard_limit',
        decisionEffectId: 'block_automatic_application',
        requiresExplicitOperatorAction: true,
        observedAbsenceBehaviorId: 'not_a_declaration_source',
        certificationSemanticId: 'max_allowed_rating',
        canBlockAutomaticApplication: true,
      },
      {
        controlId: 'avoid',
        intentId: 'advisory_avoid',
        label: 'Avoid',
        questionId: 'what_should_not_go_here',
        description: 'Lowers confidence or asks for review without becoming a hard block by default.',
        draftCommandId: 'add_avoid_value',
        decisionEffectId: 'reduce_confidence',
        requiresExplicitOperatorAction: true,
        observedAbsenceBehaviorId: 'not_a_declaration_source',
        certificationSemanticId: 'avoid_rating',
        canBlockAutomaticApplication: false,
      },
      {
        controlId: 'review_warning',
        intentId: 'non_blocking_warning',
        label: 'Review warning',
        questionId: 'when_should_classifarr_ask',
        description: 'Asks the operator when evidence is weak or missing.',
        draftCommandId: 'add_review_warning',
        decisionEffectId: 'request_review',
        requiresExplicitOperatorAction: false,
        observedAbsenceBehaviorId: 'review_warning_only',
        certificationSemanticId: null,
        canBlockAutomaticApplication: false,
      },
    ],
    rawPayloadExposed: false,
    ...overrides,
  }
}

function constraintValueEligibility(overrides = {}) {
  const ratingOptions = ['G', 'PG', 'PG-13', 'R', 'NC-17']
    .map(value => ({ value, label: value, description: null }))

  return {
    version: 'policy.constraint_value_eligibility.v1',
    statusId: 'ready',
    libraryMediaTypeFamilyId: 'movie',
    authority: {
      displayProjection: true,
      serverOwnedAllowlist: true,
      policyPersistence: false,
      routingExecution: false,
      runtimeDecision: false,
      clientMayAddValues: false,
    },
    controls: [
      {
        controlId: 'hard_limit',
        valueKindId: 'certification',
        selectionModeId: 'single',
        allowsFreeText: false,
        options: ratingOptions,
      },
      {
        controlId: 'avoid',
        valueKindId: 'certification',
        selectionModeId: 'single',
        allowsFreeText: false,
        options: ratingOptions,
      },
      {
        controlId: 'review_warning',
        valueKindId: 'review_trigger',
        selectionModeId: 'single',
        allowsFreeText: false,
        options: [{
          value: 'evidence_missing',
          label: 'Evidence is missing',
          description: null,
        }],
      },
    ],
    rawPayloadExposed: false,
    ...overrides,
  }
}

describe('AvoidControl.vue', () => {
  it('requires confirmation before emitting the established advisory avoid plan', async () => {
    const wrapper = mount(AvoidControl, {
      props: {
        constraintDecisionModel: constraintDecisionModel(),
        constraintValueEligibility: constraintValueEligibility(),
        statusId: 'policy-intent-constraint-controls-status',
      },
    })

    const stageButton = wrapper.get('button')
    expect(wrapper.text()).toContain('This is advisory')
    expect(wrapper.text()).not.toContain('This is a blocker')
    expect(wrapper.get('select').attributes('aria-describedby'))
      .toBe('policy-intent-constraint-avoid-description policy-intent-constraint-controls-status')
    expect(stageButton.attributes('disabled')).toBeDefined()

    await wrapper.get('#policy-intent-constraint-avoid-value').setValue('R')
    expect(stageButton.attributes('aria-label')).toContain('confirm this explicit operator choice first')
    await wrapper.get('#policy-intent-constraint-avoid-confirmation').setValue(true)
    await stageButton.trigger('click')

    expect(wrapper.emitted('draft-command-plan')).toEqual([[expect.objectContaining({
      version: 'policy.intent_constraint_command_plan.v1',
      componentId: 'intent_constraint_draft_adapter',
      commandBoundary: 'typed_draft_commands',
      commands: [expect.objectContaining({
        commandId: 'add_avoid_value',
        controlId: 'avoid',
        decisionEffectId: 'reduce_confidence',
        values: ['R'],
        explicitOperatorAction: true,
      })],
    })]])
    expect(wrapper.get('#policy-intent-constraint-avoid-value').element.value).toBe('')
    expect(wrapper.get('#policy-intent-constraint-avoid-confirmation').element.checked).toBe(false)
  })

  it('explains beside the rating choice that higher ratings are not avoided with it', () => {
    const wrapper = mount(AvoidControl, {
      props: {
        constraintDecisionModel: constraintDecisionModel(),
        constraintValueEligibility: constraintValueEligibility(),
      },
    })

    const helpId = wrapper.get('#policy-intent-constraint-avoid-value').attributes('aria-describedby')
    expect(wrapper.get(`#${helpId}`).text()).toBe(
      'Only the rating you choose is avoided, not the ratings above it. To set an upper limit, use a hard limit. ' +
      'Confirm the value below before staging it.'
    )
  })

  it('fails closed for an invalid decision model instead of exposing an avoid control', () => {
    const wrapper = mount(AvoidControl, {
      props: {
        constraintDecisionModel: constraintDecisionModel({ rawPayloadExposed: true }),
        constraintValueEligibility: constraintValueEligibility(),
      },
    })

    expect(wrapper.find('fieldset').exists()).toBe(false)
    expect(wrapper.findAll('select')).toHaveLength(0)
    expect(wrapper.emitted('draft-command-plan')).toBeUndefined()
  })
})

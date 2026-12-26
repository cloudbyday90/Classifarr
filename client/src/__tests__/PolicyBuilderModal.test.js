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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import PolicyAutomaticThresholdField from '../components/policies/PolicyAutomaticThresholdField.vue';
import PolicyAutomaticThresholdSetting from '../components/policies/PolicyAutomaticThresholdSetting.vue';
import PolicyBuilderModal from '../components/policies/PolicyBuilderModal.vue';
import api from '../api';
import { apiClient, getDataRequest } from '../api/core';
import { buildIntentSignalCommandPlan } from '@/utils/policyIntentSignalDraft';
import { consumeRouteFocusHandoff } from '@/utils/routeFocusHandoff';

const buildConstraintDecisionModel = () => ({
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
});

const buildConstraintValueEligibility = () => {
  const ratingOptions = ['G', 'PG', 'PG-13', 'R', 'NC-17']
    .map(value => ({ value, label: value, description: null }));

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
  };
};

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const mockRouterPush = vi.hoisted(() => vi.fn());

const checkPolicyGenres = vi.hoisted(() => vi.fn());

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useRouter: () => ({ push: mockRouterPush }),
  };
});

vi.mock('../api', () => ({
  default: {
    get: vi.fn(),
    getData: vi.fn(),
    getLibraries: vi.fn(),
    getGeneralSettings: vi.fn(),
    getLibraryProfile: vi.fn(),
    preflightPolicyPurposeCoverage: vi.fn(),
    previewPolicyDestinationCompetition: vi.fn(),
  }
}));

vi.mock('../api/core', () => ({
  getDataRequest: vi.fn(),
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
  getSettingsRequest: vi.fn(),
  updateSettingsRequest: vi.fn()
}));

vi.mock('@/api/policiesApi', async (importOriginal) => ({
  ...await importOriginal(),
  checkPolicyGenres,
}));

vi.mock('@/stores/toast', () => ({
  useToast: () => mockToast,
}));

describe('PolicyBuilderModal.vue', () => {
  const mockLibraries = [
    { id: 1, name: 'Sci-Fi Movies', media_type: 'movie' }
  ];

  const mockPresets = [
    {
      id: 1,
      name: 'Sci-Fi',
      icon: '🚀',
      category: 'genres',
      description: 'Science fiction content',
      usage_count: 4,
      source: 'builtin',
      signals: {}
    },
    {
      id: 2,
      name: 'Family',
      icon: '👨‍👩‍👧‍👦',
      category: 'audience',
      description: 'Family friendly content',
      usage_count: 1,
      source: 'builtin',
      signals: {}
    },
    {
      id: 9,
      key: 'custom_family_mix',
      name: 'Family Remix',
      icon: '⚙️',
      category: 'custom',
      description: 'My custom family preset',
      usage_count: 2,
      source: 'custom',
      signals: {}
    }
  ];

  it('submits the current legacy draft to the explicit destination-competition preview endpoint', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });
    api.previewPolicyDestinationCompetition.mockResolvedValue({
      data: { advisory: true, competition: {} },
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 17,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [],
        },
      },
      attachTo: document.body,
    });
    await flushPromises();

    await wrapper.vm.previewDestinationCompetition();

    expect(api.previewPolicyDestinationCompetition).toHaveBeenCalledWith(
      17,
      expect.objectContaining({ schema_version: 1 }),
    );

    wrapper.vm.intentDraft.summary = { preset_count: 0 };
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.destinationCompetitionPreview).toBeNull();
  });

  const buildOperatorWorkflowRead = () => ({
    version: 'policy.operator_workflow_read.v4',
    statusId: 'ready',
    library: {
      id: 1,
      name: 'Sci-Fi Movies',
      mediaType: null,
    },
    observedProfile: {
      available: true,
      current: true,
      suggestionCount: 2,
      suggestions: [
        { key: 'genre:Science Fiction', label: 'Science Fiction', count: 18 },
        { key: 'genre:Adventure', label: 'Adventure', count: 12 },
      ],
      intentSignalProjection: {
        observedEvidence: [],
        options: [],
      },
    },
    workflow: {
      title: 'Destination setup',
      summary: 'Review what belongs here, what should not, when to ask, and whether confirmed matches can route.',
      readiness: {
        stateId: 'needs_more_examples',
        ready: false,
        nextAction: { label: 'Connect a routing target' },
      },
      sections: [
        ['what_belongs_here', 'What belongs here'],
        ['what_should_not_go_here', 'What should not go here'],
        ['what_helps_but_should_not_decide_alone', 'What helps but should not decide alone'],
        ['when_should_classifarr_ask', 'When should Classifarr ask'],
        ['can_this_route', 'Can this route'],
      ].map(([sectionId, heading]) => ({
        sectionId,
        heading,
        plainQuestion: `${heading}?`,
        helperText: 'Server-owned workflow guidance.',
        statusId: 'needs_action',
        editable: sectionId !== 'can_this_route',
        readiness: {},
      })),
    },
    readinessPresentation: {
      version: 'policy.operator_workflow_readiness_presentation.v1',
      primary: {
        stateId: 'needs_more_examples',
        kind: 'owner_action',
        ownerId: 'intent_signal_picker',
        actionId: 'add_destination_examples',
        message: 'Accept a current library suggestion or add a declared destination value.',
      },
      issues: [
        {
          stateId: 'needs_more_examples',
          kind: 'owner_action',
          ownerId: 'intent_signal_picker',
          actionId: 'add_destination_examples',
          message: 'Accept a current library suggestion or add a declared destination value.',
        },
      ],
      rawPayloadExposed: false,
    },
    presentation: {
      version: 'policy.authoring_workflow_presentation.v1',
      revision: 'a'.repeat(43),
      library: {
        id: 1,
        name: 'Sci-Fi Movies',
        mediaType: null,
      },
      destinationProposal: {
        statusId: 'ready',
        title: 'Destination setup',
        summary: 'Review what belongs here, what should not, when to ask, and whether confirmed matches can route.',
        available: true,
        requiresExplicitAdmission: true,
        observedContext: {
          available: true,
          current: true,
          itemCount: null,
          suggestionCount: 2,
        },
      },
      nextAction: {
        kind: 'owner_action',
        ownerId: 'intent_signal_picker',
        sectionId: null,
        actionId: 'add_destination_examples',
        message: 'Accept a current library suggestion or add a declared destination value.',
      },
      adjustment: {
        available: true,
        statusId: 'available',
      },
      recovery: {
        statusId: 'ready',
        automated: false,
        message: null,
      },
      authority: {
        displayProjection: true,
        automationDecision: false,
        policyPersistence: false,
        routingExecution: false,
      },
      rawPayloadExposed: false,
    },
    constraintValueEligibility: buildConstraintValueEligibility(),
    authority: {
      displayProjection: true,
      automationDecision: false,
      policyPersistence: false,
      routingExecution: false,
    },
    rawPayloadExposed: false,
  });

  const buildNativeReadinessSummary = () => ({
    version: 'policy.native_readiness_summary.v1',
    statusId: 'native_policy_readiness_available',
    policyId: 1,
    nativeIntent: {
      authorityStateId: 'single_active_native_intent',
      authoritative: true,
      intentVersion: 1,
      purposeRuleCount: 1,
      validationStateId: 'valid',
    },
    readiness: {
      stateId: 'needs_routing',
      label: 'Needs routing',
      ready: false,
      nextAction: {
        actionId: 'configure_routing',
        label: 'Configure routing',
      },
      reasonCodes: ['routing_not_ready'],
    },
    profileRecovery: {
      stateId: 'not_required',
      label: 'Profile current',
      message: 'No automatic profile recovery is needed.',
    },
    authority: {
      displayProjection: true,
      automationDecision: false,
      policyPersistence: false,
      routingExecution: false,
    },
    sideEffects: {
      profileRefreshOutboxRead: false,
      profileRefreshCircuitRead: false,
      liveMediaServerLookupPerformed: false,
      liveProviderLookupPerformed: false,
      providerQuotaRead: false,
      policyStorageMutated: false,
      routingExecuted: false,
    },
    rawPayloadExposed: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.warning.mockClear();
    mockToast.info.mockClear();
    mockRouterPush.mockResolvedValue(undefined);
    checkPolicyGenres.mockResolvedValue({ data: { checks: [] } });
    api.getLibraries.mockImplementation((...args) => api.get('/libraries', ...args).then((response) => response.data));
    api.getGeneralSettings.mockImplementation((...args) => api.get('/settings', ...args).then((response) => response.data));
    api.getLibraryProfile.mockImplementation((libraryId) => api.get(`/libraries/${libraryId}/profile`).then((response) => response.data));
    getDataRequest.mockImplementation((url, config) => api.get(url, config).then((response) => response.data));
    apiClient.post.mockResolvedValue({
      data: {
        id: 91,
        name: 'Sci-Fi Movies Policy',
        library_name: 'Sci-Fi Movies',
        native_intent_establishment: {
          statusId: 'initial_intent_established',
          intentId: 501,
          routingConfigured: false,
          ruleCount: 1,
        },
      },
    });
    window.localStorage.clear();
    document.body.innerHTML = '';
  });

  it('closes only after a confirmed mapping navigation and hands focus to the mapping target', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    const mappingState = {
      stateId: 'unmapped_library',
      sectionId: 'can_this_route',
      label: 'Library routing needs a mapping',
      description: 'Connect this library to a routing target before automation can apply approved matches.',
      nextAction: {
        actionId: 'map_routing_destination',
        label: 'Open library mapping',
        busyLabel: 'Opening library mapping...',
        mode: 'open_library_mapping',
      },
    };
    workflowRead.emptyStateProjection = { states: [mappingState] };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();
    await wrapper.vm.handleEmptyStateAction(mappingState);

    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'LibraryDetail',
      params: { id: 1 },
    });
    expect(wrapper.emitted('update:modelValue')).toContainEqual([false]);
    expect(wrapper.vm.restoreFocusAfterClose).toBe(false);
    expect(consumeRouteFocusHandoff('LibraryDetail')).toEqual({
      targetId: 'library-arr-mapping',
      fallbackTargetId: 'library-detail-title',
    });
  });

  it('keeps a failed mapping transition in place with one safe retryable result', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    const mappingState = {
      stateId: 'unmapped_library',
      sectionId: 'can_this_route',
      label: 'Library routing needs a mapping',
      description: 'Connect this library to a routing target before automation can apply approved matches.',
      nextAction: {
        actionId: 'map_routing_destination',
        label: 'Open library mapping',
        busyLabel: 'Opening library mapping...',
        mode: 'open_library_mapping',
      },
    };
    workflowRead.emptyStateProjection = { states: [mappingState] };
    mockRouterPush.mockRejectedValue(new Error('Private router failure detail'));
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();
    await wrapper.vm.handleEmptyStateAction(mappingState);
    await flushPromises();

    expect(wrapper.emitted('update:modelValue')).toBeFalsy();
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toContain('Classifarr could not open the library mapping. Try again.');
    expect(document.body.textContent).not.toContain('Private router failure detail');
  });

  it('keeps raw template attachment controls and suggestion requests out of compatibility editing', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: []
        },
        libraryId: 1
      },
      attachTo: document.body
    });

    await flushPromises();
    expect(document.body.textContent).not.toContain('Starter Template Accelerator');
    expect(document.body.textContent).not.toContain('My Presets');
    expect(document.body.textContent).not.toContain('Family Remix');
    expect(document.body.textContent).not.toContain('Used in 4 policies');
    expect(document.body.textContent).not.toContain('Used in 1 policy');
    expect(api.get).not.toHaveBeenCalledWith('/policies/presets/suggest/1');
  });

  it('renders a persisted native policy as a server-reported read-only view', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/1/native-intent/readiness-summary') {
        return Promise.resolve({ data: buildNativeReadinessSummary() });
      }
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          policy_intent_contract: {
            source: 'native_intent',
            validation: { valid: true },
            purpose: [{
              signal_type: 'genres',
              values: { require_any: ['Science Fiction'] },
            }],
          },
          policy_intent_read_trace: {
            source: 'native_intent',
            status: 'native_intent_active',
          },
        },
      },
      attachTo: document.body,
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Native policy summary');
    expect(document.body.textContent).toContain('Genres: Science Fiction');
    expect(document.body.textContent).toContain('Current policy readiness');
    expect(document.body.textContent).toContain('Configure routing');
    expect(document.body.textContent).toContain('Profile recovery');
    expect(document.body.textContent).toContain('Profile current');
    expect(document.body.textContent).not.toContain('Refresh profile');
    expect(document.body.textContent).not.toContain('What belongs here');
    expect(wrapper.find('#policy-builder-intent-editor').exists()).toBe(false);
    expect(wrapper.find('#policy-builder-advanced-settings').exists()).toBe(false);
    expect(wrapper.find('#policy-builder-save-status').exists()).toBe(false);
    expect(api.get).not.toHaveBeenCalledWith('/policies/presets/all');
    expect(api.get).not.toHaveBeenCalledWith('/settings');
    expect(api.get).not.toHaveBeenCalledWith('/policies/operator-workflow/libraries/1', undefined);
  });

  describe('genres that cannot be checked', () => {
    const tvLibraries = [{ id: 1, name: 'Late Evenings', media_type: 'tv' }];
    const horrorCheck = {
      data: { checks: [{ genre: 'Horror', statusId: 'not_available_for_media_type', widerGenre: null }] },
    };
    const mountModal = async (policy) => {
      const wrapper = mount(PolicyBuilderModal, {
        props: { modelValue: true, libraryId: 1, policy },
        attachTo: document.body,
      });
      await flushPromises();
      return wrapper;
    };

    beforeEach(() => {
      api.get.mockImplementation((url) => {
        if (url === '/libraries') return Promise.resolve({ data: tvLibraries });
        if (url === '/policies/presets/all') {
          return Promise.resolve({ data: [{ ...mockPresets[0], signals: { genres: { require_any: ['Horror'] } } }] });
        }
        if (url === '/policies/1/native-intent/readiness-summary') {
          return Promise.resolve({ data: buildNativeReadinessSummary() });
        }
        if (url === '/policies/operator-workflow/libraries/1') {
          return Promise.resolve({ data: buildOperatorWorkflowRead() });
        }
        return Promise.resolve({ data: { suggestions: [] } });
      });
      checkPolicyGenres.mockResolvedValue(horrorCheck);
    });

    it('are pointed out for a stored policy, whichever kind of rule names them', async () => {
      await mountModal({
        id: 1,
        library_id: 1,
        policy_intent_contract: {
          source: 'native_intent',
          validation: { valid: true },
          purpose: [{ signal_type: 'genres', values: { require_any: ['Horror'] } }],
          hard_limits: [{ signal_type: 'genres', values: { exclude: ['Kids'] } }],
        },
        policy_intent_read_trace: { source: 'native_intent', status: 'native_intent_active' },
      });

      expect(checkPolicyGenres).toHaveBeenCalledWith('tv', ['Horror', 'Kids']);
      expect(document.body.textContent).toContain('Some genres in this policy cannot be checked for TV titles');
    });

    it('are pointed out in an editable preset policy', async () => {
      await mountModal({
        id: 1,
        library_id: 1,
        presets: [{ id: 1, name: 'Scary', custom_signals: { genres: { exclude: ['Kids'] } } }],
      });

      expect(checkPolicyGenres).toHaveBeenLastCalledWith('tv', ['Horror', 'Kids']);
      expect(document.body.textContent).toContain('TMDB has no such genre for TV titles: Horror.');
    });

    it('are pointed out while a new policy is being set up', async () => {
      const wrapper = await mountModal(null);
      expect(checkPolicyGenres).not.toHaveBeenCalled();

      wrapper.vm.applyIntentSignalCommandPlan(buildIntentSignalCommandPlan({
        commandId: 'add_signal_value',
        candidates: [{
          candidateId: 'genre:Horror:purpose',
          value: 'Horror',
          label: 'Horror',
          signalType: 'genres',
          operator: 'require_any',
          questionId: 'what_belongs_here',
          sourceId: 'operator_added_custom',
          sourceLabel: 'Added by you',
          selectionStateId: 'selectable_suggestion',
          selectable: true,
          commandId: 'add_signal_value',
          explanation: 'Added by you.',
          requiresExplicitAcceptance: true,
          canAutoDeclare: false,
        }],
      }));
      await flushPromises();

      expect(checkPolicyGenres).toHaveBeenCalledWith('tv', ['Horror']);
      expect(document.body.textContent).toContain('cannot be checked for TV titles');
    });
  });

  describe('the threshold for placing without asking', () => {
    const open = async (policy) => {
      api.get.mockImplementation((url) => {
        if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
        if (url === '/policies/presets/all') return Promise.resolve({ data: [] });
        if (url === '/policies/1/native-intent/readiness-summary') return Promise.resolve({ data: buildNativeReadinessSummary() });
        return Promise.resolve({ data: { suggestions: [] } });
      });
      const wrapper = mount(PolicyBuilderModal, {
        props: { modelValue: true, libraryId: 1, policy: { id: 1, library_id: 1, name: 'Sci-Fi Movies Policy', presets: [], ...policy } },
        attachTo: document.body,
      });
      await flushPromises();
      const field = wrapper.findComponent(PolicyAutomaticThresholdField);
      const save = async () => { await wrapper.vm.save(); return wrapper.emitted('save')?.at(-1)[0]; };
      return { wrapper, field, save };
    };
    const blockedReason = () => document.getElementById('policy-builder-save-blocked-reason')?.textContent.trim() ?? '';

    beforeEach(() => { document.body.innerHTML = ''; });

    it('is shown with its policy and saved when the operator changes it', async () => {
      const { field, save } = await open({ auto_classify_threshold: 85, prompt_threshold: 60 });
      const input = field.get('input');
      expect(input.element.value).toBe('85');
      expect(field.get(`label[for="${input.attributes('id')}"]`).text()).toBe('Place without asking from (%)');
      expect(input.attributes()).toMatchObject({ min: '70', max: '95', step: '5' });

      await input.setValue('90');
      expect(blockedReason()).toBe('');
      expect((await save()).auto_classify_threshold).toBe(90);
    });

    it.each(['69', '96', '82.5', ''])('refuses %j and saves nothing until it is corrected', async (value) => {
      const { field, save } = await open({ auto_classify_threshold: 85, prompt_threshold: 60 });
      const input = field.get('input');
      await input.setValue(value);
      expect(input.attributes('aria-invalid')).toBe('true');
      expect(field.text()).toContain('Choose a whole number from 70 to 95.');
      expect(blockedReason()).toBe('Place without asking from: Choose a whole number from 70 to 95.');
      expect(await save()).toBeUndefined();

      await input.setValue('70');
      expect(blockedReason()).toBe('');
      expect((await save()).auto_classify_threshold).toBe(70);
    });

    it('cannot be lower than the threshold from which the same policy asks for a confirmation', async () => {
      const { field, save } = await open({ auto_classify_threshold: 90, prompt_threshold: 80 });
      await field.get('input').setValue('75');
      expect(field.text()).toContain('Choose 80 or higher.');
      expect(await save()).toBeUndefined();
    });

    it.each([[60, 'The saved value is 60.'], [0, 'The saved value is 0.'], [99, 'The saved value is 99.']])(
      'keeps a saved %i when something else is saved, and refuses a new value outside the range', async (stored, note) => {
        const { field, save } = await open({ auto_classify_threshold: stored, prompt_threshold: 0 });
        expect(field.get('input').element.value).toBe(String(stored));
        expect(field.text()).toContain(note);
        expect((await save()).auto_classify_threshold).toBe(stored);

        await field.get('input').setValue(stored > 95 ? '98' : '65');
        expect(field.text()).toContain('Choose a whole number from 70 to 95.');
      });

    it('says so when none is saved, and leaves it that way', async () => {
      const { field, save } = await open({ auto_classify_threshold: null });
      expect(field.get('input').element.value).toBe('');
      expect(field.text()).toContain('No value is saved.');
      expect(await save()).not.toHaveProperty('auto_classify_threshold');
    });

    it('is shown and changed as part of the stored purpose, whose next change then names the new revision', async () => {
      const threshold = { policy: 90, settings: 85, automatic: 90, confirmation: 60, revision: 3 };
      const answers = { '/user/me': { role: 'admin' },
        '/policies/1': { automatic_threshold: { ...threshold, policy: 75, automatic: 85, revision: 4 } } };
      const read = vi.fn(async url => answers[url] ?? {});
      getDataRequest.mockImplementation(read);
      apiClient.post.mockResolvedValue({ data: { statusId: 'applied' } });
      const { wrapper } = await open({
        auto_classify_threshold: 85,
        automatic_threshold: threshold,
        policy_intent_contract: { source: 'native_intent', validation: { valid: true }, purpose: [], review_behavior: { auto_classify_threshold: 90 } },
        policy_intent_read_trace: { source: 'native_intent', status: 'native_intent_active' },
      });
      const setting = wrapper.getComponent(PolicyAutomaticThresholdSetting);
      expect(setting.text()).toContain('Places without asking from: 90%');

      await setting.findAll('button').find(button => button.text() === 'Change').trigger('click');
      await setting.get('input').setValue('75');
      read.mockClear();
      await setting.get('form').trigger('submit');
      await flushPromises();

      expect(apiClient.post).toHaveBeenLastCalledWith('/policies/1/native-intent/changes',
        { expected_revision: 3, change_commands: [{ command_id: 'update_automatic_threshold', values: [75] }] },
        { headers: { 'Idempotency-Key': expect.any(String) } });
      expect(setting.text()).toContain('Places without asking from: 75%');
      expect(setting.text()).toContain('Settings asks for 85%, so 85% counts.');
      expect(read.mock.calls.map(([url]) => url)).toContain('/policies/1/native-intent/purpose-change');
      wrapper.unmount();
    });
  });

  it('keeps an invalid native read policy read-only without requesting native readiness', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          policy_intent_contract: {
            source: 'native_intent',
            validation: { valid: false },
            purpose: [],
          },
          policy_intent_read_trace: {
            source: 'native_intent',
            status: 'native_intent_invalid',
          },
        },
      },
      attachTo: document.body,
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Native policy recovery in progress');
    expect(document.body.textContent).toContain('server-owned reconciliation');
    expect(document.body.textContent).not.toContain('Native policy summary');
    expect(wrapper.find('#policy-compatibility-maintenance').exists()).toBe(false);
    expect(wrapper.find('#policy-builder-intent-editor').exists()).toBe(false);
    expect(wrapper.find('#policy-builder-advanced-settings').exists()).toBe(false);
    expect(wrapper.find('#policy-builder-save-status').exists()).toBe(false);
    expect(api.get).not.toHaveBeenCalledWith('/policies/1/native-intent/readiness-summary');
    expect(api.get).not.toHaveBeenCalledWith('/policies/presets/all');
    expect(api.get).not.toHaveBeenCalledWith('/settings');
    expect(api.get).not.toHaveBeenCalledWith('/policies/operator-workflow/libraries/1', undefined);
  });

  it('preserves hidden compatibility decision values in the legacy save payload', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          profile_weight: 0.25,
          preset_weight: 0.35,
          pattern_weight: 0.15,
          rag_weight: 0.15,
          history_weight: 0.10,
          presets: [
            { id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).not.toContain('Advanced Settings');
    expect(document.body.textContent).not.toContain('Scoring Weights');
    expect(document.body.textContent).not.toContain('Classification Thresholds');
    expect(document.body.textContent).not.toContain('Ready to save');
    expect(document.body.textContent).not.toContain('routing still needs setup');
    expect(wrapper.find('#policy-builder-save-status').exists()).toBe(false);

    await wrapper.vm.save();

    const emittedSave = wrapper.emitted('save');
    expect(emittedSave).toBeTruthy();
    expect(emittedSave[0][0]).toMatchObject({
      profile_weight: 0.25,
      preset_weight: 0.35,
      pattern_weight: 0.15,
      rag_weight: 0.15,
      history_weight: 0.10
    });
  });

  it('submits the narrow native creation contract only after observed values are explicitly accepted', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    workflowRead.observedProfile.intentSignalProjection = { options: [{
      candidateId: 'genre:Science Fiction:purpose',
      value: 'Science Fiction',
      label: 'Science Fiction',
      signalType: 'genres',
      operator: 'require_any',
      questionId: 'what_belongs_here',
      sourceId: 'suggested_from_observed_profile',
      sourceLabel: 'Suggested from this library',
      selectionStateId: 'selectable_suggestion',
      selectable: true,
      readOnlyEvidence: false,
      commandId: 'add_signal_value',
      explanation: 'Science Fiction appears in 18 items in the current library.',
      evidence: { count: 18, confidence: 0.8 },
      requiresExplicitAcceptance: true,
      canAutoDeclare: false,
    }] };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Destination setup');
    expect(document.body.textContent).toContain('What should define this destination?');
    expect(document.body.textContent).not.toContain('Policy Intent Builder');
    expect(document.body.textContent).not.toContain('Starter Template Accelerator');
    expect(document.body.textContent).not.toContain('Advanced Settings');
    expect(document.body.textContent).not.toContain('routing still needs setup');
    expect(api.get).not.toHaveBeenCalledWith('/policies/presets/all');
    expect(api.get).not.toHaveBeenCalledWith('/settings');
    expect(api.get).not.toHaveBeenCalledWith('/policies/presets/suggest/1');

    wrapper.vm.applyIntentSignalCommandPlan(buildIntentSignalCommandPlan({
      commandId: 'add_signal_value',
      candidates: workflowRead.observedProfile.intentSignalProjection.options,
    }));
    await flushPromises();
    await wrapper.vm.save();

    const nativeCreatePayload = apiClient.post.mock.calls[0][1]
    expect(nativeCreatePayload).toMatchObject({
      library_id: 1,
      native_intent_establishment: {
        declared_intent: {
          purpose: [{
            signal_type: 'genres',
            operator: 'require_any',
            values: { require_any: ['Science Fiction'] },
          }],
          hard_limits: [],
          helpful_hints: [],
          avoid: [],
        },
      },
    });
    expect(Object.keys(nativeCreatePayload).sort()).toEqual([
      'library_id',
      'name',
      'native_intent_establishment',
    ])
    expect(apiClient.post.mock.calls[0][0]).toBe('/policies')
    expect(apiClient.post.mock.calls[0][2]).toEqual(expect.objectContaining({
      headers: expect.objectContaining({
        'Idempotency-Key': expect.any(String),
      }),
    }))
    expect(wrapper.emitted('save')).toBeFalsy()
  });

  it('keeps staged constraint commands out of the native policy-create payload', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    workflowRead.constraintDecisionModel = buildConstraintDecisionModel();
    workflowRead.observedProfile.intentSignalProjection = { options: [{
      candidateId: 'genre:Science Fiction:purpose',
      value: 'Science Fiction',
      label: 'Science Fiction',
      signalType: 'genres',
      operator: 'require_any',
      questionId: 'what_belongs_here',
      sourceId: 'suggested_from_observed_profile',
      sourceLabel: 'Suggested from this library',
      selectionStateId: 'selectable_suggestion',
      selectable: true,
      readOnlyEvidence: false,
      commandId: 'add_signal_value',
      explanation: 'Science Fiction appears in 18 items in the current library.',
      evidence: { count: 18, confidence: 0.8 },
      requiresExplicitAcceptance: true,
      canAutoDeclare: false,
    }] };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();

    const hardLimitValue = document.body.querySelector('#policy-intent-constraint-hard_limit-value');
    const hardLimitConfirmation = document.body.querySelector('#policy-intent-constraint-hard_limit-confirmation');
    const hardLimitButton = Array.from(document.body.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Stage hard limit');

    expect(hardLimitValue).toBeTruthy();
    expect(hardLimitConfirmation).toBeTruthy();
    expect(hardLimitButton).toBeTruthy();

    hardLimitValue.value = 'PG-13';
    hardLimitValue.dispatchEvent(new Event('change'));
    hardLimitConfirmation.checked = true;
    hardLimitConfirmation.dispatchEvent(new Event('change'));
    await flushPromises();
    hardLimitButton.click();
    await flushPromises();

    expect(document.body.textContent).toContain('1 local constraint is staged and not saved');

    wrapper.vm.applyIntentSignalCommandPlan(buildIntentSignalCommandPlan({
      commandId: 'add_signal_value',
      candidates: workflowRead.observedProfile.intentSignalProjection.options,
    }));
    await wrapper.vm.save();

    expect(apiClient.post.mock.calls[0][1]).toMatchObject({
      library_id: 1,
      native_intent_establishment: {
        declared_intent: {
          hard_limits: [],
          avoid: [],
        },
      },
    });
    expect(apiClient.post.mock.calls[0][1]).not.toHaveProperty('constraint_draft_commands');
    expect(apiClient.post.mock.calls[0][1]).not.toHaveProperty('policyIntentConstraintDraft');
  });

  it('keeps native creation open for a persisted server-owned policy handoff', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    workflowRead.observedProfile.intentSignalProjection = { options: [{
      candidateId: 'genre:Science Fiction:purpose',
      value: 'Science Fiction',
      label: 'Science Fiction',
      signalType: 'genres',
      operator: 'require_any',
      questionId: 'what_belongs_here',
      sourceId: 'suggested_from_observed_profile',
      sourceLabel: 'Suggested from this library',
      selectionStateId: 'selectable_suggestion',
      selectable: true,
      readOnlyEvidence: false,
      commandId: 'add_signal_value',
      explanation: 'Science Fiction appears in 18 items in the current library.',
      evidence: { count: 18, confidence: 0.8 },
      requiresExplicitAcceptance: true,
      canAutoDeclare: false,
    }] };
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      if (url === '/policies/91') {
        return Promise.resolve({
          data: {
            id: 91,
            name: 'Sci-Fi Movies Policy',
            library_name: 'Sci-Fi Movies',
            policy_intent_contract: {
              source: 'native_intent',
              purpose: [{ signal_type: 'genres' }],
              hard_limits: [],
              helpful_hints: [],
              avoid: [],
            },
          },
        });
      }
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();
    wrapper.vm.applyIntentSignalCommandPlan(buildIntentSignalCommandPlan({
      commandId: 'add_signal_value',
      candidates: workflowRead.observedProfile.intentSignalProjection.options,
    }));
    await wrapper.vm.save();
    await flushPromises();

    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith('/policies/91', undefined);
    expect(wrapper.emitted('native-policy-created')).toEqual([[91]]);
    expect(document.body.textContent).toContain('Policy created');
    expect(document.body.textContent).toContain('Declared destination intent');
    expect(document.body.textContent).toContain('Routing setup still needed');
    expect(document.body.textContent).not.toContain('Policy Intent Builder');
    expect(document.activeElement?.id).toBe('policy-native-create-handoff-title');

    await Array.from(document.body.querySelectorAll('button'))
      .find(button => button.textContent.includes('Done'))
      .click();

    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('shows insufficient native evidence without a browser recovery action', async () => {
    const workflowRead = buildOperatorWorkflowRead();
    workflowRead.observedProfile = {
      available: false,
      current: false,
      suggestionCount: 0,
      suggestions: [],
      intentSignalProjection: { options: [] },
    };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: workflowRead });
      if (url === '/libraries/1/profile') return Promise.resolve({ data: null });
      return Promise.resolve({ data: { suggestions: [] } });
    });
    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
      },
      attachTo: document.body,
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Profile unavailable');
    expect(document.body.textContent).not.toContain('What should define this destination?');
    expect(Array.from(document.body.querySelectorAll('button')).some(button => (
      button.textContent.includes('Refresh library profile')
      || button.textContent.includes('Try evidence check again')
      || button.textContent.includes('Sync library now')
    ))).toBe(false);
  });

  it('awaits the parent save operation and shows safe actionable failure feedback', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });
    const submitPolicy = vi.fn().mockRejectedValue({
      response: {
        status: 422,
        data: {
          error: 'The policy intent draft is invalid.',
        },
      },
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [],
        },
        submitPolicy,
      },
      attachTo: document.body,
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Save Policy');

    await wrapper.vm.save();

    expect(submitPolicy).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('save')).toBeFalsy();
    expect(document.body.querySelector('#policy-builder-save-error')?.textContent)
      .toContain('Classifarr could not accept this policy. Review the current destination details and try again.');
    expect(document.body.querySelector('#policy-builder-save-error')?.textContent)
      .not.toContain('The policy intent draft is invalid.');
  });

  it('keeps modal public events bounded to visibility, close, and delegated save payloads', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    wrapper.vm.isOpen = false;
    await flushPromises();
    await wrapper.vm.save();

    const deferButton = Array.from(document.body.querySelectorAll('button'))
      .find(button => button.textContent.includes('Defer for now'));
    expect(deferButton).toBeTruthy();
    deferButton.click();
    await flushPromises();

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(wrapper.emitted('close')).toEqual([[]]);
    expect(wrapper.emitted('save')?.[0]?.[0]).toEqual(expect.objectContaining({
      library_id: 1,
      name: 'Sci-Fi Movies Policy',
      presets: [expect.objectContaining({ preset_id: 1, weight: 1 })],
      policyIntentDraft: expect.objectContaining({
        schema_version: 1,
        source: 'legacy_policy_builder',
      }),
    }));
    expect(Object.keys(wrapper.emitted()).sort()).toEqual([
      'close',
      'save',
      'update:modelValue',
    ]);
  });

  it('does not use blocking browser alerts for save presentation', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();
    await wrapper.vm.save();

    expect(alertSpy).not.toHaveBeenCalled();
    expect(wrapper.emitted('save')).toBeTruthy();

    alertSpy.mockRestore();
  });

  it('isolates compatibility maintenance from the destination-first workflow and retired diagnostics', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      if (url === '/policies/operator-workflow/libraries/1') return Promise.resolve({ data: buildOperatorWorkflowRead() });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        showMigrationVerifierPanels: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Maintain existing policy');
    expect(document.body.textContent).toContain('Choose a policy context, then make only the destination changes you need.');
    expect(document.body.textContent).toContain('Policy context');
    expect(document.body.textContent.indexOf('Policy context')).toBeLessThan(
      document.body.textContent.indexOf('When should Classifarr ask?')
    );
    expect(document.body.textContent).not.toContain('New policies use destination-first setup');
    expect(document.body.textContent).not.toContain('preserves its decision behavior');
    expect(document.body.textContent).not.toContain('Advanced Settings');
    expect(document.body.textContent).not.toContain('Scoring Weights');
    expect(document.body.textContent).not.toContain('Policy setup');
    expect(document.body.textContent).not.toContain('What Classifarr sees in Sci-Fi Movies');
    expect(document.body.textContent).not.toMatch(/Science Fiction\s*18\s*currently here/);
    expect(document.body.textContent).not.toContain('Policy Setup');
    expect(document.body.textContent).not.toContain('What already belongs here?');
    expect(document.body.textContent).not.toContain('Set destination rules');
    expect(document.body.textContent).not.toContain('Routing Readiness');
    expect(document.body.textContent).not.toContain('Intent Impact Preview');
    expect(document.body.textContent).not.toContain('Representative Replay Preview');
    expect(document.body.textContent).not.toContain('Preview Impact');
    expect(document.body.textContent).not.toContain('Preview Replay');
    expect(api.get).not.toHaveBeenCalledWith('/policies/operator-workflow/libraries/1', undefined);
  });

  it('shows context-first compatibility editing and saves intent edits as structured custom signals', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') {
        return Promise.resolve({
          data: [{
            id: 1,
            name: 'Starter',
            icon: '📦',
            category: 'audience',
            description: 'Starter preset',
            usage_count: 0,
            source: 'builtin',
            signals: {
              genres: { prefer: ['Comedy'] },
              certifications: { include: ['PG', 'PG-13', 'R'] }
            }
          }]
        });
      }
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Starter', icon: '📦', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).toContain('Maintain existing policy');
    expect(document.body.textContent).toContain('Policy context');
    expect(document.body.textContent).toContain('Changes apply only to this attached policy.');
    expect(document.body.textContent).not.toContain('The media server shows how this library is used today');
    expect(document.body.textContent).toContain('Belongs Here');
    expect(document.body.textContent).toContain('Hard Limits');
    expect(document.body.textContent).not.toContain('Starter Template Accelerator');
    expect(document.body.textContent).not.toContain('Combined Signals');

    wrapper.vm.addIntentSignal({
      presetId: 1,
      signalType: 'genres',
      key: 'require_any',
      value: 'Family',
      extras: { semantics: 'identity' }
    });
    wrapper.vm.setIntentSignalConfig({
      presetId: 1,
      signalType: 'certifications',
      config: {
        mode: 'max',
        max: 'PG-13',
        constraint_mode: 'strict'
      }
    });
    await flushPromises();
    await wrapper.vm.save();

    const emittedSave = wrapper.emitted('save');
    expect(emittedSave).toBeTruthy();
    expect(emittedSave[0][0].presets[0]).toMatchObject({
      preset_id: 1,
      customSignals: {
        genres: {
          require_any: ['Family'],
          semantics: 'identity'
        },
        certifications: {
          mode: 'max',
          max: 'PG-13',
          constraint_mode: 'strict'
        }
      }
    });
    expect(emittedSave[0][0].policyIntentDraft).toMatchObject({
      schema_version: 1,
      source: 'legacy_policy_builder',
      migration_state: 'legacy_compatible',
      summary: {
        preset_count: 1
      }
    });
    expect(emittedSave[0][0].policyIntentDraft.presets[0]).toMatchObject({
      preset_id: 1,
    });
  });

  it('shows direct intent editing without a client-derived behavior summary or raw scoring section', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    const text = document.body.textContent;

    expect(text).toContain('Maintain existing policy');
    expect(text).toContain('Policy context');
    expect(text).not.toContain('Policy Behavior Summary');
    expect(text).not.toContain('Advanced Settings');
    expect(text).not.toContain('Scoring Weights');
    expect(text).not.toContain('Classification Thresholds');
  });

  it('runs an explicit aggregate purpose-coverage preflight and clears it after draft changes', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });
    api.preflightPolicyPurposeCoverage.mockResolvedValue({
      data: {
        advisory: true,
        draftRetained: false,
        rawConfigurationExposed: false,
        routingAffected: false,
        providerAccessed: false,
        databaseWritten: false,
        coverage: {
          statusId: 'declared_specialized_coverage',
          requiredSignalTypeCount: 1,
          requiredTermCount: 1,
          uniqueRequiredTermCount: 1,
          sharedRequiredTermCount: 0,
          overlappingDestinationCount: 0,
        },
        guidance: {
          title: 'Proposed purpose coverage is distinct',
          description: 'At least one proposed required content signal is distinct.',
        },
      },
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [{ id: 1, name: 'Sci-Fi', icon: '🚀', weight: 1.0 }],
        },
      },
      attachTo: document.body,
    });

    await flushPromises();
    const preflightButton = document.body.querySelector('#policy-purpose-coverage-preflight button');
    expect(preflightButton).not.toBeNull();
    preflightButton.click();
    await flushPromises();

    expect(api.preflightPolicyPurposeCoverage).toHaveBeenCalledWith(1, expect.objectContaining({
      schema_version: 1,
      source: 'legacy_policy_builder',
    }));
    expect(document.body.textContent).toContain('Proposed purpose coverage is distinct');

    wrapper.vm.addIntentSignal({
      presetId: 1,
      signalType: 'genres',
      key: 'require_any',
      value: 'Family',
      extras: { semantics: 'identity' },
    });
    await flushPromises();

    expect(document.body.textContent).not.toContain('Proposed purpose coverage is distinct');
  });

  it('preserves unchanged legacy custom signals when saving through the draft bridge', async () => {
    const legacyCustomSignals = {
      genres: {
        require_any: ['Family'],
        semantics: 'identity',
        source_note: 'operator-confirmed'
      },
      certifications: {
        mode: 'max',
        max: 'PG-13',
        constraint_mode: 'strict'
      },
      language: {
        strict: true
      },
      removed: {
        genres: {
          prefer: ['Comedy']
        }
      },
      custom_block: {
        arbitrary: ['keep-me']
      }
    };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') {
        return Promise.resolve({
          data: [{
            id: 1,
            name: 'Starter',
            icon: '📦',
            category: 'audience',
            description: 'Starter preset',
            usage_count: 0,
            source: 'builtin',
            signals: {}
          }]
        });
      }
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          description: 'Existing description',
          enabled: true,
          priority: 7,
          auto_classify_threshold: 82,
          prompt_threshold: 61,
          presets: [
            {
              id: 1,
              preset_id: 1,
              name: 'Starter',
              icon: '📦',
              weight: 1.25,
              customSignals: legacyCustomSignals
            }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();
    await wrapper.vm.save();

    const emittedSave = wrapper.emitted('save');
    expect(emittedSave).toBeTruthy();
    expect(emittedSave[0][0].presets).toEqual([
      {
        preset_id: 1,
        weight: 1.25,
        customSignals: legacyCustomSignals
      }
    ]);
  });

  it('preserves unchanged API-shaped preset custom_signals on modal save', async () => {
    const customSignals = {
      keywords: {
        require_any: ['princess'],
        semantics: 'identity'
      },
      language: {
        strict: false,
        runtime_mode: 'advisory'
      }
    };

    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            {
              preset_id: 2,
              name: 'Family',
              icon: '👨‍👩‍👧‍👦',
              weight: 0.8,
              custom_signals: customSignals
            }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();
    await wrapper.vm.save();

    const emittedSave = wrapper.emitted('save');
    expect(emittedSave).toBeTruthy();
    expect(emittedSave[0][0].presets).toEqual([
      {
        preset_id: 2,
        weight: 0.8,
        customSignals
      }
    ]);
  });

  it('renders policy intent entries from the draft state boundary', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') {
        return Promise.resolve({
          data: [{
            id: 1,
            name: 'Starter',
            icon: '📦',
            category: 'audience',
            description: 'Starter preset',
            usage_count: 0,
            source: 'builtin',
            signals: {}
          }]
        });
      }
      if (url === '/settings') return Promise.resolve({ data: {} });
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: [
            { id: 1, name: 'Starter', icon: '📦', weight: 1.0 }
          ]
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    wrapper.vm.intentDraft.presets[0].buckets.identity_signals.push({
      bucket: 'identity_signals',
      signal_type: 'genres',
      values: { require_any: ['Family'] },
      metadata: { semantics: 'identity' },
      source: 'intent_draft'
    });
    await flushPromises();

    expect(document.body.textContent).toContain('Belongs here: Family');
  });

  it('shows preset migration notice when auto-drop report exists', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') {
        return Promise.resolve({
          data: {
            preset_semantics_v2_auto_drop_report: JSON.stringify({
              dropped_count: 2,
              affected_policy_count: 1,
              executed_at: '2026-03-13T23:30:00Z',
              dropped_attachments: [
                { preset_name: 'Scandinavian' },
                { preset_name: 'Korean' }
              ]
            })
          }
        });
      }
      return Promise.resolve({ data: { suggestions: [] } });
    });

    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: []
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).toContain('2 incompatible preset attachments were removed automatically across 1 policy.');
    expect(document.body.textContent).toContain('Affected presets: Scandinavian, Korean');
    expect(document.body.textContent).not.toContain('Legacy preset attachments were auto-dropped after upgrade');
    expect(document.body.textContent).not.toContain('Reapply corrected presets where needed.');
  });

  it('lets users dismiss the preset migration notice and keeps it hidden for the same report', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/libraries') return Promise.resolve({ data: mockLibraries });
      if (url === '/policies/presets/all') return Promise.resolve({ data: mockPresets });
      if (url === '/settings') {
        return Promise.resolve({
          data: {
            preset_semantics_v2_auto_drop_report: JSON.stringify({
              dropped_count: 1,
              affected_policy_count: 1,
              executed_at: '2026-03-13T23:45:00Z',
              dropped_attachments: [
                { preset_name: 'Scandinavian' }
              ]
            })
          }
        });
      }
      return Promise.resolve({ data: { suggestions: [] } });
    });

    const wrapper = mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: []
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).toContain('1 incompatible preset attachment was removed automatically across 1 policy.');

    expect(typeof wrapper.vm.dismissPresetMigrationNotice).toBe('function');
    wrapper.vm.dismissPresetMigrationNotice();
    await flushPromises();

    expect(document.body.textContent).not.toContain('1 incompatible preset attachment was removed automatically across 1 policy.');
    expect(window.localStorage.getItem('classifarr.presetMigrationNotice.dismissed')).toBe('2026-03-13T23:45:00Z');

    wrapper.unmount();

    mount(PolicyBuilderModal, {
      props: {
        modelValue: true,
        libraryId: 1,
        policy: {
          id: 1,
          library_id: 1,
          name: 'Sci-Fi Movies Policy',
          presets: []
        }
      },
      attachTo: document.body
    });

    await flushPromises();

    expect(document.body.textContent).not.toContain('1 incompatible preset attachment was removed automatically across 1 policy.');
  });
});

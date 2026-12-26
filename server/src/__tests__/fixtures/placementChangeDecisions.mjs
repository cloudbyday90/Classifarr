/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setTimeout as delay } from 'node:timers/promises';
import { evaluateAuthoritativeSignals } from '../../services/classificationAuthoritativeSignalShared.mjs';
import { ClassificationLegacySignalPathService } from '../../services/classificationLegacySignalPathService.mjs';
import { ClassificationPolicyPathService } from '../../services/classificationPolicyPathService.mjs';
import { ensureDecisionQuestion } from '../../services/classificationRoutingServiceShared.mjs';
import { holdInvalidSelectedClassificationLibrary } from '../../services/classificationSelectedLibrary.mjs';
import { ClassificationService } from '../../services/classificationServiceCore.mjs';
import { readContentsPlacementStates } from '../../services/contentsPlacementSwitch.mjs';
import { decideFromContents } from '../../services/libraryContentsDecision.mjs';
import { createContentsModelSnapshots, usesContentsScore } from '../../services/libraryContentsModelSnapshot.mjs';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { learnForRequests } from '../../services/libraryContentsRequestLearning.mjs';
import { createSimilarTitlesFinder } from '../../services/libraryContentsSimilarTitles.mjs';
import { createPlacementCombination } from '../../services/placementCombination.mjs';
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { REQUEST_QUALITY_IDS } from '../../utils/requestQuality.mjs';
import { createModel } from './libraryContentsDatabase.mjs';
import { finishReplay, toReplayInput } from './libraryContentsReplayInput.mjs';
import { REQUEST_KIND_IDS, createInstallationDatabase } from './placementChangeInstallation.mjs';
import { decidePlacementBefore } from './placementDecisionBefore.mjs';

/*
 * Sends the requests of a generated installation through the decision as it was and as it is. Both get the same result
 * of current scoring, from the real policy path. Invented are only the database, the local model that compares
 * descriptions and the advice of an AI provider; nothing is delivered.
 */

export const PATHS = Object.freeze([true, false].flatMap(isQueued => [true, false].map(hasAiProvider => ({ isQueued, hasAiProvider }))));
/** Current scoring gives nearly all of its placements as policy_auto. Every third one arrives under the other accepted name. */
const OTHER_NAME_EVERY = 3;

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const alwaysRoom = { tryAcquire: () => ({ allowed: true, release() {} }) };

/** An AI provider that is always certain, often wrong, and does not answer for one title in ten. */
const inventedAdviser = { async aiClassify(metadata, libraries, _signalContext, { mode }) {
  if (metadata.tmdb_id % 10 === 0) throw new Error('The model did not answer');
  return { library: libraries[metadata.tmdb_id % libraries.length], confidence: 97, reason: 'Invented advice', format: 'confident', verified_by_ai: mode === 'verify' };
} };

/** What Classifarr already knows about a title, for the services that look it up. */
function recall({ title: { libraryIds: [libraryId] }, kind }) {
  return {
    mediaSyncLibraryStateService: { findExistingMedia: async () => (kind === REQUEST_KIND_IDS.HELD ? { library_id: libraryId, library_name: `Library ${libraryId}` } : null) },
    classificationLearnedCorrectionsService: { checkLearnedCorrections: async () => (kind === REQUEST_KIND_IDS.REMEMBERED
      ? { corrected_library_id: libraryId, corrected_by: 'operator', created_at: '2026-01-01T00:00:00Z' } : null) },
    classificationEvidenceService: { findExactMatch: async () => null, collectRelatedEvidence: async () => [] },
    contentTypeAnalyzer: { analyze: async ({ contentAnalysis }) => contentAnalysis },
  };
}

function createPolicyPath({ installation, state, requestOf }) {
  return new ClassificationPolicyPathService({
    logger: quiet, classificationAiService: inventedAdviser, isAiProviderAbsent: async () => !state.hasAiProvider,
    policyEngine: { evaluateItem: metadata => installation.evaluate(requestOf.get(metadata), metadata, state.policy) },
    classificationRoutingService: { ensureDecisionQuestion },
    classificationRagLoopService: { evaluateRagLoopSecondPass: async ({ baselineResult }) => baselineResult },
    ragRetriever: { getSuggestedLibrary: () => null },
    policyCandidateShortlistService: { build: async ({ policyResult, libraries, metadata }) =>
      buildPolicyCandidateAdjudicationContract({ policyResult, libraries, mediaType: metadata.media_type }) },
    policyCandidateAdjudicationEvidenceService: { build: async () => null },
    policyCandidateContrastiveRetriever: { retrieve: async () => null },
    observeRepresentativeDecision: () => {},
  });
}

/**
 * @param {object} installation from createChangeInstallation
 * @param {{ onOpen: (database: object) => void }} options `onOpen` gets the database, for the module that others import it from
 */
export function createPlacementRunner(installation, { onOpen }) {
  const state = { policy: 85, settings: '85', hasAiProvider: true, asksAlways: false, paused: new Set(), switchedOn: new Set(),
    reports: new Map(), tieRules: [] };
  const database = createInstallationDatabase(installation, state), requestOf = new WeakMap(), scored = new Map();
  const libraryIds = installation.libraries.map(({ id }) => id), kinds = [...new Set(installation.libraries.map(library => library.media_type))];
  const model = createModel(installation.requests.map(({ title }) => title));
  const createFinder = options => createSimilarTitlesFinder({ ...options, createEmbedder: model.create });
  let snapshots = null, isComparisonAvailable = true;
  onOpen(database);

  const decideByContents = input => decideFromContents({ ...input, snapshot: snapshots?.take(input.request.mediaType) ?? null }, { database, logger: quiet, createFinder });
  const service = new ClassificationService({ db: database, createLogger: () => quiet, classificationRoutingService: { ensureDecisionQuestion },
    classificationAuthoritativeSignalService: { evaluate: input => evaluateAuthoritativeSignals({ ...input, ...recall(requestOf.get(input.metadata)), logger: quiet }) },
    classificationPolicyPathService: createPolicyPath({ installation, state, requestOf }),
    classificationLegacySignalPathService: new ClassificationLegacySignalPathService({ classificationRoutingService: { ensureDecisionQuestion }, logger: quiet }),
    combinePlacement: createPlacementCombination({ database, logger: quiet, readDecider: () => (isComparisonAvailable ? decideByContents : null) }) });

  /** The result of current scoring, once for each threshold of the policies and with or without an AI provider. */
  async function score(request) {
    const name = [request.title.key, request.kind, state.policy, state.hasAiProvider, state.asksAlways].join();
    if (!scored.has(name)) {
      const metadata = installation.describeRequest(request.title);
      requestOf.set(metadata, request);
      const result = holdInvalidSelectedClassificationLibrary(await service.runDecisionTree(metadata, request.title.mediaType));
      if (result.method === 'policy_auto' && request.kind === REQUEST_KIND_IDS.NEW && request.title.tmdbId % OTHER_NAME_EVERY === 0) result.method = 'signal_calculation';
      scored.set(name, { metadata, result });
    }
    const { metadata, result } = scored.get(name);
    // The next decision about the same title starts from here again.
    return { metadata: { ...metadata }, result: { ...result } };
  }

  const describe = ({ shouldRoute, reason }, { library }) => ({ placed: shouldRoute ? library.id : null, reason });

  return {
    state, libraryIds,
    score,
    readStates: () => readContentsPlacementStates({ database, libraryIds, logger: quiet }),

    async decideBefore(request, { isQueued }) {
      const { metadata, result } = await score(request);
      return describe(await decidePlacementBefore(database, { metadata, result, isQueued, hadAiProvider: state.hasAiProvider, requireAllConfirmations: state.asksAlways }), result);
    },

    /** quality is what the request says about 4K. Current scoring does not look at it. */
    async decideAfter(request, { isQueued, quality = REQUEST_QUALITY_IDS.UNKNOWN }) {
      const { metadata, result } = await score(request), mediaType = request.title.mediaType;
      metadata.request = { quality };
      const { rows: libraries } = await database.query('SELECT * FROM libraries WHERE media_type', [mediaType]);
      const combined = await service.combineWithContents({ ...result, libraries }, { metadata, mediaType, isQueued });
      const route = await service.decideAutoRoute({ metadata, result: combined.result, requireAllConfirmations: state.asksAlways });
      return { ...describe(route, combined.result), metadata, result: combined.result, contents: combined.contents };
    },

    /** The holds are looked at last, so a pause that began meanwhile needs no other score. */
    async decideAgain({ metadata, result }, { asksAlways = false } = {}) {
      return describe(await service.decideAutoRoute({ metadata, result, requireAllConfirmations: asksAlways }), result);
    },

    /** The test of the libraries that runs in the background, for what they hold before the first request. */
    async testLibraries() {
      for (const mediaType of kinds) {
        const { report } = await finishReplay(replayLibraryContents(toReplayInput({ titles: installation.held }, mediaType)));
        state.reports.set(mediaType, JSON.parse(JSON.stringify(report)));
      }
    },

    /** Turns on placement from contents, and waits until what the libraries hold is ready in memory where it is used. */
    async switchOn(ids) {
      state.switchedOn = new Set(ids);
      await snapshots?.stop();
      snapshots = createContentsModelSnapshots({ database, logger: quiet, admission: alwaysRoom, learn: async input => learnForRequests(input) });
      const states = await readContentsPlacementStates({ database, libraryIds, logger: quiet });
      for (const mediaType of kinds) {
        const isCompared = installation.libraries.some(({ id, media_type: kind }) => kind === mediaType && usesContentsScore(states.get(id)));
        while (isCompared && !snapshots.take(mediaType)) await delay(1);
      }
      return states;
    },

    setComparison(isAvailable) { isComparisonAvailable = isAvailable; },
    async close() { await snapshots?.stop(); },
  };
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { finalizePolicyCandidateAdjudication } from '../../services/policyCandidateAdjudicationResult.mjs';

export function adjudicationFixture(mediaType = 'movie') {
  const libraries = [1, 2, 3].map(id => ({ id, name: `Library ${id}`, media_type: mediaType, is_active: true }));
  const metadata = { tmdb_id: 999, media_type: mediaType, overview: 'A journey across the open ocean.', genres: ['Documentary'] };
  const policyResult = { action: 'prompt_select', confidence: 87, decisionDiagnostics: null,
    ranked: libraries.map(library => ({ library_id: library.id, score: library.id === 1 ? 87 : 86,
      auto_classify_threshold: 85, prompt_threshold: 60 })) };
  const contract = buildPolicyCandidateAdjudicationContract({ policyResult, libraries, mediaType });
  const aiMatch = { library: libraries[1], format: 'confident', confidence: 99,
    ai_authority: { version: 'ai.provider_authority.v1', providerId: 'ollama', model: 'test:latest',
      effectiveMode: 'proposal', isFallback: false, downgraded: false, sideEffects: { canRoute: false } } };
  const evidence = { version: contract.version, candidates: libraries.map(library => ({
    libraryId: library.id, mediaType, currentLibrary: { directMatch: false },
    descriptionEvidence: { statusId: 'available', eligible: 100, indexed: 100,
      learnedProfile: { version: 'contrastive_profile_v1', statusId: 'available',
        relativeFit: library.id === 2 ? 1 : -1, trainingDescriptions: 100 },
      items: [0, 1, 2].map(index => ({ description: `Example ${library.id}-${index}`,
        similarity: (library.id === 2 ? .92 : .65) - index * .02, sharedAcrossCandidates: false })) },
  })) };
  const input = { metadata, libraries, policyResult, contract, evidence, aiMatch };
  return { ...input, result: finalizePolicyCandidateAdjudication(input) };
}

export function adjudicationProviderConfig() {
  return { rag_enabled: true, primary_provider: 'ollama', ollama_model: 'test:latest', ollama_host: 'http://localhost:11434' };
}

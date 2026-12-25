/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { computeProfileScoreDetails } from '../../services/libraryProfileComputations.mjs';
import { buildLibraryProfileObservation, observationDistribution } from '../../services/libraryProfileObservation.mjs';
import { createCurrentScoring, createCurrentScoringCollector } from '../../services/libraryContentsCurrentScoring.mjs';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { drawTitle } from '../../services/libraryContentsReplaySample.mjs';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { finishReplay, toReplayInput } from '../fixtures/libraryContentsReplayInput.mjs';

const policyFor = libraryId => ({ id: libraryId, library_id: libraryId, name: `Rule ${libraryId}`, enabled: true, priority: 1,
  auto_classify_threshold: 85, prompt_threshold: 50, trust_patterns: true, trust_rag: true, trust_history: true, combination_mode: 'best_match',
  preset_weight: 0.5, profile_weight: 0.5, pattern_weight: 0, rag_weight: 0, history_weight: 0, presets: [], library_name: `Library ${libraryId}`,
  library_media_type: 'movie' });

function collect(installation) {
  const collector = createCurrentScoringCollector(drawTitle), rows = [];
  const input = toReplayInput(installation, 'movie', { onItem(row, entry) { rows.push({ ...row, key: entry.key }); collector.add(row, entry); } });
  return { input, rows, current: collector.finish() };
}

describe('the current scoring in a replay', () => {
  const { input, rows, current } = collect(GENERATED_SETUPS.different_contents(3));

  test('asks about 300 titles with the lowest draw, in the fields of a request', () => {
    const lowest = [...new Set(rows.map(({ key }) => key))].sort((a, b) => drawTitle(a) - drawTitle(b)).slice(0, 300);
    expect([...current.requests.keys()]).toEqual(lowest);
    expect(current.requests.get(lowest[0])).toEqual({ tmdb_id: expect.any(Number), media_type: 'movie', title: expect.any(String), year: expect.any(Number),
      genres: expect.any(Array), keywords: expect.any(Array), studio: expect.anything(), certification: expect.anything(),
      original_language: expect.any(String), overview: 'A story.' });
    expect(current.items).toHaveLength(rows.length);
  });

  test('puts the library first whose profile, made as the stored ones are but without the fold, fits best', async () => {
    const folds = new Map(rows.map(({ key }, index) => [key, index % 5]));
    const findLeader = createCurrentScoring({ policies: input.libraryIds.map(policyFor), items: current.items, libraryIds: input.libraryIds, mediaType: 'movie', folds });
    const profiles = new Map(input.libraryIds.map((id) => {
      const observation = buildLibraryProfileObservation(rows.filter(row => row.library_id === id && folds.get(row.key) !== 2));
      return [id, { media_type: 'movie', rating_distribution: observationDistribution(observation, 'rating'),
        genre_distribution: observationDistribution(observation, 'genres'), keyword_distribution: observationDistribution(observation, 'keywords') }];
    }));
    const requests = [...current.requests].filter(([key]) => folds.get(key) === 2);
    let clear = 0;
    for (const [, request] of requests) {
      const [best, second] = [...profiles].map(([id, profile]) => ({ id, score: Math.min(100, computeProfileScoreDetails(profile, request).finalScore) }))
        .sort((a, b) => b.score - a.score);
      const leader = await findLeader(request, 2);
      if (best.score - second.score < 1) continue;
      clear++;
      expect(leader).toBe(best.id);
    }
    expect(clear).toBeGreaterThan(20);
  });

  test('is compared on the same titles, and only there', async () => {
    const policies = input.libraryIds.map(policyFor);
    const { report } = await finishReplay(replayLibraryContents({ ...input, policies, current }));
    expect(report.currentScoring).toEqual({ status: 'compared', reason: null, leftOut: ['similar_titles', 'learned_patterns', 'earlier_placements'],
      titles: 300, current: { right: expect.any(Number), averagePerLibrary: expect.any(Number), withoutLibrary: expect.any(Number) },
      contents: { right: expect.any(Number), averagePerLibrary: expect.any(Number) } });
    expect(report.currentScoring.current.right).toBeGreaterThan(150);

    const { currentScoring: _compared, ...others } = report;
    const { currentScoring, ...same } = (await finishReplay(replayLibraryContents(input))).report;
    expect(currentScoring).toEqual({ status: 'not_compared', reason: 'no_rules' });
    expect(same).toEqual(others);
  });

  test.each([['too large to read', null], ['broken', [null]]])('with rules that are %s leaves the rest of the replay as it is', async (_, policies) => {
    const { report } = await finishReplay(replayLibraryContents({ ...input, current, policies }));
    expect(report.currentScoring).toEqual({ status: 'not_compared', reason: 'not_available' });
    expect(report.contents.titles).toBe(report.titles.total);
  });
});

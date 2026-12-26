/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { CLASSIFICATION_ROUTE_SAFETY_GATE_IDS, CLASSIFICATION_ROUTE_SAFETY_VERSION } from '../../services/classificationRouteSafetyGate.mjs';
import { SELECTED_LIBRARY_PENDING_REASONS } from '../../services/classificationSelectedLibrary.mjs';
import { WEAK_MATCH_REASON_IDS } from '../../services/libraryContentsStrength.mjs';
import { buildPlacementQuestionReason, readPlacementQuestionReasons } from '../../services/placementQuestionContents.mjs';
import { QUESTION_REASON_IDS } from '../../services/placementQuestionReason.mjs';
import { describeFacts, nameSources } from '../../services/placementQuestionText.mjs';
import { ALREADY_PLACED_METHODS } from '../../services/rememberedPlacementReceipt.mjs';
import { REASON_EXAMPLES, contentsRecord, learnedAbout } from '../fixtures/placementQuestion.mjs';

const TITLE = 'Invented title';
const nameOf = id => `Invented library ${id}`;
const namesOf = count => new Map(Array.from({ length: count }, (_, index) => [index + 1, nameOf(index + 1)]));
const contractFor = (count, { leading = 1, reasonId = null, title = TITLE, ...change } = {}) => {
  const destinations = [...namesOf(count)].map(([id, name]) => ({ library_id: id, library_name: name }));
  return { fingerprint: 'invented', candidate_item: { title }, candidate_destinations: destinations, freshness: { status: 'current' },
    recommendation: { leading_destination: destinations.find(({ library_id: id }) => id === leading) ?? null, why_not_automatic: { reason_id: reasonId } }, ...change };
};
const heldBy = (hold, decision = null) => ({ pending_reason: hold === 'destination_unavailable' ? SELECTED_LIBRARY_PENDING_REASONS.NOT_VERIFIED : 'Manual review required',
  metadata: { classification_details: { routing: hold, contents_decision: decision } } });
const build = ({ hold = null, decision = null, contents = null, learned = null, count = 2, names = namesOf(9), contract = {},
  classification = heldBy(hold, decision) } = {}) =>
  buildPlacementQuestionReason({ classification, answerContract: contractFor(count, contract), contents, learned, libraryNames: names });
const example = (reason, change) => build({ ...REASON_EXAMPLES[reason], ...change });
const readTexts = block => [block.headline, block.detail, block.separating, block.disagreement, ...block.missing, ...block.failed,
  ...block.candidates.flatMap(({ supports, against }) => [...supports, ...against].map(({ text }) => text))].filter(Boolean);

describe('the sentence for each reason', () => {
  const EXPECTED = {
    destination_unavailable: ['The library chosen for Invented title could not be confirmed.', 'Try again, or choose a library.'],
    source_failed: ["Classifarr couldn't finish checking Invented title.", "The age rating lookup didn't answer, so the comparison is incomplete."],
    hard_limit_unreadable: ["Classifarr couldn't check a limit of Invented library 9 for Invented title.",
      'Invented library 9 has a limit that this title gives no value for, so Invented library 9 was left out. Choose it if it is right.'],
    library_paused: ['Automatic placement into Invented library 1 is paused, so Classifarr is asking.', null],
    confirmation_required: ['You asked Classifarr to check with you before every placement.', null],
    declared_vs_observed: ['Your rule and your libraries disagree about Invented title.',
      'Your rule points to Invented library 2. What Invented library 1 holds is closer to this title.'],
    sources_disagree: ['The current scoring points to Invented library 2; what is already in your libraries points to Invented library 1.',
      'Invented library 2: score 88 of 100 by your rules. Invented library 1: share 91 of 100 by contents.'],
    new_library: ['Invented library 1 has too few titles to judge by.', 'It has 12 so far; Classifarr needs 30.'],
    not_separable: ['Invented library 1 and Invented library 2 hold the same kind of titles.',
      "Classifarr can't tell from their contents which one Invented title belongs in."],
    close_candidates: ['Two libraries fit Invented title about equally.', null],
    not_strong_enough: ['Classifarr has a best guess for Invented title, but is not sure enough to place it alone.',
      'It has not finished testing itself on your libraries.'],
    too_little_evidence: ['Classifarr found too little to go on for Invented title.', 'Missing: keywords, similar titles.'],

    automatic_placement_off: ['Strong match from what your libraries hold.',
      'Placement from contents was not in use for this library, so Classifarr is asking.'],
  };

  test.each(Object.entries(EXPECTED))('%s', (reason, [headline, detail]) => {
    for (const count of [1, 2, 4]) {
      expect(example(reason, { count })).toMatchObject({ version: 'placement_question_reason.v1', reason, headline, detail,
        source: 'library_contents', score_state: 'scored', try_again_first: ['source_failed', 'destination_unavailable'].includes(reason) });
    }
  });

  test('is a different one for each', () => {
    expect(Object.keys(EXPECTED)).toEqual(Object.values(QUESTION_REASON_IDS));
    expect(new Set(Object.values(EXPECTED).map(([headline]) => headline)).size).toBe(13);
  });

  test('contains no internal name and no library that was not given', () => {
    const facts = [{ code: 'declared_rule_match' }, { code: 'similar_titles_share', count: 3, of: 5 }];
    for (const [reason, input] of Object.entries(REASON_EXAMPLES)) {
      for (const count of [1, 2, 4]) {
        const contents = structuredClone(input.contents);
        contents.result.candidates.forEach(candidate => { candidate.supports = facts; });
        const block = build({ ...input, contents, count });
        for (const text of readTexts(block)) {
          expect(text).not.toMatch(/_|\bstage\b|\bphase\b|\bgate\b|undefined|\bnull\b|NaN|\[object/i);
          for (const id of [...Object.values(CLASSIFICATION_ROUTE_SAFETY_GATE_IDS), ...Object.values(WEAK_MATCH_REASON_IDS), reason]) {
            if (id.includes('_')) expect(text).not.toContain(id);
          }
          for (const [, id] of text.matchAll(/Invented library (\d+)/g)) expect([1, 2, 3, 4, 9]).toContain(Number(id));
        }
        // Libraries that are gone have no name, and none is made up for them.
        const nameless = build({ ...input, contents, count, names: new Map(), contract: { candidate_destinations: [] } });
        for (const text of readTexts(nameless)) expect(text).not.toMatch(/Invented library|undefined|null|NaN/);
      }
    }
  });

  test('says something true when a library has no name any more', () => {
    const nameless = { names: new Map(), contract: { candidate_destinations: [] } };
    expect(example('new_library', nameless).headline).toBe('One of your libraries has too few titles to judge by.');
    expect(example('not_separable', nameless).headline).toBe('Two of your libraries hold the same kind of titles.');
    expect(example('hard_limit_unreadable', nameless)).toMatchObject({ headline: "Classifarr couldn't check a limit of one of your libraries for Invented title.",
      detail: 'It has a limit that this title gives no value for, so it was left out. Choose it if it is right.' });
  });

  test('names every library that was left out for an unreadable limit, and shortens a long list', () => {
    const skipped = count => build({ hold: 'hard_limit_unreadable', names: namesOf(50), contents: { status: 'pending', result: null,
      request: { excluded: Array.from({ length: count }, (_, index) => ({ libraryId: index + 1, reason: 'hard_limit_unknown' })) } } });
    expect(skipped(2)).toMatchObject({ headline: "Classifarr couldn't check a limit of Invented library 1 and Invented library 2 for Invented title.",
      detail: 'They each have a limit that this title gives no value for, so they were left out. Choose one of them if it is right.' });
    expect(skipped(50).headline).toBe(
      "Classifarr couldn't check a limit of Invented library 1, Invented library 2, Invented library 3, and 47 more for Invented title.");
  });

  test('keeps to what is known about each failure', () => {
    const detail = (failed, similarTitles) => build({ contents: contentsRecord({ failed, similarTitles }) }).detail;
    expect(detail(['rating', 'similar_titles'], { reason: 'model_unavailable' }))
      .toBe("The age rating lookup and the model that compares descriptions didn't answer, so the comparison is incomplete.");
    expect(detail(['similar_titles'], { reason: 'index_incomplete' }))
      .toBe('The descriptions in your libraries are still being prepared, so the comparison is incomplete.');
    expect(detail(['library_profiles'])).toBe('Your libraries hold too much for Classifarr to compare, so the comparison is incomplete.');
    expect(build({ hold: 'provider_recovery_required' })).toMatchObject({ reason: 'source_failed', failed: ['AI provider'], try_again_first: true,
      detail: "The AI provider didn't answer, so the comparison is incomplete." });
    expect(build({ contents: contentsRecord({ failed: ['a later source'] }) })).toMatchObject({ reason: 'source_failed', failed: [],
      detail: 'One source did not answer, so the comparison is incomplete.' });
  });

  test('says what is known about a rule that does not match and about a library that was hardly tested', () => {
    expect(build({ contents: contentsRecord({ declared: ['conflict'] }) }).detail)
      .toBe('Your rule for Invented library 1 does not match this title, but what Invented library 1 holds is close to it.');
    expect(build({ contents: contentsRecord(), learned: learnedAbout(2, { tested: new Map([[1, 12]]) }) }).detail)
      .toBe("Classifarr's last test of itself included only 12 titles from it; it needs 30.");
    expect(build({ contents: contentsRecord(), learned: learnedAbout(2, { verifiedLevels: new Map(), unreliable: new Set([1]) }) }).detail)
      .toBe('It has not been reliable enough for this library in its own test.');
  });

  test.each(["$& $1 $' $$", '**bold** _x_ `code` <@123> @everyone', '<img src=x onerror=alert(1)>', "'; DROP TABLE libraries; --",
    'constructor', '__proto__', '映画 🎬 ٱلْأَفْلَام', 'iMovies', 'x'.repeat(255), 'null'])('takes the library name %s as it is', (name) => {
    const names = new Map([[1, name], [2, `${name} 2`]]);
    expect(example('new_library', { names }).headline).toBe(`${name} has too few titles to judge by.`);
    expect(example('not_separable', { names }).headline).toBe(`${name} and ${name} 2 hold the same kind of titles.`);
    expect(example('library_paused', { names }).headline).toBe(`Automatic placement into ${name} is paused, so Classifarr is asking.`);
    expect(example('hard_limit_unreadable', { names: new Map([[9, name]]), contract: { title: name } }).headline).toBe(`Classifarr couldn't check a limit of ${name} for ${name}.`);
    expect(example('close_candidates', { names }).candidates.map(candidate => candidate.library_name)).toEqual([name, `${name} 2`]);
  });

  test('does without a title', () => {
    expect(example('close_candidates', { contract: { title: null } }).headline).toBe('Two libraries fit this title about equally.');
  });
});

describe('the facts', () => {
  const text = fact => describeFacts([fact], 9)[0]?.text;
  const typical = { code: 'value_typical', insideShare: 0.42, elsewhereShare: 0.031 };

  test.each([
    [{ code: 'similar_titles_share', count: 4, of: 5 }, '4 of the 5 most similar titles you own are here.'],
    [{ code: 'similar_titles_share', count: 1, of: 5 }, '1 of the 5 most similar titles you own is here.'],
    [{ code: 'similar_titles_share', count: 0, of: 5 }, 'None of the 5 most similar titles you own are here.'],
    [{ ...typical, field: 'genres', value: 27 }, 'Genre Horror: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'genres', value: 987654 }, 'Genre 987654: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'studio', value: 'invented studio' }, 'Studio invented studio: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, code: 'value_atypical', field: 'rating', value: 'DE/16', insideShare: 0.001, elsewhereShare: 1 },
      'Age rating DE/16: less common here (under 1 %) than elsewhere (100 %).'],
    [{ ...typical, field: 'keywords', value: '$& topic' }, 'Keyword $& topic: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'language', value: 'ko' }, 'Language Korean: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'language', value: 'not a language' }, 'Language not a language: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'decade', value: '1990', elsewhereShare: 0 }, 'Decade 1990s: more common here (42 %) than elsewhere (0 %).'],
    [{ ...typical, field: 'category', value: 'adultAnimation' }, 'Category adult animation: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'category', value: 'realityTV' }, 'Category reality TV: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'category', value: 'kdrama' }, 'Category Korean drama: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'category', value: 'standup' }, 'Category stand-up: more common here (42 %) than elsewhere (3 %).'],
    [{ ...typical, field: 'category', value: 'constructor' }, 'Category constructor: more common here (42 %) than elsewhere (3 %).'],
    [{ code: 'declared_rule_match' }, 'Your rule for this library matches.'],
    [{ code: 'declared_rule_conflict' }, 'Your rule for this library does not match.'],
    [{ code: 'library_size', count: 12, of: 30 }, 'Only 12 titles so far; Classifarr needs 30 to judge by.'],
    [{ code: 'library_size', count: 1, of: 30 }, 'Only 1 title so far; Classifarr needs 30 to judge by.'],
  ])('%j', (fact, expected) => { expect(text(fact)).toBe(expected); });

  test('leaves out what it cannot put into words', () => {
    for (const fact of [{ code: 'similar_title_closeness', similarity: 0.9 }, { code: 'constructor' }, {}, { code: 'value_typical' },
      { ...typical, field: 'mood', value: 'grim' }, { ...typical, field: 'genres' }, { ...typical, field: 'genres', value: 27, elsewhereShare: 0.423 }, { ...typical, field: 'genres', value: 27, insideShare: null },
      { code: 'similar_titles_share' }, { code: 'library_size', count: '3' }]) expect(describeFacts([fact], 9)).toEqual([]);
    expect(nameSources(['similar_titles', 'neighborMax', 'constructor', 'rating'])).toEqual(['similar titles', 'age rating']);
  });

  test('come per library, the strongest first, at most three for and two against', () => {
    const facts = [{ code: 'similar_title_closeness', similarity: 1 }, ...[27, 18, 35, 80].map(value => ({ ...typical, field: 'genres', value }))];
    const { candidates } = build({ contents: contentsRecord({ supports: [facts], against: [[], facts] }) });
    expect(candidates[0].supports.map(({ text: line }) => line.split(':')[0])).toEqual(['Genre Horror', 'Genre Drama', 'Genre Comedy']);
    expect(candidates[0].against).toEqual([]);
    expect(candidates[1].against).toHaveLength(2);
    expect(candidates[1].against[0]).toEqual({ code: 'value_typical', text: 'Genre Horror: more common here (42 %) than elsewhere (3 %).' });
  });
});

describe('the libraries of the question', () => {
  test('keep their order, with their share or the reason that they have none', () => {
    const contract = contractFor(6);
    contract.candidate_destinations.reverse();
    const contents = contentsRecord({ shares: [52.19, 41.99, 5.8, 0.01, 0.01],
      excluded: [{ libraryId: 6, reason: 'avoid_rule' }, { libraryId: 5, reason: 'made_up' }] });
    const block = buildPlacementQuestionReason({ classification: {}, answerContract: contract, contents, libraryNames: namesOf(6) });
    expect(block.candidates.map(({ library_id: id, share, not_compared: reason }) => [id, share, reason])).toEqual(
      [[6, null, 'avoid_rule'], [5, 0, null], [4, 0, null], [3, 5.8, null], [2, 41.9, null], [1, 52.1, null]]);
    expect(block.candidates.map(({ library_name: name }) => name)).toEqual([6, 5, 4, 3, 2, 1].map(nameOf));
  });

  test('have the name of now, or the one of the question', () => {
    expect(build({ names: new Map([[1, 'Renamed']]) }).candidates.map(({ library_name: name }) => name)).toEqual(['Renamed', nameOf(2)]);
  });

  test('get their number in a sentence when two have the same name, and only then', () => {
    const names = new Map([[1, 'Invented shelf'], [2, 'Invented shelf'], [3, 'Invented attic']]);
    const block = example('not_separable', { names });
    expect(block.headline).toBe('Invented shelf (#1) and Invented shelf (#2) hold the same kind of titles.');
    expect(block.candidates.map(({ library_name: name }) => name)).toEqual(['Invented shelf', 'Invented shelf']);
    expect(build({ hold: 'library_paused', count: 3, names, contract: { leading: 3 } }).headline).toContain('into Invented attic is paused');
    expect(build({ contents: contentsRecord({ shares: [52, 41, 7] }), names, contract: { leading: 2 } }).disagreement)
      .toContain('Current scoring suggests Invented shelf (#2). Scoring from library contents suggests Invented shelf (#1)');
  });

  test('have no share when nothing says where the title belongs', () => {
    expect(example('too_little_evidence').candidates).toEqual([1, 2].map(id => ({ library_id: id, library_name: nameOf(id), share: null,
      not_compared: null, supports: [], against: [] })));
  });
});

describe('beside the reason', () => {
  test('says what separates the first two, unless they hold the same', () => {
    expect(example('close_candidates').separating).toBe('What separates them: similar titles, genre.');
    expect(example('not_separable').separating).toBeNull();
    expect(example('too_little_evidence').separating).toBeNull();
    expect(build().separating).toBeNull();
  });

  test('says when the two scorings lead with different libraries', () => {
    const contents = contentsRecord({ shares: [52, 41, 7] });
    expect(build({ contents }).disagreement).toBeNull();
    expect(build({ contents, contract: { leading: 2 } }).disagreement).toBe('The two scorings disagree. Current scoring suggests Invented library 2. '
      + 'Scoring from library contents suggests Invented library 1 (52 of 100; Invented library 2 41).');
    expect(build({ contents, contract: { leading: null, reasonId: 'policy_tie' } }).disagreement).toBeNull();
    const moved = contentsRecord({ shares: [60, 30, 10] });
    moved.result.ranking[0].libraryId = moved.result.candidates[0].libraryId = 7;
    expect(build({ contents: moved }).disagreement).toBe('The two scorings disagree. Current scoring suggests Invented library 1. '
      + 'Scoring from library contents suggests Invented library 7 (60 of 100). Choose it with Another library.');
    expect(build({ contents: moved, names: namesOf(2) }).disagreement).toBeNull();
  });

  test('lists what is missing without calling it a failure', () => {
    const contents = contentsRecord({ missing: ['category', 'keywords'], unusable: ['similar_titles'] });
    expect(build({ contents, learned: learnedAbout(2) })).toMatchObject({ reason: 'automatic_placement_off', missing: ['keywords', 'similar titles'], failed: [] });
  });

  test('tells a score that is expected from one that never comes', () => {
    const state = contents => build({ contents }).score_state;
    expect(state({ status: 'pending', result: null, request: { excluded: [] } })).toBe('waiting');
    for (const contents of [null, { status: 'failed', result: null }, { status: 'not_applicable', result: null },
      { ...contentsRecord(), scoreVersion: 'another' }]) expect(state(contents)).toBe('none');
    expect(build()).toMatchObject({ source: 'current_scoring', reason: 'not_strong_enough', detail: null });
  });

  test('a question that cannot be answered has no reason', () => {
    expect(buildPlacementQuestionReason({ classification: {}, answerContract: null })).toBeNull();
    expect(build({ contract: { freshness: { status: 'stale' } } })).toBeNull();
  });
});

describe('what held the title', () => {
  const ids = CLASSIFICATION_ROUTE_SAFETY_GATE_IDS;
  const safety = (...gates) => ({ version: CLASSIFICATION_ROUTE_SAFETY_VERSION, primary_gate: null,
    blocking_gates: gates.map(id => ({ id, label: 'Invented', message: 'Invented' })) });
  const reason = (details, method) => build({ classification: { method, metadata: { classification_details: details } } }).reason;

  test('is read from the routing value, or from the saved safety check when that names nothing else', () => {
    expect(reason({ routing: 'confirmation_required' })).toBe('confirmation_required');
    expect(reason({ routing: 'library_paused' })).toBe('library_paused');
    expect(reason({ routing: 'not_final', route_safety: safety(ids.ADMINISTRATIVE_CONFIRMATION_REQUIRED) })).toBe('confirmation_required');
    expect(reason({ route_safety: safety(ids.POLICY_CONFIRMATION_REQUIRED, ids.ADMINISTRATIVE_CONFIRMATION_REQUIRED) })).toBe('not_strong_enough');
    expect(reason({ route_safety: safety(ids.PROVIDER_RECOVERY_REVIEW_REQUIRED, ids.CLARIFICATION_REQUESTED) })).toBe('source_failed');
  });

  test('is "ask before every placement" only when nothing else held the title', () => {
    const routing = 'confirmation_required', only = ids.ADMINISTRATIVE_CONFIRMATION_REQUIRED;
    expect(reason({ routing, route_safety: safety(only) }, 'policy_auto')).toBe('confirmation_required');
    for (const other of Object.values(ids).filter(id => id !== only)) {
      expect(reason({ routing, route_safety: safety(other, only) }, 'policy_auto')).not.toBe('confirmation_required');
      expect(reason({ routing, route_safety: safety(other) }, 'policy_auto')).not.toBe('confirmation_required');
    }
    for (const method of ALREADY_PLACED_METHODS) expect(reason({ routing }, method)).toBe('not_strong_enough');
    expect(reason({ routing }, 'policy_auto')).toBe('confirmation_required');
  });

  test.each([undefined, null, 'text', '{"classification_details":{"routing":"library_paused"}}', [], {}, { classification_details: null },
    { classification_details: 'text' }, { classification_details: { routing: {}, route_safety: 'text' } }])('older metadata %j is no error', (metadata) => {
    const { reason: found } = build({ classification: { metadata } });
    expect(found).toBe(typeof metadata === 'string' && metadata.startsWith('{') ? 'library_paused' : 'not_strong_enough');
  });

  test('a chosen library that could not be confirmed is known by its fixed text', () => {
    for (const pendingReason of Object.values(SELECTED_LIBRARY_PENDING_REASONS)) {
      expect(build({ classification: { pending_reason: pendingReason } })).toMatchObject({ reason: 'destination_unavailable', try_again_first: true });
    }
  });
});

describe('a title whose library was chosen before it was held', () => {
  const chosen = (routing, libraryId, change = {}) => ({ metadata: { classification_details: { routing, destination_decision: {
    version: 'classification.destination_decision.v1', mediaType: 'movie', tmdbId: 7, method: 'policy_auto',
    status: libraryId === null ? 'awaiting_decision' : 'completed', libraryId, ...change } } } });
  const headline = (classification, change = {}) => build({ classification, count: 4, contract: { leading: null }, ...change }).headline;
  const paused = name => `Automatic placement into ${name} is paused, so Classifarr is asking.`;

  test('is told which library is paused, although the question offers several and recommends none', () => {
    for (const libraryId of [1, 3]) expect(headline(chosen('library_paused', libraryId))).toBe(paused(nameOf(libraryId)));
    expect(headline(chosen('library_paused', 3), { contents: contentsRecord({ shares: [60, 40] }) })).toBe(paused(nameOf(3)));
    // Not offered, but a library that exists.
    expect(headline(chosen('library_paused', 8))).toBe(paused(nameOf(8)));
    // What was chosen counts, not what the question leads with.
    expect(headline(chosen('library_paused', 3), { contract: { leading: 1 } })).toBe(paused(nameOf(3)));
  });

  test('never reads the name of another library', () => {
    expect(headline(chosen('library_paused', 77), { contract: { leading: 1 } })).toBe(paused('one of your libraries'));
    expect(headline(chosen('library_paused', null))).toBe(paused('one of your libraries'));
    expect(headline(chosen('library_paused', null), { contract: { leading: 2 } })).toBe(paused(nameOf(2)));
    for (const change of [{ version: 'another' }, { libraryId: '3' }, { libraryId: -3 }, { extra: 1 }]) {
      expect(headline(chosen('library_paused', 3, change))).toBe(paused('one of your libraries'));
    }
  });

  test('is told that the pause could not be checked, whatever the scores say', () => {
    const unknown = (contents, leading = null) => build({ classification: chosen('placement_pause_unknown', 3), count: 4, contents,
      learned: learnedAbout(4), contract: { leading } });
    const expected = { reason: 'source_failed', headline: "Classifarr couldn't finish checking Invented title.", failed: [], try_again_first: true,
      detail: "It couldn't tell whether automatic placement into Invented library 3 is paused." };
    for (const leading of [null, 1]) expect(unknown(null, leading)).toMatchObject(expected);
    for (const contents of [contentsRecord(), contentsRecord({ shares: [60, 20] }), contentsRecord({ shares: [60, 40] }), contentsRecord({ items: [12] }),
      contentsRecord({ declared: [null, 'match'] }), contentsRecord({ status: 'too_little_evidence' })]) {
      expect(unknown(contents)).toMatchObject(expected);
    }
    // The comparison is shown beside it all the same.
    expect(unknown(contentsRecord({ shares: [60, 40] })).candidates.map(({ share }) => share)).toEqual([60, 40, null, null]);
    expect(unknown(contentsRecord({ failed: ['rating'] })).detail).toBe("The age rating lookup didn't answer, so the comparison is incomplete.");
    expect(unknown(REASON_EXAMPLES.hard_limit_unreadable.contents).reason).toBe('hard_limit_unreadable');
  });

  test('is told where to look when the threshold for automatic placement could not be read', () => {
    expect(build({ classification: chosen('automatic_threshold_unknown', 3) })).toMatchObject({ reason: 'source_failed', failed: [], try_again_first: true,
      headline: "Classifarr couldn't finish checking Invented title.",
      detail: "It couldn't read the threshold for automatic placement. Check it in Settings → Classification → Confidence." });
  });
});

describe('reading the reasons for a list', () => {
  const item = (id, change) => ({ id, media_type: 'movie', policy_question_answer: contractFor(2), ...change });
  const stored = id => ({ classification_id: String(id), status: 'scored', reason_code: null, score_version: 'library_contents_score_v1',
    ...(({ request, result }) => ({ request, result }))(contentsRecord({ shares: [60, 40] })) });
  const open = ({ fails = [], rows = [] } = {}) => {
    const answer = (name, value) => { if (fails.includes(name)) throw new Error('PRIVATE'); return value; };
    return {
      query: jest.fn(async (sql, [ids] = []) => (sql.includes('FROM libraries') ? answer('names', { rows: [{ id: 1, name: 'Renamed' }] })
        : answer('contents', { rows: rows.filter(row => ids.includes(row.classification_id)) }))),
      withTransaction: jest.fn(async () => answer('selfCheck', { mediaTypes: [] })),
    };
  };

  test('reads nothing when no question can be answered', async () => {
    const database = open();
    expect(await readPlacementQuestionReasons(database, [item(1, { policy_question_answer: null }), item(2, { policy_question_answer: contractFor(1, { freshness: { status: 'stale' } }) })]))
      .toEqual([null, null]);
    expect(await readPlacementQuestionReasons(database, [])).toEqual([]);
    expect(database.query).not.toHaveBeenCalled();
  });

  test('keeps the order of the list and reads any number of questions in parts', async () => {
    const items = Array.from({ length: 450 }, (_, index) => item(index + 1, index % 9 === 0 ? { policy_question_answer: null } : {}));
    items[449].id = '9007199254740993';
    const database = open({ rows: [stored(2), stored('9007199254740993')] });
    const reasons = await readPlacementQuestionReasons(database, items);
    expect(reasons).toHaveLength(450);
    reasons.forEach((reason, index) => { expect(reason === null).toBe(index % 9 === 0); });
    expect([reasons[1], reasons[449], reasons[2]].map(({ source, reason }) => [source, reason])).toEqual([
      ['library_contents', 'close_candidates'], ['library_contents', 'close_candidates'], ['current_scoring', 'not_strong_enough']]);
    const pages = database.query.mock.calls.filter(([sql]) => sql.includes('classification_contents_scores')).map(([, [ids]]) => ids.length);
    expect(pages).toEqual([200, 200]);
  });

  test('says less when something cannot be read, and never fails', async () => {
    const reasonIds = { contents: 'question_contents_read_failed', names: 'question_library_names_read_failed', selfCheck: 'question_self_check_read_failed' };
    for (const [failing, reasonId] of Object.entries(reasonIds)) {
      const logger = { warn: jest.fn() };
      const [reason] = await readPlacementQuestionReasons(open({ fails: [failing], rows: [stored(1)] }), [item(1)], { logger });
      expect(reason.reason).toBe(failing === 'contents' ? 'not_strong_enough' : 'close_candidates');
      expect(reason.candidates[0].library_name).toBe(failing === 'names' ? nameOf(1) : 'Renamed');
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0][1]).toEqual({ reasonId });
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('PRIVATE');
    }
    const [reason] = await readPlacementQuestionReasons({}, [item(1)]);
    expect(reason.reason).toBe('not_strong_enough');
  });

  test('one question that cannot be explained does not take the others with it', async () => {
    const logger = { warn: jest.fn() };
    const broken = item(1, { policy_question_answer: { freshness: { status: 'current' } } });
    const [first, second] = await readPlacementQuestionReasons(open(), [broken, item(2)], { logger });
    expect(first).toBeNull();
    expect(second.reason).toBe('not_strong_enough');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { buildContentsDecisionRecord, readContentsDecisionRecord } from '../../services/contentsDecisionRecord.mjs';
import { savedDecision } from '../fixtures/placementQuestion.mjs';

const read = change => readContentsDecisionRecord({ contents_decision: savedDecision(change) });
const { version: _version, ...expected } = savedDecision();

test('what was saved is read again', () => {
  expect(read()).toEqual(expected);
  const decided = { action: 'place_from_contents', basis: 'contents_strong', libraryId: 3, otherLibraryId: null, method: 'library_contents', confidence: 96,
    reason: 'contents_strong_match', detail: null };
  const saved = buildContentsDecisionRecord(decided, { policy: { libraryId: 2, score: 55 }, contents: { status: 'strong', libraryId: 3, score: 96.4, unavailable: null },
    neededShare: 90 });
  expect(readContentsDecisionRecord(JSON.parse(JSON.stringify({ contents_decision: saved })))).toEqual({ action: 'place_from_contents', basis: 'contents_strong',
    reason: null, detail: null, libraryId: 3, otherLibraryId: null, policyLibraryId: 2, policyScore: 55, contents: 'strong', unavailable: null,
    contentsLibraryId: 3, share: 96.4, neededShare: 90 });
});

test('a placement by a rule for two libraries is saved with the share that both hold together', () => {
  const decided = { action: 'place_from_contents', basis: 'tie_rule', libraryId: 2, otherLibraryId: null, confidence: 95, reason: 'library_tie_rule', detail: null };
  const found = { policy: { libraryId: 1, score: 88 }, contents: { status: 'weak', libraryId: 1, score: 55, unavailable: null }, neededShare: 85 };
  expect(buildContentsDecisionRecord(decided, found)).toMatchObject({ libraryId: 2, contentsLibraryId: 1, share: 95, neededShare: 85 });
  // A question names what the first library holds alone.
  expect(buildContentsDecisionRecord({ ...decided, action: 'ask', confidence: null }, found)).toMatchObject({ share: 55 });
});

test('without a comparison there are no figures of one', () => {
  const decided = { action: 'ask', basis: 'contents_unavailable', libraryId: 2, otherLibraryId: null, reason: 'source_failed', detail: 'contents_not_checked' };
  const policy = { libraryId: 2, score: null };
  for (const [contents, status, unavailable] of [[null, 'not_run', null], [{ status: 'unavailable', unavailable: 'deadline', libraryId: null, score: 0 }, 'unavailable', 'deadline']]) {
    expect(buildContentsDecisionRecord(decided, { policy, contents, neededShare: 90 })).toMatchObject({ contents: status, unavailable, contentsLibraryId: null,
      share: null, neededShare: null, policyScore: null });
  }
});

test.each([undefined, null, {}, { contents_decision: null }, { contents_decision: 'ask' }, { contents_decision: savedDecision({ version: 2 }) },
  { contents_decision: savedDecision({ action: 'constructor' }) }, { contents_decision: savedDecision({ basis: undefined }) },
  { contents_decision: savedDecision({ contents: 'later' }) }])('nothing is read from %j', (details) => {
  expect(readContentsDecisionRecord(details)).toBeNull();
});

test('a value that this version does not know is left out', () => {
  expect(read({ reason: 'a_later_reason', detail: '<b>', unavailable: 7, libraryId: '1; DROP TABLE libraries', otherLibraryId: -4, policyScore: 101, share: '96', neededShare: NaN }))
    .toEqual({ ...expected, reason: null, detail: null, unavailable: null, libraryId: null, otherLibraryId: null, policyScore: null, share: null, neededShare: null });
});

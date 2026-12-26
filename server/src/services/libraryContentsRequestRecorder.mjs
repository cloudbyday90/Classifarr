/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isDeepStrictEqual } from 'node:util';
import { buildClassificationCandidateCapture } from './classificationCandidateCapture.mjs';
import { NO_CANDIDATES_REASON_IDS, readContentsCandidates } from './libraryContentsCandidates.mjs';
import { readFailedLookups } from './libraryContentsRequestScoring.mjs';
import { CONTENTS_SCORE_STATUS_IDS, insertContentsScoreRequest, saveContentsScore } from './libraryContentsScoreRepository.mjs';

const NO_ELIGIBLE_LIBRARY = 'no_eligible_library';
const finite = value => (Number.isFinite(value) ? value : null);

/** The decision that was really made: what was saved, and which library led current scoring with how much. */
function describeDecision(result, status) {
  const { library_id: leaderLibraryId } = buildClassificationCandidateCapture(result);
  const ranked = [result.policyResult?.ranked, result.signalContext?.ranked].find(list => list?.length > 0)?.[0];
  const libraryId = result.library?.id ?? result.library?.library_id ?? null;
  const confidence = finite(result.confidence);
  return { status, method: result.method ?? null, libraryId, confidence, leaderLibraryId,
    leaderScore: finite(ranked?.library_id === leaderLibraryId ? ranked?.score : null) ??
      (leaderLibraryId !== null && libraryId === leaderLibraryId ? confidence : null) };
}

/** What has to be known from the moment of the decision. The title's own data is in History already. */
function describeRequest({ status, metadata, result }) {
  const found = readContentsCandidates(result, metadata);
  const request = { candidates: found.candidates ?? [], excluded: found.excluded ?? [],
    failed: readFailedLookups(metadata), decision: describeDecision(result, status) };
  const { PENDING, NOT_APPLICABLE, FAILED } = CONTENTS_SCORE_STATUS_IDS;
  if (found.unknown) {
    return { status: found.unknown === NO_CANDIDATES_REASON_IDS.KNOWN_TITLE ? NOT_APPLICABLE : FAILED, reasonCode: found.unknown, request };
  }
  return request.candidates.length > 0 ? { status: PENDING, request }
    : { status: NOT_APPLICABLE, reasonCode: NO_ELIGIBLE_LIBRARY, request };
}

/** The score that the decision itself used. One for other libraries than the saved ones is not this request's score. */
function findScore(contents, { status, request: { candidates, excluded } }) {
  if (status !== CONTENTS_SCORE_STATUS_IDS.PENDING || !contents?.result) return null;
  if (!isDeepStrictEqual([contents.candidates, contents.excluded], [candidates, excluded])) return null;
  return { inventoryRevision: contents.inventoryRevision, result: contents.result };
}

/** Nobody sees the row before its score is in it, so the score is never worked out a second time. */
const insertScored = (database, classificationId, row, score) => database.withTransaction(async (client) => {
  await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '1s'");
  await insertContentsScoreRequest(client, { classificationId, ...row });
  await saveContentsScore(client, { classificationId, ...score });
});

/**
 * Notes a classified request, right after its decision was saved, so that it can be scored later. The caller does not
 * wait for it, and nothing that goes wrong here reaches the caller. `contents` is the answer of decideFromContents for
 * the request: a score in it is saved at once. Without one the request is scored later.
 */
export function createContentsRequestRecorder({ database, onPending, logger }) {
  const failed = error => logger.warn('A request was not noted for scoring from library contents; its classification is not affected',
    { error: error.message });
  return {
    record({ classificationId, status, metadata, result, contents = null }) {
      try {
        // A library item that is being checked is not a request.
        if (metadata.source_library_id) return;
        const row = describeRequest({ status, metadata, result }), score = findScore(contents, row);
        const noted = score ? insertScored(database, classificationId, row, score)
          : insertContentsScoreRequest(database, { classificationId, ...row })
            .then(() => row.status === CONTENTS_SCORE_STATUS_IDS.PENDING && onPending());
        noted.catch(failed);
      } catch (error) { failed(error); }
    },
  };
}

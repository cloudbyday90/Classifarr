/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { INVENTORY_DESCRIPTION_PROJECTION_VERSION } from './inventoryDescriptionProjection.mjs';
import { inventoryDescriptionQueryExcludedHashes } from './inventoryDescriptionQueryExclusions.mjs';
import { inventorySourceDescriptionKey } from './inventorySourceDescriptionIdentity.mjs';
import { collectInventoryCandidateMetadata } from './inventoryMetadataCandidates.mjs';
import { projectClassificationCandidateMetadata } from './inventoryMetadataProjection.mjs';
import { INVENTORY_LEARNED_PROFILE_VERSION, INVENTORY_PROFILE_LIBRARY_LIMIT, INVENTORY_PROFILE_TITLE_LIMIT,
  learnInventoryProfileSteps, scoreInventoryProfile } from './inventoryLearnedProfiles.mjs';
import { estimateInventoryProfileWeight } from './liveInventoryModelCache.mjs';
import { collectInventoryCompanyMetadata, projectCompanyTerms } from './inventoryCompanyMetadata.mjs';
import { INVENTORY_COMPANY_PROFILE_VERSION, learnInventoryCompanyProfileSteps, scoreInventoryCompanyProfile } from './inventoryCompanyProfiles.mjs';
import { createEvidenceBudgetError, INVENTORY_PROFILE_SIZE_BUDGET, isEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { finishInTurns } from '../utils/pausingWork.mjs';

const ROWS_PER_TURN = 2000;

/** Normalize live metadata through the same bounded projection as training. */
export function projectLiveInventoryQueryMetadata(metadata = {}) {
  const companies = projectCompanyTerms(metadata?.production_companies);
  return { ...projectClassificationCandidateMetadata(metadata),
    ...(companies?.length ? { productionCompanies: companies } : {}) };
}

/** Everything that a fit depends on, with a key of its exact content. */
function* prepareTraining({ rows, corpus, request }) {
  const documents = corpus.documents.filter(doc => doc.type === request.mediaType);
  const libraryIds = new Set(request.libraryIds);
  const held = inventoryDescriptionQueryExcludedHashes(rows, request);
  for (const doc of documents) {
    for (const id of doc.libraryIds) libraryIds.add(id);
  }
  const libraries = [...libraryIds].sort((a, b) => a - b).map(id => ({ id, media_type: request.mediaType }));
  const training = documents.filter(doc => doc.key !== request.key && !held.has(doc.hash));
  // All titles count, also held out ones. Otherwise the answer at the limit would change with the requested title.
  if (documents.length > INVENTORY_PROFILE_TITLE_LIMIT || libraries.length > INVENTORY_PROFILE_LIBRARY_LIMIT) {
    throw createEvidenceBudgetError(INVENTORY_PROFILE_SIZE_BUDGET);
  }
  const scoped = rows.filter(row => row.media_type === request.mediaType), metadata = new Map(), companyMetadata = new Map();
  for (let start = 0; start < scoped.length; start += ROWS_PER_TURN) {
    const part = scoped.slice(start, start + ROWS_PER_TURN);
    collectInventoryCandidateMetadata(part, inventorySourceDescriptionKey, metadata);
    collectInventoryCompanyMetadata(part, companyMetadata);
    yield;
  }
  const digest = createHash('sha256').update(JSON.stringify([
    INVENTORY_LEARNED_PROFILE_VERSION, INVENTORY_COMPANY_PROFILE_VERSION, INVENTORY_DESCRIPTION_PROJECTION_VERSION,
    request.key, request.hash, request.queryMetadata, libraries, [...held].sort(),
  ]));
  const fitDigest = createHash('sha256').update(JSON.stringify([
    INVENTORY_LEARNED_PROFILE_VERSION, INVENTORY_COMPANY_PROFILE_VERSION, INVENTORY_DESCRIPTION_PROJECTION_VERSION, libraries,
  ]));
  let handled = 0;
  for (const doc of [...training].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) {
    if (++handled % ROWS_PER_TURN === 0) yield;
    const value = JSON.stringify([doc.key, doc.hash, [...doc.libraryIds].sort((a, b) => a - b), metadata.get(doc.key), companyMetadata.get(doc.key)]);
    digest.update(value); fitDigest.update(value);
  }
  return { training, metadata, companyMetadata, libraries, snapshotId: digest.digest('hex'), fitKey: fitDigest.digest('hex') };
}

function* learnModel({ training, metadata, companyMetadata, libraries }) {
  const model = yield* learnInventoryProfileSteps(training, metadata, libraries);
  try { model.companyModel = yield* learnInventoryCompanyProfileSteps(training, companyMetadata, libraries); }
  catch { /* An optional company feature budget must not disable the established model. */ }
  return model;
}

async function readModel(input, modelCache) {
  const { fitKey } = input;
  let model = modelCache?.get(fitKey);
  if (!model) {
    try {
      // Without the signal of the request: a model that is nearly finished also serves the next one.
      model = await finishInTurns(learnModel(input));
      if (model.summary.trainingDescriptions > 0 || model.companyModel?.summary.trainingDescriptions > 0) {
        modelCache?.set(fitKey, model, estimateInventoryProfileWeight(model));
      }
    } catch (error) {
      if (!isEvidenceBudgetError(error)) throw error;
      model = { tooLarge: error.message };
      modelCache?.set(fitKey, model, 1); // The same titles would be too many again.
    }
  }
  if (model.tooLarge) throw createEvidenceBudgetError(model.tooLarge);
  return model;
}

// One fit at a time. Several at once would need their memory at the same time, and one that needs the model of the
// fit before it finds it finished in the cache.
let lastFit = Promise.resolve();
function inTurn(work) {
  const fit = lastFit.then(work);
  lastFit = fit.then(() => {}, () => {});
  return fit;
}

/** Reuse fitting only after hashing this fresh snapshot's exact held-out training inputs. */
export async function buildLiveInventoryLearnedProfiles({ rows, corpus, request, modelCache, signal = null }) {
  const { model, snapshotId } = await inTurn(async () => {
    signal?.throwIfAborted();
    const input = await finishInTurns(prepareTraining({ rows, corpus, request }), signal);
    return { model: await readModel(input, modelCache), snapshotId: input.snapshotId };
  });
  signal?.throwIfAborted();
  return new Map(request.libraryIds.map(libraryId => {
    const relativeFit = Number(scoreInventoryProfile(model, libraryId, request.queryMetadata).toFixed(4));
    const companyFit = scoreInventoryCompanyProfile(model.companyModel, libraryId, request.queryMetadata);
    return [libraryId, { version: INVENTORY_LEARNED_PROFILE_VERSION, snapshotId,
      statusId: relativeFit === 0 ? 'neutral' : 'available', relativeFit,
      // Diagnostic-only channel. The routing/prompt evidence projector deliberately omits it.
      ...(companyFit === null ? {} : { companyProfile: { version: INVENTORY_COMPANY_PROFILE_VERSION,
        relativeFit: Number(companyFit.toFixed(4)), trainingDescriptions: model.companyModel.summary.trainingDescriptions } }),
      trainingDescriptions: model.summary.trainingDescriptions }];
  }));
}

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { learnInventoryProfileSteps } from './inventoryLearnedProfiles.mjs';
import { finishAtOnce } from '../utils/pausingWork.mjs';
import { scoreInventoryProfileFields } from './inventoryProfileScoring.mjs';

export const INVENTORY_COMPANY_PROFILE_VERSION = 'production_company_set_v1';
const fields = ['productionCompanies'];

/** Separate model: unknown companies cannot erase genre/studio/rating observations. */
export function learnInventoryCompanyProfiles(...input) {
  return finishAtOnce(learnInventoryCompanyProfileSteps(...input));
}

export function learnInventoryCompanyProfileSteps(documents, metadata, libraries, heldHashes = new Set()) {
  return learnInventoryProfileSteps(documents, metadata, libraries, heldHashes,
    { fields, version: INVENTORY_COMPANY_PROFILE_VERSION });
}

/** Null is unavailable; this score is not a probability or routing permission. */
export function scoreInventoryCompanyProfile(model, libraryId, metadata) {
  return model ? scoreInventoryProfileFields(model, libraryId, metadata, fields).productionCompanies : null;
}

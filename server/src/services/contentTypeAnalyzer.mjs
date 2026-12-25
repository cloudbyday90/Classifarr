/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { detectContentCategories, keepStrongDetections } from './contentCategoryDetector.mjs';
import { readContentCategorySettings } from './contentCategorySettings.mjs';

const logger = createLogger('contentTypeAnalyzer');

/** A failure is its own status, so nobody can mistake it for "nothing found". */
function failure(error) {
  logger.error('Content category evaluation failed', { error: error.message });
  return { analyzed: false, status: 'error', error: error.message };
}

export function createContentTypeAnalyzer({
  readSettings = () => readContentCategorySettings(db),
  detect = detectContentCategories,
} = {}) {
  /**
   * Reads the settings once. The returned function evaluates any number of items without a query.
   * `force` evaluates even when categories are switched off for requests.
   */
  async function forBatch({ force = false } = {}) {
    let settings;
    try {
      settings = await readSettings();
    } catch (error) {
      const failed = failure(error);
      return () => failed;
    }
    if (!settings.enabled && !force) return () => ({ analyzed: false, status: 'disabled' });

    return (metadata) => {
      try {
        const found = detect(metadata);
        return { analyzed: true, ...(settings.include_supporting ? found : keepStrongDetections(found)) };
      } catch (error) {
        return failure(error);
      }
    };
  }

  return Object.freeze({
    forBatch,
    analyze: async (metadata, options) => (await forBatch(options))(metadata),
  });
}

export const contentTypeAnalyzer = createContentTypeAnalyzer();

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PRIVATE_STUDY_ROOT } from '../../scripts/privateStudyFileBoundary.mjs';

/**
 * Call once at the top of a test file. The returned function names a unique file
 * or directory under the repository's `.tmp`, the only place private study
 * commands may write, and each one is removed when its test ends, pass or fail.
 */
export function usePrivateStudyPaths() {
  const issued = [];
  afterEach(async () => {
    await Promise.all(issued.splice(0).map(path => rm(resolve(PRIVATE_STUDY_ROOT, path), { recursive: true, force: true, maxRetries: 5 })));
  });
  return (name, extension = '') => {
    const path = `.tmp/${name}-${randomUUID()}${extension}`;
    issued.push(path);
    return path;
  };
}

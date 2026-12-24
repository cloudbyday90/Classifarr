/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, expect, test } from '@jest/globals';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRIVATE_STUDY_ROOT, writePrivateStudyJsonFile } from '../../scripts/privateStudyFileBoundary.mjs';
import { usePrivateStudyPaths } from './privateStudyPaths.mjs';

const privatePath = usePrivateStudyPaths();
const written = [];
const present = () => written.map(path => existsSync(resolve(PRIVATE_STUDY_ROOT, path)));

test('issues unique paths that private study commands can write', async () => {
  const file = privatePath('private-path-test', '.json'), directory = privatePath('private-path-test');
  expect(file).toMatch(/^\.tmp\/private-path-test-[0-9a-f-]{36}\.json$/);
  expect(privatePath('private-path-test', '.json')).not.toBe(file);
  written.push(file, `${directory}/nested.json`, directory);
  await writePrivateStudyJsonFile(file, {}); await writePrivateStudyJsonFile(`${directory}/nested.json`, {});
  expect(present()).toEqual([true, true, true]);
});

afterAll(() => { expect(present()).toEqual([false, false, false]); });

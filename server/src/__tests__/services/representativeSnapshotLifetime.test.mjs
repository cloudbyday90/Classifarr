/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from '../helpers/nodeFixtureProcess.mjs';

test.each(['plain', 'callbacks', 'retained-control', 'study-consumers', 'warm-consumers'])('snapshot lifetime boundary: %s', async mode => {
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['--expose-gc',
    fileURLToPath(new URL('../helpers/representativeSnapshotLifetime.mjs', import.meta.url)), mode],
  { maxBuffer: 16384, env: { ...process.env, NODE_OPTIONS: '' } }));
  expect(result.stdout.trim()).toBe('representative_snapshot_lifetime_passed');
  expect(result.stderr).toBe('');
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

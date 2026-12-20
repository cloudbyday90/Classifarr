/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureExited, assertNodeFixtureSucceeded, runNodeFixture } from '../helpers/nodeFixtureProcess.mjs';

test('comparison releases read and fit inputs before subsequent phases, including cache hits', async () => {
  const { stdout } = assertNodeFixtureSucceeded(await runNodeFixture(['--expose-gc',
    fileURLToPath(new URL('../helpers/liveMultiScaleLifetimeProbe.mjs', import.meta.url))], {
    maxBuffer: 32768, env: { ...process.env, NODE_OPTIONS: '' },
  }));
  expect(stdout).toContain('comparison_phase_lifetimes_passed');
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

test('streaming verification releases completed vector batches before the next query', async () => {
  const { stdout } = assertNodeFixtureSucceeded(await runNodeFixture(['--expose-gc',
    fileURLToPath(new URL('../helpers/comparisonVerificationLifetimeProbe.mjs', import.meta.url))], {
    maxBuffer: 32768, env: { ...process.env, NODE_OPTIONS: '' },
  }));
  expect(stdout).toContain('comparison_verification_batches_released');
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

test('the full-map control demonstrates why verification batches remained reachable', async () => {
  const result = assertNodeFixtureExited(await runNodeFixture(['--expose-gc',
    fileURLToPath(new URL('../helpers/comparisonVerificationLifetimeProbe.mjs', import.meta.url)), '--full-map-control'], {
    maxBuffer: 32768, env: { ...process.env, NODE_OPTIONS: '' },
  }));
  expect(result.code).not.toBe(0);
  expect(result).toMatchObject({ stderr: expect.stringContaining('completed_batch_vectors_retained') });
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

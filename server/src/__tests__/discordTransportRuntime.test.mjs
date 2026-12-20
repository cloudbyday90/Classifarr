/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.mjs';

const cases = [
  ['discord.js', 'discordUndiciFixture.mjs', 6],
  ['@discordjs/rest', 'discordUndiciFixture.mjs', 6],
  ['Discord REST', 'discordRestFixture.mjs', 1],
  ['Bounded Discord REST', 'discordBoundedRestFixture.mjs', 13],
  ['Discord delivery correlation', 'discordDeliveryMarkerFixture.mjs', 1],
  ['Discord delivery verification', 'discordDeliveryVerificationFixture.mjs', 20],
  ['Discord delivery writer', 'discordDeliveryWriterFixture.mjs', 18],
  ['Discord shared admission', 'discordSharedAdmissionFixture.mjs', 13],
];

test.each(cases)('%s uses the actual transport with bounded loopback I/O', async (consumer, filename, count) => {
  const fixture = fileURLToPath(new URL(`./fixtures/${filename}`, import.meta.url));
  // Run the node:test module directly; the helper ends the whole process tree if the hang guard fires.
  const result = await runNodeFixture(['--max-old-space-size=128', '--test-reporter=tap', fixture], {
    maxBuffer: 256 * 1024,
    // No inherited bot credentials, proxies or NODE_OPTIONS; never login to Discord.
    env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', CLASSIFARR_DISCORD_TRANSPORT_FIXTURE: consumer },
  });
  try { assertNodeFixtureSucceeded(result); } catch (error) {
    throw new Error(`Discord transport fixture failed (${consumer}):\n${error.message}\nstdout:\n${result.stdout}`, { cause: error });
  }
  const { stdout, stderr } = result;
  expect(stderr).toBe('');
  expect(stdout).toContain(`# pass ${count}`);
  expect(stdout).toContain('# fail 0');
  expect(stdout).toContain('# skipped 0');
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

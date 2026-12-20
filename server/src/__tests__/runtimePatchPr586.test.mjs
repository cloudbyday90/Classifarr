/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { fileURLToPath } from 'node:url';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.mjs';
async function probe(file, mode) {
  const { stdout, stderr } = assertNodeFixtureSucceeded(await runNodeFixture([fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url)), mode], {
    maxBuffer: 32768, env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test' },
  }));
  expect(JSON.parse(stdout)).toEqual({ mode, passed: true }); expect(stderr).toBe('');
}
test.each(['integrity', 'headers', 'hops', 'credentials', 'revalidation', 'replay'])(
  'installed standalone Undici preserves %s through real local HTTP', mode => probe('runtimePatchUndiciProbe.mjs', mode),
  NODE_FIXTURE_TEST_TIMEOUT_MS);
test.each(['handler', 'message', 'sync-message', 'ordinary'])(
  'installed rate limiter forwards %s without admitting another request', mode => probe('rateLimitAsyncFailureProbe.mjs', mode),
  NODE_FIXTURE_TEST_TIMEOUT_MS);
test('real Discord SDK keeps resolved channel permissions interaction-scoped and preserves outgoing payloads',
  () => probe('discordInteractionScopeProbe.mjs', 'interactions'), NODE_FIXTURE_TEST_TIMEOUT_MS);

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.js'
const require = createRequire(import.meta.url)
const consumer = createRequire(require.resolve('jsdom'))
const target = pathToFileURL(consumer.resolve('parse5')).href
const probe = fileURLToPath(new URL('./fixtures/parse5PatchProbe.mjs', import.meta.url))
describe('JSDOM-owned parser compatibility', () => {
  test.each(['surrogates', 'formatting', 'deep-serialize', 'template-eof'])(
    'preserves bounded real %s controls', async mode => {
      const { stdout, stderr } = assertNodeFixtureSucceeded(await runNodeFixture(['--max-old-space-size=128', probe, mode, target], {
        maxBuffer: 32768,
        env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test' },
      }))
      expect(JSON.parse(stdout)).toEqual({ mode, passed: true })
      expect(stderr).toBe('')
    }, NODE_FIXTURE_TEST_TIMEOUT_MS)
})

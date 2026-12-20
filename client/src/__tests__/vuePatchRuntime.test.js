/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// @vitest-environment node
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.js'
describe('Vue patch runtime and compiler controls', () => {
  test.each(['dispose', 'booleans', 'catch', 'switch', 'async-unmount', 'directive', 'ssr'])(
    'real Vue preserves %s across the compiler/runtime boundary', async mode => {
      const { stdout, stderr } = assertNodeFixtureSucceeded(await runNodeFixture([
        fileURLToPath(new URL('./fixtures/vuePatchProbe.mjs', import.meta.url)), mode,
      ], { maxBuffer: 32768, env: { SystemRoot: process.env.SystemRoot } }))
      expect(JSON.parse(stdout)).toEqual({ mode, passed: true })
      expect(stderr).toBe('')
    }, NODE_FIXTURE_TEST_TIMEOUT_MS)
})

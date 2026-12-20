/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// @vitest-environment node
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, test } from 'vitest'
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.js'
const require = createRequire(import.meta.url)
const consumer = createRequire(require.resolve('jsdom'))
const target = pathToFileURL(consumer.resolve('undici'))
const probe = fileURLToPath(new URL('../../../server/src/__tests__/fixtures/runtimePatchUndiciProbe.mjs', import.meta.url))
const execute = async (file, args) => assertNodeFixtureSucceeded(await runNodeFixture([file, ...args], {
  maxBuffer: 32768,
  env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test' },
}))

describe('the JSDOM-owned Undici patch', () => {
  test('is the compatible exact client copy beneath retained JSDOM', () => {
    expect(JSON.parse(readFileSync(new URL('./package.json', target), 'utf8')).version).toBe('8.12.4')
    expect(require('jsdom/package.json').version).toBe('31.0.0')
    expect(consumer.resolve('undici')).toBe(require.resolve('undici'))
  })
  test.each(['integrity', 'headers', 'hops', 'credentials', 'revalidation', 'replay'])(
    'preserves actual %s security and ordinary controls', async mode => {
      const { stdout, stderr } = await execute(probe, [mode, target.href])
      expect(JSON.parse(stdout)).toEqual({ mode, passed: true })
      expect(stderr).toBe('')
    }, NODE_FIXTURE_TEST_TIMEOUT_MS)
  test.each(['node-first', 'jsdom-first'])('keeps real JSDOM transport boundaries with %s initialization', async mode => {
    const file = fileURLToPath(new URL('./fixtures/jsdomUndiciProbe.mjs', import.meta.url))
    const { stdout, stderr } = await execute(file, [mode])
    expect(JSON.parse(stdout)).toEqual({ mode, passed: true })
    expect(stderr).toBe('')
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)
})

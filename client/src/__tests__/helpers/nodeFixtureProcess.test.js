/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from 'vitest'
import {
  NODE_FIXTURE_HANG_GUARD_MS, NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureExited, assertNodeFixtureSucceeded,
  describeNodeFixtureRun, runNodeFixture,
} from './nodeFixtureProcess.js'

const baseEnv = { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test' }
const isAlive = pid => {
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}
async function waitUntilGone(pid) {
  for (let attempt = 0; attempt < 50 && isAlive(pid); attempt += 1) await delay(100)
  return !isAlive(pid)
}

test('the hang guard is a fixed 60 s and Vitest outlasts it', () => {
  expect(NODE_FIXTURE_HANG_GUARD_MS).toBe(60_000)
  expect(NODE_FIXTURE_TEST_TIMEOUT_MS).toBeGreaterThan(NODE_FIXTURE_HANG_GUARD_MS)
})

test('a successful run reports output, exit code and elapsed time', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['-e', "process.stdout.write('out'); process.stderr.write('err')"],
    { env: baseEnv }))
  expect(result).toMatchObject({ stdout: 'out', stderr: 'err', code: 0, signal: null, killed: false, timedOut: false,
    maxBufferExceeded: false, timeoutMs: NODE_FIXTURE_HANG_GUARD_MS, command: 'node -e <inline source>' })
  expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
})

test('a non-zero exit resolves; only the success assertion rejects it, with the stderr tail', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', "process.stderr.write('broken fixture'); process.exit(3)"], { env: baseEnv })
  expect(result).toMatchObject({ code: 3, signal: null, killed: false, timedOut: false })
  expect(assertNodeFixtureExited(result)).toBe(result)
  expect(() => assertNodeFixtureSucceeded(result)).toThrow(/exited with code 3[\s\S]*exit code: 3[\s\S]*broken fixture/)
})

test('a hang is killed by the guard and the diagnostic says so', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', 'setInterval(() => {}, 1000)'], { env: baseEnv, timeoutMs: 300 })
  expect(result).toMatchObject({ killed: true, timedOut: true, maxBufferExceeded: false, timeoutMs: 300 })
  expect(result.elapsedMs).toBeGreaterThanOrEqual(250)
  expect(() => assertNodeFixtureExited(result)).toThrow(/killed by the 300 ms hang guard[\s\S]*elapsed: \d+ ms; hang guard: 300 ms; killed: true/)
  expect(() => assertNodeFixtureSucceeded(result)).toThrow('hang guard')
})

test('the stderr tail is bounded and keeps the end of the output', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', "process.stderr.write('HEAD-MARKER' + 'x'.repeat(10000) + 'TAIL-MARKER'); process.exit(1)"],
    { env: baseEnv })
  const diagnostic = describeNodeFixtureRun(result)
  expect(diagnostic).toContain('TAIL-MARKER')
  expect(diagnostic).not.toContain('HEAD-MARKER')
  expect(diagnostic.length).toBeLessThan(2500)
})

test('the diagnostic names the script, never inline source, later arguments or the environment', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const inline = await runNodeFixture(['--input-type=module', '-e', '/* inline-secret */ process.exit(2)', 'arg-secret'],
    { env: { ...baseEnv, FIXTURE_TOKEN: 'env-secret' } })
  const message = describeNodeFixtureRun(inline)
  expect(message).toContain('node --input-type=module -e <inline source> (+1 arguments)')
  for (const secret of ['inline-secret', 'arg-secret', 'env-secret']) expect(message).not.toContain(secret)
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-node-fixture-'))
  try {
    const missing = await runNodeFixture([join(directory, 'missing-fixture.mjs'), '--token', 'arg-secret'], { env: baseEnv })
    expect(missing.code).toBe(1)
    expect(missing.command).toBe('node missing-fixture.mjs (+2 arguments)')
    expect(describeNodeFixtureRun(missing)).not.toContain('arg-secret')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('options that take a value consume it, and code given through them is masked', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-node-fixture-'))
  try {
    const script = join(directory, 'fixture.mjs')
    const setup = join(directory, 'setup.cjs')
    writeFileSync(script, 'process.exit(0);\n')
    writeFileSync(setup, '// preload\n')
    const imported = assertNodeFixtureSucceeded(await runNodeFixture(
      ['--import', 'data:text/javascript,/* import-secret */', script, 'arg-secret'], { env: baseEnv }))
    expect(imported.command).toBe('node --import <inline source> fixture.mjs (+1 arguments)')
    const importedInline = assertNodeFixtureSucceeded(await runNodeFixture(
      ['--import=data:text/javascript,/* import-secret */', script], { env: baseEnv }))
    expect(importedInline.command).toBe('node --import=<inline source> fixture.mjs')
    const required = assertNodeFixtureSucceeded(await runNodeFixture(['-r', setup, '--no-warnings', script], { env: baseEnv }))
    expect(required.command).toBe('node -r setup.cjs --no-warnings fixture.mjs')
    const evaluated = assertNodeFixtureSucceeded(await runNodeFixture(
      ['--eval=/* eval-secret */ process.exit(0)', 'arg-secret'], { env: baseEnv }))
    expect(evaluated.command).toBe('node --eval=<inline source> (+1 arguments)')
    const printed = assertNodeFixtureSucceeded(await runNodeFixture(['--input-type', 'commonjs', '-p', '"print-secret"'], { env: baseEnv }))
    expect(printed.command).toBe('node --input-type commonjs -p <inline source>')
    for (const result of [imported, importedInline, required, evaluated, printed]) {
      const message = describeNodeFixtureRun(result)
      for (const secret of ['import-secret', 'eval-secret', 'print-secret', 'arg-secret', directory]) expect(message).not.toContain(secret)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a process that cannot be started rejects with the command and the reason', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const missing = join(tmpdir(), `classifarr-node-fixture-missing-${process.pid}-${Date.now()}`)
  await expect(runNodeFixture(['-e', 'process.exit(0)'], { env: baseEnv, cwd: missing }))
    .rejects.toThrow(/^could not start node -e <inline source>: /)
})

test('input that cannot be written stops the fixture at once and resolves with the reason', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', 'setInterval(() => {}, 1000)'], { env: baseEnv, input: 42 })
  expect(result).toMatchObject({ killed: true, timedOut: false, maxBufferExceeded: false })
  expect(result.stdinError).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  // Stopped by the input failure, not by the hang guard.
  expect(result.elapsedMs).toBeLessThan(NODE_FIXTURE_HANG_GUARD_MS / 2)
  expect(() => assertNodeFixtureExited(result)).toThrow(/killed because its input could not be written \(ERR_INVALID_ARG_TYPE\)/)
})

test('env, cwd and input reach the child; the parent environment does not', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-node-fixture-'))
  process.env.CLASSIFARR_FIXTURE_PARENT_ONLY = 'parent'
  try {
    const result = assertNodeFixtureSucceeded(await runNodeFixture(['-e', `
      let input = ''; process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => { input += chunk; });
      process.stdin.on('end', () => process.stdout.write(JSON.stringify({
        input, value: process.env.FIXTURE_VALUE, parent: process.env.CLASSIFARR_FIXTURE_PARENT_ONLY ?? null, cwd: process.cwd() })));
    `], { env: { ...baseEnv, FIXTURE_VALUE: 'passed' }, cwd: directory, input: 'from stdin' }))
    expect(JSON.parse(result.stdout)).toEqual({ input: 'from stdin', value: 'passed', parent: null, cwd: expect.any(String) })
    expect(JSON.parse(result.stdout).cwd.toLowerCase()).toBe(directory.toLowerCase())
  } finally {
    delete process.env.CLASSIFARR_FIXTURE_PARENT_ONLY
    rmSync(directory, { recursive: true, force: true })
  }
})

test('stdin is closed when no input is given, so a reader sees end of input', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['-e',
    "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('ended'))"], { env: baseEnv, timeoutMs: 20_000 }))
  expect(result.stdout).toBe('ended')
})

test('output beyond maxBuffer ends the process and fails the run', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', "process.stdout.write('x'.repeat(200000)); setInterval(() => {}, 1000)"],
    { env: baseEnv, maxBuffer: 1000 })
  expect(result).toMatchObject({ killed: true, timedOut: false, maxBufferExceeded: true })
  expect(result.stdout).toHaveLength(1000)
  expect(() => assertNodeFixtureExited(result)).toThrow('exceeding its output limit')
})

test('text cut by maxBuffer never ends in a split character', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', "process.stdout.write('\u00e9'.repeat(1000)); setInterval(() => {}, 1000)"],
    { env: baseEnv, maxBuffer: 1001 })
  expect(result).toMatchObject({ killed: true, maxBufferExceeded: true })
  expect(result.stdout).toBe('\u00e9'.repeat(500))
})

test('a hang guard kill also ends grandchildren, so nothing outlives the test', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', `
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    process.stdout.write(String(grandchild.pid) + '\\n');
    setInterval(() => {}, 1000);
  `], { env: baseEnv, timeoutMs: 1500 })
  expect(result.timedOut).toBe(true)
  const grandchild = Number(result.stdout.trim())
  expect(grandchild).toBeGreaterThan(0)
  const gone = await waitUntilGone(grandchild)
  if (!gone) process.kill(grandchild, 'SIGKILL') // never leave the probe behind, even when the assertion fails
  expect(gone).toBe(true)
})

// POSIX ends the fixture's process group, which still reaches members after the leader exits. Windows has no
// process groups and taskkill /T cannot walk from an exited parent, so these two cases cannot hold there.
const posixTest = process.platform === 'win32' ? test.skip : test

posixTest('a hang guard kill ends a grandchild that holds the output after its parent exited', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = await runNodeFixture(['-e', `
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
    grandchild.unref();
    process.stdout.write(String(grandchild.pid) + '\\n');
  `], { env: baseEnv, timeoutMs: 1500 })
  const grandchild = Number(result.stdout.trim())
  expect(grandchild).toBeGreaterThan(0)
  const gone = await waitUntilGone(grandchild)
  if (!gone) process.kill(grandchild, 'SIGKILL') // never leave the probe behind, even when the assertion fails
  expect(gone).toBe(true)
  expect(result).toMatchObject({ killed: true, timedOut: true })
  // The output closed when the group was ended, well before the close grace period would have reported the run.
  expect(result.elapsedMs).toBeLessThan(1500 + 4000)
})

posixTest('a grandchild left running after its parent exited is ended with the run', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['-e', `
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    grandchild.unref();
    process.stdout.write(String(grandchild.pid) + '\\n');
  `], { env: baseEnv }))
  const grandchild = Number(result.stdout.trim())
  expect(grandchild).toBeGreaterThan(0)
  const gone = await waitUntilGone(grandchild)
  if (!gone) process.kill(grandchild, 'SIGKILL')
  expect(gone).toBe(true)
})

test('raw output is available as buffers', { timeout: NODE_FIXTURE_TEST_TIMEOUT_MS }, async () => {
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['-e', 'process.stdout.write(Buffer.from([0, 255]))'],
    { env: baseEnv, encoding: 'buffer' }))
  expect([...result.stdout]).toEqual([0, 255])
})

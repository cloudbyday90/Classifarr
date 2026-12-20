/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Server tests run Node fixtures and scripts through __tests__/helpers/nodeFixtureProcess.mjs, which applies one hang
// guard, ends the whole process tree and reports elapsed time, signal, exit code and the stderr tail on failure.
// A test that spawns Node itself with a short fixed timeout flakes under full-suite load and fails without evidence.
import { expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Jest collects tests from every __tests__ directory under server/src (testMatch **/src/**/__tests__/**), so every
// one of them is scanned, helpers included. Paths below are relative to server/src.
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));

// Exact and justified: every entry must still spawn Node directly, or this test fails.
const allowed = new Map([
  ['__tests__/helpers/nodeFixtureProcess.mjs', 'the helper itself'],
  ['__tests__/helpers/nodeFixtureProcess.test.mjs', "the helper's tree-kill tests run fixtures whose inline source spawns a grandchild"],
  ['__tests__/nodeFixtureProcessUsage.test.mjs', "this check's own sample sources; it spawns nothing"],
  ['__tests__/scripts/containerStartupDiagnostics.test.mjs',
    "passes a real spawnSync into the Docker check runner to test that runner's own timeout and output limit"],
  ['__tests__/integration/comparison-durable-recovery.test.mjs', 'forks an IPC worker that the test crashes mid-transaction'],
  ['__tests__/integration/helpers/ingestionProcess.mjs', 'forks a long-lived IPC ingestion worker that tests command and stop'],
  ['__tests__/integration/ollama-gateway.test.mjs', 'starts the gateway as a long-lived server, waits for readiness and kills it'],
]);

// Any way of reaching child_process: a named, default or namespace import, require() or a dynamic import().
const childProcessImport = /\bfrom\s*['"](?:node:)?child_process['"]|\b(?:import|require)\(\s*['"](?:node:)?child_process['"]\s*\)/;
// Ways of naming Node itself as the program. A command line inside a shell string is not parsed.
const nodeSpawn = [
  /\bprocess\.execPath\b/,
  /\bprocess\.argv0\b/,
  /\bprocess\.argv\s*\[\s*0\s*\]/,
  // fork() always runs Node: a named import, a destructured require or import(), or a namespace/default member.
  /\bimport\s*\{[^}]*\bfork\b[^}]*\}\s*from\s*['"](?:node:)?child_process['"]/,
  /(?:^|[^.\w$])fork\s*\(|\.fork\b/m,
  /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"]node(?:\.exe)?['"]/,
];

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:mjs|cjs|js)$/.test(entry.name) ? [path] : [];
  });
}

function testDirectories(directory) {
  return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap(entry => {
      const path = join(directory, entry.name);
      return entry.name === '__tests__' ? [path] : testDirectories(path);
    });
}

function spawnsNodeDirectly(source) {
  return childProcessImport.test(source) && nodeSpawn.some(pattern => pattern.test(source));
}

test('server tests spawn Node only through the shared fixture helper', () => {
  const roots = testDirectories(sourceRoot);
  expect(roots.map(root => relative(sourceRoot, root).replaceAll('\\', '/'))).toContain('__tests__');
  const direct = roots.flatMap(sourceFiles)
    .filter(path => spawnsNodeDirectly(readFileSync(path, 'utf8')))
    .map(path => relative(sourceRoot, path).replaceAll('\\', '/'))
    .sort();
  expect(direct.filter(path => !allowed.has(path))).toEqual([]);
  expect([...allowed.keys()].filter(path => !direct.includes(path))).toEqual([]);
});

test('the check recognises direct Node spawns and ignores mocks and other programs', () => {
  for (const source of [
    "import { execFile } from 'node:child_process';\nexecFile(process.execPath, ['fixture.mjs']);",
    "import { spawnSync } from 'child_process';\nspawnSync('node', ['fixture.mjs']);",
    "import { fork } from 'node:child_process';\nfork('fixture.mjs');",
    "import { fork as start } from 'node:child_process';\nstart('fixture.mjs');",
    "import * as childProcess from 'node:child_process';\nchildProcess.fork('fixture.mjs');",
    "import childProcess from 'child_process';\nchildProcess.fork('fixture.mjs');",
    "const childProcess = require('node:child_process');\nchildProcess.fork('fixture.mjs');",
    "const { fork } = require('child_process');\nfork('fixture.mjs');",
    "const { fork } = await import('node:child_process');\nfork('fixture.mjs');",
    "const childProcess = await import('node:child_process');\nchildProcess.spawn('node', ['fixture.mjs']);",
    "const { spawn } = await import('node:child_process');\nspawn(process.execPath, []);",
    "import { spawn } from 'node:child_process';\nspawn(process.argv0, ['fixture.mjs']);",
    "import { spawnSync } from 'node:child_process';\nspawnSync(process.argv[0], ['fixture.mjs']);",
  ]) expect(spawnsNodeDirectly(source)).toBe(true);
  for (const source of [
    "jest.unstable_mockModule('node:child_process', () => ({ spawn }));\nexpect(spawn).toHaveBeenCalledWith(process.execPath, []);",
    "import { execFileSync } from 'node:child_process';\nexecFileSync('openssl', ['req']);",
    "import { runNodeFixture } from './helpers/nodeFixtureProcess.mjs';\nawait runNodeFixture(['fixture.mjs']);",
    // A shell command line is not parsed, so `node` inside one is out of scope.
    "import { exec } from 'node:child_process';\nexec('node fixture.mjs');",
    "import { spawnSync } from 'node:child_process';\nspawnSync('git', [process.argv[1]]);",
    "import { spawnSync } from 'node:child_process';\nconst platform = 'forked'; spawnSync('git', [platform]);",
  ]) expect(spawnsNodeDirectly(source)).toBe(false);
});
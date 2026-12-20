/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jest } from '@jest/globals';
import { reported, runKnip, withFixture } from './helpers/knipCliFixture.mjs';
import { NODE_FIXTURE_TEST_TIMEOUT_MS } from './helpers/nodeFixtureProcess.mjs';

// Every test runs the Knip CLI as a child process, at most twice in sequence.
jest.setTimeout(NODE_FIXTURE_TEST_TIMEOUT_MS);

// Source text parsed by the CLI fixture, not an import in this test module.
const awaitedImportExpression = readFileSync(
  new URL('./fixtures/knipAwaitedImport.txt', import.meta.url), 'utf8',
).trimEnd();

describe('installed Knip CLI contracts', () => {
  test.each([
    { name: 'member callback in normal mode', callback: 'mod => mod.used', args: [] },
    { name: 'destructured callback in normal mode', callback: '({ used }) => used', args: [] },
    { name: 'member callback in production mode', callback: 'mod => mod.used', args: ['--production'] },
    { name: 'destructured callback in production mode', callback: '({ used }) => used', args: ['--production'] },
  ])('tracks the used export and unused sibling through $name', async ({ callback, args }) => {
    await withFixture({
      'entry.mjs': "import { used as ordinary } from './ordinary.mjs'; ordinary();\n" +
        `const { used: awaited } = ${awaitedImportExpression}; void awaited;\n` +
        `void import('./dynamic.mjs').then(${callback});\n`,
      'ordinary.mjs': 'export function used() {}\nexport function unused() {}\n',
      'awaited.mjs': 'export const used = 1;\nexport const unused = 2;\n',
      'dynamic.mjs': 'export const used = 1;\nexport const unused = 2;\n',
    }, async directory => {
      const result = await runKnip(directory, ['--exports', ...args]);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe('');
      expect(reported(result, 'exports')).toEqual([
        'awaited.mjs:unused', 'dynamic.mjs:unused', 'ordinary.mjs:unused',
      ]);
    });
  });

  test('TOML-configured Bun preloads retain dependencies and expose genuine missing imports', async () => {
    await withFixture({
      'entry.mjs': 'export {};\n',
      'bunfig.toml': '[test]\npreload = ["./setup.mjs"]\n',
      'setup.mjs': "import 'fixture-retained';\nimport 'fixture-missing';\n",
      'node_modules/fixture-retained/package.json': JSON.stringify({ name: 'fixture-retained', version: '1.0.0', type: 'module' }),
    }, async directory => {
      const result = await runKnip(directory);
      expect(result.status).toBe(1);
      expect(reported(result, 'devDependencies')).toEqual([]);
      expect(reported(result, 'unlisted')).toEqual(['setup.mjs:fixture-missing']);
    }, { manifest: { scripts: { test: 'bun test' }, devDependencies: { 'fixture-retained': '1.0.0' } } });
  });

  test('counts enum members referenced by another member and still reports unused members', async () => {
    await withFixture({
      'entry.ts': "import { Access } from './access';\nconsole.log(Access.ReadWrite);\n",
      'access.ts': 'export enum Access { Read = 1, Write = 2, ReadWrite = Read | Write, Unused = 8 }\n',
    }, async directory => {
      const result = await runKnip(directory, ['--include', 'enumMembers']);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe('');
      expect(reported(result, 'enumMembers')).toEqual(['access.ts:Unused']);
    }, { config: { entry: ['entry.ts!'], project: ['*.ts!'] } });
  });

  test.each([
    ['direct', "/** @lintignore */\nexport { retained } from './source.mjs';\n", {}],
    ['renamed', "/** @lintignore */\nexport { retained as publicName } from './source.mjs';\n", {}],
    ['barrel alias', "/** @lintignore */\nexport { retained } from './barrel.mjs';\nexport { alternate } from './barrel.mjs';\n", {
      'barrel.mjs': "export { retained, retained as alternate } from './source.mjs';\n",
    }],
  ])('respects %s tagged re-exports without hiding untagged exports', async (name, entry, extra) => {
    await withFixture({
      'entry.mjs': `${entry}export { unused } from './source.mjs';\n`,
      'source.mjs': 'export const retained = 1;\nexport const unused = 2;\n',
      ...extra,
    }, async directory => {
      const result = await runKnip(directory, ['--include-entry-exports', '--exports']);
      expect(result.status).toBe(1);
      const expected = ['entry.mjs:unused', 'source.mjs:unused'];
      if (name === 'barrel alias') expected.push('entry.mjs:alternate', 'barrel.mjs:alternate');
      expect(reported(result, 'exports')).toEqual(expected.sort());
    });
  });

  test.each([
    { name: 'normal', args: [] },
    { name: 'production', args: ['--production', '--dependencies'] },
  ])('reports missing imports in $name mode', async ({ args }) => {
    await withFixture({
      'entry.mjs': "import 'fixture-undeclared';\nimport './missing.mjs';\n",
    }, async directory => {
      const result = await runKnip(directory, args);
      expect(result.status).toBe(1);
      expect(reported(result, 'unlisted')).toEqual(['entry.mjs:fixture-undeclared']);
      expect(reported(result, 'unresolved')).toEqual(['entry.mjs:./missing.mjs']);
    });
  });

  test('normal mode checks unused development dependencies while production checks runtime dependencies', async () => {
    await withFixture({
      'entry.mjs': 'export {};\n',
      'node_modules/fixture-runtime/package.json': JSON.stringify({ name: 'fixture-runtime', version: '1.0.0', type: 'module' }),
      'node_modules/fixture-dev/package.json': JSON.stringify({ name: 'fixture-dev', version: '1.0.0', type: 'module' }),
    }, async directory => {
      const normal = await runKnip(directory, ['--dependencies']);
      const production = await runKnip(directory, ['--production', '--dependencies']);
      expect(normal.status).toBe(1);
      expect(production.status).toBe(1);
      expect(reported(normal, 'dependencies')).toEqual(['package.json:fixture-runtime']);
      expect(reported(normal, 'devDependencies')).toEqual(['package.json:fixture-dev']);
      expect(reported(production, 'dependencies')).toEqual(['package.json:fixture-runtime']);
      expect(reported(production, 'devDependencies')).toEqual([]);
    }, { manifest: { dependencies: { 'fixture-runtime': '1.0.0' }, devDependencies: { 'fixture-dev': '1.0.0' } } });
  });

  test('cold and warm cache preserve genuine unused-export findings', async () => {
    await withFixture({
      'entry.mjs': "import { used } from './source.mjs';\nused();\n",
      'source.mjs': 'export function used() {}\nexport function unused() {}\n',
    }, async directory => {
      const args = ['--exports', '--cache', '--cache-location', join(directory, 'knip-cache')];
      const cold = await runKnip(directory, args);
      const warm = await runKnip(directory, args);
      expect(cold.status).toBe(1);
      expect(warm.status).toBe(1);
      expect(reported(cold, 'exports')).toEqual(['source.mjs:unused']);
      expect(JSON.parse(warm.stdout)).toEqual(JSON.parse(cold.stdout));
    });
  });

  test('valid configuration passes and invalid configuration fails closed', async () => {
    await withFixture({ 'entry.mjs': 'export {};\n' }, async directory => {
      const valid = await runKnip(directory);
      expect(valid.status).toBe(0);
      expect(JSON.parse(valid.stdout).issues).toEqual([]);
      writeFileSync(join(directory, 'knip.json'), '{ invalid json');
      const invalid = await runKnip(directory);
      expect(invalid.status).toBe(2);
      expect(invalid.stderr).toContain('knip.json');
    });
  });
});

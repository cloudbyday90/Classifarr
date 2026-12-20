/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { reported, runKnip, withFixture } from './helpers/knipCliFixture.mjs';
import { NODE_FIXTURE_TEST_TIMEOUT_MS } from './helpers/nodeFixtureProcess.mjs';

// Every test runs the Knip CLI as a child process, at most twice in sequence.
jest.setTimeout(NODE_FIXTURE_TEST_TIMEOUT_MS);

describe('installed Knip entry-boundary contracts', () => {
  test('deep namespace use retains the referenced export and still reports the unused sibling', async () => {
    await withFixture({
      'entry.mjs': "import * as api from './barrel.mjs';\napi.deep.tools.used();\n",
      'barrel.mjs': "export * as deep from './middle.mjs';\n",
      'middle.mjs': "export * as tools from './operations.mjs';\n",
      'operations.mjs': 'export function used() {}\nexport function unused() {}\n',
    }, async directory => {
      const result = await runKnip(directory, ['--include-entry-exports', '--exports']);
      expect(result.status).toBe(1);
      expect(reported(result, 'exports')).toEqual(['operations.mjs:unused']);
    });
  });

  test('wildcard package exports do not let tests hide production-only unused exports', async () => {
    await withFixture({
      'src/index.mjs': "import { live } from './operations.mjs';\nlive();\n",
      'src/operations.mjs': 'export function live() {}\nexport function testOnly() {}\n',
      'src/operations.test.mjs': "import { testOnly } from './operations.mjs';\nimport 'fixture-test-missing';\ntestOnly();\n",
    }, async directory => {
      const normal = await runKnip(directory, ['--include-entry-exports']);
      const production = await runKnip(directory, ['--production', '--include-entry-exports']);
      expect(normal.status).toBe(1);
      expect(production.status).toBe(1);
      expect(reported(normal, 'exports')).toEqual([]);
      expect(reported(normal, 'unlisted')).toEqual(['src/operations.test.mjs:fixture-test-missing']);
      expect(reported(production, 'exports')).toEqual(['src/operations.mjs:testOnly']);
      expect(reported(production, 'unlisted')).toEqual([]);
    }, {
      manifest: { exports: { '.': './src/index.mjs', './*': './src/*.mjs' }, devDependencies: { jest: '*' } },
      config: { entry: [], project: ['src/**/*.mjs!'], jest: { entry: ['src/**/*.test.mjs'] } },
    });
  });

  test('development entry negations do not remove reachable production files', async () => {
    await withFixture({
      'src/generated/client.mjs': 'export const createClient = () => 1;\n',
      'src/client.test.mjs': "import { createClient } from './generated/client.mjs';\ncreateClient();\n",
    }, async directory => {
      const normal = await runKnip(directory, ['--include-entry-exports', '--exports']);
      const production = await runKnip(directory, ['--production', '--include-entry-exports', '--exports']);
      expect(normal.status).toBe(0);
      expect(reported(normal, 'exports')).toEqual([]);
      expect(production.status).toBe(1);
      expect(reported(production, 'exports')).toEqual(['src/generated/client.mjs:createClient']);
    }, {
      manifest: { exports: { './client': './src/generated/client.mjs' }, devDependencies: { jest: '*' } },
      config: { entry: [], project: ['src/**/*.mjs!'], jest: { entry: ['src/**/*.mjs', '!src/generated/**'] } },
    });
  });

  test('null package exports expose private orphans without hiding internally used modules', async () => {
    await withFixture({
      'src/index.mjs': "import { retained } from './internal/format.mjs';\nretained();\n",
      'src/internal/format.mjs': 'export function retained() {}\nexport function unused() {}\n',
      'src/internal/orphan.mjs': 'export const orphan = 1;\n',
      'src/public.mjs': 'export const publicValue = 1;\n',
    }, async directory => {
      const result = await runKnip(directory);
      expect(result.status).toBe(1);
      expect(reported(result, 'exports')).toEqual(['src/internal/format.mjs:unused']);
      const files = JSON.parse(result.stdout).issues
        .filter(issue => issue.files?.length > 0)
        .map(issue => issue.file.replaceAll('\\', '/')).sort();
      expect(files).toEqual(['src/internal/orphan.mjs']);
    }, {
      manifest: { exports: { '.': './src/index.mjs', './*': './src/*.mjs', './internal/*': null } },
      config: { entry: [], project: ['src/**/*.mjs!'] },
    });
  });
});

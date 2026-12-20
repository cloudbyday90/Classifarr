/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { fileURLToPath } from 'node:url';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureSucceeded, runNodeFixture } from './helpers/nodeFixtureProcess.mjs';

// The pathological inputs must parse within this budget. It is measured around the parsing inside the child,
// so process startup under suite load does not count against it; the helper's hang guard only catches hangs.
const BRACE_PARSER_TIME_BUDGET_MS = 5000;

test.each(['server', 'client'])('locked %s brace parser bounds recursion and rewriting while preserving normal expansion', async workspace => {
  // Run bounded fixtures in a disposable child, with a heap limit and a parsing time budget.
  const cwd = fileURLToPath(new URL(workspace === 'server' ? '../../' : '../../../client/', import.meta.url));
  const script = `import assert from 'node:assert/strict'; import { expand } from 'brace-expansion';
    assert.deepEqual(expand('file{1..3}.{js,mjs}'), ['file1.js','file1.mjs','file2.js','file2.mjs','file3.js','file3.mjs']);
    const started = performance.now();
    for (const input of ['{'+'{a},'.repeat(8000)+'b}', '{'.repeat(4000)+'a,b'+'}'.repeat(4000),
      '{a,' .repeat(4200)+'z'+'}'.repeat(4200), '{a}'+'}'.repeat(16000)+',z}']) {
      assert.ok(Array.isArray(expand(input, { max: 10, maxLength: 100000 })));
    }
    process.stdout.write(JSON.stringify({ parseMs: performance.now() - started }));`;
  const result = assertNodeFixtureSucceeded(await runNodeFixture(['--max-old-space-size=128', '--input-type=module', '--eval', script],
    { cwd, maxBuffer: 65536 }));
  expect(JSON.parse(result.stdout).parseMs).toBeLessThan(BRACE_PARSER_TIME_BUDGET_MS);
}, NODE_FIXTURE_TEST_TIMEOUT_MS);

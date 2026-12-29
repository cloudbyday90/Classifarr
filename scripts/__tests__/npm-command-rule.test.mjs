/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { readLintConfiguration, selectMarkdownFiles } from '../markdownlint/files.mjs';
import { runMarkdownLint } from '../markdownlint/run.mjs';
import { inventoryDocumentedNpm } from '../inventory-documented-npm.mjs';

function fixture(context) {
  const root = mkdtempSync(resolve(tmpdir(), 'classifarr-npm-docs-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  function put(file, text) {
    const path = resolve(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  function manifest(directory, scripts) {
    put(directory + '/package.json', JSON.stringify({ scripts }));
  }
  put('.markdownlint-repo.json', JSON.stringify({ globs: ['*.md', 'docs/**/*.md'], ignores: [] }));
  put('.markdownlint.json', JSON.stringify({ default: false, MD012: true, MD047: true }));
  manifest('.', { 'lint:server:security': 'cd server && npm run lint:security', root: 'echo root' });
  manifest('server', { 'lint:security': 'eslint', check: 'echo test' });
  manifest('client', { build: 'vite' });
  async function run(actions = false) {
    const errors = [];
    const logs = [];
    const code = await runMarkdownLint({ root, actions, log: line => logs.push(line), error: line => errors.push(line) });
    return { code, errors, logs };
  }
  return { root, put, manifest, run };
}

const block = (...lines) => ['~~~bash', ...lines, '~~~', ''].join('\n');

test('#616 points at the wrong script, suggests the exact target and catches a later removal', async context => {
  const { put, run, manifest } = fixture(context);
  const file = 'docs/architecture/web-search-provider-usage-retention.md';
  put(file, block('npm --prefix server run lint:server:security'));
  const before = await run();
  assert.equal(before.code, 1);
  assert.deepEqual(before.errors, [
    file + ':2:25 CFNPM001 Unknown npm script ("lint:server:security" is missing from server/package.json. Use "lint:security" here)',
  ]);
  put(file, block('npm --prefix server run lint:security'));
  assert.equal((await run()).code, 0);
  manifest('server', { 'lint:renamed': 'eslint' });
  const after = await run();
  assert.equal(after.code, 1);
  assert.match(after.errors[0], /"lint:security" is missing from server\/package.json/u);
});

test('npm options, aliases, prompts, Windows paths, chaining, directory changes and independent examples', async context => {
  const { put, run } = fixture(context);
  put('README.md', block(
    '$ npm run root -- --prefix server',
    'npm --prefix=client run-script build',
    'npm --prefix="client" run build',
    'npm run lint:security --prefix server',
    'npm --silent run --prefix "./server" check',
    'npm --prefix .\\client run "build"',
    'npm run root -- "&& npm run missing"',
    'cd server && npm run check',
    'npm run lint:security',
    'cd ../client',
    'npm run build',
    'cd .. && npm run root',
    'cd server',
  ) + '\n' + block('npm run root') + '\n`cd client && npm run build` and `npm run root`\n');
  assert.deepEqual(await run(), { code: 0, errors: [], logs: ['Markdown: 1 files checked; 0 errors'] });
});

test('resolves only the selected package, respects -- and reports separate source spans with front matter', async context => {
  const { put, run } = fixture(context);
  put('README.md', [
    '---', 'title: Examples', '---',
    '`npm run nope` and `npm run nope`',
    '> ~~~sh', '> npm run root --prefix client', '> ~~~',
    '', '~~~powershell', 'cd server', 'npm run build -- --prefix client', '~~~',
    '`npm run toString`', '',
  ].join('\r\n'));
  const result = await run();
  assert.equal(result.code, 1);
  assert.equal(result.errors.length, 5);
  assert.match(result.errors[0], /README.md:4:10 CFNPM001/u);
  assert.match(result.errors[1], /README.md:4:29 CFNPM001/u);
  assert.match(result.errors[2], /README.md:6:11 .*client\/package.json/u);
  assert.match(result.errors[3], /README.md:11:9 .*server\/package.json/u);
  assert.match(result.errors[4], /"toString" is missing/u);
});

test('ambiguous packages are visible and nonblocking, existing style rules still fail', async context => {
  const { put, run } = fixture(context);
  put('README.md', block('npm run check', 'cd "$LOCATION"', 'npm run root'));
  const result = await run();
  assert.equal(result.code, 0);
  assert.equal(result.errors.length, 0);
  assert.match(result.logs[0], /CFNPM002 .*server\/package.json/u);
  assert.match(result.logs[1], /CFNPM002 .*Cannot determine/u);
  assert.equal(result.logs[2], 'npm command advisories: 2');
  put('CHANGELOG.md', '`npm run old`');
  put('docs/changelog/archive.md', block('npm --prefix server run retired'));
  const style = await run();
  assert.equal(style.code, 1);
  assert.equal(style.errors.length, 1);
  assert.match(style.errors[0], /MD047/u);
});

test('mixed plain-text checklists are advisory while explicit shell directory mistakes fail', async context => {
  const { put, run } = fixture(context);
  const example = block('cd server', 'npm run root', 'npm --prefix server run check');
  put('README.md', example.replace('bash', 'text'));
  const list = await run();
  assert.equal(list.code, 0);
  assert.match(list.logs[0], /CFNPM002 .*preceding cd/u);
  assert.equal(list.logs[1], 'npm command advisories: 1');
  put('README.md', example);
  assert.equal((await run()).code, 1);
  put('README.md', example.replace('bash', 'text').replace('run root', 'run typo'));
  assert.equal((await run()).code, 1);
});

test('history allowance is confined to the exact document, package context, script and count', async context => {
  const { put, run } = fixture(context);
  const file = 'docs/architecture/policy-storage-closure-evidence-run.md';
  const old = 'npm run policy:storage-closure-evidence';
  put(file, block(old));
  assert.equal((await run()).code, 0);
  put(file, block(old, old, 'npm run policy:bogus', 'npm --prefix server run policy:storage-closure-evidence'));
  put('docs/architecture/other.md', block(old));
  const result = await run();
  assert.equal(result.code, 1);
  assert.equal(result.errors.length, 4);
  assert.ok(result.errors.some(line => line.startsWith(file + ':3:9 ')));
  assert.ok(result.errors.some(line => line.includes('policy:bogus')));
  assert.ok(result.errors.some(line => line.includes('server/package.json')));
  assert.ok(result.errors.some(line => line.includes('other.md')));
});

test('a negative example can be scoped to a single line without disabling the next check', async context => {
  const { put, run } = fixture(context);
  put('README.md', '<!-- markdownlint-disable-next-line CFNPM001 -->\n`npm run bad`\n\n`npm run bad`\n');
  const { code, errors } = await run();
  assert.equal(code, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^README.md:4:10 CFNPM001/u);
});

test('Markdown and script bodies stay inert and paths in examples cannot select a fourth manifest', async context => {
  const { root, put, run, manifest } = fixture(context);
  const marker = resolve(root, 'unexpected');
  const command = `node -e "require('node:fs').writeFileSync('${marker.replaceAll('\\', '/')}', 'x')"`;
  manifest('client', { build: command });
  put('foreign/package.json', 'malformed');
  put('README.md', block(
    '# npm run absent', 'echo "npm run absent"', 'npm --prefix client run build', command,
    'npm run $NAME', 'npm run <name>', 'npm run --if-present optional',
    'npm run env', 'npm run restart', 'npm --workspace server run absent',
    'npm --prefix ./foreign run unknown', 'npm --prefix ../../outside run unknown',
  ) + '\n~~~js\nnpm run unknown\n~~~\n\n<!-- npm run unknown -->\n');
  const result = await run();
  assert.equal(result.code, 0);
  assert.equal(result.logs.filter(line => line.includes('CFNPM002')).length, 2);
  assert.equal(existsSync(marker), false);
});

test('rejects malformed, missing and linked package manifests', async context => {
  const { root, put, run } = fixture(context);
  put('README.md', block('npm run root'));
  for (const invalid of ['{', '{}', '{"scripts":[]}', '{"scripts":{"root":false}}', ' '.repeat(65537)]) {
    put('client/package.json', invalid);
    await assert.rejects(run(), /client\/package.json/u);
  }
  rmSync(resolve(root, 'client/package.json'));
  await assert.rejects(run(), /ENOENT/u);
  rmSync(resolve(root, 'client'), { recursive: true });
  symlinkSync(resolve(root, 'server'), resolve(root, 'client'), 'junction');
  await assert.rejects(run(), /unlinked directory/u);
});

test('GitHub annotations escape file properties and retain positions for errors and warnings', async context => {
  const { put, run } = fixture(context);
  put('docs/one,two%three.md', block('npm run absent', 'npm run check'));
  const { code, errors, logs } = await run(true);
  assert.equal(code, 1);
  assert.match(errors[0], /^::error file=docs\/one%2Ctwo%25three.md,line=2,col=9::CFNPM001/u);
  assert.match(logs[0], /^::warning file=docs\/one%2Ctwo%25three.md,line=3,col=9::CFNPM002/u);
});

test('the checked-in #616 guide retains the corrected server example', () => {
  const guide = readFileSync(new URL('../../docs/architecture/web-search-provider-usage-retention.md', import.meta.url), 'utf8');
  assert.match(guide, /^npm --prefix server run lint:security$/mu);
  assert.doesNotMatch(guide, /npm --prefix server run lint:server:security/u);
});

const repo = resolve(import.meta.dirname, '../..');
const readExample = file => readFileSync(resolve(repo, file), 'utf8');

async function inventoryExamples(context, files, history = {}) {
  const { root, put } = fixture(context);
  for (const file of ['package.json', 'server/package.json', 'client/package.json', ...files]) {
    put(file, readExample(file));
  }
  return inventoryDocumentedNpm(root, history);
}

test('coverage, queue and recovery checks run from the root through the ESM test scripts', async context => {
  const coverage = 'docs/testing/coverage.md';
  const queue = 'docs/implementation_plan_queue_db_hardening.md';
  const recovery = 'docs/architecture/policy-native-profile-refresh-recovery-retention-completion-audit.md';
  const files = [coverage, queue, recovery];
  for (const file of files) {
    const text = readExample(file);
    assert.doesNotMatch(text, /^\s*(?:cd\s|(?:npx\s+)?jest\s)/mu, file);
    assert.doesNotMatch(text, /test:unit[^\n]*--runInBand/u, file);
  }
  const { references } = await inventoryExamples(context, files);
  assert.deepEqual(references.filter(row => row.status !== 'valid'), []);
  const packages = script => references.filter(row => row.path === coverage && row.script === script)
    .map(row => row.manifest);
  assert.deepEqual(packages('test'), ['package.json', 'server/package.json', 'client/package.json']);
  assert.deepEqual(packages('test:coverage').slice(0, 3), packages('test'));
  for (const script of ['test:unit', 'test:integration', 'test:coverage:unit', 'test:coverage:integration']) {
    assert.ok(packages(script).includes('server/package.json'), script);
  }
  const focused = /^npm --prefix server run test:unit -- --testPathPatterns=/gmu;
  assert.equal(readExample(queue).match(focused)?.length, 2);
  assert.match(readExample(recovery), /^npm --prefix server run test:unit -- --runTestsByPath /mu);
});

test('cutover checklists and contextual references resolve without changing directory', async context => {
  const fullChecks = [
    'automation-decision-contract', 'engine-completion-audit', 'library-policy-rebuild',
    'migration-verifier-rollback', 'request-time-learning', 'runtime-completion-audit',
    'runtime-metrics-trace', 'runtime-question-reduction', 'runtime-rebuild-test-reset',
  ];
  const checklists = [
    ...fullChecks, 'native-schema-contract', 'native-sql-migration-coverage', 'native-storage-operational-safety',
  ].map(name => `docs/architecture/policy-${name}-module-cutover.md`);
  const files = [
    ...checklists, 'RELEASE_NOTES.md', 'docs/SECURITY_REVIEW.md', 'docs/architecture/server-knip-quality-gates.md',
    'docs/architecture/current-library-semantic-self-match-exclusion-outcome.md',
    'docs/architecture/policy-cohort-simulator-outcome.md', 'docs/architecture/uuidv7-upgrade-readiness-outcome.md',
  ];
  const { references } = await inventoryExamples(context, files);
  assert.deepEqual(references.filter(row => !['valid', 'other-cli'].includes(row.status)), []);
  for (const file of files) {
    const examples = references.filter(row => row.path === file);
    assert.ok(examples.some(row => row.status === 'valid'), file);
    if (!checklists.includes(file)) continue;
    const text = readExample(file);
    assert.match(text, /^node scripts\/run-jest\.mjs --testPathPatterns=/mu, file);
    assert.doesNotMatch(text, /^cd\s|test:unit[^\n]*--runInBand/mu, file);
    for (const script of ['lint:docs', 'policy:production-naming-inventory']) {
      assert.ok(examples.some(row => row.script === script && row.manifest === 'package.json'), file);
    }
    if (fullChecks.some(name => file.endsWith(name + '-module-cutover.md'))) {
      for (const script of ['lint:security', 'test:unit']) {
        assert.ok(examples.some(row => row.script === script && row.manifest === 'server/package.json'), file);
      }
    }
  }
});

test('remaining migration allowances cover only labelled inline records, never runnable blocks', async context => {
  const history = JSON.parse(readExample('scripts/markdownlint/historical-npm-references.json'));
  const files = selectMarkdownFiles(repo, readLintConfiguration(repo)).filter(file => Object.hasOwn(history, file));
  const { references, unusedHistory } = await inventoryExamples(context, files, history);
  assert.deepEqual(unusedHistory, []);
  const retained = references.filter(row => row.status === 'historical');
  assert.ok(retained.length <= 16, 'Review any increase to the migration exception count');
  for (const { path, form } of retained) {
    assert.equal(form, 'inline', path);
    assert.match(readExample(path), /#retired-policy-migration-scripts\)/u, path);
  }
  assert.doesNotMatch(readExample('docs/architecture/policy-storage-closure-evidence-run.md'),
    /node scripts\/run-policy-storage-closure-evidence\.mjs/u);
});

test('inventory separates active script status from archived and unsupported references', async context => {
  const { root, put } = fixture(context);
  put('README.md', [
    '---', 'title: Test', '---', '`npm run root` and `npm --prefix server run root`',
    '~~~sh', 'npm run check', 'npm run missing', 'npm run $DYNAMIC',
    'npm ci --offline', '~~~', '~~~js', 'npm run only-in-output', '~~~', '',
  ].join('\r\n'));
  put('docs/changelog/old.md', block('npm run missing'));
  const report = await inventoryDocumentedNpm(root, {});
  assert.equal(report.files, 2);
  assert.deepEqual(report.active.counts, {
    valid: 1, 'wrong-package': 1, ambiguous: 1, missing: 1, unsupported: 2, 'other-cli': 1,
  });
  assert.deepEqual(report.archive.counts, { missing: 1 });
  assert.equal(report.references[0].line, 4);
  assert.equal(report.references[1].manifest, 'server/package.json');
  assert.equal(report.references[1].column, 21);
  assert.equal(report.references.at(-1).form, 'unparsed');
  assert.deepEqual(await inventoryDocumentedNpm(root, {}), report);
});

test('inventory maps wrapped names to the original line and keeps workspace selectors unsupported', async context => {
  const { root, put, run } = fixture(context);
  put('README.md', '- `npm --prefix server run\n  check`\n- `npm --workspace server run absent`\n');
  const { references } = await inventoryDocumentedNpm(root, {});
  assert.equal(references.length, 2);
  assert.equal(references[0].form, 'wrapped');
  assert.equal(references[0].status, 'valid');
  assert.equal(references[0].lintForm, false);
  assert.equal(references[0].line, 1);
  assert.equal(references[0].scriptLine, 2);
  assert.equal(references[0].scriptColumn, 3);
  assert.equal(references[1].status, 'unsupported');
  assert.equal((await run()).code, 0);
});

test('inventory retains individual conflicts behind one advisory and covers lifecycle shortcuts', async context => {
  const { root, put, manifest, run } = fixture(context);
  manifest('client', { test: 'echo test' });
  put('README.md', block('cd server', 'npm run root', 'npm --prefix client test',
    'npm --prefix server run check').replace('bash', 'text') +
    '\n' + block('cd server && npm test', 'cd client && npm test'));
  const result = await inventoryDocumentedNpm(root, {});
  assert.equal(result.active.counts['directory-conflict'], 4);
  assert.equal(result.references.at(-1).standaloneManifest, 'client/package.json');
  assert.equal(result.references.at(-1).lintForm, false);
  assert.equal((await run()).logs.filter(line => line.includes('CFNPM002')).length, 1);
});

test('historical matches require observed missing names and respect file and count limits', async context => {
  const { root, put, manifest } = fixture(context);
  put('README.md', block('npm run old', 'npm run old', 'npm --prefix server run old'));
  put('docs/current.md', block('npm run old'));
  const history = { 'README.md': { old: 1, unused: 2 } };
  const raw = await inventoryDocumentedNpm(root, {});
  assert.deepEqual(raw.active.counts, { missing: 4 });
  const report = await inventoryDocumentedNpm(root, history);
  assert.deepEqual(report.active.counts, { historical: 1, missing: 3 });
  assert.deepEqual(report.unqualifiedMissing, { occurrences: 3, scripts: 1, files: 2 });
  assert.deepEqual(report.unqualifiedMissing, raw.unqualifiedMissing);
  assert.deepEqual(report.unusedHistory, [{ path: 'README.md', script: 'unused', count: 2 }]);
  manifest('.', { old: 'echo restored' });
  const restored = await inventoryDocumentedNpm(root, history);
  assert.equal(restored.active.counts.historical, undefined);
  assert.equal(restored.unusedHistory.length, 2);
});

test('inventory is read-only, ignores inline lint suppressions and never exports raw arguments', async context => {
  const { root, put, run } = fixture(context);
  const content = block(
    'IMAGE_NAME=example:private npm run root -- --prefix server --key private-flag',
    'npm --prefix ../../outside run unknown',
  ) + '\n<!-- markdownlint-disable-next-line CFNPM001 -->\n`npm run intentional`\n';
  put('README.md', content);
  const report = await inventoryDocumentedNpm(root, {});
  assert.deepEqual(report.active.counts, { valid: 1, ambiguous: 1, missing: 1 });
  assert.equal(report.references[0].lintForm, false);
  assert.equal(report.references[0].manifest, 'package.json');
  assert.doesNotMatch(JSON.stringify(report), /private|outside/u);
  assert.equal((await run()).code, 0);
  assert.equal(readFileSync(resolve(root, 'README.md'), 'utf8'), content);
});

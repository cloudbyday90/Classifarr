/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { runMarkdownLint } from '../markdownlint/run.mjs';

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

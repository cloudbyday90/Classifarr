/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as immediate } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sorted = entries => entries.map(entry => entry.replaceAll('\\', '/')).sort();

async function fixture(operation) {
  const parent = path.join(root, '.tmp');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'glob-security-'));
  assert.ok(directory.startsWith(parent + path.sep));
  try {
    for (const name of ['a/one/deep/file.txt', 'a/two/deep/file.txt',
      'b/one/deep/file.txt', 'b/two/deep/file.txt', 'src/keep.js', 'src/skip.test.js', 'other.js']) {
      await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
      await writeFile(path.join(directory, name), 'const value={answer:42};\n');
    }
    await operation(directory);
  } finally {
    // This is the freshly minted fixture, never an operator-selected path.
    await rm(directory, { recursive: true, force: true });
  }
}

async function cancelledWalk(glob, kind, cwd) {
  const controller = new AbortController();
  const reason = new Error('synthetic_glob_abort');
  let calls = 0, afterAbort = 0, pending = 0;
  const observedFs = { ...fs, readdir(target, options, callback) {
    calls++; pending++;
    if (controller.signal.aborted) afterAbort++;
    fs.readdir(target, options, (error, entries) => {
      // Abort before giving the walker its first directory result. Any later
      // read is new work, not an operation already dispatched before abort.
      if (!controller.signal.aborted) controller.abort(reason);
      try { callback(error, entries); } finally { pending--; }
    });
  } };
  let observed;
  try {
    const walk = glob[kind]('**/*.txt', { cwd, signal: controller.signal, fs: observedFs });
    if (kind === 'glob') await walk;
    else for await (const entry of walk) void entry;
  } catch (error) { observed = error; }
  // Drain the real, small filesystem fixture before asserting or deleting it.
  // This deadline guards the harness, not a performance assertion about glob.
  const deadline = Date.now() + 3000;
  for (;;) {
    await immediate();
    if (pending === 0) { await immediate(); if (pending === 0) break; }
    if (Date.now() >= deadline) throw new Error('glob_fixture_drain_timeout');
  }
  assert.equal(observed, reason);
  assert.equal(pending, 0);
  assert.equal(calls, 1, 'aborted traversal must not admit another readdir');
  assert.equal(afterAbort, 0);
}

test('dependency CI installs all three independent trees before the suite', async () => {
  const workflow = await readFile(path.join(root, '.github/workflows/copyright-compliance.yml'), 'utf8');
  const positions = ['run: npm ci', 'run: npm --prefix server ci',
    'run: npm --prefix client ci', 'run: npm run test:tooling:dependencies'].map(step => workflow.indexOf(step));
  assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])));
  assert.match(workflow, /server\/package-lock\.json/);
});

for (const tree of ['server', 'client']) {
  const base = path.join(root, tree);
  const require = createRequire(path.join(base, 'package.json'));
  const json = async name => JSON.parse(await readFile(path.join(base, name), 'utf8'));
  const manifest = await json('package.json');
  const lock = await json('package-lock.json');

  test(`${tree}: coherent exact overrides, locks and installed artifacts`, () => {
    for (const [name, version] of [['glob', '15.0.20'], ['minimatch', '11.0.31'], ['brace-expansion', '5.1.6']]) {
      assert.equal(manifest.overrides[name], version);
      assert.equal(lock.packages[`node_modules/${name}`].version, version);
      assert.equal(lock.packages[`node_modules/${name}`].dev, true);
      assert.equal(require(`${name}/package.json`).version, version);
    }
  });

  for (const format of ['require', 'import']) {
    const load = async name => {
      if (format === 'require') return require(name);
      const metadata = require(`${name}/package.json`);
      const entry = metadata.exports['.'].import.default;
      return import(pathToFileURL(path.join(base, 'node_modules', name, entry)).href);
    };
    const glob = await load('glob'), { Minimatch, minimatch } = await load('minimatch');

    for (const kind of ['glob', 'globIterate']) {
      test(`${tree}/${format}: ${kind} stops admitting reads after abort`, { timeout: 10000 }, async () => {
        await fixture(cwd => cancelledWalk(glob, kind, cwd));
      });
    }

    const expansionPattern = '**/../a/b/'.repeat(8) + 'target.txt';

    test(`${tree}/${format}: optimization honors the four-row expansion budget`, () => {
      const options = { optimizationLevel: 2, braceExpandMax: 4 };
      assert.throws(() => new Minimatch(expansionPattern, options), {
        name: 'RangeError', message: "optimizationLevel 2: too many patterns from '**/..'",
      });
    });

    test(`${tree}/${format}: admitted optimization retains exact matches`, () => {
      assert.equal(new Minimatch('**/../a/b/target.txt', {
        optimizationLevel: 2, braceExpandMax: 4,
      }).match('a/b/target.txt'), true);
      assert.equal(new Minimatch(expansionPattern, {
        optimizationLevel: 2, braceExpandMax: 1024,
      }).match('a/b/'.repeat(8) + 'target.txt'), true);
    });

    test(`${tree}/${format}: legitimate matching and option-sensitive caches remain exact`, () => {
      for (const [file, pattern, options, expected] of [
        ['src/keep.js', 'src/*.js', {}, true], ['src/keep.ts', 'src/*.{js,mjs}', {}, false],
        ['src/keep.mjs', 'src/*.{js,mjs}', {}, true], ['src/keep.js', 'src/+(keep|other).js', {}, true],
        ['a/b/c.txt', '**/*.txt', {}, true], ['a/b/c.txt', '!**/*.txt', {}, false],
        ['.hidden', '*', {}, false], ['.hidden', '*', { dot: true }, true],
        ['FILE.JS', '*.js', { nocase: true }, true], ['FILE.JS', '*.js', { nocase: false }, false],
        ['C:\\src\\keep.js', 'C:/src/*.js', { platform: 'win32', windowsPathsNoEscape: true }, true],
      ]) assert.equal(minimatch(file, pattern, options), expected, `${file} ${pattern}`);
      const options = { dot: false };
      const before = new Minimatch('*', options);
      options.dot = true;
      assert.equal(new Minimatch('*', options).match('.hidden'), true);
      assert.equal(before.match('.hidden'), false);
      assert.equal(new Minimatch('*', { dot: false }).match('.hidden'), false);
    });

    test(`${tree}/${format}: an inherited options key cannot poison the shared matcher cache`, () => {
      // GHSA-3924-r96c-gp9w: a JSON-parsed __proto__ key scored as no options.
      // A pattern unique to this case keeps earlier cache entries out of it.
      const pattern = `POISON-${tree}-${format}-*.JS`;
      const file = `poison-${tree}-${format}-x.js`;
      minimatch(file, pattern, JSON.parse('{"__proto__":{"nocase":true}}'));
      assert.equal(minimatch(file, pattern), false, 'option-less callers stay case-sensitive');
      assert.equal(minimatch(file, pattern, {}), false);
      assert.equal(minimatch(file, pattern, { nocase: true }), true);
    });

    test(`${tree}/${format}: merging pattern rows does not reread the whole table at every merge`, () => {
      // GHSA-p9q2-3w37-w9wr: every merge step compared the whole table again.
      // Reads are counted instead of timed, so a slow machine cannot fail this.
      const readsPerCell = pairs => {
        const rows = [];
        for (let at = 0; at < pairs; at++) {
          for (const wild of ['a*', 'b*']) rows.push(Array.from({ length: pairs }, (_, i) => (i === at ? wild : '0')).join('/'));
        }
        let reads = 0, cells = 0;
        class Counted extends Minimatch {
          mergeRows() {
            this.globParts = this.globParts.map(row => {
              cells += row.length;
              return new Proxy(row, { get(target, key, receiver) {
                if (/^\d+$/.test(String(key))) reads++;
                return Reflect.get(target, key, receiver);
              } });
            });
            super.mergeRows();
          }
        }
        const matcher = new Counted(`{${rows.join(',')}}/{0,1}`);
        const path = wild => [...Array(pairs - 1).fill('0'), wild, '1'].join('/');
        assert.equal(matcher.match(path('bx')), true);
        assert.equal(matcher.match(path('0')), false);
        assert.ok(cells > 0, 'the rows reached the merge step');
        return reads / cells;
      };
      const few = readsPerCell(12), many = readsPerCell(24);
      assert.ok(many < few * 1.5, `reads per cell grew from ${few} to ${many}`);
    });

    test(`${tree}/${format}: async, sync and iterated glob return the same exact files`, async () => {
      await fixture(async cwd => {
        const expected = ['a/one/deep/file.txt', 'a/two/deep/file.txt', 'b/one/deep/file.txt', 'b/two/deep/file.txt'];
        assert.deepEqual(sorted(await glob.glob('**/*.txt', { cwd })), expected);
        assert.deepEqual(sorted(glob.globSync('**/*.txt', { cwd })), expected);
        const iterated = [];
        for await (const entry of glob.globIterate('**/*.txt', { cwd })) iterated.push(entry);
        assert.deepEqual(sorted(iterated), expected);
        assert.deepEqual(sorted([...glob.globIterateSync('**/*.txt', { cwd })]), expected);
      });
    });

    test(`${tree}/${format}: ordinary ignore patterns filter the same files in each walk mode`, async () => {
      await fixture(async cwd => {
        const options = { cwd, ignore: ['**/*.test.js', 'other.js'] };
        const expected = ['src/keep.js'];
        assert.deepEqual(sorted(await glob.glob('**/*.js', options)), expected);
        assert.deepEqual(sorted(glob.globSync('**/*.js', options)), expected);
        const iterated = [];
        for await (const entry of glob.globIterate('**/*.js', options)) iterated.push(entry);
        assert.deepEqual(sorted(iterated), expected);
        assert.deepEqual(sorted([...glob.globIterateSync('**/*.js', options)]), expected);
      });
    });

    test(`${tree}/${format}: a directory name with pattern characters hides only its own files`, async () => {
      // GHSA-ph72-6qx5-m2gq: "x[y]" was read as a pattern, so its files leaked and "xy" vanished.
      await fixture(async cwd => {
        for (const name of ['x[y]/child.txt', 'xy/child.txt']) {
          await mkdir(path.dirname(path.join(cwd, name)), { recursive: true });
          await writeFile(path.join(cwd, name), 'child');
        }
        const options = { cwd, includeChildMatches: false };
        const expected = ['a', 'b', 'other.js', 'src', 'x[y]', 'xy'];
        assert.deepEqual(sorted(await glob.glob('**/*', options)), expected);
        assert.deepEqual(sorted(glob.globSync('**/*', options)), expected);
      });
    });

    test(`${tree}/${format}: a custom subtree exclusion also covers a pattern that starts inside it`, async () => {
      // GHSA-w4g8-mp59-hhc3: patterns with a literal directory prefix skipped the exclusion.
      await fixture(async cwd => {
        const options = { cwd, ignore: { childrenIgnored: entry => entry.isNamed('a') } };
        for (const pattern of ['**/*.txt', 'a/**/*.txt', 'a/one/deep/file.txt']) {
          const expected = pattern.startsWith('**') ? ['b/one/deep/file.txt', 'b/two/deep/file.txt'] : [];
          assert.deepEqual(sorted(await glob.glob(pattern, options)), expected, pattern);
          assert.deepEqual(sorted(glob.globSync(pattern, options)), expected, pattern);
        }
      });
    });
  }

  if (tree === 'server') {
    test('server: the real coverage consumer retains include/exclude behavior', async () => {
      await fixture(async cwd => {
        const TestExclude = require('test-exclude');
        const exclusion = new TestExclude({ cwd, include: ['src/**/*.js'], exclude: ['**/*.test.js'] });
        assert.deepEqual(sorted(await exclusion.glob(cwd)), ['src/keep.js']);
        assert.equal(exclusion.shouldInstrument(path.join(cwd, 'src/skip.test.js')), false);
      });
    });
  } else {
    test('client: real ESLint config applies scoped rules and respects global ignores', async () => {
      await fixture(async cwd => {
        const { ESLint } = require('eslint');
        const eslint = new ESLint({
          cwd,
          overrideConfigFile: true,
          overrideConfig: [
            { ignores: ['**/*.test.js'] },
            { files: ['src/**/*.{js,mjs}'], rules: { semi: ['error', 'never'] } },
          ],
        });
        const results = await eslint.lintFiles('**/*.js');
        const diagnostics = Object.fromEntries(results.map(({ filePath, messages }) => [
          path.relative(cwd, filePath).replaceAll('\\', '/'),
          messages.map(({ ruleId, severity }) => [ruleId, severity]),
        ]));
        assert.deepEqual(diagnostics, { 'other.js': [], 'src/keep.js': [['semi', 2]] });
      });
    });

    test('client: real EditorConfig and beautifier CLI retain file matching', async () => {
      await fixture(async cwd => {
        await writeFile(path.join(cwd, '.editorconfig'), 'root = true\n\n[*.js]\nindent_style = space\nindent_size = 2\n\n[*.txt]\nindent_size = 4\n');
        const editorconfig = require('editorconfig');
        assert.equal((await editorconfig.parse(path.join(cwd, 'src/keep.js'))).indent_size, 2);
        assert.equal((await editorconfig.parse(path.join(cwd, 'a/one/deep/file.txt'))).indent_size, 4);
        const cli = path.join(base, 'node_modules/js-beautify/js/bin/js-beautify.js');
        const output = execFileSync(process.execPath, [cli, '--file', 'src/keep*.js', '--indent-size', '2'],
          { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 });
        assert.equal(output.trim().replaceAll('\\', '/'), 'beautified src/keep.js');
        assert.equal((await readFile(path.join(cwd, 'src/keep.js'), 'utf8')).replaceAll('\r', '').trim(),
          'const value = {\n  answer: 42\n};');
      });
    });
  }
}

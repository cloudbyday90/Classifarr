/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const expectedVersion = '7.1.2';
const args = ['plain', 'two words', 'library/folder with spaces'];

async function argumentFixture(t) {
  const parent = join(root, '.tmp');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'cross-spawn-'));
  const script = join(directory, 'read arguments.mjs');
  const shim = join(directory, 'forward arguments.cmd');
  t.after(async () => {
    await rm(shim, { force: true });
    await rm(script, { force: true });
    await rmdir(directory);
  });
  await writeFile(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  return { script, shim };
}

for (const workspace of ['server', 'client']) {
  const base = join(root, workspace);
  const require = createRequire(join(base, 'package.json'));
  const spawn = require('cross-spawn');
  test(`${workspace}: resolves the reviewed development launcher and preserves ordinary arguments`, async t => {
    const lock = JSON.parse(await readFile(join(base, 'package-lock.json'), 'utf8'));
    assert.deepEqual(Object.keys(lock.packages).filter(name => name.endsWith('/cross-spawn')), ['node_modules/cross-spawn']);
    assert.equal(lock.packages['node_modules/cross-spawn'].version, expectedVersion);
    assert.equal(lock.packages['node_modules/cross-spawn'].dev, true);
    assert.equal(require('cross-spawn/package.json').version, expectedVersion);
    const { script } = await argumentFixture(t);
    const result = spawn.sync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), args);
  });

  test(`${workspace}: forwards ordinary arguments through a Windows command shim`, { skip: process.platform !== 'win32' }, async t => {
    const { script, shim } = await argumentFixture(t);
    await writeFile(shim, '@"%CLASSIFARR_TEST_NODE%" "%CLASSIFARR_TEST_SCRIPT%" %*\r\n');
    const options = {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, CLASSIFARR_TEST_NODE: process.execPath, CLASSIFARR_TEST_SCRIPT: script },
    };
    if (workspace === 'server') {
      const result = await require('execa')(shim, args, options);
      assert.deepEqual(JSON.parse(result.stdout), args);
    } else {
      const result = spawn.sync(shim, args, options);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), args);
    }
  });
}

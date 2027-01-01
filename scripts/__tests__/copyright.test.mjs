/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkCopyright, copyrightYear, noticeProblem, updateCopyright } from '../copyright-notice.mjs';

const scripts = path.resolve(import.meta.dirname, '..');
const notice = (years, owner = 'Classifarr Contributors') => `/* Classifarr - Copyright (C) ${years} ${owner} - GPL-3.0 */\n`;
let root;
const file = (name, content) => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), content);
};
const read = name => readFileSync(path.join(root, name), 'utf8');

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'classifarr-copyright-'));
  file('COPYRIGHT.md', 'Classifarr\n\nCopyright (C) 2024-2026 Classifarr Contributors\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('a notice stays valid after the year changes', () => {
  for (const years of ['2024', '2024-2025', '2024-2026', '2024-2027']) assert.equal(noticeProblem(notice(years), 2027), null, years);
});

test('a missing, foreign, future or reversed notice is refused', () => {
  for (const content of ['export const a = 1;\n', notice('2024-2028'), notice('2025'), notice('2023-2026'), notice('2024-2023'),
    notice('2024-2026', 'cloudbyday90'), notice('2024-2026', 'Someone Else'), `${'\n'.repeat(10)}${notice('2024-2026')}`]) {
    assert.equal(typeof noticeProblem(content, 2027), 'string', content);
  }
});

test('the year comes from UTC, like the clock of the hosted checks', () => {
  assert.equal(copyrightYear(new Date('2026-12-31T23:59:59Z')), 2026);
  assert.equal(copyrightYear(new Date('2027-01-01T00:00:00Z')), 2027);
});

test('the yearly update changes the project notice and leaves valid files alone', () => {
  file('scripts/old.mjs', notice('2024-2026'));
  file('database/migrations/001_old.sql', '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0\nSELECT 1;\n');
  assert.deepEqual(updateCopyright({ root, year: 2027 }), { added: [], corrected: [], project: true });
  assert.match(read('COPYRIGHT.md'), /Copyright \(C\) 2024-2027 Classifarr Contributors/);
  assert.equal(read('scripts/old.mjs'), notice('2024-2026'));
  assert.match(read('database/migrations/001_old.sql'), /2024-2026/);
  assert.deepEqual(updateCopyright({ root, year: 2027 }), { added: [], corrected: [], project: false }, 'a second run changes nothing');
});

test('the update repairs what the check refuses, and only the notice itself', () => {
  const template = 'export const text = "Copyright (C) 2025 cloudbyday90";\n';
  file('scripts/owner.mjs', notice('2024-2025', 'cloudbyday90') + template);
  file('scripts/future.mjs', notice('2024-2031'));
  file('scripts/tool.mjs', '#!/usr/bin/env node\nconsole.log(1);\n');
  file('client/src/views/New.vue', '<template><p /></template>\n');
  file('database/migrations/002_new.sql', 'SELECT 2;\n');
  file('scripts/node_modules/other.mjs', 'export {};\n');
  assert.equal(checkCopyright({ root, year: 2027 }).problems.length, 5);

  const result = updateCopyright({ root, year: 2027 });
  assert.deepEqual([result.added.length, result.corrected.length], [3, 2]);
  assert.equal(read('scripts/owner.mjs'), notice('2024-2025') + template);
  assert.equal(read('scripts/future.mjs'), notice('2024-2027'));
  assert.match(read('scripts/tool.mjs'), /^#!\/usr\/bin\/env node\n\/\*[^]*2024-2027 Classifarr Contributors[^]*\*\/\n\nconsole\.log\(1\);\n$/);
  assert.match(read('client/src/views/New.vue'), /^<!--[^]*2024-2027 Classifarr Contributors[^]*-->\n\n<template>/);
  assert.match(read('database/migrations/002_new.sql'), /^-- Classifarr[^]*2024-2027 Classifarr Contributors[^]*\n\nSELECT 2;\n$/);
  assert.equal(read('scripts/node_modules/other.mjs'), 'export {};\n');
  assert.deepEqual(checkCopyright({ root, year: 2027 }), { checked: 5, problems: [] });
});

test('the check also covers the project notice and reports a check without files', () => {
  file('COPYRIGHT.md', 'Classifarr\n');
  file('scripts/old.mjs', notice('2024-2026'));
  assert.match(checkCopyright({ root, year: 2027 }).problems.join(), /COPYRIGHT\.md/);
  assert.throws(() => updateCopyright({ root, year: 2027 }), /COPYRIGHT\.md/);
  rmSync(path.join(root, 'scripts'), { recursive: true });
  assert.throws(() => checkCopyright({ root, year: 2027 }), /no files/i);
});

test('the real project passes now and in later years', () => {
  const clock = path.join(root, 'clock.mjs');
  for (const year of [2027, 2030]) {
    writeFileSync(clock, `const Real = Date; globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super('${year}-06-01T00:00:00Z'); } };`);
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(clock).href, path.join(scripts, 'check-copyright.mjs')],
      { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /PASSED \(\d{4} files checked\)/);
  }
});

test('the commands work on the given folder', () => {
  file('scripts/tool.mjs', 'console.log(1);\n');
  const run = name => spawnSync(process.execPath, [path.join(scripts, name), root], { encoding: 'utf8' });
  const refused = run('check-copyright.mjs');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /tool\.mjs/);
  assert.equal(run('update-copyright.mjs').status, 0);
  assert.equal(run('check-copyright.mjs').status, 0);
});

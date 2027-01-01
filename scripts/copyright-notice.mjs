/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const FIRST_YEAR = 2024;
const OWNER = 'Classifarr Contributors';
const PROJECT_NOTICE = 'COPYRIGHT.md';
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const FILE_PATTERNS = [
  'server/**/*.js',
  'client/src/**/*.{js,vue}',
  'database/migrations/**/*.sql',
  'scripts/**/*.{js,mjs,cjs}',
];
const IGNORED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const NOTICE_LINES = 10;
const NOTICE = /Copyright \(C\) (\d{4})(?:-(\d{4}))? (cloudbyday90|Classifarr Contributors)/;

const TEXT = [
  'Classifarr - AI-powered media classification for the *arr ecosystem',
  null,
  '',
  'This program is free software: you can redistribute it and/or modify',
  'it under the terms of the GNU General Public License as published by',
  'the Free Software Foundation, either version 3 of the License, or',
  '(at your option) any later version.',
  '',
  'This program is distributed in the hope that it will be useful,',
  'but WITHOUT ANY WARRANTY; without even the implied warranty of',
  'MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the',
  'GNU General Public License for more details.',
  '',
  'You should have received a copy of the GNU General Public License',
  'along with this program. If not, see <https://www.gnu.org/licenses/>.',
];
const STYLES = {
  '.vue': { open: '<!--\n', line: '  ', close: '-->\n' },
  '.sql': { open: '', line: '-- ', close: '' },
  default: { open: '/*\n', line: ' * ', close: ' */\n' },
};

/** UTC, so that a PC and the hosted checks agree on the year on New Year's Eve. */
export const copyrightYear = (now = new Date()) => now.getUTCFullYear();

const years = last => (last > FIRST_YEAR ? `${FIRST_YEAR}-${last}` : `${FIRST_YEAR}`);
const statement = last => `Copyright (C) ${years(last)} ${OWNER}`;
const firstLines = content => content.split('\n').slice(0, NOTICE_LINES).join('\n');
const isAllowedYear = (last, year) => last >= FIRST_YEAR && last <= year;

/**
 * Says what is wrong with the notice of a file, or null. The last year may be any year up to the current one: it
 * tells when the file last changed, so an unchanged file keeps its notice when a new year begins.
 */
export function noticeProblem(content, year) {
  const found = firstLines(content).match(NOTICE);
  if (!found) return 'No copyright notice found';
  const [text, first, last = first, owner] = found;
  if (owner !== OWNER) return `Expected owner "${OWNER}", found ${text}`;
  if (Number(first) !== FIRST_YEAR || !isAllowedYear(Number(last), year)) return `Expected years from ${FIRST_YEAR} to at most ${year}, found ${text}`;
  return null;
}

function listFiles(root) {
  const exclude = entry => entry.split(/[\\/]/).some(folder => IGNORED_FOLDERS.has(folder));
  const files = FILE_PATTERNS.flatMap(pattern => globSync(pattern, { cwd: root, exclude }));
  if (files.length === 0) throw new Error('No files to check for a copyright notice.');
  return files;
}

export function checkCopyright({ root = PROJECT_ROOT, year = copyrightYear() } = {}) {
  const files = listFiles(root);
  const problems = [...files, PROJECT_NOTICE].flatMap(file => {
    const problem = noticeProblem(readFileSync(path.join(root, file), 'utf8'), year);
    return problem ? [`${file}: ${problem}`] : [];
  });
  return { checked: files.length, problems };
}

function withNotice(content, extension, year) {
  const style = STYLES[extension] ?? STYLES.default;
  const lines = TEXT.map(text => `${style.line}${text ?? statement(year)}`.trimEnd());
  const notice = `${style.open}${lines.join('\n')}\n${style.close}\n`;
  const [shebang = ''] = content.match(/^#![^\n]*(?:\n|$)/) ?? [];
  const start = shebang && !shebang.endsWith('\n') ? `${shebang}\n` : shebang;
  return start + notice + content.slice(shebang.length).replace(/^(?:\r?\n)+/, '');
}

function corrected(content, year) {
  const [text, first, last = first] = firstLines(content).match(NOTICE);
  return content.replace(text, () => statement(isAllowedYear(Number(last), year) ? Number(last) : year));
}

/** Gives the project notice the current year, and repairs only those files that the check refuses. */
export function updateCopyright({ root = PROJECT_ROOT, year = copyrightYear() } = {}) {
  const result = { added: [], corrected: [], project: false };
  const files = listFiles(root);
  const projectFile = path.join(root, PROJECT_NOTICE);
  const before = readFileSync(projectFile, 'utf8');
  if (!NOTICE.test(before)) throw new Error(`${PROJECT_NOTICE} has no copyright notice to update.`);
  const after = before.replace(NOTICE, () => statement(year));
  if (after !== before) {
    writeFileSync(projectFile, after, 'utf8');
    result.project = true;
  }
  for (const file of files) {
    const target = path.join(root, file);
    const content = readFileSync(target, 'utf8');
    if (!noticeProblem(content, year)) continue;
    const exists = NOTICE.test(firstLines(content));
    writeFileSync(target, exists ? corrected(content, year) : withNotice(content, path.extname(file), year), 'utf8');
    result[exists ? 'corrected' : 'added'].push(file);
  }
  return result;
}

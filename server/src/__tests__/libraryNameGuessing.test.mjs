/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import { findLibraryNameGuesses } from './helpers/libraryNameGuesses.mjs';

const SOURCE = new URL('../', import.meta.url);
const FOLDERS = ['routes', 'services', 'utils'];
// Each entry needs a reason. An entry that no longer occurs in the source fails the test, so that it gets removed.
const KNOWN = {
  // Recognizes the placeholder for "no library"; it says nothing about a real library.
  'services/policyRuntimeEvidenceProjection.mjs': [
    "normalizeString(value.libraryName ?? value.library ?? signal.value).toLowerCase() !== 'unknown library'",
  ],
};

describe('guesses from a library name', () => {
  test.each([
    ['a word in the name', "const kids = library.name.toLowerCase().includes('kids');"],
    ['the whole name', "if (library.name === 'Anime') pick(library);"],
    ['a name column of a query result', "if (row.library_name !== 'Movies') skip();"],
    ['a pattern', 'const found = /holiday|christmas/i.test(library.name);'],
    ['a copy of the name', "const text = String(library.name).trim().toLowerCase(); if (text.startsWith('kids')) pick();"],
    ['a destructured name', "const { name } = library; if (name.includes('anime')) pick();"],
    ['a list of words', "const WORDS = ['kids', 'family']; const kids = WORDS.some(word => library.name.includes(word));"],
    ['the entries of a list of libraries', "const best = libraries.find(entry => entry.name.toLowerCase().includes('movies'));"],
    ['a loop over libraries', "for (const entry of libraries) { if (entry.name === 'Series') pick(entry); }"],
    ['the words of the name', "const words = new Set(library.name.split(' ')); if (words.has('anime')) pick();"],
    ['a table of names', "const TYPES = { anime: 'series', kids: 'movie' }; const type = TYPES[library.name.toLowerCase()];"],
    ['a switch', "switch (library.name) { case 'Anime': pick(); break; default: }"],
    ['a query on the joined table', "db.query(`SELECT l.id FROM libraries l WHERE l.name ILIKE '%anime%'`);"],
    ['a query on the table itself', "db.query(\"SELECT id FROM libraries WHERE is_active AND LOWER(name) = 'movies'\");"],
  ])('finds a comparison with %s', (_kind, code) => {
    expect(findLibraryNameGuesses(code)).toHaveLength(1);
  });

  test.each([
    ['showing it', 'const text = `Placed in ${library.name}`; logger.info("Placed", { library: library.name });'],
    ['sorting by it', 'libraries.sort((a, b) => a.name.localeCompare(b.name));'],
    ['sorting by it in a query', "db.query(`SELECT id, name FROM libraries WHERE media_type = 'movie' ORDER BY name`);"],
    ['checking that it is there', "if (!library.name || library.name === '' || typeof library.name !== 'string') throw new Error('Name missing');"],
    ['checking its length', 'if (library.name.length > 255) throw new Error("Name too long");'],
    ['comparing it with other data', 'const same = libraries.find(entry => entry.name.toLowerCase() === folder.name.toLowerCase());'],
    ['searching what the operator typed', 'const hits = libraries.filter(entry => entry.name.toLowerCase().includes(query.toLowerCase()));'],
    ['looking it up as a query value', "db.query('SELECT id FROM libraries WHERE name = $1', [library.name]);"],
    ['the media type', "if (library.media_type === 'movie') pick();"],
    ['the name of something else', "if (genre.name === 'Animation') pick(); if (error.name === 'AbortError') stop();"],
  ])('allows %s', (_kind, code) => {
    expect(findLibraryNameGuesses(code)).toEqual([]);
  });

  test('are made nowhere in the server', () => {
    const guesses = {};
    let files = 0;
    for (const folder of FOLDERS) {
      const base = new URL(`${folder}/`, SOURCE);
      for (const name of readdirSync(base, { recursive: true })) {
        const file = `${folder}/${name.replaceAll('\\', '/')}`;
        if (!file.endsWith('.mjs')) continue;
        files += 1;
        const code = readFileSync(new URL(file, SOURCE), 'utf8');
        const found = /librar|\blib\b/i.test(code) ? findLibraryNameGuesses(code) : [];
        if (found.length) guesses[file] = found;
      }
    }
    expect(files).toBeGreaterThan(1000);
    expect(guesses).toEqual(KNOWN);
  }, 120_000);
});

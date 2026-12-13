#!/usr/bin/env node
/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * Migration filename validation:
 * - Legacy numeric migrations are allowed only if listed in LEGACY_MIGRATIONS.txt
 *   or LEGACY_MIGRATIONS.md
 * - All new migrations must use timestamp format: YYYYMMDD_HHMMSS_description.sql
 * - Files at or after UUID_PROGRAM_FIRST_MIGRATION follow the UUIDv7 program
 *   rules in migration-rules.mjs (class header, time budget, safe DDL, no
 *   emptying or dropping of tables outside a rebuild file, and rebuild files
 *   only on tables the reference manifest marks for rebuild)
 * - Among the files new since the previous release tag, every file that needs
 *   pre-contract work sorts before every file that does not
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { isUuidProgramMigration } from '../server/src/config/migrationClass.mjs';
import { findReleaseOrderViolation, lintProgramMigration, readReleaseBoundary, rebuildTablesFromManifest } from './migration-rules.mjs';

const migrationsDir = join(import.meta.dirname, '../database/migrations');
const legacyListCandidates = [
  join(migrationsDir, 'LEGACY_MIGRATIONS.txt'),
  join(migrationsDir, 'LEGACY_MIGRATIONS.md')
];
const legacyListPath = legacyListCandidates.find(candidate => fs.existsSync(candidate));

if (!legacyListPath) {
  console.error('Missing legacy allowlist. Looked for:');
  legacyListCandidates.forEach(candidate => console.error(`  - ${candidate}`));
  process.exit(1);
}

function parseLegacyAllowlist(contents, filename) {
  const lines = contents.split(/\r?\n/).map(line => line.trim());

  if (filename.endsWith('.md')) {
    return lines
      .filter(line => /^\d{3}_.*\.sql$/.test(line));
  }

  return lines.filter(Boolean);
}

const legacyAllowlist = new Set(
  parseLegacyAllowlist(fs.readFileSync(legacyListPath, 'utf8'), legacyListPath)
);

const files = fs.readdirSync(migrationsDir)
  .filter(name => name.endsWith('.sql'));

const numericPattern = /^\d{3}_.*\.sql$/;
const timestampPattern = /^\d{8}_\d{6}_.+\.sql$/;

const unexpectedNumeric = [];
const invalidNames = [];

for (const file of files) {
  if (timestampPattern.test(file)) {
    continue;
  }
  if (numericPattern.test(file)) {
    if (!legacyAllowlist.has(file)) {
      unexpectedNumeric.push(file);
    }
    continue;
  }
  invalidNames.push(file);
}

if (unexpectedNumeric.length || invalidNames.length) {
  if (unexpectedNumeric.length) {
    console.error('New numeric migrations are not allowed:');
    unexpectedNumeric.forEach(file => console.error(`  - ${file}`));
  }
  if (invalidNames.length) {
    console.error('Invalid migration filename(s):');
    invalidNames.forEach(file => console.error(`  - ${file}`));
  }
  console.error('Use timestamped migrations: YYYYMMDD_HHMMSS_description.sql');
  process.exit(1);
}

const missingLegacy = [...legacyAllowlist].filter(name => !files.includes(name));
if (missingLegacy.length) {
  console.warn('Legacy allowlist contains missing files:');
  missingLegacy.forEach(file => console.warn(`  - ${file}`));
}

// PostgreSQL silently truncates unquoted identifiers at 63 bytes. Two long
// constraints in a single migration can therefore collide only at runtime,
// after a container has started. Existing migrations may deliberately use a
// long, but unique, name; reject only the unsafe collision after truncation.
const POSTGRES_IDENTIFIER_MAX_BYTES = 63;
const effectiveConstraintNames = new Map();
for (const file of files) {
  const contents = fs.readFileSync(join(migrationsDir, file), 'utf8');
  const constraintPattern = /\bCONSTRAINT\s+([A-Za-z_][A-Za-z0-9_$]*)/giu;
  for (const match of contents.matchAll(constraintPattern)) {
    const constraintName = match[1];
    const precedingSql = contents.slice(Math.max(0, (match.index || 0) - 16), match.index || 0);
    if (/\b(?:DROP|VALIDATE)\s+$/iu.test(precedingSql)) {
      continue;
    }

    const effectiveName = constraintName.slice(0, POSTGRES_IDENTIFIER_MAX_BYTES);
    const key = `${file}\u0000${effectiveName}`;
    const existing = effectiveConstraintNames.get(key);
    if (existing && existing !== constraintName) {
      console.error(
        `Migration constraint-name collision after PostgreSQL's ${POSTGRES_IDENTIFIER_MAX_BYTES}-byte truncation:\n` +
        `  - ${file}: ${existing}\n` +
        `  - ${file}: ${constraintName}`
      );
      process.exit(1);
    }
    effectiveConstraintNames.set(key, constraintName);
  }
}

console.log('Migration naming check passed.');

// UUIDv7 program rules. Earlier files are exempt and are never edited. A rebuild file may touch
// only tables the reference manifest marks "strategy": "rebuild".
const manifestPath = join(import.meta.dirname, '../database/schema/reference-manifest.json');
let rebuildTables;
try {
  rebuildTables = rebuildTablesFromManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
} catch (error) {
  console.error(`Could not read the reference manifest ${manifestPath}: ${error.message}`);
  process.exit(1);
}
const programFiles = files.filter(file => isUuidProgramMigration(file)).sort();
const programProblems = programFiles.flatMap(file =>
  lintProgramMigration(fs.readFileSync(join(migrationsDir, file), 'utf8'), { rebuildTables })
    .map(problem => `  - ${file}: ${problem}`));
if (programProblems.length) {
  console.error('Migration program rule check FAILED (docs/architecture/uuidv7-migration-runner-rules-design.md):');
  programProblems.forEach(problem => console.error(problem));
  process.exit(1);
}
console.log(`Migration program rule check passed (${programFiles.length} file(s) in regime).`);

// Release order: compared with the newest earlier release tag, a new file that needs a reconciled
// domain or a backup may not sort after a new file that needs neither: the backup taken before
// it must hold exactly the previous release's schema. Only CI enforces this; the runner cannot
// see release boundaries, and an upgrade that skips a release applies both releases in one run.
const repositoryRoot = join(import.meta.dirname, '..');
const git = args => {
  const result = spawnSync('git', args, { cwd: repositoryRoot, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  return { status: result.error ? 1 : result.status, stdout: result.stdout ?? '' };
};
const boundary = readReleaseBoundary(git);
if (boundary.skipped) {
  console.log(`Migration release order check skipped: ${boundary.skipped} (fetch full history and tags to run it).`);
} else {
  const current = Object.fromEntries(files.map(file => [file, fs.readFileSync(join(migrationsDir, file), 'utf8')]));
  const violation = findReleaseOrderViolation(current, boundary.files);
  if (violation) {
    console.error(`Migration release order check FAILED against ${boundary.tag} (docs/migrations.md):`);
    console.error(`  - ${violation.gated} needs pre-contract work but sorts after ${violation.before}, which does not.`);
    console.error('  Rename the gated file to sort first, or ship the other file in an earlier release.');
    process.exit(1);
  }
  const added = files.filter(file => !boundary.files.includes(file)).length;
  console.log(`Migration release order check passed (${added} file(s) new since ${boundary.tag}).`);
}

// ---------------------------------------------------------------------------
// Schema snapshot integrity: verify critical infrastructure is present in
// current.sql so the fast-path fresh-install path produces a working DB.
// This catches the class of bug where a migration creates/repairs an object
// but the snapshot is not regenerated afterwards.
// ---------------------------------------------------------------------------
const snapshotPath = join(import.meta.dirname, '../database/schema/current.sql');

const REQUIRED_SNAPSHOT_MARKERS = [
  {
    pattern: /idx_embeddings_hnsw\b/,
    label: 'text HNSW vector index (idx_embeddings_hnsw) on classification_embeddings',
    hint: 'Created by 031_add_rag_embeddings.sql and repaired by 20260218_150000_backfill_missing_rag_text_hnsw_index.sql',
  },
  {
    pattern: /idx_embeddings_image_hnsw\b/,
    label: 'image HNSW vector index (idx_embeddings_image_hnsw) on classification_embeddings',
    hint: 'Created by 20260204_130648_add_image_embedding_columns.sql',
  },
];

let snapshotContent;
try {
  snapshotContent = fs.readFileSync(snapshotPath, 'utf8');
} catch (_err) {
  console.error(`Could not read schema snapshot: ${snapshotPath}`);
  console.error('Run `npm run db:dump-schema:live` or `npm run db:dump-schema` to generate it.');
  process.exit(1);
}

const snapshotErrors = [];
for (const { pattern, label, hint } of REQUIRED_SNAPSHOT_MARKERS) {
  if (!pattern.test(snapshotContent)) {
    snapshotErrors.push(`  - Missing: ${label}\n    Hint: ${hint}`);
  }
}

if (snapshotErrors.length) {
  console.error('Schema snapshot integrity check FAILED.');
  console.error('The following required objects are absent from database/schema/current.sql:');
  snapshotErrors.forEach(e => console.error(e));
  console.error('');
  console.error('Fix: run `npm run db:dump-schema:live` (or `npm run db:dump-schema` for a clean rebuild),');
  console.error('then commit the updated database/schema/current.sql.');
  process.exit(1);
}

console.log('Schema snapshot integrity check passed.');

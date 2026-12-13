/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import {
  CONTRACT_PRECONDITION_SQLSTATE,
  GATED_MIGRATION_CLASSES,
  MIGRATION_CLASSES,
  UUID_PROGRAM_FIRST_MIGRATION,
  findGatedOrderViolation,
  isGatedMigrationClass,
  isUuidProgramMigration,
  parseMigrationClassHeader,
  requiresPreContractWork,
} from '../config/migrationClass.mjs';
import { compareMigrations } from '../config/migrations.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const withHeader = line => `${LICENCE}\n${line}\nSELECT 1;\n`;
const parse = line => parseMigrationClassHeader(withHeader(line));
const reason = line => parse(line).reason;

describe('regime boundary', () => {
  const files = fs.readdirSync(path.resolve(import.meta.dirname, '../../../database/migrations'))
    .filter(name => name.endsWith('.sql')).sort(compareMigrations);

  test('the boundary is the first program file; every earlier migration is exempt', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain(UUID_PROGRAM_FIRST_MIGRATION);
    const programFiles = files.filter(name => isUuidProgramMigration(name));
    expect(programFiles[0]).toBe(UUID_PROGRAM_FIRST_MIGRATION);
    expect(files.slice(0, files.indexOf(UUID_PROGRAM_FIRST_MIGRATION)).filter(name => isUuidProgramMigration(name))).toEqual([]);
  });

  test('files after the boundary are in regime and numeric names never are', () => {
    expect(isUuidProgramMigration('20261211_202316_next_program_file.sql')).toBe(true);
    expect(isUuidProgramMigration('20270101_000000_pilot_expand.sql')).toBe(true);
    expect(isUuidProgramMigration('20261211_202315_aaa_same_second_before.sql')).toBe(false);
    expect(isUuidProgramMigration('20261122_200001_first_program_file.sql')).toBe(false);
    expect(isUuidProgramMigration('20261122_200000_zz_same_second_as_newest.sql')).toBe(false);
    expect(isUuidProgramMigration('20261122_195959_earlier.sql')).toBe(false);
    expect(isUuidProgramMigration('999_numeric.sql')).toBe(false);
    expect(isUuidProgramMigration('current.sql')).toBe(false);
  });

  test('a pinned file name boundary admits that file and later ones only', () => {
    const pinned = '20270105_120000_pilot_expand.sql';
    expect(isUuidProgramMigration(pinned, pinned)).toBe(true);
    expect(isUuidProgramMigration('20270105_120000_pilot_zz.sql', pinned)).toBe(true);
    expect(isUuidProgramMigration('20270105_120000_pilot_aa.sql', pinned)).toBe(false);
    expect(isUuidProgramMigration('20270105_115959_late_main_fix.sql', pinned)).toBe(false);
    expect(isUuidProgramMigration('20270105_120001_next.sql', pinned)).toBe(true);
  });

  test('the boundary agrees with runner ordering over every existing file', () => {
    for (const name of files) {
      expect(isUuidProgramMigration(name)).toBe(compareMigrations(name, UUID_PROGRAM_FIRST_MIGRATION) >= 0);
    }
  });
});

describe('class header parser', () => {
  test.each([
    ['-- classifarr-migration: class=additive', { migrationClass: 'additive', domain: null, requires: [], gated: false }],
    ['-- classifarr-migration: class=additive domain=history', { migrationClass: 'additive', domain: 'history', requires: [], gated: false }],
    ['-- classifarr-migration: class=expand domain=pilot_logs', { migrationClass: 'expand', domain: 'pilot_logs', requires: [], gated: false }],
    ['-- classifarr-migration: class=contract domain=pilot_logs requires=reconcile:pilot_logs,dump',
      { migrationClass: 'contract', domain: 'pilot_logs', requires: ['reconcile:pilot_logs', 'dump'], gated: true }],
    ['-- classifarr-migration: requires=dump domain=queue class=tighten',
      { migrationClass: 'tighten', domain: 'queue', requires: ['dump'], gated: true }],
    ['-- classifarr-migration: class=tighten domain=queue2   ', { migrationClass: 'tighten', domain: 'queue2', requires: [], gated: true }],
    ['-- classifarr-migration: class=rebuild domain=pilot_logs', { migrationClass: 'rebuild', domain: 'pilot_logs', requires: [], gated: true }],
    ['-- classifarr-migration: class=rebuild domain=pilot_logs requires=dump',
      { migrationClass: 'rebuild', domain: 'pilot_logs', requires: ['dump'], gated: true }],
  ])('accepts %s', (line, header) => {
    const parsed = parse(line);
    expect(parsed).toEqual({ ok: true, header });
    expect(Object.isFrozen(parsed.header)).toBe(true);
    expect(Object.isFrozen(parsed.header.requires)).toBe(true);
  });

  test('accepts CRLF line endings and a byte order mark', () => {
    const parsed = parseMigrationClassHeader(`﻿${LICENCE}\r\n-- classifarr-migration: class=additive\r\nSELECT 1;\r\n`);
    expect(parsed.ok).toBe(true);
  });

  test.each([
    ['missing header', 'CREATE TABLE t (id integer);', 'header_missing'],
    ['header on line 3', '-- comment\n-- classifarr-migration: class=additive', 'header_missing'],
    ['wrong prefix case', '-- Classifarr-Migration: class=additive', 'header_missing'],
    ['no space after colon', '-- classifarr-migration:class=additive', 'header_malformed'],
    ['empty body', '-- classifarr-migration:', 'header_malformed'],
    ['double space after colon', '-- classifarr-migration:  class=additive', 'header_malformed'],
    ['token without value', '-- classifarr-migration: class=', 'header_malformed'],
    ['bare token', '-- classifarr-migration: additive', 'header_malformed'],
    ['unknown class', '-- classifarr-migration: class=destructive', 'class_unknown'],
    ['class in upper case', '-- classifarr-migration: class=Expand domain=x', 'class_unknown'],
    ['missing class', '-- classifarr-migration: domain=pilot_logs', 'class_missing'],
    ['unknown key', '-- classifarr-migration: class=additive owner=me', 'key_unknown'],
    ['duplicate class', '-- classifarr-migration: class=additive class=expand', 'key_duplicate'],
    ['duplicate domain', '-- classifarr-migration: class=expand domain=a domain=b', 'key_duplicate'],
    ['domain with hyphen', '-- classifarr-migration: class=expand domain=pilot-logs', 'domain_invalid'],
    ['domain with capitals', '-- classifarr-migration: class=expand domain=Pilot', 'domain_invalid'],
    ['domain starting with a digit', '-- classifarr-migration: class=expand domain=1pilot', 'domain_invalid'],
    ['domain with a trailing underscore', '-- classifarr-migration: class=expand domain=pilot_', 'domain_invalid'],
    ['domain with doubled underscores', '-- classifarr-migration: class=expand domain=pilot__logs', 'domain_invalid'],
    ['domain longer than an identifier', `-- classifarr-migration: class=expand domain=${'a'.repeat(64)}`, 'domain_invalid'],
    ['expand without domain', '-- classifarr-migration: class=expand', 'domain_required'],
    ['contract without domain', '-- classifarr-migration: class=contract requires=dump', 'domain_required'],
    ['tighten without domain', '-- classifarr-migration: class=tighten', 'domain_required'],
    ['rebuild without domain', '-- classifarr-migration: class=rebuild', 'domain_required'],
    ['rebuild requiring a reconcile domain', '-- classifarr-migration: class=rebuild domain=x requires=reconcile:x', 'requires_reconcile_not_allowed'],
    ['rebuild requiring a reconcile domain and a dump', '-- classifarr-migration: class=rebuild domain=x requires=dump,reconcile:y', 'requires_reconcile_not_allowed'],
    ['requires on an ungated class', '-- classifarr-migration: class=expand domain=x requires=dump', 'requires_not_gated'],
    ['requires on additive', '-- classifarr-migration: class=additive requires=dump', 'requires_not_gated'],
    ['empty requires entry', '-- classifarr-migration: class=contract domain=x requires=dump,', 'requires_invalid'],
    ['duplicate requires entry', '-- classifarr-migration: class=contract domain=x requires=dump,dump', 'requires_duplicate'],
    ['unknown gate', '-- classifarr-migration: class=contract domain=x requires=backup', 'gate_unknown'],
    ['dump with an argument', '-- classifarr-migration: class=contract domain=x requires=dump:x', 'requires_invalid'],
    ['reconcile without a domain', '-- classifarr-migration: class=contract domain=x requires=reconcile', 'requires_invalid'],
    ['reconcile with a bad domain', '-- classifarr-migration: class=contract domain=x requires=reconcile:Bad', 'requires_invalid'],
    ['reconcile with two arguments', '-- classifarr-migration: class=contract domain=x requires=reconcile:a:b', 'requires_invalid'],
    ['requires separated by spaces', '-- classifarr-migration: class=contract domain=x requires=dump, reconcile:x', 'header_malformed'],
  ])('rejects %s', (_name, line, expected) => {
    expect(reason(line)).toBe(expected);
    expect(parse(line).ok).toBe(false);
  });

  test('line 1 must be the licence line', () => {
    expect(parseMigrationClassHeader('-- classifarr-migration: class=additive\nSELECT 1;').reason).toBe('licence_line_missing');
    expect(parseMigrationClassHeader('').reason).toBe('licence_line_missing');
    expect(parseMigrationClassHeader(null).reason).toBe('header_missing');
  });
});

describe('class constants', () => {
  test('gated classes are contract, tighten and rebuild, and the reserved SQLSTATE is outside PostgreSQL classes', () => {
    expect(MIGRATION_CLASSES).toEqual(['additive', 'expand', 'contract', 'tighten', 'rebuild']);
    expect(GATED_MIGRATION_CLASSES).toEqual(['contract', 'tighten', 'rebuild']);
    expect(MIGRATION_CLASSES.filter(isGatedMigrationClass)).toEqual(['contract', 'tighten', 'rebuild']);
    expect(CONTRACT_PRECONDITION_SQLSTATE).toMatch(/^CF[0-9A-Z]{3}$/);
  });
});

describe('release ordering rule', () => {
  test('a file needs pre-contract work when its effective requirements are not empty', () => {
    const header = line => parse(line).header;
    expect(requiresPreContractWork(header('-- classifarr-migration: class=contract domain=pilot'))).toBe(true);
    expect(requiresPreContractWork(header('-- classifarr-migration: class=tighten domain=pilot requires=dump'))).toBe(true);
    expect(requiresPreContractWork(header('-- classifarr-migration: class=tighten domain=pilot'))).toBe(false);
    // A rebuild always needs its backup, so it sorts with the gated files.
    expect(requiresPreContractWork(header('-- classifarr-migration: class=rebuild domain=pilot'))).toBe(true);
    expect(requiresPreContractWork(header('-- classifarr-migration: class=expand domain=pilot'))).toBe(false);
    expect(requiresPreContractWork(header('-- classifarr-migration: class=additive'))).toBe(false);
  });

  test('an ungated file before a gated one is the violation; gated files first are fine', () => {
    const entry = (filename, gated) => ({ filename, gated });
    expect(findGatedOrderViolation([])).toBeNull();
    expect(findGatedOrderViolation([entry('a', true), entry('b', true), entry('c', false)])).toBeNull();
    expect(findGatedOrderViolation([entry('a', false), entry('b', false)])).toBeNull();
    expect(findGatedOrderViolation([entry('a', true), entry('b', false), entry('c', false), entry('d', true)]))
      .toEqual({ gated: 'd', before: 'b' });
  });
});
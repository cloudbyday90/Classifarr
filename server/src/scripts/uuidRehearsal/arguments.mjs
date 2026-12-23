/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import { resolve } from 'node:path';

/**
 * Command line of the key-replacement rehearsal. The tool restores into its own disposable
 * PostgreSQL container and never connects to anything else: it accepts a custom-format dump
 * file or the built-in synthetic fixture set, and refuses anything that names a database.
 */

export const DEFAULT_COPIES = 10;
export const MAX_COPIES = 20;
export const MAX_SEED = 999_999;
const CONNECTION_TEXT = /^(?:postgres(?:ql)?|jdbc|tcp|unix):|:\/\/|(?:^|\s)(?:host|hostaddr|port|dbname|user|password|service)=/i;
const CONNECTION_FLAGS = new Set(['--host', '--port', '--url', '--database', '--database-url', '--db', '--dbname',
  '--connection', '--connection-string', '--user', '--username', '--password', '--target']);
const CUSTOM_FORMAT_MAGIC = 'PGDMP';

export class RehearsalRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = 'RehearsalRefusal';
  }
}

export const REHEARSAL_USAGE = [
  'Usage: npm run test:local:uuid-rehearsal -- [--synthetic | --dump <file>] [--copies <k>] [--seed <n>] [--no-interruption]',
  '',
  '  --synthetic         Use the built-in synthetic fixture set (the default).',
  '  --dump <file>       A custom-format pg_dump file (pg_dump -Fc) of a Classifarr database.',
  `  --copies <k>        Amplify to k copies of every clonable row (1 to ${MAX_COPIES}, default ${DEFAULT_COPIES}).`,
  '  --seed <n>          Seed for the interruption points (default: random, recorded in the receipt).',
  '  --no-interruption   Skip the interrupted-migration checks.',
  '',
  'The rehearsal restores into its own disposable PostgreSQL container. It never accepts a',
  'connection string, host or credentials, and it never connects to a running installation.',
].join('\n');

function refuseConnection(value) {
  throw new RehearsalRefusal(`Refusing ${JSON.stringify(String(value).slice(0, 80))}: this rehearsal never connects to a ` +
    'live database. Take a custom-format dump (pg_dump -Fc) and pass it with --dump <file>.');
}

function positiveInteger(flag, value, max) {
  if (!/^[0-9]{1,6}$/.test(String(value ?? ''))) throw new RehearsalRefusal(`${flag} needs a whole number`);
  const number = Number(value);
  if (number < 1 || number > max) throw new RehearsalRefusal(`${flag} must be between 1 and ${max}`);
  return number;
}

/** Reads only the first bytes: a custom-format archive starts with PGDMP. */
export function assertCustomFormatDump(path, { fileSystem = fs } = {}) {
  let stat;
  try {
    stat = fileSystem.statSync(path);
  } catch {
    throw new RehearsalRefusal(`The dump file ${JSON.stringify(path)} does not exist`);
  }
  if (!stat.isFile() || stat.size < CUSTOM_FORMAT_MAGIC.length) throw new RehearsalRefusal('The dump path is not a dump file');
  const handle = fileSystem.openSync(path, 'r');
  try {
    const head = Buffer.alloc(CUSTOM_FORMAT_MAGIC.length);
    fileSystem.readSync(handle, head, 0, head.length, 0);
    if (head.toString('latin1') !== CUSTOM_FORMAT_MAGIC) {
      throw new RehearsalRefusal('The dump file is not a custom-format archive; take it with pg_dump -Fc');
    }
  } finally {
    fileSystem.closeSync(handle);
  }
  return { path, bytes: stat.size };
}

/**
 * Returns `{ source: { kind: 'synthetic' } | { kind: 'dump', path, bytes }, copies, seed, interruption }`
 * or throws RehearsalRefusal. `help: true` when usage was asked for.
 */
export function parseRehearsalArguments(argv, { fileSystem = fs, cwd = process.cwd(),
  randomSeed = () => 1 + Math.floor(Math.random() * MAX_SEED) } = {}) {
  const options = { source: null, copies: DEFAULT_COPIES, seed: null, interruption: true, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = String(argv[index]);
    const [flag, inline] = argument.startsWith('--') && argument.includes('=') ? [argument.slice(0, argument.indexOf('=')), argument.slice(argument.indexOf('=') + 1)] : [argument, undefined];
    const value = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new RehearsalRefusal(`${flag} needs a value`);
      return String(argv[index]);
    };
    if (CONNECTION_FLAGS.has(flag) || CONNECTION_TEXT.test(argument)) refuseConnection(argument);
    if (flag === '--help' || flag === '-h') {
      options.help = true;
    } else if (flag === '--synthetic') {
      if (options.source) throw new RehearsalRefusal('Choose one source: --synthetic or --dump <file>');
      options.source = { kind: 'synthetic' };
    } else if (flag === '--dump') {
      if (options.source) throw new RehearsalRefusal('Choose one source: --synthetic or --dump <file>');
      const path = value();
      if (CONNECTION_TEXT.test(path)) refuseConnection(path);
      options.source = { kind: 'dump', ...assertCustomFormatDump(resolve(cwd, path), { fileSystem }) };
    } else if (flag === '--copies' || flag === '-k') {
      options.copies = positiveInteger('--copies', value(), MAX_COPIES);
    } else if (flag === '--seed') {
      options.seed = positiveInteger('--seed', value(), MAX_SEED);
    } else if (flag === '--no-interruption') {
      options.interruption = false;
    } else {
      throw new RehearsalRefusal(`Unknown argument ${JSON.stringify(argument.slice(0, 80))}\n\n${REHEARSAL_USAGE}`);
    }
  }
  options.source ??= { kind: 'synthetic' };
  options.seed ??= randomSeed();
  return options;
}

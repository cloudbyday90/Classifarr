/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parseCommandLine } from './npm-command-parser.mjs';

// Only command positions count. A quoted pattern, echo argument or package
// script named "jest" is not a direct invocation of the Jest executable.
function directJest(words) {
  const command = words[0].value;
  let i = 0;
  if (command === 'npm' || command === 'npx') {
    i++;
    let exec = command === 'npx';
    while (i < words.length) {
      const arg = words[i].value;
      if (arg === '--') { i++; break; }
      if (arg === '--prefix') i++;
      else if (!exec && arg === 'exec') exec = true;
      else if (!arg.startsWith('--prefix=') && !['--no-install', '--yes', '-y'].includes(arg)) break;
      i++;
    }
    if (!exec) return;
  } else if (command === 'node') {
    i++;
  }
  const target = words[i]?.value.replaceAll('\\', '/');
  if (!target) return;
  if (command !== 'node' && target === 'jest') return i;
  if (/^(?:\.\/)?(?:server\/)?node_modules\/(?:\.bin\/jest(?:\.cmd)?|jest\/bin\/jest\.js)$/u.test(target)) return i;
}

function runnerArgs(words) {
  if (words[0]?.value !== 'node') return;
  const runner = words[1]?.value.replaceAll('\\', '/');
  if (/^(?:\.\/|\.\.\/)?(?:server\/)?scripts\/run-jest\.mjs$/u.test(runner)) return words.slice(2);
}

// npm appends arguments to the last command. Accept only simple, literal
// script bodies and inspect that runner's defaults without executing it.
function serverDefaults(scripts, script) {
  const body = scripts[script];
  if (typeof body !== 'string') return;
  const last = body.split('&&').at(-1);
  if (!/^[\w\s./:=@%-]+$/u.test(last)) return;
  const command = parseCommandLine(last).commands[0];
  return command && runnerArgs(command.words);
}

function workerOptions(args) {
  let serial;
  let workers;
  for (const [index, token] of args.entries()) {
    const { value } = token;
    if (value === '--') break;
    if (/^(?:--runInBand|--run-in-band|-i)(?:=true)?$/u.test(value)) {
      serial = args[index + 1]?.value === 'false' ? undefined : token;
    }
    if (/^(?:--no-runInBand|--no-run-in-band|(?:--runInBand|--run-in-band|-i)=false)$/u.test(value)) serial = undefined;
    if (/^(?:--maxWorkers|--max-workers|-w)(?:=|$)/u.test(value)) workers = token;
  }
  return { serial, workers };
}

export function checkJest({ words, reference, check, example }, catalog) {
  const direct = directJest(words);
  if (direct !== undefined) {
    // In prose the bare tool name is often a warning about the unsupported
    // launcher. Fenced commands and inline invocations with arguments count.
    if (example.mention && direct === words.length - 1) return;
    return {
      rule: 'CFJEST001', token: words[direct],
      detail: 'Use node scripts/run-jest.mjs from the repository root for the server ESM setup',
    };
  }

  let defaults = [];
  let args;
  // A plain checklist may be independent. If its only valid reading uses
  // the server package, a worker conflict is still definite in that reading.
  const standaloneServer = example.plain && check?.standaloneManifest === catalog.get('server').manifest;
  if (reference?.directory === 'server' || standaloneServer) {
    const separator = words.findIndex(word => word.value === '--');
    if (separator < 0) return;
    defaults = serverDefaults(catalog.get('server').scripts, reference.script);
    if (!defaults) return;
    args = words.slice(separator + 1);
  } else {
    args = runnerArgs(words);
  }
  if (!args) return;
  const { serial, workers } = workerOptions([...defaults, ...args]);
  if (!serial || !workers) return;
  // Point at the user's conflicting flag, never at an offset in package.json.
  const token = args.findLast(arg => arg === serial || arg === workers);
  if (!token) return;
  return {
    rule: 'CFJEST002', token,
    detail: 'Jest cannot combine --runInBand with --maxWorkers. Use one option, including any script defaults',
  };
}

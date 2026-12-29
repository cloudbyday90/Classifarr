/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

// undefined means the example starts at the repository root by convention.
// null means an unknown path. Keep a literal nested package distinct so a
// repeated cd or relative --prefix cannot be mistaken for a dynamic path.
function changeDirectory(current, path) {
  if (current === null || !path || /^[\\/]/u.test(path)) return null;
  const parts = current && current !== '.' ? current.split('/') : [];
  for (const part of path.split(/[\\/]/u)) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length) parts.pop();
    else if ((part === 'server' || part === 'client') && parts.length < 2) parts.push(part);
    else return null;
  }
  return parts.join('/') || '.';
}

function literal(word) {
  return word?.replace(/^(["'])(.*)\1$/u, '$2');
}

export const scriptCommands = new Set([
  'run', 'run-script', 'rum', 'urn', 'test', 't', 'tst', 'start', 'stop', 'restart',
]);

function npmReference(words, cwd) {
  let command;
  let name;
  let prefix;
  for (let i = 1; i < words.length; i++) {
    const { value, offset } = words[i];
    const word = literal(value);
    if (word === '--') break; // Everything after this belongs to the script.
    if (word === '--prefix' || word.startsWith('--prefix=')) {
      if (prefix !== undefined) return;
      prefix = word === '--prefix' ? literal(words[++i]?.value) : literal(word.slice(9));
      if (!prefix) return;
      continue;
    } else if (['--silent', '-s', '--quiet', '--verbose'].includes(word)) {
      continue;
    } else if (word.startsWith('-')) {
      // Optional scripts, workspaces and unfamiliar npm options need more context.
      return;
    } else if (!command) {
      if (!scriptCommands.has(word)) return;
      command = word;
      if (['run', 'run-script', 'rum', 'urn'].includes(word)) continue;
    } else if (name) {
      continue;
    } else if (!/^[\w.:@/-]+$/u.test(word) || word === '...') {
      return;
    }
    const script = command === 't' || command === 'tst' ? 'test' : word;
    name = { script, offset: offset + (word === value ? 0 : 1), length: word.length };
  }
  if (!name) return;
  return {
    ...name, command,
    directory: prefix ? changeDirectory(cwd, prefix) : (cwd === undefined ? '.' : cwd),
    implicit: !prefix && cwd === undefined,
  };
}

// Recognize literal commands, not general shell syntax. Quoted arguments stay
// together so a quoted "&& npm run ..." never becomes a second command.
export function parseCommandLine(text, state = {}) {
  let { cwd, failedCd } = state;
  const commands = [];
  let words = [];
  function visit() {
    let start = 0;
    while (/^[A-Za-z_]\w*=(?:[\w./:@+-]*|"[^"$`]*"|'[^']*')$/u.test(words[start]?.value ?? '')) start++;
    const args = words.slice(start);
    const command = args[0]?.value;
    if (command === 'cd') {
      const target = args.length === 2 ? changeDirectory(cwd, literal(args[1].value)) : null;
      // A failed cd does not move the shell. Carry its error to the next
      // npm command, then resolve later lines from the last valid directory.
      failedCd = target?.includes('/') ? target : undefined;
      if (!failedCd) cwd = target;
    } else if (command) {
      // npm configuration in the environment can change the package or
      // make a missing script optional. Leave such commands for review.
      const configured = words.slice(0, start).some(({ value }) => /^npm_config_/iu.test(value));
      const reference = command === 'npm' && !configured ? npmReference(args, cwd) : undefined;
      if (reference && failedCd) {
        reference.directory = failedCd;
        reference.implicit = false;
      }
      if (command === 'npm') failedCd = undefined;
      commands.push({ words: args, reference });
    }
    words = [];
  }

  const tokens = /(?:(?:--prefix|[A-Za-z_]\w*)=)?(?:"[^"]*"|'[^']*')|&&|[^\s"'&|;]+|[^\s]/gu;
  for (const token of text.matchAll(tokens)) {
    const word = token[0];
    if (word.startsWith('#')) break;
    if (!words.length && word === '$') continue;
    if (word === '&&' || word === ';') {
      visit();
    } else if (['&', '|', '"', "'"].includes(word)) {
      break;
    } else {
      words.push({ value: word, offset: token.index });
    }
  }
  visit();
  return { state: { cwd, failedCd }, commands };
}

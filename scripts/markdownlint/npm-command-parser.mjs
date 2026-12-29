/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

// undefined means the example starts at the repository root by convention.
// null means the directory is unknown. Never ask the filesystem to resolve it.
function changeDirectory(current, path) {
  if (current === null || !path || /^[\\/]/u.test(path)) return null;
  let directory = current ?? '.';
  for (const part of path.split(/[\\/]/u)) {
    if (!part || part === '.') continue;
    if (part === '..' && directory !== '.') directory = '.';
    else if (directory === '.' && (part === 'server' || part === 'client')) directory = part;
    else return null;
  }
  return directory;
}

function literal(word) {
  return word?.replace(/^(["'])(.*)\1$/u, '$2');
}

function npmReference(words, cwd, lifecycle = false) {
  let run = false;
  let name;
  let prefix;
  for (let i = 1; i < words.length; i++) {
    const word = literal(words[i][0]);
    if (word === '--') break; // Everything after this belongs to the script.
    if (word === '--prefix' || word.startsWith('--prefix=')) {
      if (prefix !== undefined) return;
      prefix = word === '--prefix' ? literal(words[++i]?.[0]) : literal(word.slice(9));
      if (!prefix) return;
    } else if (['--silent', '-s', '--quiet', '--verbose'].includes(word)) {
      continue;
    } else if (word.startsWith('-')) {
      // Optional scripts, workspaces and unfamiliar npm options need more context.
      return;
    } else if (!run) {
      if (word !== 'run' && word !== 'run-script') {
        if (!lifecycle || !['test', 'start', 'stop', 'restart', 't'].includes(word)) return;
        name = { script: word === 't' ? 'test' : word, offset: words[i].index };
      }
      run = true;
    } else if (!name) {
      if (!/^[\w.:@/-]+$/u.test(word) || word === '...') return;
      name = { script: word, offset: words[i].index + (word === words[i][0] ? 0 : 1) };
    }
  }
  if (!name) return;
  return {
    ...name,
    directory: prefix ? changeDirectory(cwd, prefix) : (cwd === undefined ? '.' : cwd),
    implicit: !prefix && cwd === undefined,
  };
}

// Recognize literal commands, not general shell syntax. Quoted arguments stay
// together so a quoted "&& npm run ..." never becomes a second command.
export function parseCommandLine(text, cwd, observe) {
  const references = [];
  let words = [];
  function visit() {
    const command = words[0]?.[0];
    if (command === 'cd') {
      cwd = words.length === 2 ? changeDirectory(cwd, literal(words[1][0])) : null;
    } else {
      const reference = command === 'npm' ? npmReference(words, cwd) : undefined;
      if (reference) references.push(reference);
      if (observe) {
        // Report additional forms to the inventory without extending lint enforcement.
        let start = 0;
        while (/^[A-Za-z_]\w*=[\w./:@+-]+$/u.test(words[start]?.[0] ?? '')) start++;
        if (words[start]?.[0] === 'npm') {
          const invocation = words.slice(start);
          observe(invocation, reference ?? npmReference(invocation, cwd, true), Boolean(reference));
        }
      }
    }
    words = [];
  }

  const tokens = /(?:--prefix=)?(?:"[^"]*"|'[^']*')|&&|[^\s"'&|;]+|[^\s]/gu;
  for (const token of text.matchAll(tokens)) {
    const word = token[0];
    if (word.startsWith('#')) break;
    if (!words.length && word === '$') continue;
    if (word === '&&' || word === ';') {
      visit();
    } else if (['&', '|', '"', "'"].includes(word)) {
      break;
    } else {
      words.push(token);
    }
  }
  visit();
  return { cwd, references };
}

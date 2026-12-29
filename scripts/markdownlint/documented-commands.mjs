/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parseCommandLine } from './npm-command-parser.mjs';
import { checkScript } from './npm-script-catalog.mjs';

const shellLanguages = new Set([
  '', 'bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'pwsh', 'cmd', 'bat', 'text', 'plaintext',
]);

export function isChangelog(path) {
  return path === 'CHANGELOG.md' || path.startsWith('docs/changelog/');
}

function* commandExamples(params) {
  const stack = [...params.parsers.micromark.tokens].reverse();
  while (stack.length) {
    const token = stack.pop();
    if (token.type === 'codeFenced') {
      const info = token.children[0].children.find(child => child.type === 'codeFencedFenceInfo');
      const language = info?.text.toLowerCase() ?? '';
      if (shellLanguages.has(language)) {
        yield {
          form: language || 'unlabeled',
          lines: token.children.filter(child => child.type === 'codeFlowValue'),
          plain: language === 'text' || language === 'plaintext',
        };
      }
    } else if (token.type === 'codeText') {
      const lines = token.children.filter(child => child.type === 'codeTextData');
      const form = token.startLine === token.endLine ? 'inline' : 'wrapped';
      // A bare package name can occur in a dependency list. For launchers
      // without arguments, distinguish standalone commands from prose.
      const mention = lines.some(line => line.text.includes('jest')) && (
        (lines.length === 1 && lines[0].text.trim() === 'jest') ||
        /[a-z]/iu.test(params.lines[token.startLine - 1].slice(0, token.startColumn - 1)) ||
        /[a-z]/iu.test(params.lines[token.endLine - 1].slice(token.endColumn - 1))
      );
      yield { lines, form, mention };
    } else if (token.children) {
      for (let i = token.children.length - 1; i >= 0; i--) stack.push(token.children[i]);
    }
  }
}

// A wrapped code span renders as one command. micromark's positions are relative
// to the body. markdownlint adds front matter to diagnostics automatically.
function sourcePosition(parts, offset) {
  for (const part of parts) {
    if (offset < part.text.length) {
      return { line: part.startLine, column: part.startColumn + offset };
    }
    offset -= part.text.length + 1;
  }
  throw new Error('Command offset outside Markdown source');
}

function classify(catalog, reference, standalone, historical, form, text) {
  const result = checkScript(catalog, reference, standalone);
  // Preserve only the exact inline records. A runnable block or a prefixed
  // command must never spend an allowance meant for a historical mention.
  if (result.status === 'missing' && reference.implicit && form === 'inline' &&
      text === `npm run ${reference.script}` && historical?.get(reference.script) > 0) {
    historical.set(reference.script, historical.get(reference.script) - 1);
    return { status: 'historical' };
  }
  return result;
}

export function* documentedCommands(params, catalog, historical) {
  for (const example of commandExamples(params)) {
    const { form, lines } = example;
    let state;
    for (const parts of form === 'wrapped' ? [lines] : lines.map(line => [line])) {
      const text = parts.map(part => part.text).join(' ');
      if (!/npm|cd|jest/u.test(text)) continue;
      const parsed = parseCommandLine(text, state);
      // Compare a paste with each line run independently from the root.
      const independent = state ? parseCommandLine(text).commands : [];
      state = parsed.state;
      for (const [i, { words, reference }] of parsed.commands.entries()) {
        const check = reference && classify(catalog, reference, independent[i]?.reference, historical, form, text);
        yield { example, words, reference, check, position: offset => sourcePosition(parts, offset) };
      }
    }
  }
}

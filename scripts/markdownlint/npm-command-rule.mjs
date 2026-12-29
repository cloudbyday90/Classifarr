/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { relative } from 'node:path';
import historicalReferences from './historical-npm-references.json' with { type: 'json' };
import { parseCommandLine } from './npm-command-parser.mjs';
import { checkScript, readScriptCatalog } from './npm-script-catalog.mjs';

export const npmAdvisory = 'CFNPM002';
const shellLanguages = new Set([
  '', 'bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'pwsh', 'cmd', 'bat', 'text', 'plaintext',
]);

export function isChangelog(path) {
  return path === 'CHANGELOG.md' || path.startsWith('docs/changelog/');
}

export function* commandExamples(tokens, { includeWrapped = false } = {}) {
  const stack = [...tokens].reverse();
  while (stack.length) {
    const token = stack.pop();
    if (token.type === 'codeFenced') {
      const info = token.children[0].children.find(child => child.type === 'codeFencedFenceInfo');
      const language = info?.text.toLowerCase() ?? '';
      if (shellLanguages.has(language)) {
        yield {
          language,
          lines: token.children.filter(child => child.type === 'codeFlowValue'),
          plain: language === 'text' || language === 'plaintext',
        };
      }
    } else if (token.type === 'codeText') {
      if (token.startLine === token.endLine) {
        const data = token.children.find(child => child.type === 'codeTextData');
        if (data) yield { lines: [data] };
      } else if (includeWrapped) {
        yield { lines: token.children.filter(child => child.type === 'codeTextData'), wrapped: true };
      }
    } else if (token.children) {
      for (let i = token.children.length - 1; i >= 0; i--) stack.push(token.children[i]);
    }
  }
}

function inspectExample({ lines, plain }, catalog, historical, findings) {
  let cwd;
  let reportedMixedDirectories = false;
  for (const line of lines) {
    if (!line.text.includes('npm') && !line.text.includes('cd')) continue;
    const parsed = parseCommandLine(line.text, cwd);
    // A plain-text checklist can mix commands from different directories.
    // If an earlier cd is the only reason a valid standalone command fails,
    // surface the ambiguity. A shell block has one working directory at a time.
    const standalone = plain && cwd !== undefined ? parseCommandLine(line.text).references : [];
    cwd = parsed.cwd;
    for (const [index, reference] of parsed.references.entries()) {
      let finding = checkScript(catalog, reference);
      if (!finding) continue;
      if (standalone[index] && !checkScript(catalog, standalone[index])) {
        if (reportedMixedDirectories) continue;
        reportedMixedDirectories = true;
        finding = {
          advisory: true,
          detail: `"${reference.script}" resolves from the repository root but conflicts with a preceding cd. Clarify directories in this block`,
        };
      }
      // Commit 1bfeffa14 retired the migration tools. Preserve only the recorded
      // unqualified references in those documents, never new names or packages.
      const remaining = historical.get(reference.script);
      if (reference.implicit && !finding.advisory && remaining > 0) {
        historical.set(reference.script, remaining - 1);
        continue;
      }
      findings.push({
        ...finding,
        lineNumber: line.startLine,
        range: [line.startColumn + reference.offset, reference.script.length],
      });
    }
  }
}

export function npmCommandRules(root) {
  const catalog = readScriptCatalog(root);
  // markdownlint assigns severity per rule. Share one scan without retaining
  // parser tokens or results beyond their lifetime in the current lint batch.
  const cache = new WeakMap();
  function findingsFor(params) {
    const tokens = params.parsers.micromark.tokens;
    if (cache.has(tokens)) return cache.get(tokens);
    const findings = [];
    cache.set(tokens, findings);
    const path = relative(root, params.name).replaceAll('\\', '/');
    if (isChangelog(path)) return findings;
    if (!params.lines.some(line => line.includes('npm'))) return findings;
    const historical = new Map(Object.entries(historicalReferences[path] ?? {}));
    for (const example of commandExamples(tokens)) inspectExample(example, catalog, historical, findings);
    return findings;
  }
  function rule(id, description, advisory) {
    return {
      names: [id], tags: ['npm-commands'], parser: 'micromark', description,
      function(params, onError) {
        for (const finding of findingsFor(params)) {
          if (finding.advisory === advisory) onError(finding);
        }
      },
    };
  }
  return [
    rule('CFNPM001', 'Unknown npm script', false),
    rule(npmAdvisory, 'Unclear npm package', true),
  ];
}

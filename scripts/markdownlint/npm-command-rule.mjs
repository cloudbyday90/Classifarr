/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { relative } from 'node:path';
import historicalReferences from './historical-npm-references.json' with { type: 'json' };
import { documentedCommands, isChangelog } from './documented-commands.mjs';
import { checkJest } from './jest-command.mjs';
import { readScriptCatalog } from './npm-script-catalog.mjs';

export const npmAdvisory = 'CFNPM002';

function inspectDocument(params, catalog, historical) {
  const findings = [];
  let warned;
  for (const command of documentedCommands(params, catalog, historical)) {
    const { example, reference, check, position } = command;
    function report(rule, token, detail) {
      const { line, column } = position(token.offset);
      findings.push({ rule, lineNumber: line, range: [column, token.length ?? token.value.length], detail });
    }

    if (check?.status === 'directory-conflict') {
      // A list of independent checks may be ambiguous. A shell block
      // always carries the directory from one line to the next.
      if (!example.plain) report('CFNPM003', reference, check.detail);
      else if (warned !== example) {
        report(npmAdvisory, reference, check.detail);
        warned = example;
      }
    } else if (check?.status === 'ambiguous') {
      report(npmAdvisory, reference, check.detail);
    } else if (check?.status === 'missing' || check?.status === 'wrong-package') {
      report('CFNPM001', reference, check.detail);
    }
    const jest = checkJest(command, catalog);
    if (jest) report(jest.rule, jest.token, jest.detail);
  }
  return findings;
}

export function npmCommandRules(root) {
  const catalog = readScriptCatalog(root);
  // markdownlint assigns severity per rule. Share one scan without retaining
  // parser tokens or results beyond their lifetime in the current lint batch.
  const cache = new WeakMap();
  function findingsFor(params) {
    const tokens = params.parsers.micromark.tokens;
    if (cache.has(tokens)) return cache.get(tokens);
    const path = relative(root, params.name).replaceAll('\\', '/');
    const findings = isChangelog(path) || !params.lines.some(line => /npm|jest/u.test(line))
      ? []
      : inspectDocument(params, catalog, new Map(Object.entries(historicalReferences[path] ?? {})));
    cache.set(tokens, findings);
    return findings;
  }
  function rule(id, description) {
    return {
      names: [id], tags: ['npm-commands'], parser: 'micromark', description,
      function(params, onError) {
        for (const { rule, ...diagnostic } of findingsFor(params)) {
          if (rule === id) onError(diagnostic);
        }
      },
    };
  }
  return [
    rule('CFNPM001', 'Unknown npm script'),
    rule(npmAdvisory, 'Unclear npm package'),
    rule('CFNPM003', 'Invalid npm working directory'),
    rule('CFJEST001', 'Unsupported Jest invocation'),
    rule('CFJEST002', 'Conflicting Jest worker options'),
  ];
}

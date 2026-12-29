/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { resolve, relative } from 'node:path';
import { lint } from 'markdownlint/promise';
import { readLintConfiguration, selectMarkdownFiles } from './files.mjs';
import { npmAdvisory, npmCommandRules } from './npm-command-rule.mjs';

function escapeAnnotation(text) {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function formatDiagnostic(path, diagnostic, advisory, actions) {
  const line = diagnostic.lineNumber;
  const column = diagnostic.errorRange?.[0] ?? 1;
  const message = `${diagnostic.ruleNames[0]} ${diagnostic.ruleDescription}${diagnostic.errorDetail ? ` (${diagnostic.errorDetail})` : ''}`;
  if (!actions) return `${path}:${line}:${column} ${message}`;
  const file = escapeAnnotation(path).replaceAll(':', '%3A').replaceAll(',', '%2C');
  return `::${advisory ? 'warning' : 'error'} file=${file},line=${line},col=${column}::${escapeAnnotation(message)}`;
}

export async function runMarkdownLint({ root, patterns = [], log = console.log, error = console.error, actions = false }) {
  const configuration = readLintConfiguration(root);
  const files = selectMarkdownFiles(root, configuration, patterns);
  const customRules = npmCommandRules(root);
  const config = { ...configuration.config, 'npm-commands': true, [npmAdvisory]: 'warning' };
  let violations = 0;
  let advisories = 0;
  // Keep parser work bounded to small batches rather than loading all documents.
  for (let offset = 0; offset < files.length; offset += 32) {
    const result = await lint({
      files: files.slice(offset, offset + 32).map(file => resolve(root, file)),
      config, customRules,
    });
    for (const [filename, diagnostics] of Object.entries(result)) {
      for (const diagnostic of diagnostics) {
        const path = relative(root, filename).replaceAll('\\', '/');
        const advisory = diagnostic.ruleNames[0] === npmAdvisory;
        const message = formatDiagnostic(path, diagnostic, advisory, actions);
        if (advisory) {
          advisories++;
          log(message);
        } else {
          violations++;
          error(message);
        }
      }
    }
  }
  if (advisories) log(`npm command advisories: ${advisories}`);
  log(`Markdown: ${files.length} files checked; ${violations} errors`);
  return violations ? 1 : 0;
}

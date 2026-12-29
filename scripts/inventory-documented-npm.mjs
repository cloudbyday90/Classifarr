/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { relative, resolve } from 'node:path';
import { lint } from 'markdownlint/promise';
import { readLintConfiguration, selectMarkdownFiles } from './markdownlint/files.mjs';
import { documentedCommands, isChangelog } from './markdownlint/documented-commands.mjs';
import { scriptCommands } from './markdownlint/npm-command-parser.mjs';
import { readScriptCatalog } from './markdownlint/npm-script-catalog.mjs';
import recorded from './markdownlint/historical-npm-references.json' with { type: 'json' };

// Keep CLI arguments, environment values, script bodies and free text out of the report.
const otherCommands = new Set([
  'audit', 'cache', 'ci', 'config', 'dedupe', 'diff', 'exec', 'explain', 'i', 'init',
  'install', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'pkg', 'publish',
  'rebuild', 'uninstall', 'update', 'version', 'view', '-v', '--version',
]);

function commandName(words) {
  for (let i = 1; i < words.length; i++) {
    const word = words[i].value;
    if (word === '--prefix') i++;
    else if (otherCommands.has(word) || scriptCommands.has(word)) return word;
    else if (!word.startsWith('-')) break;
  }
  // Keep workspace selectors and unsupported flag combinations visible.
  return words.find(token => scriptCommands.has(token.value))?.value ?? null;
}

function inspectDocument(params, path, catalog, historical) {
  const rows = [];
  const seen = new Set();
  const offset = params.frontMatterLines.length;
  for (const { example, words, reference, check, position } of documentedCommands(params, catalog, historical)) {
    if (words[0].value !== 'npm') continue;
    const command = reference?.command ?? commandName(words);
    if (!command) continue;
    const { line, column } = position(words[0].offset);
    const location = { path, line: line + offset, column, form: example.form };
    seen.add(location.line + ':' + column);
    if (!reference) {
      rows.push({ ...location, command, status: otherCommands.has(command) ? 'other-cli' : 'unsupported' });
      continue;
    }
    const scriptPosition = position(reference.offset);
    rows.push({
      ...location, command, script: reference.script, scriptLine: scriptPosition.line + offset,
      scriptColumn: scriptPosition.column, manifest: catalog.get(reference.directory)?.manifest ?? null,
      // All parsed references now pass through the same check as lint. This
      // describes syntax coverage, independent of changelogs and suppressions.
      implicit: reference.implicit, lintForm: true, status: check.status,
      ...(check.standaloneManifest && { standaloneManifest: check.standaloneManifest }),
    });
  }
  // Independently flag script-shaped text the tokenizer didn't claim. Prose, output
  // and other languages need review and must never be counted as valid commands.
  for (const [index, line] of params.lines.entries()) {
    const pattern = /\bnpm\s+(?:--prefix[= ]\S+\s+)?(?:run(?:-script)?|test|start|stop|restart)\b/gu;
    for (const match of line.matchAll(pattern)) {
      const number = index + 1 + offset;
      if (!seen.has(number + ':' + (match.index + 1))) {
        rows.push({ path, line: number, column: match.index + 1, form: 'unparsed', status: 'unsupported' });
      }
    }
  }
  return rows.sort((a, b) => a.line - b.line || a.column - b.column);
}

function summarize(rows) {
  const counts = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return { files: new Set(rows.map(row => row.path)).size, occurrences: rows.length, counts };
}

export async function inventoryDocumentedNpm(root, history = recorded) {
  const files = selectMarkdownFiles(root, readLintConfiguration(root));
  const catalog = readScriptCatalog(root);
  const documents = new Map();
  const remaining = new Map(Object.entries(history).map(([path, scripts]) => [path, new Map(Object.entries(scripts))]));
  const audit = {
    names: ['CFNPMInventory'], tags: ['inventory'], parser: 'micromark',
    description: 'Inventory documented npm commands',
    function(params) {
      const path = relative(root, params.name).replaceAll('\\', '/');
      if (params.lines.some(line => line.includes('npm'))) {
        documents.set(path, inspectDocument(params, path, catalog, isChangelog(path) ? undefined : remaining.get(path)));
      }
    },
  };
  for (let start = 0; start < files.length; start += 32) {
    await lint({
      files: files.slice(start, start + 32).map(path => resolve(root, path)),
      customRules: [audit], config: { default: false, CFNPMInventory: true }, noInlineConfig: true,
    });
  }
  const active = [];
  const archive = [];
  for (const path of files) {
    const target = isChangelog(path) ? archive : active;
    for (const row of documents.get(path) ?? []) target.push(row);
  }
  // Count raw missing references even when an allowance matched.
  const missing = active.filter(row => row.implicit && ['missing', 'historical'].includes(row.status));
  const unqualifiedMissing = {
    occurrences: missing.length,
    scripts: new Set(missing.map(row => row.script)).size,
    files: new Set(missing.map(row => row.path)).size,
  };
  const unusedHistory = [];
  for (const [path, scripts] of remaining) {
    for (const [script, count] of scripts) if (count) unusedHistory.push({ path, script, count });
  }
  return {
    files: files.length, changelogs: files.filter(isChangelog).length,
    scripts: Object.fromEntries([...catalog.values()].map(pkg => [pkg.manifest, Object.keys(pkg.scripts).length])),
    active: summarize(active), archive: summarize(archive), unqualifiedMissing, unusedHistory,
    references: active, archivedReferences: archive,
  };
}

if (import.meta.main) {
  const report = await inventoryDocumentedNpm(resolve(import.meta.dirname, '..'));
  console.log(JSON.stringify(report, null, 2));
}

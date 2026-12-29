/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { relative, resolve } from 'node:path';
import { lint } from 'markdownlint/promise';
import { readLintConfiguration, selectMarkdownFiles } from './markdownlint/files.mjs';
import { commandExamples, isChangelog } from './markdownlint/npm-command-rule.mjs';
import { parseCommandLine } from './markdownlint/npm-command-parser.mjs';
import { checkScript, readScriptCatalog } from './markdownlint/npm-script-catalog.mjs';
import recorded from './markdownlint/historical-npm-references.json' with { type: 'json' };

// Keep CLI arguments, environment values, script bodies and free text out of the report.
const otherCommands = new Set([
  'audit', 'cache', 'ci', 'config', 'dedupe', 'diff', 'exec', 'explain', 'i', 'init',
  'install', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'pkg', 'publish',
  'rebuild', 'uninstall', 'update', 'version', 'view', '-v', '--version',
]);
const scriptCommands = new Set(['run', 'run-script', 'test', 't', 'start', 'stop', 'restart']);

function commandName(words) {
  for (let i = 1; i < words.length; i++) {
    const word = words[i][0];
    if (word === '--prefix') i++;
    else if (otherCommands.has(word) || scriptCommands.has(word)) return word;
    else if (!word.startsWith('-')) break;
  }
  // Keep workspace selectors and unsupported flag combinations visible.
  return words.find(token => scriptCommands.has(token[0]))?.[0] ?? null;
}

function invocations(text, cwd) {
  const commands = [];
  const parsed = parseCommandLine(text, cwd, (words, reference, lintForm) => {
    const command = commandName(words);
    commands.push({ command, reference, lintForm, offset: words[0].index });
  });
  return { commands, cwd: parsed.cwd };
}

function classify(catalog, ref, standalone) {
  const finding = checkScript(catalog, ref);
  if (!finding) return 'valid';
  if (standalone && !checkScript(catalog, standalone)) return 'directory-conflict';
  if (finding.advisory) return 'ambiguous';
  if (ref.script === 'start') return 'unsupported'; // npm may fall back to server.js.
  const exists = [...catalog.values()].some(pkg => Object.hasOwn(pkg.scripts, ref.script));
  return exists ? 'wrong-package' : 'missing';
}

// A wrapped inline span renders as one command. Translate both the npm and
// script offsets back to their physical lines, including list indentation.
function sourcePosition(parts, offset, frontMatter) {
  for (const part of parts) {
    if (offset < part.text.length) {
      return { line: part.startLine + frontMatter, column: part.startColumn + offset };
    }
    offset -= part.text.length + 1;
  }
  throw new Error('Command offset outside Markdown source');
}

function inspectDocument(params, path, catalog) {
  const rows = [];
  const seen = new Set();
  const offset = params.frontMatterLines.length;
  for (const { lines, language, wrapped } of commandExamples(params.parsers.micromark.tokens, { includeWrapped: true })) {
    let cwd;
    for (const parts of wrapped ? [lines] : lines.map(line => [line])) {
      const text = parts.map(part => part.text).join(' ');
      if (!text.includes('npm') && !text.includes('cd')) continue;
      const parsed = invocations(text, cwd);
      // Compare a pasted block with each line run from the root. Keep every conflict,
      // even where the linter deliberately emits only one warning for a checklist.
      const independent = cwd === undefined ? [] : invocations(text).commands;
      cwd = parsed.cwd;
      for (const [i, { command, reference, lintForm, offset: start }] of parsed.commands.entries()) {
        if (!command && !reference) continue;
        const location = {
          path, ...sourcePosition(parts, start, offset),
          form: wrapped ? 'wrapped' : language === undefined ? 'inline' : language || 'unlabeled',
        };
        seen.add(location.line + ':' + location.column);
        if (!reference) {
          rows.push({ ...location, command, status: otherCommands.has(command) ? 'other-cli' : 'unsupported' });
          continue;
        }
        const standalone = independent[i]?.reference;
        const status = classify(catalog, reference, standalone);
        const scriptPosition = sourcePosition(parts, reference.offset, offset);
        rows.push({
          ...location, command, script: reference.script, scriptLine: scriptPosition.line, scriptColumn: scriptPosition.column,
          manifest: catalog.get(reference.directory)?.manifest ?? null,
          implicit: reference.implicit, lintForm: lintForm && !wrapped, status,
          ...(status === 'directory-conflict' && { standaloneManifest: catalog.get(standalone.directory).manifest }),
        });
      }
    }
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

// Compare observed failures with the historical allowances only AFTER classification.
// Count by file and script so that moving a reference doesn't hide a stale exception.
function reconcile(rows, history) {
  const remaining = new Map();
  for (const [path, scripts] of Object.entries(history)) {
    remaining.set(path, new Map(Object.entries(scripts)));
  }
  for (const row of rows) {
    if (!row.implicit || row.status !== 'missing') continue;
    const scripts = remaining.get(row.path);
    const count = scripts?.get(row.script);
    if (count > 0) {
      row.status = 'historical';
      scripts.set(row.script, count - 1);
    }
  }
  const unused = [];
  for (const [path, scripts] of remaining) {
    for (const [script, count] of scripts) if (count) unused.push({ path, script, count });
  }
  return unused;
}

export async function inventoryDocumentedNpm(root, history = recorded) {
  const files = selectMarkdownFiles(root, readLintConfiguration(root));
  const catalog = readScriptCatalog(root);
  const documents = new Map();
  const audit = {
    names: ['CFNPMInventory'], tags: ['inventory'], parser: 'micromark',
    description: 'Inventory documented npm commands',
    function(params) {
      const path = relative(root, params.name).replaceAll('\\', '/');
      if (params.lines.some(line => line.includes('npm'))) {
        documents.set(path, inspectDocument(params, path, catalog));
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
  const missing = active.filter(row => row.status === 'missing' && row.implicit);
  const unqualifiedMissing = {
    occurrences: missing.length,
    scripts: new Set(missing.map(row => row.script)).size,
    files: new Set(missing.map(row => row.path)).size,
  };
  const unusedHistory = reconcile(active, history);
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

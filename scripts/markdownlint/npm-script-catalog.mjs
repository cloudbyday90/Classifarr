/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Only these checkout paths are read. Neither Markdown nor script bodies select files.
export function readScriptCatalog(root) {
  const catalog = new Map();
  for (const directory of ['.', 'server', 'client']) {
    const manifest = directory === '.' ? 'package.json' : `${directory}/package.json`;
    if (directory !== '.' && !lstatSync(resolve(root, directory)).isDirectory()) {
      throw new Error(`Expected an unlinked directory for ${manifest}`);
    }
    const filename = resolve(root, manifest);
    const stat = lstatSync(filename);
    if (!stat.isFile() || stat.size > 65_536) {
      throw new Error(`Expected ${manifest} to be a regular file of at most 64 KiB`);
    }
    let scripts;
    try {
      ({ scripts } = JSON.parse(readFileSync(filename, 'utf8')));
    } catch {
      throw new Error(`Cannot read JSON from ${manifest}`);
    }
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts) ||
        Object.values(scripts).some(value => typeof value !== 'string')) {
      throw new Error(`Expected a scripts object with string values in ${manifest}`);
    }
    catalog.set(directory, { manifest, scripts });
  }
  return catalog;
}

// Classification is shared by Markdownlint and the read-only inventory.
function lookup(catalog, { directory, script, implicit }) {
  if (!directory) {
    return { status: 'ambiguous', detail: `Cannot determine the package for "${script}"` };
  }
  if (!catalog.has(directory)) {
    return {
      status: 'directory-conflict',
      detail: `"${directory}" is a nested package path. Run from the repository root or return there with cd ..`,
    };
  }
  const { manifest, scripts } = catalog.get(directory);
  if (Object.hasOwn(scripts, script) || script === 'env' || script === 'restart') return { status: 'valid' };
  if (script === 'start') {
    // npm can supply a default start command. Do not probe for files named by a document.
    return { status: 'ambiguous', detail: `No "start" in ${manifest}. Check the server.js fallback` };
  }

  const owners = [...catalog.values()].filter(pkg => Object.hasOwn(pkg.scripts, script));
  const locations = owners.map(pkg => pkg.manifest).join(', ');
  if (implicit && owners.length) {
    return { status: 'ambiguous', detail: `Specify the working directory for "${script}" (defined in ${locations})` };
  }

  let detail = `"${script}" is missing from ${manifest}`;
  // Only suggest a substitution for a direct wrapper whose target still exists.
  const wrapper = catalog.get('.').scripts[script];
  const match = typeof wrapper === 'string' && /^cd (server|client) && npm run ([\w:.-]+)$/u.exec(wrapper);
  if (match && match[1] === directory && Object.hasOwn(scripts, match[2])) {
    detail += `. Use "${match[2]}" here`;
  } else if (locations) {
    detail += `. Defined in ${locations}`;
  }
  return { status: owners.length ? 'wrong-package' : 'missing', detail };
}

export function checkScript(catalog, reference, standalone) {
  const result = lookup(catalog, reference);
  if (!standalone || result.status === 'ambiguous' || result.status === 'valid' ||
      lookup(catalog, standalone).status !== 'valid') return result;
  return {
    status: 'directory-conflict',
    standaloneManifest: catalog.get(standalone.directory).manifest,
    detail: `"${reference.script}" resolves from the repository root but conflicts with a preceding cd. ` +
      'Return to the root or use independent commands with root-relative prefixes',
  };
}

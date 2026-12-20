/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNodeFixtureExited, runNodeFixture } from './nodeFixtureProcess.mjs';

const knipCli = fileURLToPath(new URL('../../../node_modules/knip/bin/knip.js', import.meta.url));
const childEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE)$/i.test(key))),
  CI: 'true',
  NO_COLOR: '1',
};

export async function withFixture(files, run, { manifest = {}, config = {} } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-knip-contract-'));
  const contents = {
    'package.json': JSON.stringify({ name: 'classifarr-knip-fixture', private: true, type: 'module', ...manifest }),
    'knip.json': JSON.stringify({ entry: ['entry.mjs!'], project: ['*.mjs!'], tags: ['-lintignore'], ...config }),
    ...files,
  };
  try {
    for (const [path, content] of Object.entries(contents)) {
      const target = join(directory, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    await run(directory);
  } finally {
    // Only the directory just created by this test is removed, never the repo.
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function runKnip(directory, args = []) {
  // Knip exits 1 when it reports issues, so only an unfinished run (hang guard, signal) fails here.
  return assertNodeFixtureExited(await runNodeFixture([knipCli, '--reporter', 'json', '--no-progress', ...args], {
    cwd: directory,
    env: childEnv,
    maxBuffer: 1024 * 1024,
  }));
}

export function reported(result, type) {
  return JSON.parse(result.stdout).issues.flatMap(issue =>
    (issue[type] ?? []).map(item => `${issue.file.replaceAll('\\', '/')}:${item.name}`)).sort();
}

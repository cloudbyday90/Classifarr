/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RehearsalCheckError, requireCheck } from './fixtures/ghcr-rehearsal/registry.mjs';
import { verifyHostedSignerSource } from './lib/ghcrSignerSource.mjs';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const options = { cwd, encoding: 'utf8', timeout: 15_000, maxBuffer: 128 * 1024, windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'] };

try {
  requireCheck(process.argv.length === 3, 'Pass the exact 40-character Classifarr commit.');
  const result = await verifyHostedSignerSource({
    revision: process.argv[2],
    git: args => execFileSync('git', args, options),
    github: endpoint => JSON.parse(execFileSync('gh', ['api', '--method', 'GET', '--hostname', 'github.com', endpoint], options)),
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof RehearsalCheckError ? error.message : 'Could not read the exact Classifarr or GitHub signer source.');
  process.exitCode = 1;
}

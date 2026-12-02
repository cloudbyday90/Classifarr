/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { copyrightWorkflowPath, verifyCopyrightWorkflowLock } from './lib/copyrightWorkflowLock.mjs';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const { load } = require('js-yaml');
const workflowFile = new URL(`../${copyrightWorkflowPath}`, import.meta.url);
const lockFile = new URL('../.github/workflows/actions.lock', import.meta.url);

try {
  const count = await verifyCopyrightWorkflowLock(
    load(readFileSync(workflowFile, 'utf8')),
    load(readFileSync(lockFile, 'utf8')),
    { token: process.env.WORKFLOW_LOCK_GITHUB_TOKEN },
  );
  console.log(`Copyright Compliance lock verified for ${count} GitHub action repositories.`);
} catch (error) {
  console.error(`Copyright Compliance lock verification failed. ${error.message}`);
  process.exitCode = 1;
}

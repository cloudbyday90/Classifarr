/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { jest } from '@jest/globals';
import { NODE_FIXTURE_TEST_TIMEOUT_MS, assertNodeFixtureExited, runNodeFixture } from '../helpers/nodeFixtureProcess.mjs';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../scripts/run-policy-storage-closure-evidence-launcher.mjs',
    import.meta.url
  )
);

async function runLauncher(args = []) {
  return assertNodeFixtureExited(await runNodeFixture([SCRIPT_PATH, ...args], {
    cwd: REPOSITORY_ROOT,
  }));
}

// Every test runs a real Node process; Jest must outlast the helper's hang guard.
jest.setTimeout(NODE_FIXTURE_TEST_TIMEOUT_MS);

describe('run-policy-storage-closure-evidence-launcher', () => {
  test('prints the fixed execution plan without running either evidence producer', async () => {
    const result = await runLauncher([
      '--dry-run',
      '--cwd',
      REPOSITORY_ROOT,
      '--completion-audit-artifact',
      '.tmp/completion-audit.json',
      '--output-directory',
      '.tmp/closure-evidence',
    ]);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expect.objectContaining({
      ok: true,
      commands: [
        expect.objectContaining({ commandId: 'validation_evidence' }),
        expect.objectContaining({ commandId: 'instance_evidence_assembly' }),
      ],
    }));
  });

  test('rejects an incomplete launch request before it runs a command', async () => {
    const result = await runLauncher(['--dry-run', '--cwd', REPOSITORY_ROOT]);

    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr)).toEqual({
      version: 'policy.storage_closure_evidence_launcher.v1',
      statusId: 'invalid',
      issues: ['completion_audit_artifact_missing'],
    });
  });
});

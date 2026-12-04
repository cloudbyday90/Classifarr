/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { loadArchivedReceiptFixture } from './lib/archivedReceiptFixture.mjs';
import { exportArchivedGitHubReceiptNamespace } from './lib/githubReceiptNamespaceInventory.mjs';

try {
  const { summary } = await exportArchivedGitHubReceiptNamespace(loadArchivedReceiptFixture());
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`Archived receipt fixture unavailable. ${error.message}\n`);
  process.exitCode = 1;
}

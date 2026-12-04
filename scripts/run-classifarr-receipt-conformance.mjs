/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const python = process.platform === 'win32' ? ['py', '-3'] : ['python3'];
const checks = [
  ['Node receipt suites', process.execPath, '--test',
    'scripts/__tests__/classifarr-release-receipt.test.mjs', 'scripts/__tests__/classifarr-release-receipt-v2.test.mjs',
    'scripts/__tests__/classifarr-release-receipt-custody.test.mjs',
    'scripts/__tests__/github-receipt-namespace-inventory.test.mjs', 'scripts/__tests__/release-publisher-handoff.test.mjs',
    'scripts/__tests__/single-target-publisher.test.mjs', 'scripts/__tests__/single-target-artifact-custody.test.mjs',
    'scripts/__tests__/oci-publisher-referrers.test.mjs'],
  ['Python v1 conformance', ...python, 'scripts/__tests__/classifarr-release-receipt-conformance.py'],
  ['Python v2 conformance', ...python, 'scripts/__tests__/classifarr-release-receipt-v2-conformance.py'],
];

for (const [label, executable, ...args] of checks) {
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 60_000 });
  if (result.error || result.status !== 0) {
    process.stderr.write(`${label} did not pass.\n`);
    process.exitCode = result.status || 1;
    break;
  }
}

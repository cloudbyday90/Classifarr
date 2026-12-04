/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { digestBytes } from '../../lib/localStagingRegistry.mjs';

const run = promisify(execFile);
const binary = fileURLToPath(new URL('../../../.tmp/release-staged-copy-tools/oras-1.4.0/oras.exe', import.meta.url));
const expected = 'sha256:8fe6d21668c18e0e27f895ba0e8537c0b7ccdd0188150e0351a2b7a6a37c02e2';
const referrersMode = 'v1.1-referrers-tag';

export function openStagingCopyOras(directory) {
  assert.equal(digestBytes(readFileSync(binary)), expected, 'Expected the attested ORAS 1.4.0 Windows AMD64 binary.');
  const config = join(directory, 'config.json');
  writeFileSync(config, '{"auths":{}}');
  const env = { SYSTEMROOT: process.env.SystemRoot, TEMP: directory, TMP: directory, USERPROFILE: directory };
  const oras = args => run(binary, args, { env, timeout: 20_000, maxBuffer: 32 * 1024, windowsHide: true });
  const to = ['--to-plain-http', '--to-distribution-spec', referrersMode, '--to-registry-config', config];
  return {
    seed(layout, digest, destination, recursive = false) {
      return oras(['cp', '--from-oci-layout', ...to, ...(recursive ? ['--recursive'] : []), `${layout}@${digest}`, destination]);
    },
    copy(from, toReference, recursive) {
      return oras(['cp', '--from-plain-http', '--from-distribution-spec', referrersMode, '--from-registry-config', config,
        ...to, ...(recursive ? ['--recursive'] : []), from, toReference]);
    },
    seedBlob(file, target, { digest, mediaType }) {
      return oras(['blob', 'push', '--plain-http', '--registry-config', config, '--media-type', mediaType,
        `${target}@${digest}`, file]);
    },
    async discover(subject, mode) {
      const { stdout } = await oras(['discover', '--plain-http', '--registry-config', config,
        '--distribution-spec', mode === 'native' ? 'v1.1-referrers-api' : referrersMode, '--format', 'json', '--depth', '1', subject]);
      return JSON.parse(stdout);
    },
  };
}

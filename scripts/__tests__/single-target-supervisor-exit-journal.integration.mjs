/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openAliasLocalDocker } from './fixtures/aliasPostgresContainer.mjs';

const nodeImage = 'node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const scripts = fileURLToPath(new URL('../', import.meta.url));

test('supervisor journal survives exit under separate Linux service identities', async t => {
  const { docker } = await openAliasLocalDocker();
  const name = `classifarr-supervisor-exit-${randomUUID()}`;
  const label = `io.classifarr.supervisor-exit-fixture=${name}`;
  t.after(async () => {
    const owned = await docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}`);
    if (!owned) return;
    assert.match(owned, /^[a-f0-9]{64}$/u);
    assert.equal(await docker('inspect', owned, '--format', '{{.Name}}'), `/${name}`);
    const volume = await docker('inspect', owned, '--format', '{{range .Mounts}}{{if eq .Destination "/work"}}{{.Name}}{{end}}{{end}}');
    assert.match(volume, /^[a-f0-9]{64}$/u);
    await docker('rm', '-fv', owned);
    assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${volume}`), '');
    assert.equal(await docker('ps', '-aq', '--filter', `label=${label}`), '');
  });

  const id = await docker('create', '--pull=never', '--name', name, '--label', label, '--network=none', '--read-only',
    '--cap-drop=ALL', '--cap-add=CHOWN', '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL',
    '--security-opt=no-new-privileges', '--memory=160m', '--cpus=1', '--pids-limit=48',
    '--mount', `type=bind,source=${scripts},target=/source,readonly`, '--mount', 'type=volume,target=/work',
    '--entrypoint', 'node', nodeImage, '--test', '--test-timeout=10000', '/source/__tests__/fixtures/singleTargetSupervisorExitRehearsal.mjs');
  assert.match(id, /^[a-f0-9]{64}$/u);
  try {
    const report = await docker('start', '-a', id);
    assert.match(report, /ℹ pass 1/u);
    assert.equal(await docker('inspect', id, '--format', '{{.State.ExitCode}}'), '0');
  } catch (error) {
    if (error.stdout) t.diagnostic(error.stdout);
    throw error;
  }
});

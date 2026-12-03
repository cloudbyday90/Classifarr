/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyHostedSignerSource } from '../lib/ghcrSignerSource.mjs';

const sourceRevision = 'a'.repeat(40);
const signerRevision = 'b'.repeat(40);
const signerTree = 'c'.repeat(40);
const blob = 'd'.repeat(40);
const repository = 'cloudbyday90/classifarr-release-rehearsal';
const apiPath = `repos/${repository}`;
const workflowPath = '.github/workflows/qualify-ghcr.yml';
const files = ['LICENSE', 'README.md', workflowPath, '.github/workflows/read-ghcr-published-fixture.yml',
  '.github/workflows/check-ghcr-fixture-upload-denial.yml',
  'fixture-package.mjs', 'package-metadata.mjs', 'production-grant-review.json', 'production-grant.mjs',
  'published-fixture-readback.mjs', 'published-fixture-upload-denial.mjs', 'published-fixture.mjs', 'qualify.mjs', 'registry.mjs'];

function scenario() {
  const tree = { sha: signerTree, truncated: false, tree: [
    ...['.github', '.github/workflows'].map(path => ({ path, type: 'tree', mode: '040000', sha: signerTree })),
    ...files.map(path => ({ path, type: 'blob', mode: '100644', sha: blob })),
  ] };
  const workflow = { id: 438743809, path: workflowPath, state: 'disabled_manually' };
  const ref = { ref: 'refs/heads/main', object: { type: 'commit', sha: signerRevision } };
  const commit = { sha: signerRevision, tree: { sha: signerTree } };
  const metadata = { id: 1481208656, full_name: repository, visibility: 'public', default_branch: 'main', fork: false };
  const local = { mode: '100644' };
  const calls = [];
  function git(args) {
    if (args[0] === 'rev-parse') return `${sourceRevision}\n`;
    const paths = files.map(path => {
      if (path === 'LICENSE') return path;
      return `scripts/fixtures/ghcr-rehearsal/${path.split('/').at(-1)}`;
    });
    assert.deepEqual(args, ['ls-tree', '-r', '-z', '--full-tree', sourceRevision, '--', ...paths]);
    return paths.map(path => `${local.mode} blob ${blob}\t${path}\0`).join('');
  }
  async function github(endpoint) {
    calls.push(endpoint);
    return structuredClone({
      [apiPath]: metadata,
      [`${apiPath}/actions/workflows/438743809`]: workflow,
      [`${apiPath}/git/ref/heads/main`]: ref,
      [`${apiPath}/git/commits/${signerRevision}`]: commit,
      [`${apiPath}/git/trees/${signerTree}?recursive=1`]: tree,
    }[endpoint]);
  }
  return { metadata, workflow, tree, local, ref, commit, calls, input: { revision: sourceRevision, git, github } };
}

test('reports only exact disabled-signer source evidence and rechecks its control state', async () => {
  const { input, calls } = scenario();
  assert.deepEqual(await verifyHostedSignerSource(input), { result: 'disabled_signer_source_matches',
    sourceRevision, signerRepository: repository, signerRevision, signerTree, files: 14, workflowState: 'disabled_manually' });
  assert.deepEqual(calls, [apiPath, `${apiPath}/actions/workflows/438743809`, `${apiPath}/git/ref/heads/main`,
    `${apiPath}/git/commits/${signerRevision}`, `${apiPath}/git/trees/${signerTree}?recursive=1`,
    `${apiPath}/actions/workflows/438743809`, `${apiPath}/git/ref/heads/main`]);
});

test('refuses invalid source identity and a local symlink before any GitHub read', async () => {
  const { input, calls, local } = scenario();
  await assert.rejects(verifyHostedSignerSource({ ...input, revision: 'main' }), /exact Classifarr commit/u);
  local.mode = '120000';
  await assert.rejects(verifyHostedSignerSource(input), /Classifarr tree is incomplete or invalid/u);
  assert.deepEqual(calls, []);
});

test('refuses an unexpected repository, workflow, ref, commit or partial tree', async () => {
  for (const [component, patch, error] of [
    ['metadata', { id: 1481365706 }, /expected signer repository/u],
    ['workflow', { state: 'active' }, /workflow must be manually disabled/u],
    ['ref', { ref: 'refs/tags/main' }, /main ref/u],
    ['commit', { sha: sourceRevision }, /requested signer commit/u],
    ['tree', { sha: sourceRevision }, /complete signer tree/u],
    ['tree', { truncated: true }, /complete signer tree/u],
  ]) {
    const fixture = scenario();
    Object.assign(fixture[component], patch);
    await assert.rejects(verifyHostedSignerSource(fixture.input), error);
  }
});

test('refuses a missing, extra, changed, linked or duplicate signer file', async () => {
  for (const mutate of [
    entries => entries.pop(),
    entries => entries.push({ ...entries.at(-1), path: '.github/workflows/extra.yml' }),
    entries => { entries.at(-1).sha = sourceRevision; },
    entries => { entries.at(-1).mode = '120000'; },
    entries => entries.push({ ...entries.at(-1) }),
  ]) {
    const { input, tree } = scenario();
    mutate(tree.tree);
    await assert.rejects(verifyHostedSignerSource(input), /signer tree (is missing|contains an unexpected)/u);
  }
});

test('refuses a ref moved or workflow enabled during readback', async () => {
  for (const [component, patch, error] of [
    ['ref', { object: { type: 'commit', sha: sourceRevision } }, /main ref changed/u],
    ['workflow', { state: 'active' }, /workflow must be manually disabled/u],
  ]) {
    const fixture = scenario();
    const github = async endpoint => {
      const response = await fixture.input.github(endpoint);
      if (endpoint.includes('/git/trees/')) Object.assign(fixture[component], patch);
      return response;
    };
    await assert.rejects(verifyHostedSignerSource({ ...fixture.input, github }), error);
  }
});

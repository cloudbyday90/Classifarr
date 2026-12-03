/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { rehearsalRepository, rehearsalRepositoryId, requireCheck } from '../fixtures/ghcr-rehearsal/registry.mjs';

const repositoryPath = `repos/${rehearsalRepository}`;
const mainRef = 'refs/heads/main';
const refPath = `${repositoryPath}/git/ref/heads/main`;
const workflowPath = '.github/workflows/qualify-ghcr.yml';
const workflowId = 438743809;
const regularMode = '100644';
const isObjectId = value => typeof value === 'string' && value.length === 40 && /^[a-f0-9]{40}$/u.test(value);
const fixtureFile = name => `scripts/fixtures/ghcr-rehearsal/${name}`;
const files = new Map([
  ['LICENSE', 'LICENSE'],
  ['README.md', fixtureFile('README.md')],
  [workflowPath, fixtureFile('qualify-ghcr.yml')],
  ['.github/workflows/read-ghcr-published-fixture.yml', fixtureFile('read-ghcr-published-fixture.yml')],
  ['.github/workflows/check-ghcr-fixture-upload-denial.yml', fixtureFile('check-ghcr-fixture-upload-denial.yml')],
  ['fixture-package.mjs', fixtureFile('fixture-package.mjs')],
  ['package-metadata.mjs', fixtureFile('package-metadata.mjs')],
  ['production-grant-review.json', fixtureFile('production-grant-review.json')],
  ['production-grant.mjs', fixtureFile('production-grant.mjs')],
  ['published-fixture-readback.mjs', fixtureFile('published-fixture-readback.mjs')],
  ['published-fixture-upload-denial.mjs', fixtureFile('published-fixture-upload-denial.mjs')],
  ['published-fixture.mjs', fixtureFile('published-fixture.mjs')],
  ['qualify.mjs', fixtureFile('qualify.mjs')],
  ['registry.mjs', fixtureFile('registry.mjs')],
]);
const directories = new Set(['.github', '.github/workflows']);

function readLocalTree(revision, git) {
  requireCheck(isObjectId(revision) && git(['rev-parse', '--verify', `${revision}^{commit}`]).trim() === revision,
    'An exact Classifarr commit is required.');
  const listing = git(['ls-tree', '-r', '-z', '--full-tree', revision, '--', ...files.values()]);
  const paths = new Map([...files].map(([hosted, local]) => [local, hosted]));
  const entries = new Map();
  for (const line of listing.split('\0').slice(0, -1)) {
    const fields = /^100644 blob ([a-f0-9]{40})\t([^\r\n]+)$/u.exec(line);
    const path = paths.get(fields?.[2]);
    requireCheck(path && !entries.has(path), 'The reviewed Classifarr tree is incomplete or invalid.');
    entries.set(path, fields[1]);
  }
  requireCheck(listing.endsWith('\0') && entries.size === files.size, 'The reviewed Classifarr tree is incomplete or invalid.');
  return entries;
}

async function readDisabledHead(github) {
  const workflow = await github(`${repositoryPath}/actions/workflows/${workflowId}`);
  requireCheck(workflow?.id === workflowId && workflow.path === workflowPath && workflow.state === 'disabled_manually',
    'The expected signer workflow must be manually disabled.');
  const ref = await github(refPath);
  requireCheck(ref?.ref === mainRef && ref.object?.type === 'commit' && isObjectId(ref.object.sha),
    'The signer main ref did not identify an exact commit.');
  return ref.object.sha;
}

function verifyTree(tree, treeId, expected) {
  requireCheck(tree?.sha === treeId && tree.truncated === false && Array.isArray(tree.tree),
    'GitHub did not return the complete signer tree.');
  const seen = new Set();
  for (const entry of tree.tree) {
    const path = entry?.path;
    const matches = directories.has(path)
      ? entry.type === 'tree' && entry.mode === '040000' && isObjectId(entry.sha)
      : expected.has(path) && entry.type === 'blob' && entry.mode === regularMode && entry.sha === expected.get(path);
    requireCheck(matches && !seen.has(path), 'The signer tree contains an unexpected or changed entry.');
    seen.add(path);
  }
  requireCheck(seen.size === expected.size + directories.size, 'The signer tree is missing a reviewed entry.');
}

/** Source evidence for an inactive signer. Package grants require a separate review. */
export async function verifyHostedSignerSource({ revision, git, github }) {
  const expected = readLocalTree(revision, git);
  const repository = await github(repositoryPath);
  requireCheck(String(repository?.id) === rehearsalRepositoryId && repository.full_name === rehearsalRepository
    && repository.visibility === 'public' && repository.default_branch === 'main' && repository.fork === false,
  'GitHub did not return the expected signer repository.');
  const signerRevision = await readDisabledHead(github);
  const commit = await github(`${repositoryPath}/git/commits/${signerRevision}`);
  const treeId = commit?.tree?.sha;
  requireCheck(commit?.sha === signerRevision && isObjectId(treeId), 'GitHub did not return the requested signer commit.');
  const tree = await github(`${repositoryPath}/git/trees/${treeId}?recursive=1`);
  verifyTree(tree, treeId, expected);
  requireCheck(await readDisabledHead(github) === signerRevision, 'The signer main ref changed during verification.');
  return { result: 'disabled_signer_source_matches', sourceRevision: revision, signerRepository: rehearsalRepository,
    signerRevision, signerTree: treeId, files: expected.size, workflowState: 'disabled_manually' };
}

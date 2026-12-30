/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync, readdirSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, test } from '@jest/globals';

const workflow = name => load(readFileSync(new URL(`../../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test.each([
  ['setup-node', '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', 15],
  ['upload-artifact', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9', 20],
  ['download-artifact', '9000827ccba6bdab643e8b6fd33ac0654aef8333', 7],
])('all %s steps use the reviewed immutable release', (action, revision, count) => {
  const files = readdirSync(new URL('../../../../.github/workflows/', import.meta.url)).filter(file => file.endsWith('.yml'));
  const references = files.flatMap(file => Object.values(workflow(file.slice(0, -4)).jobs)
    .flatMap(job => job.steps ?? []).filter(step => step.uses?.startsWith(`actions/${action}@`)));
  expect(references).toHaveLength(count);
  for (const step of references) expect(step.uses).toBe(`actions/${action}@${revision}`);
});

test('Copyright Compliance verifies its locked actions with a step-scoped read-only token', () => {
  const config = workflow('copyright-compliance');
  const job = config.jobs['copyright-check'];
  expect(config.permissions).toEqual({ contents: 'read' });
  expect(config.on.pull_request_target).toBeUndefined();
  expect(config.on.push.branches).toEqual(['main', 'develop']);
  expect(job.permissions).toBeUndefined();
  expect(job['continue-on-error']).toBeUndefined();
  expect(job.steps[0].with).toEqual({ 'persist-credentials': false });
  expect(job.steps.filter(step => step.uses).map(step => step.uses)).toEqual([
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  ]);

  const install = job.steps.findIndex(step => step.run === 'npm --prefix server ci');
  const verify = job.steps.findIndex(step => step.run === 'node scripts/verify-copyright-workflow-lock.mjs');
  expect(install).toBeGreaterThanOrEqual(0);
  expect(verify).toBe(install + 1);
  expect(job.steps[verify]).toEqual({
    name: 'Verify Copyright Compliance action identities',
    run: 'node scripts/verify-copyright-workflow-lock.mjs',
    env: { WORKFLOW_LOCK_GITHUB_TOKEN: '${{ github.token }}' },
  });
});

test('published arm64 rehearsal accepts dispatch only and has no publication authority', () => {
  const config = workflow('published-arm64-recovery');
  expect(Object.keys(config.on)).toEqual(['workflow_dispatch']);
  expect(config.on.workflow_dispatch.inputs).toEqual({ release_tag: {
    description: 'Existing immutable Classifarr release tag', required: true, type: 'string',
  } });
  expect(config.permissions).toEqual({ contents: 'read', attestations: 'read' });
  expect(Object.keys(config.jobs)).toEqual(['published-arm64-recovery']);
  const job = config.jobs['published-arm64-recovery'];
  expect(job.if).toBe("github.repository == 'cloudbyday90/Classifarr' && github.ref == 'refs/heads/main'");
  expect(job['runs-on']).toBe('ubuntu-24.04-arm');
  for (const key of ['permissions', 'environment', 'needs', 'continue-on-error']) expect(job[key]).toBeUndefined();
  expect(job.steps.filter(step => step.run).map(step => step.run)).toEqual([
    'node --test scripts/__tests__/published-arm64-recovery.test.mjs', 'node scripts/run-published-arm64-recovery.mjs',
  ]);
  expect(job.steps.find(step => step.id === 'recovery').env).toEqual({
    GH_TOKEN: '${{ github.token }}', RELEASE_TAG: '${{ inputs.release_tag }}',
  });
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps.filter(step => step.uses).map(step => step.uses.split('@')[0])).toEqual([
    'actions/checkout', 'actions/setup-node', 'actions/upload-artifact', 'actions/upload-artifact',
  ]);
  for (const step of job.steps) expect(step['continue-on-error']).toBeUndefined();
});

test('native recovery is an independent read-only main-branch rehearsal', () => {
  const config = workflow('native-arm64-recovery');
  expect(Object.keys(config.on)).toEqual(['push']);
  expect(config.on.push.branches).toEqual(['main']);
  expect(config.on.push.tags).toBeUndefined();
  expect(config.on.push.paths).toEqual(expect.arrayContaining(['Dockerfile', 'docker-entrypoint.sh', 'server/**', 'scripts/lib/**']));
  expect(config.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(config.jobs)).toEqual(['native-arm64-recovery']);
  const job = config.jobs['native-arm64-recovery'];
  expect(job['runs-on']).toBe('ubuntu-24.04-arm');
  expect(job['timeout-minutes']).toBe(50);
  for (const key of ['permissions', 'environment', 'needs', 'continue-on-error']) expect(job[key]).toBeUndefined();
  expect(job.steps.filter(step => step.run).map(step => step.run)).toEqual([
    'node --test scripts/__tests__/native-arm64-recovery.test.mjs', 'node scripts/run-native-arm64-recovery.mjs',
  ]);
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps.filter(step => step.uses).map(step => step.uses.split('@')[0])).toEqual([
    'actions/checkout', 'actions/setup-node', 'actions/upload-artifact', 'actions/upload-artifact',
  ]);
  for (const step of job.steps) expect(step['continue-on-error']).toBeUndefined();
});

test('PR 537 pins verified Docker revisions without changing tag-only publishing', () => {
  const ci = workflow('ci'), job = ci.jobs['docker-release'];
  expect(job.if).toBe("github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
  expect(ci.on.pull_request_target).toBeUndefined();
  const expected = {
    'docker/setup-qemu-action': '99012661954931238ded8c8b007157a8430204e1',
    'docker/setup-buildx-action': 'f87e5991a6d7451dcb8d9637bfbc97413f497069',
    'docker/build-push-action': 'c3c9e263c25d99ce0380d002d59b67737d91b0dc',
  };
  for (const [action, revision] of Object.entries(expected)) {
    expect(job.steps.filter(step => step.uses?.startsWith(`${action}@`)).map(step => step.uses)).toEqual([`${action}@${revision}`]);
  }
  expect(job.permissions).toEqual({ attestations: 'write', contents: 'read', 'id-token': 'write', packages: 'write' });
});

test('pins all OSV entrypoints and preserves failure gates and Dependabot least privilege', () => {
  const osv = workflow('osv-scanner'), revision = 'b063649de1d90608953d3544d68935524358a428';
  expect(osv.on.pull_request_target).toBeUndefined();
  expect(osv.on.merge_group.branches).toEqual(['main']);
  const bot = osv.jobs['pr-scan-dependabot'];
  expect(bot.permissions).toEqual({ contents: 'read' });
  expect(bot.steps.filter(step => step.uses?.startsWith('google/')).map(step => step.uses))
    .toEqual([`google/osv-scanner-action/osv-scanner-action@${revision}`]);
  expect(bot.steps.some(step => step.uses?.includes('upload-sarif'))).toBe(false);
  for (const name of ['pr-scan', 'merge-group-scan', 'full-scan']) {
    const job = osv.jobs[name], file = name === 'full-scan' ? 'osv-scanner-reusable.yml' : 'osv-scanner-reusable-pr.yml';
    expect(job.uses).toBe(`google/osv-scanner-action/.github/workflows/${file}@${revision}`);
    expect(job.with['fail-on-vuln']).toBe(true);
    expect(job.permissions).toEqual({ contents: 'read', 'security-events': 'write', actions: 'read' });
  }
});

test('CodeQL and SARIF upload use one immutable action revision and unchanged least-privilege jobs', () => {
  const codeql = workflow('codeql'), trivy = workflow('trivy');
  const references = [];
  for (const config of [codeql, trivy]) {
    expect(config.on.pull_request.branches).toEqual(['main']);
    expect(config.on.push.branches).toEqual(['main']);
    expect(config.on.pull_request_target).toBeUndefined();
    for (const job of Object.values(config.jobs)) {
      expect(job.permissions).toEqual({ actions: 'read', contents: 'read', 'security-events': 'write' });
      expect(job['continue-on-error']).toBeUndefined();
      for (const step of job.steps) expect(step['continue-on-error']).toBeUndefined();
      for (const step of job.steps) if (step.uses?.startsWith('github/codeql-action/')) {
        expect(step.uses).toMatch(/^github\/codeql-action\/(init|analyze|upload-sarif)@[a-f0-9]{40}$/);
        references.push(step.uses.split('@')[1]);
      }
    }
  }
  expect(references).toHaveLength(4);
  expect(new Set(references).size).toBe(1);
  expect(references[0]).toBe('536ab0cf61cdc964bbc218ac93b5274e7c297b2c'); // PR #609, upstream v4.39.7.
  expect(codeql.jobs.analyze.strategy.matrix.language).toEqual(['javascript-typescript', 'actions']);
  expect(codeql.jobs.analyze.steps.find(step => step.uses?.includes('/init@')).with.queries).toBe('security-extended');
  expect(codeql.jobs.analyze.steps.find(step => step.uses?.includes('/analyze@')).with.category)
    .toBe('/language:${{ matrix.language }}');
  for (const [jobName, category] of [['trivy-fs', 'trivy-fs'], ['trivy-config', 'trivy-config']]) {
    const upload = trivy.jobs[jobName].steps.find(step => step.uses?.includes('/upload-sarif@'));
    expect(upload.if).toBe('always()');
    expect(upload.with).toEqual({ sarif_file: `${category}-results.sarif`, category });
  }
  expect(trivy.jobs['trivy-fs'].steps.find(step => step.name === 'Run Trivy (PR gate)').with['exit-code']).toBe('1');
});

test('CodeQL stores no TRAP cache and keeps its scan schedule and scope', () => {
  const codeql = workflow('codeql');
  const { config, ...inputs } = codeql.jobs.analyze.steps.find(step => step.uses?.includes('/init@')).with;
  // Without this input, every commit on main uploads about 440 MiB that no run on main ever reads.
  expect(inputs).toEqual({ languages: '${{ matrix.language }}', queries: 'security-extended', 'trap-caching': false });
  expect(load(config)).toEqual({ 'paths-ignore': [
    '**/node_modules/**', '**/*.test.js', '**/*.spec.js', 'client/coverage/**', 'server/coverage/**', 'client/dist/**', '.tmp/**',
  ] });
  expect(codeql.on).toEqual({
    pull_request: { branches: ['main'], 'paths-ignore': ['**/*.md', '**/*.txt', 'docs/**', 'logo/**'] },
    push: { branches: ['main'] },
    schedule: [{ cron: '0 2 * * 1' }],
  });
});

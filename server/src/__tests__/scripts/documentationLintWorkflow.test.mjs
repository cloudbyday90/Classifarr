/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { loadWorkflow } from '../../scripts/checkReleaseCandidatePublicationWorkflow.mjs';

test('documentation-only PRs and script changes run the blocking Markdown checks', () => {
  const workflow = loadWorkflow();
  for (const event of [workflow.on.pull_request, workflow.on.push]) {
    expect(event.branches).toContain('main');
    expect(event.paths).toBeUndefined();
    expect(event['paths-ignore']).toBeUndefined();
  }

  const job = workflow.jobs['build-and-test'];
  expect(job.permissions).toEqual({ contents: 'read' });
  const steps = job.steps;
  const setup = steps.find(step => step.uses?.startsWith('actions/setup-node@'));
  expect(setup.with['cache-dependency-path'].split('\n')).toContain('package-lock.json');
  const check = steps.find(step => step.run?.includes('npm run lint:docs'));
  expect(check.run.trim().split('\n')).toEqual([
    'npm ci',
    'node --test scripts/__tests__/markdownlint-runner.test.mjs scripts/__tests__/npm-command-rule.test.mjs',
    'npm run lint:docs',
  ]);
  expect(check.if).toBeUndefined();
  expect(check['continue-on-error']).toBeUndefined();
  expect(check['timeout-minutes']).toBeGreaterThan(0);
  const client = steps.find(step => step.run?.includes('npm run test:browser:production-policy'));
  const docker = steps.find(step => step.id === 'dockerhub-pull-login');
  expect(client).toBeDefined();
  expect(steps.indexOf(check)).toBeGreaterThan(steps.indexOf(client));
  expect(steps.indexOf(check)).toBeLessThan(steps.indexOf(docker));
});

/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runDockerCheckCommand } from './dockerCheckCommand.mjs';
import { collectContainerStartupDiagnostic, formatContainerStartupDiagnostic } from './containerStartupDiagnostics.mjs';
import { assertScheduledInstallationResult, SCHEDULED_INSTALLATION_EXPECTED } from './scheduledInstallationContract.mjs';
import { runScheduledCrashRecovery } from './scheduledCrashRecovery.mjs';
import { runInstallationBudgetRecovery } from './installationBudgetRecovery.mjs';
import { upgradeBaseline, verifyPublishedUpgradeProvenance } from './publishedUpgradeProvenance.mjs';
import { publishedUpgradeDeployment, upgradeDeploymentDigest, upgradeProbeArguments } from './publishedUpgradeDeployment.mjs';
import { drillTimeZone } from './drillTimeZone.mjs';
import { readInstallationFailure } from '../../server/src/scripts/installationFailureEvidence.mjs';
export { upgradeBaseline } from './publishedUpgradeProvenance.mjs';

const root = resolve(import.meta.dirname, '../..');
const composeFile = resolve(root, 'docker-compose.published-upgrade-drill.yml');

export function parseUpgradeReceipt(output, prefix) {
  const lines = output.split(/\r?\n/).filter(line => line.startsWith(`${prefix} `));
  if (lines.length !== 1) throw new Error('missing_or_duplicate_upgrade_receipt');
  return JSON.parse(lines[0].slice(prefix.length + 1));
}

/** Fixed disposable target and immutable release; never accepts live configuration. */
export async function runPublishedUpgradeCompose({ run = spawnSync, random = randomBytes, freshOnly = false, resourceBudget = false,
  deploymentProfile = 'standard', candidateImageId = null,
  sleep = delay, now = Date.now, report = message => process.stdout.write(`${message}\n`),
  saveDiagnostic = (project, diagnostic) => {
    const directory = resolve(root, '.tmp/published-upgrade', project);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(resolve(directory, 'failure.log'), diagnostic, { mode: 0o600 });
  } } = {}) {
  if (typeof freshOnly !== 'boolean') throw new TypeError('invalid_installation_scope');
  if (typeof resourceBudget !== 'boolean') throw new TypeError('invalid_installation_budget');
  if (candidateImageId !== null && (typeof candidateImageId !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(candidateImageId))) {
    throw new TypeError('invalid_upgrade_candidate');
  }
  const deployment = publishedUpgradeDeployment(deploymentProfile);
  const suffix = random(16).toString('hex');
  if (!/^[a-f0-9]{32}$/.test(suffix)) throw new Error('invalid_upgrade_identity');
  const project = `classifarr-upgrade-drill-${suffix}`;
  const candidateImage = `${project}-candidate`;
  // One zone for every container, so the baseline and candidate deployments still match.
  const timeZone = drillTimeZone(now());
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^COMPOSE_/i.test(key)));
  Object.assign(env, { COMPOSE_DISABLE_ENV_FILE: '1', CLASSIFARR_UPGRADE_IMAGE: upgradeBaseline.image,
    CLASSIFARR_UPGRADE_CANDIDATE: candidateImage, CLASSIFARR_UPGRADE_MODE: 'normal',
    CLASSIFARR_UPGRADE_BUDGET: resourceBudget ? 'bounded' : 'none', CLASSIFARR_UPGRADE_TZ: timeZone });
  const base = ['compose', '--project-name', project, '--file', composeFile, '--project-directory', root];
  if (deployment.file) base.push('--file', resolve(root, deployment.file));
  if (resourceBudget) {
    base.push('--file', resolve(root, 'docker-compose.resource-study-budget.yml'));
    Object.assign(env, { CLASSIFARR_RESOURCE_STUDY_CPUS: '2', CLASSIFARR_RESOURCE_STUDY_PIDS: '128',
      CLASSIFARR_RESOURCE_STUDY_MEMORY: '2g' });
  }
  const commandDiagnostics = [];
  const reportDiagnostic = message => {
    if (commandDiagnostics.length < 8) commandDiagnostics.push(message);
    report(message);
  };
  const invoke = (binary, args, timeout = 120_000, allowFailure = false, input) => {
    let result;
    try {
      result = run(binary, args, { cwd: root, env: { ...env }, shell: false, windowsHide: true,
        encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, input });
      if (!result.error && (allowFailure || result.status === 0) && typeof result.stdout === 'string') return result;
    } catch { /* Never propagate command output or credentials. */ }
    // Fixed classifications only: never print argument arrays, stdout or stderr.
    const phase = args.at(-1);
    reportDiagnostic(`UPGRADE_COMMAND ${JSON.stringify({ binary: binary === 'docker' ? 'docker' : 'other',
      operation: ['exec', 'up', 'down', 'build', 'pull', 'stop', 'kill', 'inspect', 'config', 'ps'].find(value => args.includes(value)) ?? 'other',
      probe: ['fresh', 'upgraded', 'interrupt', 'retry', 'handoff', 'normal', 'scheduled',
        'scheduled-crash-arm', 'scheduled-crash-ready', 'scheduled-crash-resume', 'scheduled-crash-budget-arm',
        'scheduled-backlog-arm', 'scheduled-backlog-ready', 'scheduled-backlog-resume',
        'budget-prepare', 'budget-pressure', 'budget-snapshot'].includes(phase) ? phase : null,
      exitCode: Number.isInteger(result?.status) ? result.status : null, timedOut: result?.error?.code === 'ETIMEDOUT' })}`);
    if (args.includes('src/scripts/publishedUpgradeProbe.mjs')) {
      const evidence = readInstallationFailure(result?.stderr);
      if (evidence) reportDiagnostic(`UPGRADE_PROBE_FAILURE ${JSON.stringify(evidence)}`);
    }
    throw new Error(`upgrade_command_failed:${binary}:${args[0]}`);
  };
  const docker = (args, ...options) => invoke('docker', args, ...options);
  const compose = (args, ...options) => docker([...base, ...upgradeProbeArguments(args, deployment)], ...options);
  const probe = phase => parseUpgradeReceipt(compose(['exec', '-T', 'app', 'node', 'src/scripts/publishedUpgradeProbe.mjs', phase],
    ['scheduled', 'scheduled-crash-resume', 'scheduled-backlog-resume'].includes(phase) ? 960_000 : 120_000).stdout, 'UPGRADE_PROBE');
  const poll = async (check, label, timeout = 60_000) => {
    const deadline = now() + timeout;
    while (now() < deadline) { if (check()) return; await sleep(500); }
    throw new Error(`upgrade_timeout:${label}`);
  };
  let requestedRuntime = { requestedImage: null, mode: null };
  const recordStart = mode => {
    requestedRuntime = { requestedImage: env.CLASSIFARR_UPGRADE_IMAGE === upgradeBaseline.image ? 'published_baseline' : 'candidate', mode };
  };
  const start = mode => {
    env.CLASSIFARR_UPGRADE_MODE = mode;
    recordStart(mode);
    compose(['up', '--no-build', '--detach', '--force-recreate', '--wait', '--wait-timeout', '180', 'app'], 240_000);
  };
  const checks = [];
  const passed = name => { checks.push(name); report(`PASS ${name}`); };
  report(`UPGRADE_PROJECT ${project}`);
  if (!freshOnly) {
    verifyPublishedUpgradeProvenance({ run, env, cwd: root });
    passed('published_provenance');
  }
  const label = `label=com.docker.compose.project=${project}`;
  for (const args of [['ps', '-aq', '--filter', label], ['volume', 'ls', '-q', '--filter', label],
    ['network', 'ls', '-q', '--filter', label], ['image', 'ls', '-q', candidateImage]]) {
    if (docker(args).stdout.trim()) throw new Error('upgrade_project_not_empty');
  }
  compose(['config', '--quiet']);
  let failure, result, stage = 'build', verifiedCandidateId = null;
  try {
    if (candidateImageId === null) {
      report('BUILD candidate');
      compose(['build', 'candidate'], 1_200_000);
    }
    const candidateId = docker(['image', 'inspect', '--format', '{{.Id}}', candidateImageId ?? candidateImage]).stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(candidateId)) throw new Error('invalid_candidate_image_id');
    if (candidateImageId !== null && candidateId !== candidateImageId) throw new Error('upgrade_candidate_mismatch');
    verifiedCandidateId = candidateId;
    stage = 'fresh_install';
    env.CLASSIFARR_UPGRADE_IMAGE = candidateImageId ?? candidateImage;
    start('normal');
    const fresh = probe('fresh');
    passed('fresh_install_and_operational_seeds');
    stage = 'fresh_scheduler';
    const recoveryTools = { compose, docker, probe, poll, start, report: reportDiagnostic, setStage: value => { stage = value; } };
    const freshBudget = resourceBudget ? await runInstallationBudgetRecovery(recoveryTools) : null;
    const crashRecovery = freshBudget?.recovery ?? await runScheduledCrashRecovery(recoveryTools);
    const freshScheduler = SCHEDULED_INSTALLATION_EXPECTED;
    passed('fresh_startup_scheduler_progress');
    passed('fresh_backfill_crash_recovery');
    result = { status: 'passed', scope: 'fresh-only', baseline: null, candidateImageId: candidateId,
      fresh, scheduler: { fresh: freshScheduler }, crashRecovery, checks,
      ...(resourceBudget ? { resourceBudget: { fresh: freshBudget.evidence } } : {}) };
    if (!freshOnly) {
      // Remove only the owned fresh volume before booting the published release.
      // Never seed the upgrade with a candidate-created database.
      compose(['down', '--volumes', '--timeout', '30']);
      if (docker(['volume', 'ls', '-q', '--filter', label]).stdout.trim()) throw new Error('fresh_volume_cleanup_failed');
      stage = 'published_start';
      env.CLASSIFARR_UPGRADE_IMAGE = upgradeBaseline.image;
      const savedConfiguration = upgradeDeploymentDigest(compose(['config', '--format', 'json']).stdout);
      docker(['pull', upgradeBaseline.image], 300_000);
      start('normal');
      // Docker cp rejects read-only rootfs even for tmpfs targets. Stream the fixed
      // local fixture into Node; preserve the image and its filesystem protections.
      const seed = readFileSync(resolve(root, 'server/src/scripts/publishedUpgradeFixtures.mjs'), 'utf8');
      const baselineDatabase = parseUpgradeReceipt(compose(['exec', '-T', 'app', 'node', '--input-type=module'],
        120_000, false, `${seed}\nprocess.stdout.write('UPGRADE_SEED ' + JSON.stringify(await seedPublishedFixtures()) + '\\n');\n`).stdout, 'UPGRADE_SEED');
      passed('published_startup_and_export');
      stage = 'candidate_upgrade';
      compose(['stop', '--timeout', '30', 'app']);
      env.CLASSIFARR_UPGRADE_IMAGE = candidateImageId ?? candidateImage;
      const upgradedConfiguration = upgradeDeploymentDigest(compose(['config', '--format', 'json']).stdout);
      if (savedConfiguration !== upgradedConfiguration) throw new Error('upgrade_deployment_changed');
      start('normal');
      const upgraded = probe('upgraded');
      passed('persisted_volume_migrations');
      stage = 'restore_interrupt';
      compose(['stop', '--timeout', '30', 'app']);
      start('restore');
      compose(['exec', '--detach', 'app', 'node', 'src/scripts/publishedUpgradeProbe.mjs', 'interrupt']);
      await poll(() => compose(['exec', '-T', 'app', 'test', '-f', '/app/data/upgrade-drill/ready-to-kill'], 10_000, true).status === 0,
        'restore_lock_wait', 30_000);
      compose(['kill', '--signal', 'SIGKILL', 'app']);
      passed('container_killed_during_restore');
      stage = 'normal_rejection';
      env.CLASSIFARR_UPGRADE_MODE = 'normal';
      recordStart('normal');
      compose(['up', '--no-build', '--detach', '--force-recreate', 'app']);
      const id = compose(['ps', '--all', '--quiet', 'app']).stdout.trim();
      if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('invalid_drill_container');
      await poll(() => docker(['inspect', '--format', '{{.State.Status}}', id]).stdout.trim() === 'exited', 'normal_exit');
      const rejectionLogs = compose(['logs', '--no-color', '--tail', '200', 'app']);
      // Startup errors use stderr; Compose may preserve that stream separately.
      // Never accept an unrelated exit or emit the captured log contents.
      if (docker(['inspect', '--format', '{{.State.ExitCode}}', id]).stdout.trim() !== '1' ||
        ![rejectionLogs.stdout, rejectionLogs.stderr].some(text => text?.includes('Restore verification is incomplete'))) {
        throw new Error('unexpected_normal_rejection');
      }
      passed('unverified_normal_startup_rejected');
      stage = 'explicit_retry';
      start('restore');
      const recovery = probe('retry');
      passed('rollback_and_explicit_verified_retry');
      stage = 'recovery_handoff';
      const handoff = probe('handoff');
      passed('movie_tv_recovery_to_learning');
      stage = 'verified_restart';
      compose(['stop', '--timeout', '30', 'app']);
      start('normal');
      probe('normal');
      passed('verified_normal_restart_and_profiles');
      stage = 'upgrade_scheduler';
      const upgradeBudget = resourceBudget ? await runInstallationBudgetRecovery({ ...recoveryTools,
        setStage: () => { stage = 'upgrade_scheduler'; } }) : null;
      const upgradeScheduler = upgradeBudget ? SCHEDULED_INSTALLATION_EXPECTED : assertScheduledInstallationResult(probe('scheduled'));
      passed('upgrade_startup_scheduler_progress');
      result = { status: 'passed', scope: 'fresh-and-upgrade', baseline: upgradeBaseline, candidateImageId: candidateId, fresh,
        deployment: { profile: deploymentProfile, configurationDigest: savedConfiguration, unchanged: true },
        scheduler: { fresh: freshScheduler, upgrade: upgradeScheduler }, crashRecovery,
        database: { baseline: baselineDatabase, candidate: upgraded.candidate }, recovery, handoff, checks,
        ...(resourceBudget ? { resourceBudget: { fresh: freshBudget.evidence, upgrade: upgradeBudget.evidence } } : {}) };
    }
  } catch (error) {
    // All runner errors are fixed classifications; probe bodies and logs stay out of receipts.
    if (/^upgrade_crash_(window_expired|window_invalid|clock_invalid|timeline_invalid)$/.test(error.message)) {
      reportDiagnostic(`UPGRADE_FAILURE_REASON ${error.message}`);
    } else if (/^(upgrade_|missing_or_duplicate_upgrade_receipt)/.test(error.message)) report(error.message);
    let diagnostic = 'Container startup diagnostic unavailable. Inspect the owned disposable runner; raw output omitted.';
    try {
      const command = (args, options) => runDockerCheckCommand(args, { ...options, run, env });
      const container = command([...base, 'ps', '--all', '--quiet', 'app']);
      const id = container.stdout.trim();
      if (!container.ok || !/^[a-f0-9]{12,64}$/.test(id)) throw new Error('diagnostic_target_unavailable');
      diagnostic = formatContainerStartupDiagnostic(collectContainerStartupDiagnostic(id, { command }));
    } catch { /* Keep phase, image and command evidence even if the container no longer exists. */ }
    try {
      const context = { candidateImageId: verifiedCandidateId, ...requestedRuntime, deploymentProfile, resourceBudget, timeZone };
      saveDiagnostic(project, `${stage}\nUPGRADE_CONTEXT ${JSON.stringify(context)}\n${commandDiagnostics.join('\n')}\n${diagnostic}\n`);
      report(diagnostic);
      report(`UPGRADE_DIAGNOSTIC .tmp/published-upgrade/${project}/failure.log`);
    } catch { report('UPGRADE_DIAGNOSTIC unavailable'); }
    failure = new Error(`published_upgrade_failed:${stage}`);
  }
  finally {
    try {
      compose(['--profile', 'tools', 'down', '--volumes', '--timeout', '10']);
      // Only the freshly owned random image tag, never the published baseline or live tag.
      if (candidateImageId === null) {
        docker(['image', 'rm', candidateImage], 30_000, true);
        if (docker(['image', 'ls', '-q', candidateImage]).stdout.trim()) throw new Error('candidate_cleanup_failed');
      }
      for (const args of [['ps', '-aq', '--filter', label], ['volume', 'ls', '-q', '--filter', label], ['network', 'ls', '-q', '--filter', label]]) {
        if (docker(args).stdout.trim()) throw new Error('resource_cleanup_failed');
      }
    } catch { throw new Error(`published_upgrade_cleanup_failed:${project}${failure ? `:${stage}` : ''}`); }
  }
  if (failure) throw failure;
  return { ...result, cleanup: 'passed' };
}

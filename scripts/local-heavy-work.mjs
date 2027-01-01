/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { spawnSync } from 'node:child_process';

const SETTING = 'classifarr.heavyChecks';
const PATH_OPTION = /^--(testPathPatterns?|runTestsByPath)(=.|$)/;
const HARMLESS = /^(--listTests|--showConfig|--clearCache|--version|-v|--help|-h)$/;
// Options followed by a value, which must not be mistaken for the name of a test file.
const WITH_VALUE = /^(-c|--config|-t|--testNamePattern|-w|--maxWorkers|-r|--root|--reporter|--outputFile|--project|--shard|--workerIdleMemoryLimit|--testTimeout|--dir|--pool)$/;
const COMMANDS = new Set(['run', 'watch', 'dev', 'related']);

const namesTests = argv => argv.some((argument, index) => PATH_OPTION.test(argument)
  || (!argument.startsWith('-') && !COMMANDS.has(argument) && !WITH_VALUE.test(argv[index - 1] ?? '')));

/** Returns why a test run should not start on this computer, or null. Only a computer with the setting is affected. */
export function heavyRunProblem({ tool, argv, setting, env }) {
  if (setting !== 'remote' || env.CLASSIFARR_LOCAL_HEAVY === 'allowed' || argv.some(argument => HARMLESS.test(argument))) return null;
  const integration = tool === 'jest' && argv.some(argument => argument.includes('jest.integration.config.mjs'));
  if (!integration && namesTests(argv)) return null;
  const check = (integration && 'integration') || (tool === 'jest' ? 'server-unit' : 'client-unit');
  return [
    `This computer leaves ${integration ? 'integration tests' : 'whole test suites'} to the remote machine (Git setting ${SETTING}=remote).`,
    `  Run it there:       npm run check:remote -- ${check}`,
    '  Allow it here once: set the environment variable CLASSIFARR_LOCAL_HEAVY=allowed for this command',
  ].join('\n');
}

/** Ends the process with an explanation when the run belongs to the remote machine. */
export function stopHeavyRun(tool, argv) {
  const setting = spawnSync('git', ['config', '--get', SETTING], { cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true }).stdout?.trim();
  const problem = heavyRunProblem({ tool, argv, setting, env: process.env });
  if (problem) { console.error(problem); process.exit(1); }
  if (setting === 'remote' && process.env.CLASSIFARR_LOCAL_HEAVY === 'allowed') console.error('Heavy tests are allowed on this computer for this command.');
}

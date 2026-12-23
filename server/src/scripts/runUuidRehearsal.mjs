/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REHEARSAL_USAGE, RehearsalRefusal, parseRehearsalArguments } from './uuidRehearsal/arguments.mjs';
import { createRunId, writeReceipt } from './uuidRehearsal/receipt.mjs';

/**
 * Developer and diagnostic drill for the key replacement: restores a custom-format dump or
 * the built-in synthetic installation into its own disposable PostgreSQL container, amplifies
 * it, runs the real migration runner, verifies, restores the pre-migration dump and
 * interrupts migrations. Keeps only `.tmp/uuid-rehearsal/<run-id>/receipt.json`.
 * It never accepts a connection string and never connects to a running installation.
 */

async function loadRehearsalRuntime() {
  return import('./uuidRehearsal/pipeline.mjs');
}

export async function main({ argv = process.argv.slice(2), loadRuntime = loadRehearsalRuntime, stdout = process.stdout,
  stderr = process.stderr, processEvents = process } = {}) {
  // Configure before importing modules that snapshot LOG_CONFIG and start a Pino worker.
  // Rehearsals use stdout, never the application's log directory; the receipt holds the detail.
  process.env.FILE_LOGGING_ENABLED = 'false';
  process.env.LOG_LEVEL ??= 'fatal';
  let options;
  try {
    options = parseRehearsalArguments(argv);
  } catch (error) {
    if (!(error instanceof RehearsalRefusal)) throw error;
    stderr.write(`${error.message}\n`);
    return 2;
  }
  if (options.help) {
    stdout.write(`${REHEARSAL_USAGE}\n`);
    return 0;
  }
  const { runUuidRehearsal } = await loadRuntime();
  const runId = createRunId();
  let container = null;
  let interrupted = false;
  const onSignal = () => {
    if (interrupted) return;
    interrupted = true;
    stderr.write('Interrupted: removing the rehearsal container...\n');
    // Ending the container makes the running step fail; the pipeline then cleans up and returns.
    container?.stop().catch(() => {});
  };
  processEvents.on('SIGINT', onSignal);
  processEvents.on('SIGTERM', onSignal);
  let receipt;
  try {
    stdout.write(`Rehearsal ${runId}: ${options.source.kind} source, ${options.copies} cop${options.copies === 1 ? 'y' : 'ies'}, seed ${options.seed}\n`);
    receipt = await runUuidRehearsal({ ...options, runId, onContainer: handle => { container = handle; },
      log: line => stdout.write(`  ${line}\n`) });
  } finally {
    processEvents.off('SIGINT', onSignal);
    processEvents.off('SIGTERM', onSignal);
  }
  if (interrupted) {
    receipt.outcome = 'failed';
    receipt.failure = `Interrupted by the operator${receipt.failure ? ` (${receipt.failure})` : ''}`.slice(0, 4_000);
  }
  const file = writeReceipt(receipt);
  stdout.write(`Outcome: ${receipt.outcome}${receipt.failure ? ` - ${receipt.failure}` : ''}\nReceipt: ${file}\n`);
  return receipt.outcome === 'passed' ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then(code => { process.exitCode = code; }, error => {
    process.stderr.write(`The rehearsal failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

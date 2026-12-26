/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { PATHS, createPlacementRunner } from './placementChangeDecisions.mjs';
import { expectPlacement, readAskedReason } from './placementChangeExpectations.mjs';
import { REQUEST_KIND_IDS, createChangeInstallation } from './placementChangeInstallation.mjs';

/** The thresholds that are compared: of every policy, and the value of Settings. */
export const THRESHOLDS = Object.freeze({
  installed: { policy: 85, settings: '85' }, settingsAbove: { policy: 85, settings: '90' },
  policyBelow: { policy: 80, settings: '85' }, settingsBelow: { policy: 85, settings: '70' },
});
/** A title from the queue with an AI provider stands for all of them where the way makes no difference. */
const USUAL_PATH = PATHS.find(({ isQueued, hasAiProvider }) => isQueued && hasAiProvider);

export const isNew = ({ kind }) => kind === REQUEST_KIND_IDS.NEW;
export const isPlaced = ({ placed }) => placed !== null;
export const isRight = ({ own }, { placed }) => own.includes(placed);
export const byContents = decided => decided.filter(({ on }) => on.reason === 'contents_strong_match');

/** The figure that the threshold is compared with: the lower of the confidence and the chosen library's own score. */
function readScore({ library, confidence, policyResult }) {
  const own = policyResult?.ranked?.find(({ library_id: id }) => id === library?.id)?.score ?? confidence;
  return Math.min(confidence, own);
}

/** What is worth keeping of a decision. The whole result of current scoring is large. */
const keep = outcome => ({ placed: outcome.placed, reason: outcome.reason, asked: isPlaced(outcome) ? null : readAskedReason(outcome),
  confidence: outcome.result.confidence, method: outcome.result.method, score: readScore(outcome.result),
  isRecovery: Boolean(outcome.result.provider_recovery), isCompared: outcome.contents !== null || outcome.result.contents_decision !== undefined });

/** An installation whose requests can be decided. `onOpen` gets its database, for the module that others import it from. */
export function openInstallation([setup, seed, rules], { onOpen, path = USUAL_PATH }) {
  const installation = createChangeInstallation(setup, { seed, rules }), runner = createPlacementRunner(installation, { onOpen });
  runner.state.hasAiProvider = path.hasAiProvider;
  return { ...installation, path, runner };
}

/** Decides every request as before and as now, on each way that a request can take. */
export async function comparePaths({ requests, runner }, thresholds) {
  const outcomes = [], { hasAiProvider: usual } = runner.state;
  for (const path of PATHS) {
    Object.assign(runner.state, thresholds, { hasAiProvider: path.hasAiProvider });
    for (const request of requests) {
      const before = await runner.decideBefore(request, path), after = keep(await runner.decideAfter(request, path));
      outcomes.push({ ...path, title: request.title.key, kind: request.kind, before, after });
    }
  }
  Object.assign(runner.state, THRESHOLDS.installed, { hasAiProvider: usual });
  return outcomes;
}

/** Tests the libraries, and decides every request while nothing is turned on. */
export async function testInstallation(installation) {
  const { runner, requests, path } = installation, without = [];
  await runner.testLibraries();
  const passing = [...await runner.readStates()].filter(([, { canEnable }]) => canEnable).map(([id]) => id);
  for (const request of requests) {
    without.push({ request, scored: await runner.score(request), before: await runner.decideBefore(request, path), off: await runner.decideAfter(request, path) });
  }
  return { ...installation, passing, without };
}

/**
 * Decides every request again with these libraries turned on, and notes what the table says about it.
 *
 * @param {object} installation from testInstallation
 * @param {number[]} switchedOn
 * @param {object} [options]
 * @param {(on: object, outcome: object) => void} [options.onDecided] gets the whole decision, which is not kept
 * @param {(index: number) => string} [options.qualityOf] what the request says about 4K
 */
export async function decideWith({ path, runner, without, libraries }, switchedOn, { onDecided = () => {}, qualityOf = () => 'unknown' } = {}) {
  const states = await runner.switchOn(switchedOn), decided = [];
  const isOn = id => switchedOn.includes(id), isInUse = id => states.get(id).state === 'in_use';
  for (const [index, { request, scored, before, off }] of without.entries()) {
    const { title, kind } = request, quality = qualityOf(index), on = await runner.decideAfter(request, { ...path, quality });
    const libraryIds = libraries.filter(({ media_type: mediaType }) => mediaType === title.mediaType).map(({ id }) => id);
    decided.push({ title: title.key, kind, quality, own: title.libraryIds, before, off: keep(off), on: keep(on), needed: states.get(on.placed)?.neededShare ?? null,
      chosenInUse: isPlaced(off) && isInUse(off.placed), expected: expectPlacement({ scored, off, contents: on.contents, libraryIds, isOn, isInUse,
        ties: { rules: runner.state.tieRules, report: runner.state.reports.get(title.mediaType), quality, holderIds: isNew({ kind }) ? [] : title.libraryIds,
          neededOf: id => states.get(id).neededShare } }) });
    onDecided(on, decided.at(-1));
  }
  return decided;
}

const findBusiest = decided => [...Map.groupBy(decided.filter(({ on }) => isPlaced(on)), ({ on }) => on.placed)].sort(([, a], [, b]) => b.length - a.length)[0]?.[0] ?? null;

/** Everything that is counted for one installation: first with nothing turned on, then with every library that passes. */
export async function measureInstallation(name, { onOpen }) {
  const opened = openInstallation(name, { onOpen }), { runner, libraries } = opened, switchedOff = {}, results = [];
  for (const [key, thresholds] of Object.entries(THRESHOLDS)) switchedOff[key] = await comparePaths(opened, thresholds);

  const tested = await testInstallation(opened), { passing } = tested;
  const decided = await decideWith(tested, passing, { onDecided: (on, outcome) => results.push({ on, outcome }) });
  // The holds come last, so neither of these can change what was decided before them.
  const paused = findBusiest(decided);
  for (const { on, outcome } of results) outcome.alwaysAsked = await runner.decideAgain(on, { asksAlways: true });
  runner.state.paused = new Set([paused]);
  for (const { on, outcome } of results) outcome.whilePaused = await runner.decideAgain(on);
  runner.state.paused = new Set();
  runner.setComparison(false);
  const withoutComparison = await decideWith(tested, passing);
  await runner.close();
  return { switchedOff, decided, withoutComparison, paused, passing, libraries: libraries.length };
}

/** For a failure: which titles, what happened to them, and what should have. */
export const list = decided => decided.map(({ title, kind, off, on, expected }) => ({ title, kind, off: off.placed ?? off.reason, on: on.placed ?? on.asked, expected }));

export function countPlacements(decided, side) {
  const placed = decided.filter(outcome => isNew(outcome) && isPlaced(outcome[side]));
  return { placed: placed.length, right: placed.filter(outcome => isRight(outcome, outcome[side])).length };
}
export const addUp = counts => counts.reduce((sum, { placed, right }) => ({ placed: sum.placed + placed, right: sum.right + right }), { placed: 0, right: 0 });
export const formatShare = ({ placed, right }) => (placed === 0 ? '0' : `${placed} (${(100 * right / placed).toFixed(1)} %)`);
export const countEach = values => Object.entries(Object.groupBy(values, value => value)).map(([value, { length }]) => `${value} ${length}`).join(', ');

/** The counts are only wanted when somebody looks at them: with PLACEMENT_CHANGE_TABLE=1. */
export function printTableRow(cells) {
  if (process.env.PLACEMENT_CHANGE_TABLE) process.stdout.write(`| ${cells.join(' | ')} |\n`);
}
